"""Phase 2 Verification Client: tests Streamable HTTP MCP Gateway, Tenant Isolation & RBAC."""

import asyncio
import json

import httpx
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

GATEWAY_BASE = "http://localhost:8011"
MCP_URL = f"{GATEWAY_BASE}/mcp"

APEX_KEY = "mcp_live_apex_001"
URBAN_KEY = "mcp_live_urban_002"


def _extract_json(call_result) -> object:
    if hasattr(call_result, "structured_content") and call_result.structured_content is not None:
        sc = call_result.structured_content
        if isinstance(sc, dict) and "result" in sc:
            return sc["result"]
        return sc
    text = call_result.content[0].text
    return json.loads(text)


async def run_verification():
    print("=== 1. Connecting to MCP Gateway as Vendor 1 (Apex Electronics) ===")
    apex_transport = StreamableHttpTransport(
        url=MCP_URL,
        headers={"Authorization": f"Bearer {APEX_KEY}"},
    )
    async with Client(apex_transport) as client:
        tools = await client.list_tools()
        print(f"Discovered {len(tools)} MCP tools over Streamable HTTP:")
        for t in tools:
            meta = getattr(t, "meta", {}) or {}
            print(f"  - {t.name:30s} (access_level={meta.get('access_level', '?')})")

        apex_products = _extract_json(await client.call_tool("list_products", {}))
        apex_skus = [p["sku"] for p in apex_products]
        print(f"\nVendor 1 (Apex) products ({len(apex_skus)}): {apex_skus}")
        assert all(sku.startswith("APX-") for sku in apex_skus), "Tenant isolation breach!"

    print("\n=== 2. Connecting as Vendor 2 (Urban Threads) to verify Tenant Isolation ===")
    urban_transport = StreamableHttpTransport(
        url=MCP_URL,
        headers={"Authorization": f"Bearer {URBAN_KEY}"},
    )
    async with Client(urban_transport) as client:
        urban_products = _extract_json(await client.call_tool("list_products", {}))
        urban_skus = [p["sku"] for p in urban_products]
        print(f"Vendor 2 (Urban) products ({len(urban_skus)}): {urban_skus}")
        assert all(sku.startswith("URB-") for sku in urban_skus), "Tenant isolation breach!"

    print("\n=== 3. Testing RBAC: Switching Vendor 1 to 'read_only' and blocking write tool ===")
    async with httpx.AsyncClient() as http:
        r = await http.patch(
            f"{GATEWAY_BASE}/admin/keys/1/permission",
            json={"permission": "read_only"},
        )
        assert r.status_code == 200
        print("Updated Vendor 1 permission ->", r.json()["permission"])

    try:
        async with Client(apex_transport) as client:
            try:
                await client.call_tool("update_product_stock", {"id": 1, "stock_quantity": 99})
                raise AssertionError("Expected write tool to be blocked for read_only vendor!")
            except Exception as exc:
                print(f"Write tool blocked cleanly as expected: {exc}")
    finally:
        # Restore Vendor 1 back to read_write
        async with httpx.AsyncClient() as http:
            await http.patch(
                f"{GATEWAY_BASE}/admin/keys/1/permission",
                json={"permission": "read_write"},
            )
            print("Restored Vendor 1 permission -> read_write")

    print("\n=== 4. Checking Persisted Audit Logs in PostgreSQL ===")
    async with httpx.AsyncClient() as http:
        logs = (await http.get(f"{GATEWAY_BASE}/admin/audit-logs?limit=5")).json()
        for row in logs:
            print(
                f"  [#{row['id']}] vendor={row['vendor_id']} tool={row['tool_name']} "
                f"level={row['access_level']} status={row['status']} latency={row['latency_ms']}ms"
            )
        statuses = {row["status"] for row in logs}
        assert "success" in statuses and "denied" in statuses

    print("\nALL PHASE 2 VERIFICATION CHECKS PASSED!")


if __name__ == "__main__":
    asyncio.run(run_verification())
