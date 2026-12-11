import uuid
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field

from graph import (
    delete_chat_session,
    get_thread_state,
    list_chat_sessions,
    resume_agent_approval,
    run_agent_turn,
)
from mcp_client import resolve_mcp_api_key

router = APIRouter(prefix="/api/chat", tags=["AI Ops Co-Pilot"])


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, description="User message for the AI Ops Co-Pilot.")
    vendor_id: int = Field(default=1, description="Vendor tenant ID (1=Apex Electronics, 2=Urban Threads).")
    thread_id: Optional[str] = Field(
        default=None,
        description="Persistent conversation thread ID. Auto-generated if omitted.",
    )
    mcp_api_key: Optional[str] = Field(
        default=None,
        description="Optional explicit MCP API key (defaults to the seeded key for vendor_id).",
    )


class ApprovalRequest(BaseModel):
    approved: bool = Field(..., description="True to approve and execute the pending write tool; False to reject.")
    reason: Optional[str] = Field(default=None, description="Optional operator reason for approval or rejection.")


@router.post("", summary="Send a message to the stateful LangGraph AI Ops Co-Pilot")
async def chat_with_agent(payload: ChatRequest):
    thread_id = payload.thread_id or f"thread_{uuid.uuid4().hex[:10]}"
    try:
        mcp_api_key = resolve_mcp_api_key(payload.vendor_id, payload.mcp_api_key)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    return await run_agent_turn(
        thread_id=thread_id,
        vendor_id=payload.vendor_id,
        mcp_api_key=mcp_api_key,
        user_message=payload.message,
    )


@router.post(
    "/{thread_id}/approve",
    summary="Approve or reject a paused Human-in-the-Loop (HITL) write tool call",
)
async def approve_pending_action(thread_id: str, payload: ApprovalRequest):
    return await resume_agent_approval(
        thread_id=thread_id,
        approved=payload.approved,
        reason=payload.reason,
    )


@router.get("/sessions", summary="List all PostgreSQL-persisted chat sessions for a vendor")
async def get_vendor_chat_sessions(
    vendor_id: int = Query(..., ge=1, description="Vendor tenant ID."),
):
    return await list_chat_sessions(vendor_id)


@router.delete("/sessions/{thread_id}", summary="Delete a vendor chat session from PostgreSQL")
async def remove_vendor_chat_session(
    thread_id: str,
    vendor_id: int = Query(..., ge=1, description="Vendor tenant ID."),
):
    return await delete_chat_session(thread_id, vendor_id)


@router.get("/{thread_id}/state", summary="Inspect persisted conversation state & pending approvals")
async def inspect_thread_state(thread_id: str):
    return await get_thread_state(thread_id)
