from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from graph import close_agent_graph, init_agent_graph
from observability import flush_langfuse, init_langfuse
from routers import chat, customer_chat


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_langfuse()
    await init_agent_graph()
    yield
    flush_langfuse()
    await close_agent_graph()


app = FastAPI(
    title="LangGraph AI Ops Co-Pilot API",
    description=(
        "Stateful LangGraph agent powered by Gemini 2.5 Flash, connected as a Streamable HTTP "
        "MCP client to /mcp_gateway, with AsyncPostgresSaver memory, HITL interrupts on write tools, "
        "and prompt-injection guardrails."
    ),
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(chat.router)
app.include_router(customer_chat.router)


@app.get("/health", include_in_schema=False)
async def health_check():
    return {"status": "ok", "service": "agent_api"}


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8012, reload=True)
