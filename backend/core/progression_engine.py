"""
Cross-Session Progressive Challenge Engine.

Eliminates repetitive mock interviews by persisting per-persona skill mastery,
unresolved weak answers, and previously asked question IDs/summaries across
sessions, driving an earned 5-Tier Difficulty Ladder:

  Tier 1 — Baseline Screening (warm opener, structured 1-level follow-ups)
  Tier 2 — Standard Panel (2-level probes on acads/work-ex + current affairs)
  Tier 3 — Deep Probe (COLD OPEN skipping TMAY + carry-forward weakness revisit)
  Tier 4 — Stress / BLACKI Mode (high skepticism, guesstimates, contradiction traps)
  Tier 5 — Final Simulation (Multi-Panelist alternating distinct Deepgram Aura voices)
"""

from datetime import datetime, timezone
import logging
import random
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from db.tables import AskedQuestionHistory, CandidateSkillState

logger = logging.getLogger(__name__)

TIER_CONFIG: dict[int, dict[str, Any]] = {
    1: {
        "name": "Baseline Screening",
        "short_label": "Tier 1 · Baseline",
        "pressure_min": 0.30,
        "pressure_max": 0.50,
        "cold_open": False,
        "multi_panelist": False,
        "unlock_next": "Score >= 6.0 overall (4+ answers) to unlock Tier 2",
        "next_threshold_score": 6.0,
        "next_min_sessions": 1,
    },
    2: {
        "name": "Standard Panel",
        "short_label": "Tier 2 · Standard",
        "pressure_min": 0.45,
        "pressure_max": 0.70,
        "cold_open": False,
        "multi_panelist": False,
        "unlock_next": "Score >= 6.8 overall across 2+ sessions to unlock Tier 3 (Cold Open)",
        "next_threshold_score": 6.8,
        "next_min_sessions": 2,
    },
    3: {
        "name": "Deep Probe (Cold Open)",
        "short_label": "Tier 3 · Cold Open",
        "pressure_min": 0.60,
        "pressure_max": 0.85,
        "cold_open": True,
        "multi_panelist": False,
        "unlock_next": "Score >= 7.4 overall across 3+ sessions to unlock Tier 4 (BLACKI Stress)",
        "next_threshold_score": 7.4,
        "next_min_sessions": 3,
    },
    4: {
        "name": "Stress / BLACKI Mode",
        "short_label": "Tier 4 · BLACKI Stress",
        "pressure_min": 0.75,
        "pressure_max": 1.00,
        "cold_open": True,
        "multi_panelist": False,
        "unlock_next": "Score >= 8.0 overall across 4+ sessions to unlock Tier 5 (Multi-Panelist)",
        "next_threshold_score": 8.0,
        "next_min_sessions": 4,
    },
    5: {
        "name": "Final Simulation (Multi-Panelist)",
        "short_label": "Tier 5 · Multi-Panelist",
        "pressure_min": 0.75,
        "pressure_max": 1.00,
        "cold_open": True,
        "multi_panelist": True,
        "unlock_next": "Maximum tier unlocked — Randomized Multi-Panelist simulations active",
        "next_threshold_score": None,
        "next_min_sessions": None,
    },
}

TIER_5_ARCHETYPES: tuple[dict[str, str], ...] = (
    {
        "key": "academic_grill",
        "name": "Academic Grill",
        "directive": "Heavy emphasis on graduation fundamentals, core theories, and live problem solving.",
    },
    {
        "key": "case_guesstimate",
        "name": "Case & Guesstimate",
        "directive": "Center the panel around a realistic business case and a verbal guesstimate testing MECE assumptions.",
    },
    {
        "key": "current_affairs_heavy",
        "name": "Current-Affairs & Policy",
        "directive": "Probe macroeconomic indicators, Union Budget, geopolitics, and regulatory impacts on the candidate's sector.",
    },
    {
        "key": "stress_test",
        "name": "Executive Stress Test",
        "directive": "Interrupt fluff quickly, play devil's advocate on every stance, and test emotional poise under skepticism.",
    },
    {
        "key": "classic_balanced",
        "name": "Classic BLACKI Balanced",
        "directive": "Rotate briskly across resume depth, ethics, career ROI, and analytical curveballs.",
    },
)

# Distinct Aura voices for Tier 5 Multi-Panelist turn alternation
MULTI_PANELIST_VOICES: tuple[tuple[str, str], ...] = (
    ("Panelist A (Academic)", "aura-orion-en"),
    ("Panelist B (Skeptic)", "aura-asteria-en"),
)


def get_tier_info(tier: int) -> dict[str, Any]:
    clamped = max(1, min(5, int(tier or 1)))
    cfg = TIER_CONFIG[clamped]
    return {"tier": clamped, **cfg}


def pick_tier_5_archetype() -> dict[str, str]:
    return random.choice(TIER_5_ARCHETYPES)


def select_panelist_voice(tier: int, interviewer_turn_index: int) -> tuple[str | None, str | None]:
    """For Tier 5 multi-panelist interviews, alternate between two distinct Aura voices."""
    if tier < 5:
        return None, None
    role_label, voice_id = MULTI_PANELIST_VOICES[interviewer_turn_index % len(MULTI_PANELIST_VOICES)]
    return role_label, voice_id


def compute_next_tier(
    current_tier: int,
    completed_sessions: int,
    latest_overall_score: float,
    candidate_turn_count: int,
) -> int:
    """Pure earned-progression calculation — never promotes on incomplete sessions."""
    tier = max(1, min(5, int(current_tier or 1)))
    if tier >= 5 or candidate_turn_count < 4:
        return tier
    cfg = TIER_CONFIG[tier]
    req_score = cfg.get("next_threshold_score")
    req_sessions = cfg.get("next_min_sessions")
    if (
        req_score is not None
        and req_sessions is not None
        and completed_sessions >= req_sessions
        and latest_overall_score >= req_score
    ):
        return tier + 1
    return tier


async def get_or_create_skill_state(
    db: AsyncSession, profile_id: str, user_id: str
) -> CandidateSkillState:
    res = await db.execute(
        select(CandidateSkillState).where(CandidateSkillState.profile_id == profile_id)
    )
    state = res.scalar_one_or_none()
    if state is None:
        state = CandidateSkillState(
            profile_id=profile_id,
            user_id=user_id,
            current_tier=1,
            completed_sessions=0,
            dimension_mastery={},
            unresolved_weaknesses=[],
            topic_performance={},
        )
        db.add(state)
        await db.flush()
    return state


def serialize_skill_state(state: CandidateSkillState) -> dict[str, Any]:
    tier_info = get_tier_info(state.current_tier)
    mastery = state.dimension_mastery or {}
    sorted_dims = sorted(mastery.items(), key=lambda kv: float(kv[1]))
    weakest_dims = [
        {"dimension": k, "score": round(float(v), 1)} for k, v in sorted_dims[:3]
    ]
    unresolved = [
        w for w in (state.unresolved_weaknesses or []) if not w.get("redeemed")
    ]
    return {
        "profile_id": state.profile_id,
        "current_tier": tier_info["tier"],
        "tier_name": tier_info["name"],
        "tier_label": tier_info["short_label"],
        "cold_open": tier_info["cold_open"],
        "multi_panelist": tier_info["multi_panelist"],
        "unlock_next": tier_info["unlock_next"],
        "completed_sessions": state.completed_sessions or 0,
        "dimension_mastery": mastery,
        "weakest_dimensions": weakest_dims,
        "unresolved_weaknesses": unresolved,
        "unresolved_count": len(unresolved),
    }


async def load_cross_session_context(
    db: AsyncSession, profile_id: str, user_id: str
) -> dict[str, Any]:
    """Load persisted tier, previously asked questions, and carry-forward weaknesses."""
    state = await get_or_create_skill_state(db, profile_id, user_id)

    hist_res = await db.execute(
        select(AskedQuestionHistory)
        .where(AskedQuestionHistory.profile_id == profile_id)
        .order_by(AskedQuestionHistory.asked_at.desc())
        .limit(80)
    )
    rows = hist_res.scalars().all()

    excluded_ids: list[str] = []
    recent_summaries: list[str] = []
    for row in rows:
        if row.question_id and row.question_id not in excluded_ids:
            excluded_ids.append(row.question_id)
        if row.question_summary and len(recent_summaries) < 15:
            recent_summaries.append(row.question_summary)

    unresolved = [
        w for w in (state.unresolved_weaknesses or []) if not w.get("redeemed")
    ]
    tier_info = get_tier_info(state.current_tier)
    archetype = pick_tier_5_archetype() if tier_info["tier"] >= 5 else None

    return {
        "tier": tier_info["tier"],
        "tier_name": tier_info["name"],
        "tier_label": tier_info["short_label"],
        "cold_open": tier_info["cold_open"],
        "multi_panelist": tier_info["multi_panelist"],
        "pressure_min": tier_info["pressure_min"],
        "pressure_max": tier_info["pressure_max"],
        "archetype": archetype,
        "excluded_question_ids": excluded_ids,
        "recent_question_summaries": recent_summaries,
        "carry_forward_weaknesses": unresolved[:2],
        "weakest_dimensions": [
            k
            for k, _ in sorted(
                (state.dimension_mastery or {}).items(), key=lambda kv: float(kv[1])
            )[:3]
        ],
    }


async def record_asked_questions(
    db: AsyncSession,
    profile_id: str,
    interview_id: str,
    question_ids: list[str],
    interviewer_text: str,
    category: str | None = None,
) -> None:
    """Persist asked bank question IDs and a compact summary of the interviewer's question."""
    summary = " ".join((interviewer_text or "").strip().split())
    if len(summary) > 180:
        summary = summary[:177].rstrip() + "..."

    if question_ids:
        for idx, qid in enumerate(question_ids):
            db.add(
                AskedQuestionHistory(
                    profile_id=profile_id,
                    interview_id=interview_id,
                    question_id=qid,
                    category=category,
                    question_summary=summary if idx == 0 else None,
                )
            )
    elif summary:
        db.add(
            AskedQuestionHistory(
                profile_id=profile_id,
                interview_id=interview_id,
                question_id=None,
                category=category,
                question_summary=summary,
            )
        )


def _find_preceding_question(conversation_log: list[dict], turn_number: int | None) -> str:
    """Locate the interviewer question that preceded a given candidate turn_number."""
    if not conversation_log:
        return ""
    if turn_number is not None:
        for i, turn in enumerate(conversation_log):
            if turn.get("turn_number") == turn_number:
                for j in range(i - 1, -1, -1):
                    if conversation_log[j].get("role") == "interviewer":
                        return str(conversation_log[j].get("content", "")).strip()
    # Fallback: scan for first interviewer turn
    for turn in conversation_log:
        if turn.get("role") == "interviewer":
            return str(turn.get("content", "")).strip()
    return ""


async def update_skill_state_from_evaluation(
    db: AsyncSession,
    profile_id: str,
    user_id: str,
    interview_id: str,
    eval_data: dict[str, Any],
    conversation_log: list[dict],
) -> dict[str, Any]:
    """Update EMA dimension mastery, carry-forward weaknesses, and earned tier."""
    state = await get_or_create_skill_state(db, profile_id, user_id)

    candidate_turns = [t for t in (conversation_log or []) if t.get("role") == "candidate"]
    overall_score = float(eval_data.get("overall_score") or 0.0)

    # Ignore incomplete 0.0 evaluations so abandoned sessions don't corrupt mastery
    if len(candidate_turns) < 2 or overall_score <= 0.0:
        return serialize_skill_state(state)

    # Update rolling EMA mastery (0.45 weight to latest session)
    mastery = dict(state.dimension_mastery or {})
    for d in eval_data.get("dimension_scores") or []:
        dim = d.get("dimension")
        score = d.get("score")
        if not dim or not isinstance(score, (int, float)):
            continue
        prev = mastery.get(dim)
        if prev is None:
            mastery[dim] = round(float(score), 2)
        else:
            mastery[dim] = round(float(prev) * 0.55 + float(score) * 0.45, 2)
    state.dimension_mastery = mastery

    # Append new weak answers for future carry-forward & Redemption Round
    existing = list(state.unresolved_weaknesses or [])
    existing_keys = {(w.get("interview_id"), w.get("turn_number")) for w in existing}
    for wa in (eval_data.get("weak_answers") or [])[:4]:
        turn_num = wa.get("turn_number")
        key = (interview_id, turn_num)
        if key in existing_keys:
            continue
        question_text = wa.get("question") or _find_preceding_question(conversation_log, turn_num)
        existing.insert(
            0,
            {
                "interview_id": interview_id,
                "turn_number": turn_num,
                "question": question_text or "Follow-up interview question",
                "original_answer": str(wa.get("original", ""))[:600],
                "issue": str(wa.get("issue", ""))[:400],
                "suggested_rewrite": str(wa.get("suggested_rewrite", ""))[:700],
                "prior_score": overall_score,
                "redeemed": False,
                "created_at": datetime.now(timezone.utc).isoformat(),
            },
        )
        existing_keys.add(key)

    # Keep most recent 15 entries (unredeemed prioritized)
    unredeemed = [w for w in existing if not w.get("redeemed")][:10]
    redeemed = [w for w in existing if w.get("redeemed")][:5]
    state.unresolved_weaknesses = unredeemed + redeemed

    state.completed_sessions = int(state.completed_sessions or 0) + 1
    new_tier = compute_next_tier(
        current_tier=state.current_tier,
        completed_sessions=state.completed_sessions,
        latest_overall_score=overall_score,
        candidate_turn_count=len(candidate_turns),
    )
    if new_tier > state.current_tier:
        logger.info(
            f"Profile {profile_id} promoted from Tier {state.current_tier} -> Tier {new_tier}"
        )
    state.current_tier = new_tier
    state.updated_at = datetime.now(timezone.utc)
    await db.flush()
    return serialize_skill_state(state)


def build_tier_prompt_block(cross_session_ctx: dict[str, Any] | None) -> str:
    """Format cross-session difficulty tier, anti-repetition, and carry-forward directives."""
    if not cross_session_ctx:
        return ""

    tier = int(cross_session_ctx.get("tier", 1))
    tier_name = cross_session_ctx.get("tier_name", "Baseline Screening")
    lines = [
        f"PROGRESSIVE CHALLENGE LEVEL: TIER {tier}/5 — {tier_name.upper()}",
    ]

    if tier == 1:
        lines.append(
            "- Style: Warm professional screening, structured 1-level follow-ups. Build baseline rapport while testing clarity."
        )
    elif tier == 2:
        lines.append(
            "- Style: Standard IIM panel. Push 2 levels deep on academics or work experience and challenge stances on current affairs."
        )
    elif tier == 3:
        lines.append(
            "- COLD OPEN MANDATE: SKIP 'Tell me about yourself.' Open directly on a sharp resume pressure point, academic concept, or current headline."
        )
        lines.append(
            "- Actively test claims against earlier answers and revisit carry-forward weaknesses from past mocks."
        )
    elif tier == 4:
        lines.append(
            "- BLACKI STRESS MODE: High skepticism. Challenge vague fluff immediately, include at least one quantitative googly or verbal guesstimate, and set polite contradiction traps."
        )
    elif tier >= 5:
        archetype = cross_session_ctx.get("archetype") or {}
        lines.append(
            f"- FINAL MULTI-PANELIST SIMULATION (Archetype: {archetype.get('name', 'Classic Balanced')}): {archetype.get('directive', '')}"
        )
        lines.append(
            "- Alternate naturally between rigorous academic probing and sharp pragmatic skepticism without ever printing speaker tags."
        )

    weak_dims = cross_session_ctx.get("weakest_dimensions") or []
    if weak_dims:
        lines.append(
            f"- Candidate's historically weakest dimensions across prior mocks: {', '.join(weak_dims)}. Probe these specifically."
        )

    carry = cross_session_ctx.get("carry_forward_weaknesses") or []
    if carry and tier >= 3:
        lines.append("- CARRY-FORWARD WEAKNESSES FROM PRIOR SESSIONS (re-test 1 of these naturally during core/pressure rounds):")
        for w in carry[:2]:
            lines.append(f"  * Previously struggled on: \"{w.get('question', '')[:120]}\" (Issue: {w.get('issue', '')[:120]})")

    recent = cross_session_ctx.get("recent_question_summaries") or []
    if recent:
        lines.append(
            "- PREVIOUSLY ASKED ANGLES IN PAST SESSIONS (DO NOT REPEAT THESE — actively rotate to DIFFERENT companies/internships, academics, certifications, leadership roles, or achievements that were NOT grilled below):"
        )
        for s in recent[:10]:
            lines.append(f"  * {s[:130]}")

    lines.append(
        "- ANTI-BLUFF RULE: If the candidate starts guessing or fabricating facts instead of calmly admitting 'I don't know', press them sharply for the exact source or formula."
    )

    return "\n".join(lines)
