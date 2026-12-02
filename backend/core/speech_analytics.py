"""
Deterministic Speech Delivery & Anti-Bluff Analytics.

Computes real, grounded delivery telemetry from transcribed candidate answers:
- Speaking pace (WPM) and pace classification
- Filler-word counts & breakdown (requires Deepgram filler_words=true for voice)
- Self-doubt / hedging phrase detection ("I might be wrong, but...", "sorry if...")
- Ramble detection (overly long unstructured responses)
- Graceful "I don't know" intellectual honesty detection
"""

from collections import Counter
import re
from typing import Any

# Single-word and multi-word fillers commonly flagged in MBA interviews
_SINGLE_FILLER_RE = re.compile(
    r"\b(um+|uh+|ah+|er+|hmm+|basically|actually|literally)\b", re.IGNORECASE
)
_PHRASE_FILLERS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("you know", re.compile(r"\byou know\b", re.IGNORECASE)),
    ("sort of", re.compile(r"\bsort of\b", re.IGNORECASE)),
    ("kind of", re.compile(r"\bkind of\b", re.IGNORECASE)),
    ("like", re.compile(r"(?:^|,\s*|\bso\s+|\band\s+|\bi\s+mean\s+)like\b|\blike,\s+", re.IGNORECASE)),
)

# Self-doubt / apologetic hedging patterns repeatedly flagged on r/MBA & r/CATpreparation
_HEDGING_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("i might be wrong", re.compile(r"\bi\s+(?:might|may|could)\s+be\s+wrong\b", re.IGNORECASE)),
    ("not really sure", re.compile(r"\bi(?:'m| am)\s+not\s+(?:really|too|entirely|totally)\s+sure\b", re.IGNORECASE)),
    ("sorry if this is wrong", re.compile(r"\bsorry\s+if\s+(?:this|that|i)(?:'s| is| am)\s+(?:wrong|incorrect|off)\b", re.IGNORECASE)),
    ("just a guess", re.compile(r"\b(?:just\s+a\s+guess|wild\s+guess|taking\s+a\s+guess)\b", re.IGNORECASE)),
    ("i guess", re.compile(r"\bi\s+guess\b", re.IGNORECASE)),
    ("maybe i think", re.compile(r"\bmaybe\s+i\s+think\b|\bi\s+think\s+maybe\b", re.IGNORECASE)),
    ("correct me if i'm wrong", re.compile(r"\bcorrect\s+me\s+if\s+i(?:'m| am)\s+wrong\b", re.IGNORECASE)),
)

# Calm, intellectually honest admissions of not knowing a specific fact
_GRACEFUL_UNKNOWN_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\b(?:i\s+do\s+not|i\s+don't)\s+(?:know|recall|remember)\b", re.IGNORECASE),
    re.compile(r"\b(?:unable|not\s+able)\s+to\s+recall\b", re.IGNORECASE),
    re.compile(r"\b(?:not\s+certain|not\s+sure)\s+of\s+the\s+exact\b", re.IGNORECASE),
    re.compile(r"\bwould\s+(?:need|like)\s+to\s+(?:verify|read\s+up|check)\b", re.IGNORECASE),
    re.compile(r"\boff\s+the\s+top\s+of\s+my\s+head\b", re.IGNORECASE),
)


def analyze_turn_speech(
    text: str,
    duration_seconds: float | None = None,
) -> dict[str, Any]:
    """Analyze a single candidate answer for pace, fillers, hedging, rambling, and honesty."""
    cleaned = (text or "").strip()
    words = re.findall(r"[A-Za-z0-9']+", cleaned)
    word_count = len(words)

    filler_counts: Counter[str] = Counter()
    for match in _SINGLE_FILLER_RE.finditer(cleaned):
        token = match.group(1).lower()
        # Normalize elongated fillers like "ummm" -> "um", "uhh" -> "uh"
        if token.startswith("um"):
            token = "um"
        elif token.startswith("uh"):
            token = "uh"
        elif token.startswith("ah"):
            token = "ah"
        elif token.startswith("er"):
            token = "er"
        elif token.startswith("hmm"):
            token = "hmm"
        filler_counts[token] += 1

    for label, pattern in _PHRASE_FILLERS:
        hits = len(pattern.findall(cleaned))
        if hits:
            filler_counts[label] += hits

    total_fillers = sum(filler_counts.values())
    filler_rate = round((total_fillers / word_count) * 100, 1) if word_count > 0 else 0.0

    hedging_hits: list[str] = []
    for label, pattern in _HEDGING_PATTERNS:
        if pattern.search(cleaned):
            hedging_hits.append(label)

    graceful_unknown = any(p.search(cleaned) for p in _GRACEFUL_UNKNOWN_PATTERNS)

    wpm: float | None = None
    pace_label = "unmeasured"
    if duration_seconds is not None and duration_seconds >= 2.0 and word_count >= 5:
        wpm = round((word_count / duration_seconds) * 60.0, 1)
        if wpm < 105:
            pace_label = "slow"
        elif wpm <= 160:
            pace_label = "ideal"
        elif wpm <= 185:
            pace_label = "fast"
        else:
            pace_label = "rushing"

    ramble_flag = word_count > 200 or (duration_seconds is not None and duration_seconds > 110)

    return {
        "word_count": word_count,
        "duration_seconds": round(float(duration_seconds), 1) if duration_seconds else None,
        "wpm": wpm,
        "pace_label": pace_label,
        "filler_count": total_fillers,
        "filler_rate_per_100w": filler_rate,
        "filler_breakdown": dict(filler_counts),
        "hedging_count": len(hedging_hits),
        "hedging_phrases": hedging_hits,
        "ramble_flag": ramble_flag,
        "graceful_unknown": graceful_unknown,
    }


def aggregate_session_speech_metrics(turn_metrics: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate per-turn speech delivery metrics across an entire interview session."""
    if not turn_metrics:
        return {}

    total_words = sum(int(m.get("word_count", 0) or 0) for m in turn_metrics)
    total_fillers = sum(int(m.get("filler_count", 0) or 0) for m in turn_metrics)
    hedging_instances = sum(int(m.get("hedging_count", 0) or 0) for m in turn_metrics)
    ramble_turns = sum(1 for m in turn_metrics if m.get("ramble_flag"))
    graceful_unknown_count = sum(1 for m in turn_metrics if m.get("graceful_unknown"))

    wpm_values = [float(m["wpm"]) for m in turn_metrics if isinstance(m.get("wpm"), (int, float))]
    avg_wpm = round(sum(wpm_values) / len(wpm_values), 1) if wpm_values else None

    combined_fillers: Counter[str] = Counter()
    all_hedging: list[str] = []
    for m in turn_metrics:
        for k, v in (m.get("filler_breakdown") or {}).items():
            combined_fillers[k] += int(v)
        for h in m.get("hedging_phrases") or []:
            if h not in all_hedging:
                all_hedging.append(h)

    filler_rate = round((total_fillers / total_words) * 100, 1) if total_words > 0 else 0.0

    return {
        "turns_measured": len(turn_metrics),
        "total_words": total_words,
        "avg_wpm": avg_wpm,
        "total_fillers": total_fillers,
        "filler_rate_per_100w": filler_rate,
        "top_fillers": dict(combined_fillers.most_common(5)),
        "hedging_instances": hedging_instances,
        "hedging_phrases": all_hedging[:6],
        "ramble_turns": ramble_turns,
        "graceful_unknown_count": graceful_unknown_count,
    }
