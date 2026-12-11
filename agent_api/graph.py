import os
import time
from pathlib import Path
from typing import Annotated, Any, Literal, Optional, TypedDict

from dotenv import load_dotenv
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.runnables import RunnableConfig
from langchain_google_genai import ChatGoogleGenerativeAI
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from psycopg_pool import AsyncConnectionPool

from guardrails import (
    SYSTEM_PROMPT,
    check_input_safety,
    sanitize_output_pii,
    wrap_untrusted_tool_output,
)
from mcp_client import call_mcp_tool, fetch_mcp_tools
from observability import build_langfuse_config, is_langfuse_enabled, trace_observation

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")

# Global runtime handles initialized during FastAPI lifespan
_db_pool: Optional[AsyncConnectionPool] = None
_checkpointer: Optional[AsyncPostgresSaver] = None
_compiled_graph = None
_cached_write_tools: set[str] = set()


class AgentState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]
    vendor_id: int
    mcp_api_key: str


def _get_psycopg_url() -> str:
    raw_url = os.getenv("DATABASE_URL")
    if not raw_url:
        raise RuntimeError("DATABASE_URL is not set in .env")
    if raw_url.startswith("postgresql+asyncpg://"):
        return raw_url.replace("postgresql+asyncpg://", "postgresql://", 1)
    if raw_url.startswith("postgres://"):
        return raw_url.replace("postgres://", "postgresql://", 1)
    return raw_url


def _get_llm() -> ChatGoogleGenerativeAI:
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not set in .env")
    return ChatGoogleGenerativeAI(
        model=GEMINI_MODEL,
        google_api_key=api_key,
        temperature=0,
    )


def _extract_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and "text" in item:
                parts.append(str(item["text"]))
        return "\n".join(parts).strip()
    return str(content)


async def _agent_node(state: AgentState, config: RunnableConfig) -> dict[str, Any]:
    """Call Gemini 2.5 Flash with all dynamically discovered MCP tools bound."""
    global _cached_write_tools
    tool_defs, write_tools = await fetch_mcp_tools(state["mcp_api_key"])
    _cached_write_tools = write_tools

    llm = _get_llm().bind_tools(tool_defs)
    messages = [SystemMessage(content=SYSTEM_PROMPT)] + list(state["messages"])
    response = await llm.ainvoke(messages, config=config)
    return {"messages": [response]}


RETRIEVER_TOOLS = {"search_vendor_knowledge", "discover_relevant_tools"}


async def _execute_tool_calls(state: AgentState) -> dict[str, Any]:
    """Execute pending MCP tool calls via /mcp_gateway and wrap outputs in <untrusted_data>."""
    last_msg = state["messages"][-1]
    tool_messages: list[ToolMessage] = []

    if isinstance(last_msg, AIMessage) and last_msg.tool_calls:
        for tc in last_msg.tool_calls:
            tool_name = tc["name"]
            tool_args = tc.get("args", {}) or {}
            obs_type = "retriever" if tool_name in RETRIEVER_TOOLS else "tool"
            with trace_observation(
                f"mcp:{tool_name}",
                as_type=obs_type,
                input_data=tool_args,
                metadata={"vendor_id": state["vendor_id"], "mcp_tool": tool_name},
            ) as span:
                raw_result = await call_mcp_tool(state["mcp_api_key"], tool_name, tool_args)
                span.update(output=raw_result)
            wrapped_result = wrap_untrusted_tool_output(tool_name, raw_result)
            tool_messages.append(
                ToolMessage(
                    content=wrapped_result,
                    tool_call_id=tc["id"],
                    name=tool_name,
                )
            )
    return {"messages": tool_messages}


def _route_after_agent(state: AgentState) -> Literal["read_tools", "write_tools", "__end__"]:
    """Route READ tools to auto-execution and WRITE tools to the HITL interrupt node."""
    last_msg = state["messages"][-1]
    if not isinstance(last_msg, AIMessage) or not last_msg.tool_calls:
        return "__end__"

    for tc in last_msg.tool_calls:
        if tc["name"] in _cached_write_tools:
            return "write_tools"
    return "read_tools"


async def init_agent_graph() -> None:
    """Initialize AsyncPostgresSaver and compile the LangGraph state machine with HITL interrupt."""
    global _db_pool, _checkpointer, _compiled_graph

    psycopg_url = _get_psycopg_url()
    _db_pool = AsyncConnectionPool(
        conninfo=psycopg_url,
        max_size=10,
        open=False,
        kwargs={"autocommit": True, "prepare_threshold": 0},
    )
    await _db_pool.open()

    _checkpointer = AsyncPostgresSaver(_db_pool)
    await _checkpointer.setup()

    # Persistent per-vendor sidebar chat session index (synced across localhost & hosted domains)
    async with _db_pool.connection() as conn:
        await conn.execute(
            """
            CREATE TABLE IF NOT EXISTS chat_sessions (
                thread_id VARCHAR(120) PRIMARY KEY,
                vendor_id INTEGER NOT NULL,
                title VARCHAR(160) NOT NULL DEFAULT 'New Conversation',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
            """
        )
        await conn.execute(
            """
            CREATE INDEX IF NOT EXISTS ix_chat_sessions_vendor_updated
            ON chat_sessions (vendor_id, updated_at DESC);
            """
        )

    builder = StateGraph(AgentState)
    builder.add_node("agent", _agent_node)
    builder.add_node("read_tools", _execute_tool_calls)
    builder.add_node("write_tools", _execute_tool_calls)

    builder.add_edge(START, "agent")
    builder.add_conditional_edges(
        "agent",
        _route_after_agent,
        {
            "read_tools": "read_tools",
            "write_tools": "write_tools",
            "__end__": END,
        },
    )
    builder.add_edge("read_tools", "agent")
    builder.add_edge("write_tools", "agent")

    # HITL Checkpoint: ALWAYS pause before executing any write tool!
    _compiled_graph = builder.compile(
        checkpointer=_checkpointer,
        interrupt_before=["write_tools"],
    )
    print(f"[Agent API] LangGraph compiled with AsyncPostgresSaver & HITL interrupt ({GEMINI_MODEL}).")


async def close_agent_graph() -> None:
    global _db_pool
    if _db_pool is not None:
        await _db_pool.close()
        _db_pool = None


def _build_response_from_snapshot(thread_id: str, snapshot) -> dict[str, Any]:
    values = snapshot.values or {}
    messages: list[BaseMessage] = values.get("messages", [])
    next_nodes = list(snapshot.next or [])

    # Build a concise tool execution trace from the conversation
    tool_trace: list[dict[str, Any]] = []
    for msg in messages:
        if isinstance(msg, AIMessage) and msg.tool_calls:
            for tc in msg.tool_calls:
                tool_trace.append(
                    {
                        "tool_call_id": tc["id"],
                        "tool_name": tc["name"],
                        "arguments": tc.get("args", {}),
                    }
                )

    # Check if paused at the HITL interrupt before write_tools
    if "write_tools" in next_nodes:
        pending_actions = []
        if messages and isinstance(messages[-1], AIMessage) and messages[-1].tool_calls:
            for tc in messages[-1].tool_calls:
                pending_actions.append(
                    {
                        "tool_call_id": tc["id"],
                        "tool_name": tc["name"],
                        "arguments": tc.get("args", {}),
                    }
                )
        return {
            "thread_id": thread_id,
            "status": "awaiting_approval",
            "response": (
                "This action requires your approval before updating store records. "
                "Please review the details and approve or decline."
            ),
            "pending_actions": pending_actions,
            "tool_trace": tool_trace,
        }

    # Completed turn: extract final assistant text
    final_text = ""
    for msg in reversed(messages):
        if isinstance(msg, AIMessage) and not msg.tool_calls:
            final_text = sanitize_output_pii(_extract_text(msg.content))
            break

    return {
        "thread_id": thread_id,
        "status": "completed",
        "response": final_text,
        "pending_actions": [],
        "tool_trace": tool_trace,
    }


def _build_telemetry(
    *,
    latency_ms: int,
    vendor_id: Any,
    guardrail_status: str,
    hitl_paused: bool,
    tool_trace: list[dict[str, Any]],
) -> dict[str, Any]:
    seen = set()
    tools_invoked = []
    for item in tool_trace:
        tname = item["tool_name"]
        if tname in seen:
            continue
        seen.add(tname)
        tools_invoked.append(
            {
                "name": tname,
                "type": "retriever" if tname in RETRIEVER_TOOLS else (
                    "write_tool" if tname in _cached_write_tools else "read_tool"
                ),
            }
        )
    return {
        "model": GEMINI_MODEL,
        "latency_ms": latency_ms,
        "vendor_id": vendor_id,
        "guardrail_status": guardrail_status,
        "xml_sandboxed": True,
        "hitl_checkpoint": hitl_paused,
        "postgres_checkpointed": True,
        "langfuse_traced": is_langfuse_enabled(),
        "tools_invoked": tools_invoked,
    }


async def run_agent_turn(
    *,
    thread_id: str,
    vendor_id: int,
    mcp_api_key: str,
    user_message: str,
) -> dict[str, Any]:
    if _compiled_graph is None:
        raise RuntimeError("Agent graph is not initialized.")

    start = time.perf_counter()
    await upsert_chat_session(thread_id, vendor_id, user_message)
    user_id = f"vendor_{vendor_id}"
    tags = ["ether", "langgraph-mcp", "vendor-copilot"]

    with trace_observation(
        "vendor-copilot-chat",
        as_type="agent",
        input_data=user_message,
        session_id=thread_id,
        user_id=user_id,
        tags=tags,
        metadata={"vendor_id": vendor_id, "action": "chat"},
    ) as root_span:
        with trace_observation(
            "input-safety-guardrail",
            as_type="guardrail",
            input_data=user_message,
        ) as guard_span:
            is_safe, block_reason = check_input_safety(user_message)
            guard_span.update(output={"safe": is_safe, "reason": block_reason})

        if not is_safe:
            latency_ms = int((time.perf_counter() - start) * 1000)
            root_span.update(output=block_reason, metadata={"status": "blocked"})
            return {
                "thread_id": thread_id,
                "status": "blocked",
                "response": block_reason,
                "pending_actions": [],
                "tool_trace": [],
                "telemetry": _build_telemetry(
                    latency_ms=latency_ms,
                    vendor_id=vendor_id,
                    guardrail_status="blocked",
                    hitl_paused=False,
                    tool_trace=[],
                ),
            }

        config = build_langfuse_config(
            thread_id=thread_id,
            session_id=thread_id,
            user_id=user_id,
            role_tag="vendor-copilot",
            extra_metadata={"vendor_id": vendor_id, "action": "chat"},
        )
        await _compiled_graph.ainvoke(
            {
                "messages": [HumanMessage(content=user_message)],
                "vendor_id": vendor_id,
                "mcp_api_key": mcp_api_key,
            },
            config=config,
        )
        snapshot = await _compiled_graph.aget_state({"configurable": {"thread_id": thread_id}})
        result = _build_response_from_snapshot(thread_id, snapshot)
        latency_ms = int((time.perf_counter() - start) * 1000)
        result["telemetry"] = _build_telemetry(
            latency_ms=latency_ms,
            vendor_id=vendor_id,
            guardrail_status="passed",
            hitl_paused=result["status"] == "awaiting_approval",
            tool_trace=result["tool_trace"],
        )
        root_span.update(
            output=result["response"],
            metadata={
                "status": result["status"],
                "pending_action_count": len(result["pending_actions"]),
            },
        )
        return result


async def resume_agent_approval(
    *,
    thread_id: str,
    approved: bool,
    reason: Optional[str] = None,
) -> dict[str, Any]:
    if _compiled_graph is None:
        raise RuntimeError("Agent graph is not initialized.")

    start = time.perf_counter()
    base_config = {"configurable": {"thread_id": thread_id}}
    snapshot = await _compiled_graph.aget_state(base_config)

    if not snapshot.next or "write_tools" not in snapshot.next:
        return {
            "thread_id": thread_id,
            "status": "no_pending_approval",
            "response": f"Thread '{thread_id}' is not currently waiting for approval.",
            "pending_actions": [],
            "tool_trace": [],
        }

    vendor_id = snapshot.values.get("vendor_id", "unknown")
    user_id = f"vendor_{vendor_id}"
    action_label = "hitl_approve" if approved else "hitl_reject"
    tags = ["ether", "langgraph-mcp", "vendor-copilot"]

    with trace_observation(
        "vendor-copilot-hitl-resume",
        as_type="agent",
        input_data={"approved": approved, "reason": reason},
        session_id=thread_id,
        user_id=user_id,
        tags=tags,
        metadata={"vendor_id": vendor_id, "action": action_label},
    ) as root_span:
        traced_config = build_langfuse_config(
            thread_id=thread_id,
            session_id=thread_id,
            user_id=user_id,
            role_tag="vendor-copilot",
            extra_metadata={"vendor_id": vendor_id, "action": action_label},
        )

        if approved:
            await _compiled_graph.ainvoke(None, config=traced_config)
            final_snapshot = await _compiled_graph.aget_state(base_config)
            result = _build_response_from_snapshot(thread_id, final_snapshot)
            latency_ms = int((time.perf_counter() - start) * 1000)
            result["telemetry"] = _build_telemetry(
                latency_ms=latency_ms,
                vendor_id=vendor_id,
                guardrail_status="passed",
                hitl_paused=False,
                tool_trace=result["tool_trace"],
            )
            root_span.update(output=result["response"], metadata={"status": result["status"]})
            return result

        last_msg = snapshot.values["messages"][-1]
        rejection_note = reason or "Rejected by human operator."
        rejection_messages = [
            ToolMessage(
                content=f"HUMAN APPROVAL REJECTED: {rejection_note}. Do NOT retry this write action.",
                tool_call_id=tc["id"],
                name=tc["name"],
            )
            for tc in last_msg.tool_calls
        ]
        await _compiled_graph.aupdate_state(
            base_config,
            {"messages": rejection_messages},
            as_node="write_tools",
        )
        await _compiled_graph.ainvoke(None, config=traced_config)
        final_snapshot = await _compiled_graph.aget_state(base_config)
        result = _build_response_from_snapshot(thread_id, final_snapshot)
        result["status"] = "rejected"
        latency_ms = int((time.perf_counter() - start) * 1000)
        result["telemetry"] = _build_telemetry(
            latency_ms=latency_ms,
            vendor_id=vendor_id,
            guardrail_status="passed",
            hitl_paused=False,
            tool_trace=result["tool_trace"],
        )
        root_span.update(output=result["response"], metadata={"status": "rejected"})
        return result


async def get_thread_state(thread_id: str) -> dict[str, Any]:
    if _compiled_graph is None:
        raise RuntimeError("Agent graph is not initialized.")
    config = {"configurable": {"thread_id": thread_id}}
    snapshot = await _compiled_graph.aget_state(config)
    if not snapshot.values:
        return {"thread_id": thread_id, "status": "not_found", "messages": [], "pending_actions": []}

    result = _build_response_from_snapshot(thread_id, snapshot)
    serialized_messages = []
    for msg in snapshot.values.get("messages", []):
        role = msg.__class__.__name__.replace("Message", "").lower()
        serialized_messages.append(
            {
                "role": role,
                "content": _extract_text(msg.content),
                "tool_calls": getattr(msg, "tool_calls", None) or [],
            }
        )
    result["messages"] = serialized_messages
    return result


async def upsert_chat_session(thread_id: str, vendor_id: int, message_text: str) -> None:
    """Create or touch a vendor's chat session row in PostgreSQL."""
    if _db_pool is None:
        return
    clean = " ".join(message_text.strip().split())
    title = (clean[:48] + "…") if len(clean) > 48 else (clean or "New Conversation")
    async with _db_pool.connection() as conn:
        await conn.execute(
            """
            INSERT INTO chat_sessions (thread_id, vendor_id, title, created_at, updated_at)
            VALUES (%s, %s, %s, NOW(), NOW())
            ON CONFLICT (thread_id) DO UPDATE
            SET updated_at = NOW(),
                title = CASE
                    WHEN chat_sessions.title = 'New Conversation' THEN EXCLUDED.title
                    ELSE chat_sessions.title
                END;
            """,
            (thread_id, vendor_id, title),
        )


async def list_chat_sessions(vendor_id: int) -> list[dict[str, Any]]:
    """Return all persisted chat sessions for a vendor, auto-discovering legacy checkpoint threads."""
    if _db_pool is None:
        return []

    prefix = f"seller_{vendor_id}_%"
    async with _db_pool.connection() as conn:
        # Auto-discover any older seller_{vendor_id}_* checkpoints not yet registered in chat_sessions
        cur = await conn.execute(
            """
            SELECT DISTINCT c.thread_id
            FROM checkpoints c
            LEFT JOIN chat_sessions s ON s.thread_id = c.thread_id
            WHERE c.thread_id LIKE %s AND s.thread_id IS NULL
            LIMIT 40;
            """,
            (prefix,),
        )
        orphan_threads = [row[0] for row in await cur.fetchall()]

    for tid in orphan_threads:
        try:
            state = await get_thread_state(tid)
            first_human = next(
                (m["content"] for m in state.get("messages", []) if m.get("role") == "human" and m.get("content")),
                "Previous Conversation",
            )
            await upsert_chat_session(tid, vendor_id, first_human)
        except Exception:
            continue

    async with _db_pool.connection() as conn:
        cur = await conn.execute(
            """
            SELECT thread_id, vendor_id, title, updated_at
            FROM chat_sessions
            WHERE vendor_id = %s
            ORDER BY updated_at DESC
            LIMIT 50;
            """,
            (vendor_id,),
        )
        rows = await cur.fetchall()

    return [
        {
            "thread_id": r[0],
            "vendor_id": r[1],
            "title": r[2],
            "updated_at": r[3].isoformat() if r[3] else "",
        }
        for r in rows
    ]


async def delete_chat_session(thread_id: str, vendor_id: int) -> dict[str, Any]:
    """Delete a vendor's chat session and its persisted LangGraph checkpoints from PostgreSQL."""
    if _db_pool is None:
        return {"deleted": False}
    async with _db_pool.connection() as conn:
        await conn.execute(
            "DELETE FROM chat_sessions WHERE thread_id = %s AND vendor_id = %s;",
            (thread_id, vendor_id),
        )
        for tbl in ("checkpoint_writes", "checkpoint_blobs", "checkpoints"):
            try:
                await conn.execute(f"DELETE FROM {tbl} WHERE thread_id = %s;", (thread_id,))
            except Exception:
                pass
    return {"deleted": True, "thread_id": thread_id}
