"""Phase 3 Verification Client: tests Hybrid RAG (pgvector + tsvector) & Dynamic Tool Routing."""

import asyncio
import json

from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

MCP_URL = "http://localhost:8011/mcp"
APEX_KEY = "mcp_live_apex_001"
URBAN_KEY = "mcp_live_urban_002"


def _extract_json(call_result) -> dict:
    if hasattr(call_result, "structured_content") and call_result.structured_content is not None:
        sc = call_result.structured_content
        if isinstance(sc, dict) and "result" in sc:
            return sc["result"]
        return sc
    return json.loads(call_result.content[0].text)


async def run_phase3_verification():
    apex_transport = StreamableHttpTransport(
        url=MCP_URL, headers={"Authorization": f"Bearer {APEX_KEY}"}
    )
    urban_transport = StreamableHttpTransport(
        url=MCP_URL, headers={"Authorization": f"Bearer {URBAN_KEY}"}
    )

    print("=== 1. Vendor 1 (Apex) Semantic Policy Lookup ===")
    async with Client(apex_transport) as client:
        res = _extract_json(
            await client.call_tool(
                "search_vendor_knowledge",
                {"query": "What is the restocking fee if a customer opens an electronics item?", "top_k": 3},
            )
        )
        top = res["results"][0]
        print(f"  Top match: {top['title']}")
        print(f"  Scores: semantic={top['semantic_score']} keyword={top['keyword_score']} rrf={top['hybrid_rrf_score']}")
        assert "10% restocking fee" in top["content"], "Expected Apex 10% restocking fee rule!"
        assert all(r["source_key"].split(":")[1] == "1" for r in res["results"]), "Tenant leak detected!"

        print("\n=== 2. Vendor 1 (Apex) Exact SKU Hybrid Search ===")
        sku_res = _extract_json(
            await client.call_tool("search_vendor_knowledge", {"query": "APX-HUB-004", "top_k": 3})
        )
        top_sku = sku_res["results"][0]
        print(f"  Top match: {top_sku['title']}")
        print(f"  Scores: semantic={top_sku['semantic_score']} keyword={top_sku['keyword_score']} rrf={top_sku['hybrid_rrf_score']}")
        assert "APX-HUB-004" in top_sku["title"], "Expected exact SKU match APX-HUB-004!"

        print("\n=== 3. Dynamic Tool Router: discover_relevant_tools ===")
        tool_res = _extract_json(
            await client.call_tool(
                "discover_relevant_tools",
                {"intent": "Customer wants their money back for a paid order", "top_k": 3},
            )
        )
        for t in tool_res["recommended_tools"]:
            print(f"  - {t['tool_name']:28s} ({t['access_level']}) rrf={t['hybrid_rrf_score']}")
        top_tool_names = [t["tool_name"] for t in tool_res["recommended_tools"]]
        assert "refund_order" in top_tool_names[:2], f"Expected refund_order in top 2, got {top_tool_names}"

    print("\n=== 4. Vendor 2 (Urban Threads) Policy Isolation Check ===")
    async with Client(urban_transport) as client:
        urb_res = _extract_json(
            await client.call_tool(
                "search_vendor_knowledge",
                {"query": "How many days do I have to return clothing and is there a restocking fee?", "top_k": 3},
            )
        )
        top_urb = urb_res["results"][0]
        print(f"  Top match: {top_urb['title']}")
        print(f"  Snippet: {top_urb['content'][:120]}...")
        assert "45 days" in top_urb["content"] and "Zero restocking fees" in top_urb["content"]
        assert all(r["source_key"].split(":")[1] == "2" for r in urb_res["results"]), "Tenant leak detected!"

    print("\nALL PHASE 3 HYBRID RAG & TOOL ROUTER CHECKS PASSED!")


if __name__ == "__main__":
    asyncio.run(run_phase3_verification())
