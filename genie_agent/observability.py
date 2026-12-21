"""Self-hosted Langfuse v5 observability wrapper with graceful degradation."""

from __future__ import annotations

import logging
import os
from contextlib import nullcontext
from pathlib import Path
from typing import Any, ContextManager, Optional

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)

logger = logging.getLogger("twiggy.observability")

# Ensure LANGFUSE_BASE_URL and LANGFUSE_HOST stay synced for Langfuse v5 SDK
_lf_base = os.getenv("LANGFUSE_BASE_URL") or os.getenv("LANGFUSE_HOST")
if _lf_base:
    os.environ.setdefault("LANGFUSE_BASE_URL", _lf_base)
    os.environ.setdefault("LANGFUSE_HOST", _lf_base)


def is_langfuse_enabled() -> bool:
    if os.getenv("TWIGGY_DISABLE_LANGFUSE") == "1":
        return False
    return bool(
        os.getenv("LANGFUSE_PUBLIC_KEY")
        and os.getenv("LANGFUSE_SECRET_KEY")
        and (os.getenv("LANGFUSE_BASE_URL") or os.getenv("LANGFUSE_HOST"))
    )


def get_langfuse_callbacks() -> list[Any]:
    """Return a Langfuse LangChain CallbackHandler list when enabled, else []."""
    if not is_langfuse_enabled():
        return []
    try:
        from langfuse.langchain import CallbackHandler

        return [CallbackHandler()]
    except Exception as exc:
        logger.debug("Langfuse CallbackHandler unavailable: %s", exc)
        return []


def trace_context(
    *,
    user_id: str,
    session_id: str,
    tags: Optional[list[str]] = None,
    metadata: Optional[dict[str, Any]] = None,
) -> ContextManager[Any]:
    """Return a Langfuse attribute-propagation context manager, or a no-op context."""
    if not is_langfuse_enabled():
        return nullcontext()
    try:
        from langfuse import propagate_attributes

        safe_meta = {str(k): str(v) for k, v in (metadata or {}).items() if v is not None}
        return propagate_attributes(
            user_id=user_id,
            session_id=session_id,
            tags=tags or ["twiggy-genie"],
            metadata=safe_meta,
        )
    except Exception as exc:
        logger.debug("Langfuse propagate_attributes unavailable: %s", exc)
        return nullcontext()


def flush_langfuse() -> None:
    """Flush buffered Langfuse spans cleanly on shutdown (never raises)."""
    if not is_langfuse_enabled():
        return
    try:
        from langfuse import get_client

        client = get_client()
        client.flush()
    except Exception as exc:
        logger.debug("Langfuse flush skipped: %s", exc)
