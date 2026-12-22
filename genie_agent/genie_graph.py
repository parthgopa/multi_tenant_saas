"""LangGraph State Machine for Twiggy Genie with Exclusive `/mcp` Tool Execution."""

from __future__ import annotations

import inspect
import os
import re
import time
import uuid
from dataclasses import dataclass, field
from typing import Annotated, Any, Awaitable, Callable, Literal, Optional, TypedDict

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import StructuredTool
from langchain_google_genai import ChatGoogleGenerativeAI
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from pydantic import BaseModel, ConfigDict, Field

if __package__:
    from .auth import AuthUser
    from .guardrails import (
        HIGH_VALUE_THRESHOLD_INR,
        ConfirmationGateState,
        build_genie_system_prompt,
        evaluate_place_order_gate,
        is_explicit_confirmation,
        wrap_untrusted_tool_data,
    )
    from .mcp_client import GenieMcpClient
    from .memory import build_history_cards, fetch_live_meal_context, fetch_user_profile_and_memory
    from .observability import get_langfuse_callbacks, trace_context
else:
    from auth import AuthUser
    from guardrails import (
        HIGH_VALUE_THRESHOLD_INR,
        ConfirmationGateState,
        build_genie_system_prompt,
        evaluate_place_order_gate,
        is_explicit_confirmation,
        wrap_untrusted_tool_data,
    )
    from mcp_client import GenieMcpClient
    from memory import build_history_cards, fetch_live_meal_context, fetch_user_profile_and_memory
    from observability import get_langfuse_callbacks, trace_context

MAX_TOOL_STEPS = 8
_MAX_HISTORY_MESSAGES = 24
_TOKEN_CHUNK_RE = re.compile(r"\S+\s*")

EventCallback = Callable[[str, dict[str, Any]], Awaitable[None]]


# ---------------------------------------------------------------------------
# Strict 1:1 Pydantic Schemas for the 8 Mandatory Customer MCP Tools
# ---------------------------------------------------------------------------


class SearchRestaurantsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    city: Optional[str] = Field(default=None, description="City name (e.g., Bengaluru, Mumbai, Delhi).")
    cuisine: Optional[str] = Field(default=None, description="Cuisine filter (e.g., South Indian, Biryani, North Indian).")
    query: Optional[str] = Field(default=None, description="Keyword or semantic food/dish query.")
    diet: Optional[str] = Field(default=None, description="Dietary filter (veg, vegan, jain, egg, nonveg).")
    max_price: Optional[int] = Field(default=None, description="Maximum raw dish price in INR.")
    max_total: Optional[int] = Field(
        default=None,
        description="Maximum all-in order total (dish + delivery fee + 5% tax) in INR. Use this for user budgets like 'under 300'.",
    )
    min_rating: Optional[float] = Field(default=None, description="Minimum restaurant rating (e.g., 4.2).")
    max_eta_minutes: Optional[int] = Field(default=None, description="Maximum delivery ETA in minutes.")
    spice_level: Optional[int] = Field(default=None, description="Exact spice level (1-5).")
    min_spice: Optional[int] = Field(default=None, description="Minimum spice level (1-5).")
    max_spice: Optional[int] = Field(default=None, description="Maximum spice level (1-5).")
    open_only: bool = Field(default=True, description="Only return currently open restaurants.")
    sort_by: Literal["rating", "eta", "price", "relevance"] = Field(
        default="rating",
        description="Sort order for results.",
    )
    limit: int = Field(default=10, description="Max restaurants to return (1-120).")


class GetMenuInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    restaurant_id: str = Field(description="Restaurant ID (e.g., 'R001').")
    veg_type: Optional[Literal["veg", "egg", "nonveg"]] = Field(
        default=None,
        description="Filter dishes by veg_type.",
    )
    jain_only: bool = Field(default=False, description="Only return Jain-friendly dishes.")
    max_price: Optional[int] = Field(default=None, description="Maximum dish price in INR.")
    spice_level: Optional[int] = Field(default=None, description="Exact spice level (1-5).")
    min_spice: Optional[int] = Field(default=None, description="Minimum spice level (1-5).")
    max_spice: Optional[int] = Field(default=None, description="Maximum spice level (1-5).")
    query: Optional[str] = Field(default=None, description="Dish keyword search within this menu.")
    safe_only: bool = Field(default=False, description="Only return dishes safe for user's diet/allergens.")


class AddToCartInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dish_id: str = Field(description="Dish ID (e.g., 'D0001').")
    quantity: int = Field(default=1, description="Dish quantity (1-50; 0 with mode='set' removes item).")
    replace_cart: bool = Field(
        default=False,
        description="Set true to replace an existing cart from a different restaurant.",
    )
    mode: Literal["add", "set", "remove"] = Field(
        default="add",
        description="'add' increments quantity, 'set' sets exact quantity, 'remove' deletes the dish.",
    )


class EmptyToolInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PlaceOrderInput(BaseModel):
    """Strictly omits delivery_address — address is locked to authenticated user profile."""

    model_config = ConfigDict(extra="forbid")

    confirmation_id: str = Field(description="Single-use confirmation_id returned by preview_order.")
    high_value_confirmed: bool = Field(
        default=False,
        description="Set true only after user explicitly confirms a SECOND time for totals > ₹2,000.",
    )


class OrderIdInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    order_id: str = Field(description="Order ID (e.g., 'ORD-...').")


def _schema_placeholder(**kwargs: Any) -> str:
    """Tool execution is routed exclusively through GenieMcpClient over `/mcp`."""
    raise RuntimeError("Direct tool invocation is disabled; tools execute via GenieMcpClient `/mcp`.")


GENIE_TOOLS: list[StructuredTool] = [
    StructuredTool.from_function(
        func=_schema_placeholder,
        name="search_restaurants",
        description=(
            "Search Twiggy restaurants by city, cuisine, keyword/semantic query, diet, price, "
            "rating, ETA, and spice level."
        ),
        args_schema=SearchRestaurantsInput,
    ),
    StructuredTool.from_function(
        func=_schema_placeholder,
        name="get_menu",
        description=(
            "Fetch a restaurant's menu with dietary/allergen safety annotations, spice, price, "
            "and keyword filters."
        ),
        args_schema=GetMenuInput,
    ),
    StructuredTool.from_function(
        func=_schema_placeholder,
        name="add_to_cart",
        description=(
            "Add, update exact quantity (mode='set'), or remove (mode='remove') a dish in the "
            "authenticated user's cart with diet/allergen guardrails."
        ),
        args_schema=AddToCartInput,
    ),
    StructuredTool.from_function(
        func=_schema_placeholder,
        name="view_cart",
        description="Return the authenticated user's current server-side cart, itemized totals, ETA, and warnings.",
        args_schema=EmptyToolInput,
    ),
    StructuredTool.from_function(
        func=_schema_placeholder,
        name="preview_order",
        description=(
            "Generate a single-use, cart-hash-bound confirmation_id with itemized totals, ETA, "
            "and locked delivery address. Always call before asking user to confirm."
        ),
        args_schema=EmptyToolInput,
    ),
    StructuredTool.from_function(
        func=_schema_placeholder,
        name="place_order",
        description=(
            "Atomically place the previewed order using its confirmation_id after explicit user "
            "confirmation (delivery address is locked to user profile)."
        ),
        args_schema=PlaceOrderInput,
    ),
    StructuredTool.from_function(
        func=_schema_placeholder,
        name="track_order",
        description="Track live order status, timeline timestamps, remaining ETA, and cancellation eligibility.",
        args_schema=OrderIdInput,
    ),
    StructuredTool.from_function(
        func=_schema_placeholder,
        name="cancel_order",
        description="Cancel an order if its status is PLACED, ACCEPTED, or PREPARING.",
        args_schema=OrderIdInput,
    ),
]

ALLOWED_TOOL_NAMES: frozenset[str] = frozenset(tool.name for tool in GENIE_TOOLS)


# ---------------------------------------------------------------------------
# Turn Result & LangGraph State
# ---------------------------------------------------------------------------


@dataclass
class GenieTurnResult:
    reply: str
    tool_calls: list[dict[str, Any]]
    cart: Optional[dict[str, Any]] = None
    preview: Optional[dict[str, Any]] = None
    order: Optional[dict[str, Any]] = None
    history_cards: list[dict[str, Any]] = field(default_factory=list)
    pending_confirmation_id: Optional[str] = None
    pending_total_amount: Optional[int] = None
    pending_high_value: bool = False
    high_value_prompted: bool = False
    token_usage: dict[str, int] = field(default_factory=dict)
    latency_ms: float = 0.0


class _GenieGraphState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]
    tool_steps: int


def _extract_text_content(content: Any) -> str:
    """Normalize string or multimodal-block AIMessage content into plain text."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        chunks: list[str] = []
        for item in content:
            if isinstance(item, str):
                chunks.append(item)
            elif isinstance(item, dict):
                text = item.get("text")
                if isinstance(text, str):
                    chunks.append(text)
        return "".join(chunks).strip()
    return str(content).strip()


def _extract_usage_tokens(response: Any) -> tuple[int, int]:
    """Read `(input_tokens, output_tokens)` from LangChain AIMessage usage metadata."""
    usage = getattr(response, "usage_metadata", None)
    if isinstance(usage, dict):
        inp = int(usage.get("input_tokens") or 0)
        out = int(usage.get("output_tokens") or 0)
        if inp or out:
            return inp, out

    resp_meta = getattr(response, "response_metadata", None)
    if isinstance(resp_meta, dict):
        token_usage = resp_meta.get("token_usage") or resp_meta.get("usage_metadata")
        if isinstance(token_usage, dict):
            inp = int(
                token_usage.get("input_tokens")
                or token_usage.get("prompt_tokens")
                or token_usage.get("prompt_token_count")
                or 0
            )
            out = int(
                token_usage.get("output_tokens")
                or token_usage.get("completion_tokens")
                or token_usage.get("candidates_token_count")
                or 0
            )
            return inp, out
    return 0, 0


def _build_initial_messages(
    *,
    system_prompt: str,
    history: list[dict[str, str]],
    message: str,
) -> list[BaseMessage]:
    messages: list[BaseMessage] = [SystemMessage(content=system_prompt)]
    for entry in (history or [])[-_MAX_HISTORY_MESSAGES:]:
        if not isinstance(entry, dict):
            continue
        role = str(entry.get("role") or "").strip().lower()
        content = str(entry.get("content") or "").strip()
        if not content:
            continue
        if role == "user":
            messages.append(HumanMessage(content=content))
        elif role == "assistant":
            messages.append(AIMessage(content=content))
        elif role == "order_event":
            messages.append(HumanMessage(content=f"[Live Order Update] {content}"))
    messages.append(HumanMessage(content=message))
    return messages


def _accepts_config_kwarg(fn: Any) -> bool:
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return True
    for param in sig.parameters.values():
        if param.kind == inspect.Parameter.VAR_KEYWORD or param.name == "config":
            return True
    return False


def _build_llm(llm_override: Optional[Any]) -> Any:
    if llm_override is not None:
        if hasattr(llm_override, "bind_tools") and callable(llm_override.bind_tools):
            return llm_override.bind_tools(GENIE_TOOLS)
        return llm_override

    model_name = os.getenv("GENIE_MODEL", "gemini-2.5-flash")
    base_llm = ChatGoogleGenerativeAI(
        model=model_name,
        temperature=0.1,
    )
    return base_llm.bind_tools(GENIE_TOOLS)


async def _emit_reply_deltas(reply: str, emit: EventCallback) -> None:
    """Emit smooth text deltas as `token` events for SSE consumers."""
    if not reply:
        return
    words = _TOKEN_CHUNK_RE.findall(reply)
    if not words:
        await emit("token", {"delta": reply})
        return
    batch_size = 3
    for idx in range(0, len(words), batch_size):
        chunk = "".join(words[idx : idx + batch_size])
        if chunk:
            await emit("token", {"delta": chunk})


async def run_genie_turn(
    *,
    user: AuthUser,
    session_id: str,
    message: str,
    history: list[dict[str, str]],
    pending_confirmation_id: Optional[str] = None,
    pending_total_amount: Optional[int] = None,
    pending_high_value: bool = False,
    high_value_prompted: bool = False,
    on_event: Optional[EventCallback] = None,
    llm_override: Optional[Any] = None,
) -> GenieTurnResult:
    """Execute one complete LangGraph Genie turn with exclusive `/mcp` tool calls."""
    started = time.perf_counter()

    async def emit(event_type: str, payload: dict[str, Any]) -> None:
        if on_event is not None:
            await on_event(event_type, payload)

    user_profile, preference_memory, orders_data, group_orders_data = await fetch_user_profile_and_memory(user)
    history_cards = build_history_cards(message, orders_data, group_orders_data)
    meal_context = await fetch_live_meal_context(user)
    system_prompt = build_genie_system_prompt(
        user_profile=user_profile,
        preference_memory=preference_memory,
        pending_confirmation_id=pending_confirmation_id,
        pending_total_amount=pending_total_amount,
        pending_high_value=pending_high_value,
        high_value_prompted=high_value_prompted,
        meal_context=meal_context,
    )
    initial_messages = _build_initial_messages(
        system_prompt=system_prompt,
        history=history,
        message=message,
    )

    had_prior_preview = bool(pending_confirmation_id)
    cart_mutated_this_turn = False
    gate_state = ConfirmationGateState(
        pending_confirmation_id=pending_confirmation_id,
        pending_total_amount=pending_total_amount,
        pending_high_value=pending_high_value,
        high_value_prompted=high_value_prompted,
        preview_created_this_turn=False,
    )
    high_value_prompted_this_turn = False

    tool_calls_log: list[dict[str, Any]] = []
    captured_cart: Optional[dict[str, Any]] = None
    captured_preview: Optional[dict[str, Any]] = None
    captured_order: Optional[dict[str, Any]] = None
    total_input_tokens = 0
    total_output_tokens = 0

    llm_with_tools = _build_llm(llm_override)
    pass_config = _accepts_config_kwarg(llm_with_tools.ainvoke)
    callbacks = get_langfuse_callbacks()

    # Lazy single-session MCP client reused across all tool calls in this turn.
    mcp_client: Optional[GenieMcpClient] = None

    async def get_mcp() -> GenieMcpClient:
        nonlocal mcp_client
        if mcp_client is None:
            client = GenieMcpClient(user.token)
            await client.__aenter__()
            mcp_client = client
        return mcp_client

    async def agent_node(state: _GenieGraphState) -> dict[str, Any]:
        nonlocal total_input_tokens, total_output_tokens
        if pass_config:
            response = await llm_with_tools.ainvoke(
                state["messages"],
                config={"callbacks": callbacks},
            )
        else:
            response = await llm_with_tools.ainvoke(state["messages"])

        inp_tokens, out_tokens = _extract_usage_tokens(response)
        total_input_tokens += inp_tokens
        total_output_tokens += out_tokens
        return {"messages": [response]}

    async def tools_node(state: _GenieGraphState) -> dict[str, Any]:
        nonlocal captured_cart, captured_preview, captured_order, high_value_prompted_this_turn, cart_mutated_this_turn

        last_message = state["messages"][-1]
        requested_calls = getattr(last_message, "tool_calls", None) or []
        tool_messages: list[ToolMessage] = []

        for tc in requested_calls:
            tool_name = str(tc.get("name") or "").strip()
            raw_args = tc.get("args")
            tool_args: dict[str, Any] = dict(raw_args) if isinstance(raw_args, dict) else {}
            tool_call_id = str(tc.get("id") or f"call_{uuid.uuid4().hex[:10]}")

            await emit(
                "tool_start",
                {
                    "tool": tool_name,
                    "args": tool_args,
                    "call_id": tool_call_id,
                },
            )

            blocked_by_gate = False
            latency_ms = 0.0

            if tool_name not in ALLOWED_TOOL_NAMES:
                result: dict[str, Any] = {
                    "ok": False,
                    "error_code": "UNKNOWN_TOOL",
                    "message": f"Tool '{tool_name}' is not supported.",
                }
                blocked_by_gate = True
            elif tool_name == "place_order":
                requested_conf_id = str(tool_args.get("confirmation_id") or "").strip()
                requested_hv_confirmed = bool(tool_args.get("high_value_confirmed", False))

                if high_value_prompted_this_turn:
                    blocked_by_gate = True
                    total_display = (
                        gate_state.pending_total_amount
                        if gate_state.pending_total_amount is not None
                        else f">{HIGH_VALUE_THRESHOLD_INR}"
                    )
                    result = {
                        "ok": False,
                        "error_code": "HIGH_VALUE_SECOND_CONFIRM_REQUIRED",
                        "message": (
                            f"This order totals ₹{total_display} (above ₹2,000). Wait for the "
                            "user to explicitly confirm ONE MORE TIME in the next turn before "
                            "calling place_order."
                        ),
                        "details": {
                            "confirmation_id": gate_state.pending_confirmation_id,
                            "total_amount": gate_state.pending_total_amount,
                        },
                    }
                else:
                    was_hv_prompted = gate_state.high_value_prompted
                    allowed, blocked_payload, effective_hv_confirmed = evaluate_place_order_gate(
                        user_message=message,
                        state=gate_state,
                        requested_confirmation_id=requested_conf_id,
                        requested_high_value_confirmed=requested_hv_confirmed,
                    )
                    if not was_hv_prompted and gate_state.high_value_prompted:
                        high_value_prompted_this_turn = True

                    if not allowed:
                        blocked_by_gate = True
                        result = blocked_payload or {
                            "ok": False,
                            "error_code": "CONFIRMATION_REQUIRED",
                            "message": "Explicit user confirmation is required before placing order.",
                        }
                    else:
                        mcp = await get_mcp()
                        effective_conf_id = requested_conf_id or (
                            gate_state.pending_confirmation_id or ""
                        )
                        # Strictly forward ONLY confirmation_id & high_value_confirmed (never delivery_address).
                        result, latency_ms = await mcp.call_tool(
                            "place_order",
                            {
                                "confirmation_id": effective_conf_id,
                                "high_value_confirmed": effective_hv_confirmed,
                            },
                        )
            else:
                mcp = await get_mcp()
                result, latency_ms = await mcp.call_tool(tool_name, tool_args)

            is_ok = bool(result.get("ok", False))
            if is_ok:
                if tool_name == "add_to_cart":
                    cart_mutated_this_turn = True
                    gate_state.pending_confirmation_id = None
                    gate_state.pending_total_amount = None
                    gate_state.pending_high_value = False
                    gate_state.high_value_prompted = False
                    gate_state.preview_created_this_turn = False
                    high_value_prompted_this_turn = False
                    cart_payload = result.get("cart")
                    if isinstance(cart_payload, dict):
                        captured_cart = cart_payload
                        await emit("cart_updated", {"cart": captured_cart})
                elif tool_name == "view_cart":
                    cart_payload = result.get("cart")
                    if isinstance(cart_payload, dict):
                        captured_cart = cart_payload
                elif tool_name == "preview_order":
                    conf_id = result.get("confirmation_id")
                    total_amt = result.get("total_amount")
                    parsed_total = int(total_amt) if isinstance(total_amt, (int, float)) else None
                    requires_hv = bool(result.get("requires_high_value_confirm", False)) or (
                        parsed_total is not None and parsed_total > HIGH_VALUE_THRESHOLD_INR
                    )
                    is_harmless_refresh = (
                        had_prior_preview
                        and not cart_mutated_this_turn
                        and is_explicit_confirmation(message)
                    )
                    gate_state.pending_confirmation_id = str(conf_id) if conf_id else None
                    gate_state.pending_total_amount = parsed_total
                    gate_state.pending_high_value = requires_hv
                    if not is_harmless_refresh:
                        gate_state.high_value_prompted = False
                        gate_state.preview_created_this_turn = True
                        high_value_prompted_this_turn = False
                    captured_preview = {k: v for k, v in result.items() if k != "ok"}
                    await emit("order_preview", {"preview": captured_preview})
                elif tool_name == "place_order":
                    gate_state.pending_confirmation_id = None
                    gate_state.pending_total_amount = None
                    gate_state.pending_high_value = False
                    gate_state.high_value_prompted = False
                    gate_state.preview_created_this_turn = False
                    high_value_prompted_this_turn = False
                    captured_order = {k: v for k, v in result.items() if k != "ok"}
                    await emit("order_placed", {"order": captured_order})

            tool_calls_log.append(
                {
                    "tool": tool_name,
                    "args": tool_args,
                    "ok": is_ok,
                    "error_code": result.get("error_code"),
                    "latency_ms": round(latency_ms, 2),
                    "blocked_by_gate": blocked_by_gate,
                }
            )

            await emit(
                "tool_end",
                {
                    "tool": tool_name,
                    "call_id": tool_call_id,
                    "ok": is_ok,
                    "error_code": result.get("error_code"),
                    "latency_ms": round(latency_ms, 2),
                },
            )

            wrapped_payload = wrap_untrusted_tool_data(tool_name, result)
            tool_messages.append(
                ToolMessage(
                    content=wrapped_payload,
                    tool_call_id=tool_call_id,
                    name=tool_name,
                )
            )

        return {
            "messages": tool_messages,
            "tool_steps": state["tool_steps"] + 1,
        }

    def should_continue(state: _GenieGraphState) -> str:
        last_message = state["messages"][-1]
        if isinstance(last_message, AIMessage) and bool(getattr(last_message, "tool_calls", None)):
            if state["tool_steps"] < MAX_TOOL_STEPS:
                return "tools"
            return "finalize"
        return END

    async def finalize_node(state: _GenieGraphState) -> dict[str, Any]:
        """Tool-less finalization when MAX_TOOL_STEPS is reached so Genie always summarizes findings honestly."""
        nonlocal total_input_tokens, total_output_tokens
        base_llm = (
            llm_override
            if llm_override is not None
            else ChatGoogleGenerativeAI(
                model=os.getenv("GENIE_MODEL", "gemini-2.5-flash"),
                temperature=0.1,
            )
        )
        nudge = HumanMessage(
            content=(
                "Stop calling tools now. Based ONLY on the tool results already observed above, "
                "give a concise, honest answer to the user. If no matching dish/cuisine is available "
                "in their city or budget, clearly state it is unavailable and list the available cuisines "
                "or closest safe alternatives."
            )
        )
        # Drop any trailing unfinished AIMessage containing unanswered tool_calls before invoking base LLM
        clean_msgs = list(state["messages"])
        if clean_msgs and isinstance(clean_msgs[-1], AIMessage) and getattr(clean_msgs[-1], "tool_calls", None):
            clean_msgs = clean_msgs[:-1]
        clean_msgs.append(nudge)
        if _accepts_config_kwarg(base_llm.ainvoke):
            resp = await base_llm.ainvoke(clean_msgs, config={"callbacks": callbacks})
        else:
            resp = await base_llm.ainvoke(clean_msgs)
        inp_t, out_t = _extract_usage_tokens(resp)
        total_input_tokens += inp_t
        total_output_tokens += out_t
        return {"messages": [resp]}

    graph_builder = StateGraph(_GenieGraphState)
    graph_builder.add_node("agent", agent_node)
    graph_builder.add_node("tools", tools_node)
    graph_builder.add_node("finalize", finalize_node)
    graph_builder.add_edge(START, "agent")
    graph_builder.add_conditional_edges(
        "agent",
        should_continue,
        {"tools": "tools", "finalize": "finalize", END: END},
    )
    graph_builder.add_edge("tools", "agent")
    graph_builder.add_edge("finalize", END)
    compiled_graph = graph_builder.compile()

    final_state: Optional[_GenieGraphState] = None
    try:
        with trace_context(
            user_id=user.user_id,
            session_id=session_id,
            tags=["twiggy-genie", "langgraph"],
            metadata={
                "city": user.city,
                "diet": user.diet,
                "model": os.getenv("GENIE_MODEL", "gemini-2.5-flash"),
            },
        ):
            final_state = await compiled_graph.ainvoke(
                {
                    "messages": initial_messages,
                    "tool_steps": 0,
                }
            )
    finally:
        if mcp_client is not None:
            await mcp_client.__aexit__(None, None, None)

    reply = ""
    if final_state and final_state.get("messages"):
        for msg in reversed(final_state["messages"]):
            if isinstance(msg, AIMessage):
                extracted = _extract_text_content(msg.content)
                if extracted:
                    reply = extracted
                    break

    if not reply:
        reply = (
            "I processed your request steps, but need one more detail to finish. "
            "Could you let me know how you'd like to proceed?"
        )

    await _emit_reply_deltas(reply, emit)

    total_latency_ms = round((time.perf_counter() - started) * 1000.0, 2)
    return GenieTurnResult(
        reply=reply,
        tool_calls=tool_calls_log,
        cart=captured_cart,
        preview=captured_preview,
        order=captured_order,
        history_cards=history_cards,
        pending_confirmation_id=gate_state.pending_confirmation_id,
        pending_total_amount=gate_state.pending_total_amount,
        pending_high_value=gate_state.pending_high_value,
        high_value_prompted=gate_state.high_value_prompted,
        token_usage={
            "input_tokens": total_input_tokens,
            "output_tokens": total_output_tokens,
            "total_tokens": total_input_tokens + total_output_tokens,
        },
        latency_ms=total_latency_ms,
    )
