"""Safe, self-hosted Langfuse observability integration for /agent_api.

Follows official Langfuse observability best practices (installed in .agents/skills/langfuse):
- Safe graceful degradation when LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY are absent
- Automatic masking of secrets & PII (mcp_api_key, mcp_live_*, Bearer tokens, card numbers)
- Specific observation types (`agent`, `retriever`, `tool`, `guardrail`, `generation`)
- Clean trace-level inputs/outputs + session_id / user_id / tags propagation
- Explicit shutdown flush() so zero spans are lost on restart
"""

import os
import re
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Generator, Optional

from dotenv import load_dotenv

# Always load .env BEFORE importing/initializing Langfuse
load_dotenv(Path(__file__).resolve().parent.parent / ".env")

DEFAULT_LANGFUSE_HOST = "https://langfuse.merishiksha.com"

_langfuse_enabled: bool = False

_SENSITIVE_KEYS = {"mcp_api_key", "api_key", "authorization", "password", "token", "secret"}
_MCP_KEY_RE = re.compile(r"mcp_live_[A-Za-z0-9_-]+")
_BEARER_RE = re.compile(r"Bearer\s+[A-Za-z0-9._-]+", re.IGNORECASE)
_CARD_RE = re.compile(r"\b(?:\d[ -]*?){13,19}\b")


class _NoOpSpan:
    """Fallback observation object used when Langfuse is disabled."""

    def update(self, **_kwargs: Any) -> None:
        pass


def mask_sensitive_data(data: Any) -> Any:
    """Recursively mask API keys, Bearer tokens, and card numbers before exporting spans."""
    if isinstance(data, str):
        masked = _MCP_KEY_RE.sub("[REDACTED_MCP_KEY]", data)
        masked = _BEARER_RE.sub("Bearer [REDACTED]", masked)
        masked = _CARD_RE.sub("[REDACTED_CARD]", masked)
        return masked
    if isinstance(data, dict):
        return {
            k: ("[REDACTED]" if str(k).lower() in _SENSITIVE_KEYS else mask_sensitive_data(v))
            for k, v in data.items()
        }
    if isinstance(data, list):
        return [mask_sensitive_data(item) for item in data]
    return data


def _resolve_langfuse_host() -> str:
    return (
        os.getenv("LANGFUSE_HOST")
        or os.getenv("LANGFUSE_BASE_URL")
        or DEFAULT_LANGFUSE_HOST
    ).strip()


def init_langfuse() -> bool:
    """Initialize the global Langfuse client if credentials are present."""
    global _langfuse_enabled

    public_key = (os.getenv("LANGFUSE_PUBLIC_KEY") or "").strip()
    secret_key = (os.getenv("LANGFUSE_SECRET_KEY") or "").strip()

    if not public_key or not secret_key:
        _langfuse_enabled = False
        print("[Observability] Langfuse disabled (LANGFUSE_PUBLIC_KEY/SECRET_KEY not set).")
        return False

    host = _resolve_langfuse_host()
    # Keep both env var names in sync for Langfuse v3+/v5 SDK compatibility
    os.environ["LANGFUSE_HOST"] = host
    os.environ["LANGFUSE_BASE_URL"] = host

    try:
        from langfuse import Langfuse

        Langfuse(
            public_key=public_key,
            secret_key=secret_key,
            host=host,
            mask=mask_sensitive_data,
        )
        _langfuse_enabled = True
        print(f"[Observability] Langfuse tracing enabled -> {host}")
    except Exception as exc:
        _langfuse_enabled = False
        print(f"[Observability] Langfuse initialization skipped due to error: {exc}")

    return _langfuse_enabled


def is_langfuse_enabled() -> bool:
    return _langfuse_enabled


def get_langfuse_client() -> Any:
    """Return the singleton Langfuse client if enabled, else None."""
    if not _langfuse_enabled:
        return None
    try:
        from langfuse import get_client

        return get_client()
    except Exception:
        return None


def get_langfuse_callback() -> Any:
    """Return a Langfuse LangChain/LangGraph CallbackHandler if enabled, else None."""
    if not _langfuse_enabled:
        return None
    try:
        from langfuse.langchain import CallbackHandler

        return CallbackHandler()
    except Exception:
        return None


def build_langfuse_config(
    *,
    session_id: str,
    user_id: str,
    role_tag: str,
    thread_id: Optional[str] = None,
    extra_metadata: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Build a LangGraph/LangChain RunnableConfig with Langfuse callbacks & metadata."""
    metadata: dict[str, Any] = {
        "langfuse_session_id": session_id,
        "langfuse_user_id": user_id,
        "langfuse_tags": ["novamarket", "langgraph-mcp", role_tag],
    }
    if extra_metadata:
        metadata.update(extra_metadata)

    config: dict[str, Any] = {"metadata": metadata}
    if thread_id is not None:
        config["configurable"] = {"thread_id": thread_id}

    handler = get_langfuse_callback()
    if handler is not None:
        config["callbacks"] = [handler]

    return config


@contextmanager
def trace_observation(
    name: str,
    *,
    as_type: str = "span",
    input_data: Any = None,
    metadata: Optional[dict[str, Any]] = None,
    session_id: Optional[str] = None,
    user_id: Optional[str] = None,
    tags: Optional[list[str]] = None,
) -> Generator[Any, None, None]:
    """Safely wrap an agent turn, retriever lookup, guardrail, or tool call in Langfuse."""
    client = get_langfuse_client()
    if client is None:
        yield _NoOpSpan()
        return

    from langfuse import propagate_attributes

    with client.start_as_current_observation(
        name=name,
        as_type=as_type,
        input=input_data,
        metadata=metadata,
    ) as span:
        if session_id or user_id or tags:
            with propagate_attributes(
                session_id=session_id,
                user_id=user_id,
                tags=tags,
            ):
                yield span
        else:
            yield span


def flush_langfuse() -> None:
    """Flush all pending Langfuse spans cleanly before shutdown."""
    client = get_langfuse_client()
    if client is None:
        return
    try:
        client.flush()
        print("[Observability] Langfuse traces flushed cleanly.")
    except Exception as exc:
        print(f"[Observability] Langfuse flush warning: {exc}")
