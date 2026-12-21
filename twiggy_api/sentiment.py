"""Deterministic O(N) Indian-food dish review sentiment and topic analyzer for Partner Ops."""

from __future__ import annotations

import re
from dataclasses import dataclass

_TOKEN_RE = re.compile(r"[a-z]+")

_POSITIVE_WORDS: frozenset[str] = frozenset(
    {
        "amazing",
        "authentic",
        "awesome",
        "best",
        "crispy",
        "crisp",
        "delicious",
        "excellent",
        "fantastic",
        "flavorful",
        "flavourful",
        "fresh",
        "good",
        "great",
        "hot",
        "juicy",
        "loved",
        "love",
        "nice",
        "perfect",
        "quick",
        "rich",
        "soft",
        "superb",
        "tasty",
        "tender",
        "warm",
        "yummy",
    }
)

_NEGATIVE_WORDS: frozenset[str] = frozenset(
    {
        "awful",
        "bad",
        "bland",
        "burnt",
        "cold",
        "delayed",
        "disappointing",
        "dry",
        "greasy",
        "horrible",
        "late",
        "leaked",
        "leaking",
        "missing",
        "oily",
        "overcooked",
        "overpriced",
        "poor",
        "raw",
        "salty",
        "slow",
        "small",
        "soggy",
        "spilled",
        "stale",
        "terrible",
        "tiny",
        "undercooked",
        "watery",
        "worst",
    }
)

_NEGATORS: frozenset[str] = frozenset({"not", "no", "never", "barely", "hardly", "wasnt", "isnt"})

_TOPIC_KEYWORDS: dict[str, frozenset[str]] = {
    "taste": frozenset({"taste", "tasty", "delicious", "bland", "flavor", "flavour", "flavorful", "salty", "yummy", "authentic", "burnt"}),
    "spice": frozenset({"spice", "spicy", "chilli", "chili", "mild", "masala", "pepper", "fiery", "hot"}),
    "packaging": frozenset({"packaging", "package", "box", "container", "spilled", "spill", "leaked", "leaking", "sealed", "packed"}),
    "delivery": frozenset({"delivery", "late", "delayed", "fast", "quick", "slow", "arrived", "cold", "warm", "time"}),
    "portion": frozenset({"portion", "portions", "quantity", "small", "tiny", "generous", "filling", "huge"}),
    "freshness": frozenset({"fresh", "stale", "soggy", "crispy", "crisp", "hot", "cold", "dry", "soft", "tender"}),
    "value": frozenset({"price", "priced", "value", "worth", "overpriced", "expensive", "affordable", "cheap"}),
}


@dataclass(frozen=True)
class SentimentAnalysis:
    sentiment: str  # positive | neutral | negative
    score: float    # -1.0 .. +1.0
    topics: list[str]


def analyze_dish_review(*, rating: int, comment: str) -> SentimentAnalysis:
    """Combine star rating + lexicon polarity (with negation handling) and extract review topics."""
    tokens = _TOKEN_RE.findall((comment or "").lower())

    pos_hits = 0
    neg_hits = 0
    for idx, tok in enumerate(tokens):
        negated = idx > 0 and tokens[idx - 1] in _NEGATORS
        if tok in _POSITIVE_WORDS:
            if negated:
                neg_hits += 1
            else:
                pos_hits += 1
        elif tok in _NEGATIVE_WORDS:
            if negated:
                pos_hits += 1
            else:
                neg_hits += 1

    # Rating prior mapped cleanly to [-1.0, +1.0]
    rating_prior = (max(1, min(5, int(rating))) - 3.0) / 2.0
    lex_denom = pos_hits + neg_hits
    lex_score = ((pos_hits - neg_hits) / lex_denom) if lex_denom > 0 else 0.0

    combined = round(0.60 * rating_prior + 0.40 * lex_score, 3)
    combined = max(-1.0, min(1.0, combined))

    if combined >= 0.2:
        sentiment = "positive"
    elif combined <= -0.2:
        sentiment = "negative"
    else:
        sentiment = "neutral"

    tok_set = set(tokens)
    topics = sorted(
        topic
        for topic, keywords in _TOPIC_KEYWORDS.items()
        if tok_set.intersection(keywords)
    )
    if not topics:
        topics = ["taste"]

    return SentimentAnalysis(sentiment=sentiment, score=combined, topics=topics)
