import re
from decimal import Decimal
from typing import Tuple

_POSITIVE_WORDS = {
    "amazing", "awesome", "best", "brilliant", "clean", "comfortable", "compact",
    "crisp", "delicious", "durable", "easy", "effortless", "elegant", "excellent",
    "fantastic", "fast", "flawless", "fresh", "gorgeous", "great", "happy",
    "heavy-duty", "impressed", "impressive", "incredible", "love", "loved",
    "nice", "perfect", "premium", "powerful", "quick", "quiet", "recommend",
    "recommended", "reliable", "satisfied", "sharp", "sleek", "smooth", "solid",
    "stunning", "sturdy", "superb", "value", "well-built", "wonderful", "worth",
}

_NEGATIVE_WORDS = {
    "awful", "bad", "broken", "cheap", "chipped", "complaint", "cracked",
    "damaged", "defect", "defective", "delay", "delayed", "dented", "disappointed",
    "disappointing", "flimsy", "fragile", "heavy", "horrible", "issue", "issues",
    "late", "leak", "leaking", "leaks", "loose", "loud", "missing", "noisy",
    "overheating", "overpriced", "peeling", "poor", "problem", "problems",
    "returned", "rust", "rusted", "scratch", "scratched", "slow", "smell",
    "stopped", "terrible", "uneven", "unusable", "waste", "weak", "worst", "wobbly",
}

_NEGATIONS = {"not", "no", "never", "hardly", "barely", "doesnt", "doesn't", "dont", "don't", "isnt", "isn't"}

_ASPECT_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("Build Quality", re.compile(r"\b(quality|sturdy|durable|solid|heavy|finish|steel|ceramic|glass|cast iron|flimsy|cheap|cracked|broken|rust)\b", re.I)),
    ("Value for Money", re.compile(r"\b(price|value|worth|money|affordable|expensive|overpriced|deal|discount|mrp)\b", re.I)),
    ("Delivery & Packaging", re.compile(r"\b(deliver\w*|shipping|pack\w*|box|carton|dented|arrived|courier|transit|damaged)\b", re.I)),
    ("Performance", re.compile(r"\b(heat\w*|cook\w*|bake\w*|brew\w*|blend\w*|power\w*|fast|even|crisp|sharp|suction|motor|temp\w*|watt|noise|loud|quiet)\b", re.I)),
    ("Ease of Use", re.compile(r"\b(easy|simple|clean\w*|wash\w*|dishwasher|ergonomic|handle|lid|pour|button|preset|setup|install)\b", re.I)),
    ("Design & Aesthetics", re.compile(r"\b(design|look\w*|color|matte|sleek|modern|elegant|aesthetic|beautiful|gorgeous|style)\b", re.I)),
]


def analyze_review_sentiment(
    rating: int,
    title: str,
    comment: str,
) -> Tuple[str, Decimal, str]:
    """Compute (sentiment_label, sentiment_score [-1.00..1.00], comma_separated_tags)."""
    full_text = f"{title} {comment}".strip()
    tokens = re.findall(r"[a-zA-Z0-9'-]+", full_text.lower())

    pos_hits = 0
    neg_hits = 0
    for idx, tok in enumerate(tokens):
        prev_negated = idx > 0 and tokens[idx - 1] in _NEGATIONS
        if tok in _POSITIVE_WORDS:
            if prev_negated:
                neg_hits += 1
            else:
                pos_hits += 1
        elif tok in _NEGATIVE_WORDS:
            if prev_negated:
                pos_hits += 1
            else:
                neg_hits += 1

    # Rating prior normalized to [-1.0, +1.0]: 1->-1.0, 2->-0.5, 3->0.0, 4->+0.5, 5->+1.0
    rating_prior = (max(1, min(5, int(rating))) - 3) / 2.0

    # Lexical signal normalized to [-1.0, +1.0]
    total_hits = pos_hits + neg_hits
    lexical_signal = (pos_hits - neg_hits) / total_hits if total_hits > 0 else 0.0

    # Weighted blend (65% star rating + 35% text lexicon)
    blended = max(-1.0, min(1.0, 0.65 * rating_prior + 0.35 * lexical_signal))
    score = Decimal(f"{blended:.2f}")

    if rating >= 4 and blended >= 0.15:
        label = "positive"
    elif rating <= 2 or blended <= -0.18:
        label = "negative"
    elif blended >= 0.25:
        label = "positive"
    else:
        label = "neutral"

    tags: list[str] = []
    for aspect_name, pattern in _ASPECT_PATTERNS:
        if pattern.search(full_text):
            tags.append(aspect_name)
        if len(tags) >= 3:
            break
    if not tags:
        tags = ["General Feedback"]

    return label, score, ", ".join(tags)
