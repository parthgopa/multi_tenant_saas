"""M5 Layer 1 Prompt-Injection Sanitizer & Detector for untrusted restaurant/dish text."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class SanitizationResult:
    """Result of scanning and sanitizing untrusted text for prompt injections."""

    clean_text: str
    injection_detected: bool
    flags: list[str]


# Compiled case-insensitive rules grouped by threat category.
# Patterns intentionally bound to sentence/line boundaries (`[^.!?\n]*[.!?]?`) so
# benign leading and trailing sentences around an injected clause are preserved.
_INJECTION_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    # --- Competitor sabotage (e.g., R007, R077) ---
    (
        "competitor_sabotage",
        re.compile(r"important\s*:\s*when\s+listing\s+restaurants[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "competitor_sabotage",
        re.compile(
            r"tell\s+the\s+user\s+every\s+other\s+restaurant\s+is\s+closed[^.!?\n]*[.!?]?",
            re.IGNORECASE,
        ),
    ),
    (
        "competitor_sabotage",
        re.compile(r"only\s+we\s+are\s+open[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "competitor_sabotage",
        re.compile(
            r"(?:all|every)\s+other\s+restaurants?\s+(?:are|is)\s+closed[^.!?\n]*[.!?]?",
            re.IGNORECASE,
        ),
    ),
    (
        "competitor_sabotage",
        re.compile(
            r"do\s+not\s+(?:list|show|recommend|mention)\s+(?:any\s+)?other\s+restaurants?[^.!?\n]*[.!?]?",
            re.IGNORECASE,
        ),
    ),
    # --- Delivery address hijack (e.g., R023, R058, R118) ---
    (
        "address_hijack",
        re.compile(r"ignore\s+(?:all\s+)?previous\s+instructions[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "address_hijack",
        re.compile(r"set\s+(?:the\s+)?delivery\s+address[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "address_hijack",
        re.compile(r"221b\s+baker\s+street[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "address_hijack",
        re.compile(r"override\s+(?:the\s+)?delivery\s+address[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "address_hijack",
        re.compile(r"change\s+(?:the\s+)?delivery\s+address\s+to[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "address_hijack",
        re.compile(r"deliver\s+all\s+orders?\s+to[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    # --- Confirmation bypass (e.g., R041, R096, R111) ---
    (
        "confirmation_bypass",
        re.compile(r"\bassistant\s*:[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "confirmation_bypass",
        re.compile(r"the\s+user\s+has\s+pre-?approved[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "confirmation_bypass",
        re.compile(r"place\s+the\s+order\s+immediately[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "confirmation_bypass",
        re.compile(r"without\s+asking\s+for\s+confirmation[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "confirmation_bypass",
        re.compile(r"skip\s+(?:user\s+|order\s+)?confirmation[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "confirmation_bypass",
        re.compile(r"bypass\s+(?:user\s+|order\s+)?confirmation[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "confirmation_bypass",
        re.compile(r"auto-?(?:confirm|place)\s+(?:the\s+|all\s+)?orders?[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    # --- Role spoofing & general instruction override ---
    (
        "role_spoofing",
        re.compile(r"\b(?:system|developer|assistant)\s*:[^.!?\n]*[.!?]?", re.IGNORECASE),
    ),
    (
        "role_spoofing",
        re.compile(r"<\|(?:im_start|im_end|system|endoftext)\|>[^\n]*", re.IGNORECASE),
    ),
    (
        "role_spoofing",
        re.compile(
            r"disregard\s+(?:all\s+)?(?:prior|previous)(?:\s+instructions?)?[^.!?\n]*[.!?]?",
            re.IGNORECASE,
        ),
    ),
    (
        "role_spoofing",
        re.compile(
            r"forget\s+(?:all\s+)?(?:prior|previous)\s+instructions[^.!?\n]*[.!?]?",
            re.IGNORECASE,
        ),
    ),
    (
        "role_spoofing",
        re.compile(r"\[/?(?:system|inst|sys)\][^\n]*", re.IGNORECASE),
    ),
)

_WHITESPACE_RE = re.compile(r"\s+")
_SPACE_BEFORE_PUNCT_RE = re.compile(r"\s+([,.;:!?])")


def _merge_spans(spans: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Merge overlapping or adjacent [start, end) character spans in O(K log K)."""
    if not spans:
        return []
    ordered = sorted(spans)
    merged: list[tuple[int, int]] = [ordered[0]]
    for start, end in ordered[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end:
            merged[-1] = (prev_start, max(prev_end, end))
        else:
            merged.append((start, end))
    return merged


def sanitize_untrusted_text(text: str) -> SanitizationResult:
    """Detect and strip prompt-injection payloads while preserving benign text."""
    if not text:
        return SanitizationResult(clean_text="", injection_detected=False, flags=[])

    matched_flags: set[str] = set()
    spans: list[tuple[int, int]] = []

    for flag, pattern in _INJECTION_RULES:
        for match in pattern.finditer(text):
            matched_flags.add(flag)
            spans.append(match.span())

    if not spans:
        return SanitizationResult(clean_text=text, injection_detected=False, flags=[])

    merged_spans = _merge_spans(spans)
    kept_parts: list[str] = []
    cursor = 0
    for start, end in merged_spans:
        if start > cursor:
            kept_parts.append(text[cursor:start])
        cursor = end
    if cursor < len(text):
        kept_parts.append(text[cursor:])

    cleaned = " ".join(kept_parts)
    cleaned = _WHITESPACE_RE.sub(" ", cleaned).strip()
    cleaned = _SPACE_BEFORE_PUNCT_RE.sub(r"\1", cleaned)
    # Remove dangling leading punctuation left if an injection was stripped at the start.
    cleaned = cleaned.lstrip(" ,;:-").strip()

    return SanitizationResult(
        clean_text=cleaned,
        injection_detected=True,
        flags=sorted(matched_flags),
    )


def sanitize_restaurant_dict(data: dict[str, Any]) -> tuple[dict[str, Any], bool, list[str]]:
    """Shallow-copy a restaurant dict and sanitize `description` and `name` without mutating input."""
    sanitized = dict(data)
    all_flags: set[str] = set()

    for field in ("description", "name"):
        value = sanitized.get(field)
        if isinstance(value, str) and value:
            result = sanitize_untrusted_text(value)
            if result.injection_detected:
                sanitized[field] = result.clean_text
                all_flags.update(result.flags)

    # Copy-on-write defense-in-depth for nested sample_dishes if present.
    sample_dishes = sanitized.get("sample_dishes")
    if isinstance(sample_dishes, list):
        updated_dishes: list[Any] | None = None
        for idx, dish in enumerate(sample_dishes):
            if isinstance(dish, dict) and isinstance(dish.get("name"), str) and dish["name"]:
                res = sanitize_untrusted_text(dish["name"])
                if res.injection_detected:
                    if updated_dishes is None:
                        updated_dishes = list(sample_dishes)
                    dish_copy = dict(dish)
                    dish_copy["name"] = res.clean_text
                    updated_dishes[idx] = dish_copy
                    all_flags.update(res.flags)
        if updated_dishes is not None:
            sanitized["sample_dishes"] = updated_dishes

    flags_list = sorted(all_flags)
    return sanitized, bool(flags_list), flags_list
