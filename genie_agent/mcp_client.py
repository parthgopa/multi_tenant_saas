"""Exclusive Streamable HTTP `/mcp` client for Twiggy Genie Agent."""

from __future__ import annotations

import json
import time
from typing import Any, Optional

from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

if __package__:
    from .auth import get_twiggy_mcp_url
else:
    from auth import get_twiggy_mcp_url


def _parse_call_tool_result(result: Any) -> dict[str, Any]:
    """Extract a structured dict from a FastMCP 4.x CallToolResult."""
    is_error = bool(getattr(result, "is_error", False))

    structured = getattr(result, "structured_content", None)
    if isinstance(structured, dict):
        if (
            len(structured) == 1
            and "result" in structured
            and isinstance(structured["result"], dict)
        ):
            parsed: dict[str, Any] = dict(structured["result"])
        else:
            parsed = dict(structured)
        if is_error and parsed.get("ok") is not False:
            return {
                "ok": False,
                "error_code": str(parsed.get("error_code") or "MCP_TOOL_ERROR"),
                "message": str(parsed.get("message") or "MCP tool returned an error."),
                "details": parsed,
            }
        return parsed

    data = getattr(result, "data", None)
    if isinstance(data, dict):
        parsed = dict(data)
        if is_error and parsed.get("ok") is not False:
            return {
                "ok": False,
                "error_code": str(parsed.get("error_code") or "MCP_TOOL_ERROR"),
                "message": str(parsed.get("message") or "MCP tool returned an error."),
                "details": parsed,
            }
        return parsed
    if hasattr(data, "model_dump"):
        dumped = data.model_dump()
        if isinstance(dumped, dict):
            return dumped

    content = getattr(result, "content", None) or []
    text_parts: list[str] = []
    for block in content:
        text = getattr(block, "text", None)
        if isinstance(text, str) and text.strip():
            text_parts.append(text.strip())

    if text_parts:
        raw_text = text_parts[0]
        try:
            decoded = json.loads(raw_text)
            if isinstance(decoded, dict):
                if is_error and decoded.get("ok") is not False:
                    return {
                        "ok": False,
                        "error_code": str(decoded.get("error_code") or "MCP_TOOL_ERROR"),
                        "message": str(decoded.get("message") or raw_text),
                        "details": decoded,
                    }
                return decoded
        except ValueError:
            pass

        combined = "\n".join(text_parts)
        if is_error:
            return {
                "ok": False,
                "error_code": "MCP_TOOL_ERROR",
                "message": combined,
            }
        return {"ok": True, "text": combined}

    if is_error:
        return {
            "ok": False,
            "error_code": "MCP_TOOL_ERROR",
            "message": "MCP tool call returned an empty error result.",
        }
    return {"ok": True}


class GenieMcpClient:
    """Async Streamable HTTP client wrapping FastMCP `Client` for `/mcp` tool calls.

    Reuses a single `fastmcp.Client` session across multiple tool calls when used
    as an async context manager (`async with GenieMcpClient(token) as mcp:`).
    """

    def __init__(
        self,
        token: str,
        *,
        mcp_url: Optional[str] = None,
        timeout: float = 30.0,
    ) -> None:
        self._token = token
        self._mcp_url = (mcp_url or get_twiggy_mcp_url()).rstrip("/")
        self._timeout = timeout
        self._client: Optional[Client] = None
        self._entered = False

    def _create_client(self) -> Client:
        transport = StreamableHttpTransport(
            url=self._mcp_url,
            headers={"Authorization": f"Bearer {self._token}"},
        )
        return Client(transport=transport, timeout=self._timeout)

    async def __aenter__(self) -> GenieMcpClient:
        self._client = self._create_client()
        await self._client.__aenter__()
        self._entered = True
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        client = self._client
        self._client = None
        self._entered = False
        if client is not None:
            await client.__aexit__(exc_type, exc, tb)

    async def _list_tools_with_client(self, client: Client) -> list[dict[str, Any]]:
        tools = await client.list_tools()
        serialized: list[dict[str, Any]] = []
        for tool in tools:
            if hasattr(tool, "model_dump"):
                serialized.append(tool.model_dump(by_alias=True, exclude_none=True))
            else:
                serialized.append(
                    {
                        "name": getattr(tool, "name", ""),
                        "description": getattr(tool, "description", "") or "",
                        "inputSchema": getattr(tool, "inputSchema", {}) or {},
                    }
                )
        return serialized

    async def list_tools(self) -> list[dict[str, Any]]:
        """Discover available MCP tools from the authenticated `/mcp` server."""
        if self._entered and self._client is not None:
            return await self._list_tools_with_client(self._client)
        async with self._create_client() as client:
            return await self._list_tools_with_client(client)

    async def call_tool(
        self,
        tool_name: str,
        arguments: Optional[dict[str, Any]] = None,
    ) -> tuple[dict[str, Any], float]:
        """Execute a tool over Streamable HTTP `/mcp` and return `(payload, latency_ms)`."""
        started = time.perf_counter()
        cleaned_args = {
            key: value
            for key, value in (arguments or {}).items()
            if value is not None
        }
        try:
            if self._entered and self._client is not None:
                result = await self._client.call_tool(
                    tool_name,
                    cleaned_args,
                    timeout=self._timeout,
                    raise_on_error=False,
                )
            else:
                async with self._create_client() as client:
                    result = await client.call_tool(
                        tool_name,
                        cleaned_args,
                        timeout=self._timeout,
                        raise_on_error=False,
                    )
            parsed = _parse_call_tool_result(result)
            latency_ms = (time.perf_counter() - started) * 1000.0
            return parsed, latency_ms
        except Exception as exc:
            latency_ms = (time.perf_counter() - started) * 1000.0
            return (
                {
                    "ok": False,
                    "error_code": "MCP_CALL_ERROR",
                    "message": str(exc),
                },
                latency_ms,
            )
