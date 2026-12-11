import json
import os
from pathlib import Path
from typing import Any

import httpx
from dotenv import load_dotenv
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

MCP_GATEWAY_URL = os.getenv("MCP_GATEWAY_URL", "http://localhost:8011/mcp")
MCP_GATEWAY_ADMIN_BASE = MCP_GATEWAY_URL.rsplit("/mcp", 1)[0]

# Fallback vendor_id -> known MCP API key mapping; dynamically resolves any other vendor via /admin/keys/ensure
DEFAULT_VENDOR_MCP_KEYS = {
    1: "mcp_live_apex_001",
    4: "mcp_live_v4_7c7d804e7fe5d748",
}


def resolve_mcp_api_key(vendor_id: int, explicit_key: str | None = None) -> str:
    if explicit_key:
        return explicit_key
    key = DEFAULT_VENDOR_MCP_KEYS.get(vendor_id)
    if key:
        return key
    try:
        resp = httpx.post(
            f"{MCP_GATEWAY_ADMIN_BASE}/admin/keys/ensure",
            json={"vendor_id": vendor_id, "vendor_name": f"Vendor {vendor_id}"},
            timeout=5.0,
        )
        if resp.status_code == 200:
            resolved = resp.json()["api_key"]
            DEFAULT_VENDOR_MCP_KEYS[vendor_id] = resolved
            return resolved
    except Exception:
        pass
    raise ValueError(
        f"No MCP API key found for vendor_id={vendor_id}. Provide mcp_api_key explicitly."
    )


def _sanitize_json_schema(schema: dict[str, Any]) -> dict[str, Any]:
    """Ensure MCP inputSchema is clean for Gemini function-calling."""
    cleaned = {
        "type": schema.get("type", "object"),
        "properties": {},
    }
    props = schema.get("properties", {}) or {}
    for prop_name, prop_def in props.items():
        if not isinstance(prop_def, dict):
            continue
        p_copy: dict[str, Any] = {}
        # Flatten anyOf nullable unions (e.g. {"anyOf": [{"type": "string"}, {"type": "null"}]})
        if "anyOf" in prop_def:
            non_null = [b for b in prop_def["anyOf"] if b.get("type") != "null"]
            if non_null:
                p_copy["type"] = non_null[0].get("type", "string")
            else:
                p_copy["type"] = "string"
        else:
            p_copy["type"] = prop_def.get("type", "string")

        if "description" in prop_def:
            p_copy["description"] = prop_def["description"]
        cleaned["properties"][prop_name] = p_copy

    required = schema.get("required")
    if required:
        cleaned["required"] = list(required)
    return cleaned


async def fetch_mcp_tools(mcp_api_key: str) -> tuple[list[dict[str, Any]], set[str]]:
    """Connect to /mcp_gateway over Streamable HTTP, discover all MCP tools,
    and return (llm_tool_definitions, write_tool_names).
    """
    transport = StreamableHttpTransport(
        url=MCP_GATEWAY_URL,
        headers={"Authorization": f"Bearer {mcp_api_key}"},
    )
    async with Client(transport) as client:
        mcp_tools = await client.list_tools()

    tool_defs: list[dict[str, Any]] = []
    write_tools: set[str] = set()

    for t in mcp_tools:
        meta = getattr(t, "meta", None) or {}
        access_level = meta.get("access_level")
        desc = t.description or ""
        if access_level == "write" or desc.startswith("[WRITE]"):
            write_tools.add(t.name)

        input_schema = (
            getattr(t, "input_schema", None)
            or getattr(t, "inputSchema", None)
            or {"type": "object", "properties": {}}
        )
        tool_defs.append(
            {
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": desc,
                    "parameters": _sanitize_json_schema(input_schema),
                },
            }
        )

    return tool_defs, write_tools


async def call_mcp_tool(mcp_api_key: str, tool_name: str, arguments: dict[str, Any]) -> str:
    """Invoke a single MCP tool on /mcp_gateway over Streamable HTTP and return raw JSON text."""
    transport = StreamableHttpTransport(
        url=MCP_GATEWAY_URL,
        headers={"Authorization": f"Bearer {mcp_api_key}"},
    )
    try:
        async with Client(transport) as client:
            result = await client.call_tool(tool_name, arguments or {})
            if hasattr(result, "structured_content") and result.structured_content is not None:
                return json.dumps(result.structured_content, default=str)
            if result.content:
                return "\n".join(getattr(c, "text", str(c)) for c in result.content)
            return json.dumps({"status": "ok"})
    except Exception as exc:
        return json.dumps({"error": str(exc)})
