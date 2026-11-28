from typing import Any, Optional

from fastmcp.server.dependencies import get_http_headers
from sqlalchemy import select

from database import AsyncSessionLocal, McpApiKey, McpAuditLog


class McpAuthError(Exception):
    """Raised when an MCP client fails authentication or RBAC permission checks."""

    def __init__(self, message: str, vendor_id: Optional[int] = None):
        super().__init__(message)
        self.vendor_id = vendor_id


def extract_api_key_from_headers() -> Optional[str]:
    """Read the vendor's MCP API key from Authorization Bearer or X-MCP-API-Key headers."""
    headers = get_http_headers(include_all=True) or {}
    lower_headers = {k.lower(): v for k, v in headers.items()}

    auth_header = lower_headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()

    api_key = lower_headers.get("x-mcp-api-key")
    if api_key:
        return api_key.strip()

    return None


async def authorize_tool_call(access_level: str) -> McpApiKey:
    """Validate the vendor's MCP API key and enforce read_only vs read_write RBAC."""
    api_key = extract_api_key_from_headers()
    if not api_key:
        raise McpAuthError(
            "Unauthorized: provide a valid MCP API key via 'Authorization: Bearer mcp_live_...' "
            "or 'X-MCP-API-Key' header."
        )

    async with AsyncSessionLocal() as db:
        result = await db.execute(
            select(McpApiKey).where(
                McpApiKey.api_key == api_key,
                McpApiKey.is_active.is_(True),
            )
        )
        key_record = result.scalar_one_or_none()

    if key_record is None:
        raise McpAuthError("Unauthorized: invalid or inactive MCP API key.")

    if access_level == "write" and key_record.permission == "read_only":
        raise McpAuthError(
            f"Permission denied: vendor '{key_record.vendor_name}' (ID={key_record.vendor_id}) "
            "is restricted to 'read_only' MCP access and cannot execute write tools.",
            vendor_id=key_record.vendor_id,
        )

    return key_record


async def log_audit_event(
    *,
    vendor_id: Optional[int],
    tool_name: str,
    access_level: str,
    arguments: dict[str, Any],
    status: str,
    latency_ms: int,
    error_message: Optional[str] = None,
) -> None:
    """Persist every MCP tool invocation to the mcp_audit_logs PostgreSQL table."""
    async with AsyncSessionLocal() as db:
        entry = McpAuditLog(
            vendor_id=vendor_id,
            tool_name=tool_name,
            access_level=access_level,
            arguments=arguments,
            status=status,
            latency_ms=latency_ms,
            error_message=error_message,
        )
        db.add(entry)
        await db.commit()
