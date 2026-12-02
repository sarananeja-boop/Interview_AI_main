"""
Targeted Practice Drills API (Phase 3).

Provides 3 high-impact, focused 5-minute drills grounded in the candidate's
own profile and past interview performance — while keeping the core 280-question
interview bank completely hidden server-side:

1. Redemption Round: Re-attempt weak answers from past mocks to beat prior scores.
2. Timed Extempore / Video Sprint: 30s prep -> 60-90s speech (FMS / IIM Indore / Kira style).
3. Profile-Defense Pressure Drill: Auto-tailored to Work-Ex Unit Economics OR
   Fresher / Gap-Year / Low-Acads defense with 2 adaptive follow-ups.
"""

from datetime import datetime, timezone
import json
import logging
import random
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from api.auth import get_current_user
from core.llm_provider import llm
from core.profile_engine import build_candidate_status, sanitize_stale_future_claims
from core.progression_engine import get_or_create_skill_state, serialize_skill_state
from core.question_engine import classify_profile
from core.rate_limit import limiter
from core.speech_analytics import analyze_turn_speech
from db.database import get_db
from db.tables import AskedQuestionHistory, DrillAttempt, Profile, User

logger = logging.getLogger(__name__)
router = APIRouter()

# Fallback extempore topics inspired by FMS Delhi / IIM Indore / Kira prompts (never exposing internal PI templates)
_EXTEMPORE_FALLBACK_TOPICS: tuple[dict[str, str], ...] = (
    {
        "topic": "Should AI systems that displace jobs be taxed to fund workforce reskilling?",
        "category": "Technology & Policy",
        "context": "Common FMS / IIM Indore extempore theme testing balanced policy reasoning.",
    },
    {
        "topic": "Growth at all costs vs. sustainable profitability in Indian startups.",
        "category": "Business & Markets",
        "context": "Tests commercial pragmatism, unit economics, and structured trade-offs.",
    },
    {
        "topic": "Blue-collar dignity vs. white-collar aspiration in modern India.",
        "category": "Society & Economy",
        "context": "Classic FMS Delhi 60-second extempore prompt testing empathy and structure.",
    },
    {
        "topic": "Data is the new oil — or is it the new plutonium?",
        "category": "Technology & Ethics",
        "context": "Tests abstract framing, privacy vs. innovation trade-offs, and crisp conclusion.",
    },
    {
        "topic": "Is the paradox of choice making young professionals less decisive?",
        "category": "Abstract & Leadership",
        "context": "Kira / IIM Indore style prompt testing personal insight + MECE articulation.",
    },
    {
        "topic": "Quick-commerce in 10 minutes: genuine consumer value or unsustainable convenience?",
        "category": "Consumer & Operations",
        "context": "Tests operational thinking, labor economics, and balanced judgment.",
    },
)


def _detect_profile_defense_mode(parsed_profile: dict) -> dict[str, Any]:
    """Deterministically detect whether this candidate should drill Work-Ex or Fresher/Gap/Acads."""
    status_info = build_candidate_status(parsed_profile or {})
    status = status_info.get("status", "unknown")
    gaps = status_info.get("gaps", [])
    tags = classify_profile(parsed_profile or {})

    if status == "experienced":
        work_roles = status_info.get("fulltime_roles") or parsed_profile.get("work_experience") or []
        latest = work_roles[0] if work_roles and isinstance(work_roles[0], dict) else {}
        company = latest.get("company") or "your organization"
        role = latest.get("role") or "your role"
        return {
            "mode": "work_ex_business_model",
            "title": "Work-Ex Business Model & Impact Grill",
            "subtitle": f"Defend revenue streams, unit economics, and measurable impact at {company} ({role}).",
            "badges": ["Work-Ex", "Unit Economics", "Why MBA Now"],
        }

    reasons = []
    if gaps or status == "fresher_with_gap":
        reasons.append("Gap Year")
    if "low_academic" in tags:
        reasons.append("Low Acads")
    if not reasons:
        reasons.append("Fresher")
    return {
        "mode": "fresher_gap_acads",
        "title": "Fresher, Gap-Year & Academics Defense",
        "subtitle": "Turn perceived profile risks into calm, evidence-backed ownership without sounding apologetic.",
        "badges": reasons + ["Undergrad Rigor", "Why MBA Now"],
    }


async def _get_owned_profile(db: AsyncSession, profile_id: str, user_id: str) -> Profile:
    res = await db.execute(
        select(Profile).where(Profile.id == profile_id, Profile.user_id == user_id)
    )
    prof = res.scalar_one_or_none()
    if not prof:
        raise HTTPException(status_code=404, detail="Profile not found")
    return prof


# ---------- Pydantic Schemas ----------

class RedemptionEvalRequest(BaseModel):
    profile_id: str = Field(..., min_length=1, max_length=64)
    interview_id: str | None = Field(default=None, max_length=64)
    turn_number: int | None = None
    question: str = Field(..., min_length=3, max_length=1200)
    original_answer: str = Field(default="", max_length=3000)
    prior_issue: str = Field(default="", max_length=1000)
    new_answer: str = Field(..., min_length=5, max_length=5000)
    duration_seconds: float | None = Field(default=None, ge=0, le=600)


class RedemptionEvalSchema(BaseModel):
    score: float = Field(ge=0, le=10)
    improved: bool
    verdict: str
    strengths: list[str]
    remaining_gaps: list[str]
    bluff_detected: bool = False
    model_answer: str


class ExtemporeTopicRequest(BaseModel):
    profile_id: str | None = Field(default=None, max_length=64)
    style: str = Field(default="fms", max_length=32)  # fms | iim_indore | kira


class ExtemporeEvalRequest(BaseModel):
    profile_id: str | None = Field(default=None, max_length=64)
    topic: str = Field(..., min_length=3, max_length=500)
    transcript: str = Field(..., min_length=5, max_length=5000)
    duration_seconds: float = Field(..., ge=1, le=300)
    eye_contact_pct: float | None = Field(default=None, ge=0, le=100)
    posture_pct: float | None = Field(default=None, ge=0, le=100)


class ExtemporeEvalSchema(BaseModel):
    overall_score: float = Field(ge=0, le=10)
    structure_score: float = Field(ge=0, le=10)
    clarity_score: float = Field(ge=0, le=10)
    depth_score: float = Field(ge=0, le=10)
    delivery_score: float = Field(ge=0, le=10)
    opening_hook_feedback: str
    mece_structure_feedback: str
    conclusion_feedback: str
    improved_outline: list[str]


_ANGLE_STOPWORDS = frozenset({
    "the", "and", "for", "with", "your", "that", "this", "from", "have", "what",
    "were", "about", "into", "their", "they", "been", "being", "which", "when",
    "where", "while", "more", "most", "some", "such", "than", "then", "them",
    "limited", "private", "technologies", "company", "intern", "internship",
    "role", "work", "experience", "profile", "panel", "question", "candidate",
    "explain", "describe", "specific", "measurable", "impact", "business",
    "student", "college", "india", "year", "months", "current", "currently",
})


def _extract_angle_tokens(text: str) -> set[str]:
    words = re.findall(r"[a-zA-Z0-9]{3,}", (text or "").lower())
    return {w for w in words if w not in _ANGLE_STOPWORDS}


def build_profile_defense_angles(
    parsed_profile: dict,
    pressure_points: list[str] | None = None,
) -> list[dict[str, str]]:
    """
    Build a diverse menu of distinct, realistic profile-defense angles spanning the
    candidate's ENTIRE resume so drills never fixate on a single company/internship.
    """
    parsed = parsed_profile or {}
    angles: list[dict[str, str]] = []

    # 1. Academics & Core Graduation Fundamentals
    education = [e for e in (parsed.get("education") or []) if isinstance(e, dict)]
    if education:
        top_edu = education[0]
        deg = str(top_edu.get("degree") or "undergraduate degree").strip()
        field = str(top_edu.get("field") or "").strip()
        inst = str(top_edu.get("institution") or "").strip()
        score = str(top_edu.get("score") or "").strip()
        edu_desc = f"{deg} {field}".strip()
        angles.append({
            "category": "academics",
            "label": "Academics & Core Subjects",
            "anchor": edu_desc,
            "instruction": (
                f"Test conceptual depth and academic rigor from the candidate's degree ({edu_desc}"
                f"{f' at {inst}' if inst else ''}{f', score {score}' if score else ''}). "
                "Ask a sharp applied conceptual question or probe how they bridge classroom theory with real business decisions."
            ),
        })

    # 2. Each individual work-ex / internship as a SEPARATE angle (not just index 0)
    seen_companies: set[str] = set()
    all_roles = [
        *(parsed.get("work_experience") or []),
        *(parsed.get("internships") or []),
    ]
    for r in all_roles:
        if not isinstance(r, dict):
            continue
        company = str(r.get("company") or "").strip()
        role = str(r.get("role") or "Role").strip()
        dur = str(r.get("duration") or "").strip()
        key = company.lower() or role.lower()
        if not key or key in seen_companies:
            continue
        seen_companies.add(key)
        angles.append({
            "category": "experience",
            "label": f"Experience: {company or role}",
            "anchor": f"{role} at {company} ({dur})".strip(),
            "instruction": (
                f"Focus strictly on the candidate's stint as {role} at {company} ({dur}). "
                "Probe the company's business model, a concrete decision or deliverable they owned, and measurable business value."
            ),
        })

    # 3. Leadership & Extracurriculars
    for idx, ex in enumerate(parsed.get("extracurriculars") or []):
        text = " — ".join(str(v) for v in ex.values() if v) if isinstance(ex, dict) else str(ex).strip()
        if not text:
            continue
        angles.append({
            "category": "leadership",
            "label": f"Leadership & POR #{idx + 1}",
            "anchor": text[:140],
            "instruction": (
                f"Grill the candidate on their leadership / position of responsibility: \"{text[:200]}\". "
                "Press on stakeholder conflict, tough trade-offs, budget/team ownership, and measurable outcomes."
            ),
        })

    # 4. Certifications, Skills & Applied Knowledge
    certs = [str(c).strip() for c in (parsed.get("certifications") or []) if str(c).strip()]
    if certs:
        angles.append({
            "category": "achievements",
            "label": "Certifications & Applied Skills",
            "anchor": ", ".join(certs[:4]),
            "instruction": (
                f"Test genuine practical mastery of their listed certifications ({', '.join(certs[:4])}) "
                "and technical skills. Ask how they would apply a specific framework or concept from those credentials to a real business scenario."
            ),
        })

    # 5. Achievements, Competitions & Projects
    for idx, ach in enumerate((parsed.get("achievements") or [])[:4]):
        text = " — ".join(str(v) for v in ach.values() if v) if isinstance(ach, dict) else str(ach).strip()
        if not text:
            continue
        angles.append({
            "category": "achievements",
            "label": f"Achievement / Competition #{idx + 1}",
            "anchor": text[:140],
            "instruction": (
                f"Probe this specific resume achievement/project: \"{text[:200]}\". "
                "Ask for their exact individual contribution, methodology, assumptions, and what they would do differently in hindsight."
            ),
        })

    for idx, proj in enumerate((parsed.get("projects") or [])[:3]):
        text = " — ".join(str(v) for v in proj.values() if v) if isinstance(proj, dict) else str(proj).strip()
        if not text:
            continue
        angles.append({
            "category": "achievements",
            "label": f"Project Deep-Dive #{idx + 1}",
            "anchor": text[:140],
            "instruction": (
                f"Deep-dive on their project: \"{text[:200]}\". "
                "Challenge their methodology, data quality, and commercial applicability."
            ),
        })

    # 6. Why MBA Now & Career Trajectory
    goals = str(parsed.get("career_goals") or "").strip()
    angles.append({
        "category": "mba_motivation",
        "label": "Why MBA Now & Career Roadmap",
        "anchor": goals or "MBA motivation, peer value-add, and post-MBA career clarity",
        "instruction": (
            "Challenge the candidate on 'Why MBA right now?' vs. alternative paths (gaining full-time experience, "
            "CFA/FRM, or direct industry roles). Press on what concrete perspective they bring to an IIM classroom "
            f"and their post-MBA plan{f' ({goals[:120]})' if goals else ''}."
        ),
    })

    # 7. Sanitized pressure points (as supplementary pool if not duplicating)
    for pp in sanitize_stale_future_claims(pressure_points or [])[:6]:
        low = pp.lower()
        cat = "academics"
        if any(k in low for k in ("mba", "cfa", "career", "goal")):
            cat = "mba_motivation"
        elif any(k in low for k in ("tedx", "head", "club", "sponsor", "team", "lead", "conoscienza")):
            cat = "leadership"
        elif any(k in low for k in ("nism", "competition", "case", "award", "project", "dcf", "certification")):
            cat = "achievements"
        elif any(k in low for k in ("intern", "company", "limited", "work", "stint")):
            cat = "experience"
        angles.append({
            "category": cat,
            "label": "Resume Pressure Point",
            "anchor": pp[:140],
            "instruction": f"Build a sharp, conversational panel opening inspired by this resume angle: \"{pp}\".",
        })

    return angles


def select_fresh_defense_angle(
    angles: list[dict[str, str]],
    recent_prompts: list[str],
    topic_focus: str = "auto",
) -> tuple[dict[str, str], list[str]]:
    """
    Pick an angle from the LEAST-recently-drilled topics so consecutive drills
    rotate across the full resume instead of obsessing over one company/internship.
    """
    pool = angles
    if topic_focus and topic_focus != "auto":
        filtered = [a for a in angles if a.get("category") == topic_focus]
        if filtered:
            pool = filtered

    if not pool:
        fallback = {
            "category": "mba_motivation",
            "label": "Why MBA Now & Career Roadmap",
            "anchor": "MBA motivation and profile readiness",
            "instruction": "Ask a sharp, realistic IIM panel question on why they want an MBA now and how they add value to the cohort.",
        }
        return fallback, []

    recent_token_sets = [_extract_angle_tokens(p) for p in recent_prompts if p]
    scored: list[tuple[float, dict[str, str]]] = []
    for angle in pool:
        tokens = _extract_angle_tokens(f"{angle.get('label', '')} {angle.get('anchor', '')}")
        penalty = 0.0
        for idx, r_tokens in enumerate(recent_token_sets):
            overlap = tokens & r_tokens
            if overlap:
                # Heavy recency weight on the most recent 3 drills/questions
                weight = 4.0 if idx < 3 else 1.5
                penalty += weight * len(overlap)
        scored.append((penalty, angle))

    min_penalty = min(s[0] for s in scored)
    fresh_candidates = [a for p, a in scored if p <= min_penalty + 0.5]
    chosen = random.choice(fresh_candidates)

    # Identify recently grilled entity phrases to explicitly warn the LLM against repeating
    avoid_snippets = [p.strip()[:140] for p in recent_prompts[:5] if p and p.strip()]
    return chosen, avoid_snippets


class ProfileDefenseStartRequest(BaseModel):
    profile_id: str = Field(..., min_length=1, max_length=64)
    topic_focus: str = Field(default="auto", max_length=32)  # auto | academics | experience | leadership | achievements | mba_motivation


class ProfileDefenseTurn(BaseModel):
    role: str
    content: str


class ProfileDefenseRespondRequest(BaseModel):
    profile_id: str = Field(..., min_length=1, max_length=64)
    focus_mode: str = Field(..., max_length=64)
    history: list[ProfileDefenseTurn] = Field(default_factory=list, max_length=12)
    answer: str = Field(..., min_length=3, max_length=5000)
    duration_seconds: float | None = Field(default=None, ge=0, le=600)


class ProfileDefenseScorecardSchema(BaseModel):
    overall_score: float = Field(ge=0, le=10)
    ownership_score: float = Field(ge=0, le=10)
    depth_score: float = Field(ge=0, le=10)
    composure_score: float = Field(ge=0, le=10)
    defensive_tone_detected: bool
    bluff_detected: bool
    summary: str
    what_worked: list[str]
    what_to_fix: list[str]
    model_defense: str


# ---------- Routes ----------

@router.get("/overview")
async def get_drills_overview(
    profile_id: str | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Return active persona's progression tier, redemption items, auto-tailored drill mode, and recent history."""
    profile: Profile | None = None
    if profile_id:
        profile = await _get_owned_profile(db, profile_id, user.id)
    else:
        res = await db.execute(
            select(Profile)
            .where(Profile.user_id == user.id)
            .order_by(Profile.created_at.desc())
            .limit(1)
        )
        profile = res.scalar_one_or_none()

    skill_payload = None
    defense_mode = _detect_profile_defense_mode({})
    if profile:
        skill_state = await get_or_create_skill_state(db, profile.id, user.id)
        skill_payload = serialize_skill_state(skill_state)
        defense_mode = _detect_profile_defense_mode(profile.parsed_profile or {})

    attempts_res = await db.execute(
        select(DrillAttempt)
        .where(DrillAttempt.user_id == user.id)
        .order_by(DrillAttempt.created_at.desc())
        .limit(10)
    )
    attempts = [
        {
            "id": a.id,
            "drill_type": a.drill_type,
            "prompt_text": a.prompt_text,
            "score": a.score,
            "transcript": a.transcript or [],
            "evaluation": a.evaluation or {},
            "speech_metrics": a.speech_metrics or {},
            "created_at": str(a.created_at),
        }
        for a in attempts_res.scalars().all()
    ]

    return {
        "profile_id": profile.id if profile else None,
        "profile_name": (profile.persona_name or (profile.parsed_profile or {}).get("name")) if profile else None,
        "skill_state": skill_payload,
        "profile_defense_mode": defense_mode,
        "recent_attempts": attempts,
    }


@router.post("/redemption/evaluate")
@limiter.limit("20/minute")
async def evaluate_redemption_drill(
    request: Request,
    req: RedemptionEvalRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Score a candidate's re-attempt of a past weak interview answer and mark redeemed if >= 7.0."""
    profile = await _get_owned_profile(db, req.profile_id, user.id)
    speech_metrics = analyze_turn_speech(req.new_answer, req.duration_seconds)

    system_prompt = (
        "You are a calibrated senior IIM interview coach evaluating a Redemption Round re-attempt. "
        "Compare the candidate's NEW answer against their PRIOR weak answer and the prior issue. "
        "Reward honest 'I don't know' pivots; penalize bluffing, hedging, or generic platitudes. "
        "Ground `model_answer` strictly in concrete facts from the candidate's profile."
    )
    user_msg = f"""CANDIDATE PROFILE:
{json.dumps(profile.parsed_profile or {}, default=str)[:2500]}

QUESTION: {req.question}
PRIOR WEAK ANSWER: {req.original_answer or "(Not provided)"}
PRIOR ISSUE FLAGGED: {req.prior_issue or "(Improve structure, specificity, and conviction)"}

NEW RE-ATTEMPT ANSWER:
{req.new_answer}

SPEECH TELEMETRY:
{json.dumps(speech_metrics)}

Score strictly on 0–10. Mark `improved: true` only if the new answer materially fixes the prior issue."""

    eval_result = await llm.generate(
        system_prompt=system_prompt,
        user_message=user_msg,
        schema=RedemptionEvalSchema,
        temperature=0.2,
    )
    score = round(float(eval_result.get("score", 0.0)), 1)

    # Mark matching weakness as redeemed when candidate hits >= 7.0
    redeemed_now = False
    if score >= 7.0:
        skill_state = await get_or_create_skill_state(db, profile.id, user.id)
        updated = []
        for w in list(skill_state.unresolved_weaknesses or []):
            same_item = (
                (req.interview_id and w.get("interview_id") == req.interview_id and w.get("turn_number") == req.turn_number)
                or (w.get("question") == req.question and not w.get("redeemed"))
            )
            if same_item and not w.get("redeemed"):
                w = {**w, "redeemed": True, "redeemed_score": score}
                redeemed_now = True
            updated.append(w)
        skill_state.unresolved_weaknesses = updated
        skill_state.updated_at = datetime.now(timezone.utc)

    attempt = DrillAttempt(
        user_id=user.id,
        profile_id=profile.id,
        drill_type="redemption",
        prompt_text=req.question,
        transcript=[{"role": "candidate", "content": req.new_answer}],
        speech_metrics=speech_metrics,
        evaluation=eval_result,
        score=score,
    )
    db.add(attempt)
    await db.commit()

    return {
        "attempt_id": attempt.id,
        "redeemed": redeemed_now,
        "speech_metrics": speech_metrics,
        **eval_result,
    }


@router.post("/extempore/topic")
@limiter.limit("20/minute")
async def generate_extempore_topic(
    request: Request,
    req: ExtemporeTopicRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Generate a fresh FMS / IIM Indore / Kira-style timed extempore topic."""
    profile_hint = ""
    if req.profile_id:
        profile = await _get_owned_profile(db, req.profile_id, user.id)
        parsed = profile.parsed_profile or {}
        interests = parsed.get("interests") or []
        edu = (parsed.get("education") or [{}])[0] if parsed.get("education") else {}
        profile_hint = f"Background: {edu.get('field', 'General')}, Interests: {', '.join(interests[:3])}"

    style_desc = {
        "fms": "FMS Delhi 60-second Extempore (sharp socio-economic, business, or abstract prompt)",
        "iim_indore": "IIM Indore 90-second Extempore (structured policy, economy, or current-affairs prompt)",
        "kira": "Global MBA / Kira Talent 90-second Video Essay (leadership, judgment, or trade-off prompt)",
    }.get(req.style, "FMS Delhi 60-second Extempore")

    try:
        raw = await llm.generate(
            system_prompt="You design crisp MBA Extempore / Video Essay prompts. Return valid JSON ONLY with keys: topic, category, context.",
            user_message=(
                f"Generate ONE fresh, realistic {style_desc} prompt. {profile_hint}\n"
                "Keep `topic` under 18 words, thought-provoking, and immediately speakable without specialized trivia."
            ),
            temperature=0.85,
        )
        if isinstance(raw, str):
            start = raw.find("{")
            end = raw.rfind("}")
            if start != -1 and end != -1:
                parsed_json = json.loads(raw[start : end + 1])
                if parsed_json.get("topic"):
                    return {
                        "topic": str(parsed_json["topic"]).strip(),
                        "category": str(parsed_json.get("category") or "Extempore").strip(),
                        "context": str(parsed_json.get("context") or style_desc).strip(),
                        "prep_seconds": 30,
                        "speak_seconds": 60 if req.style == "fms" else 90,
                    }
    except Exception as exc:
        logger.warning(f"Extempore topic LLM fallback: {exc}")

    pick = random.choice(_EXTEMPORE_FALLBACK_TOPICS)
    return {
        **pick,
        "prep_seconds": 30,
        "speak_seconds": 60 if req.style == "fms" else 90,
    }


@router.post("/extempore/evaluate")
@limiter.limit("20/minute")
async def evaluate_extempore_drill(
    request: Request,
    req: ExtemporeEvalRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Evaluate a timed 60-90s Extempore / Video Sprint on MECE structure, pacing, fillers, and delivery."""
    if req.profile_id:
        await _get_owned_profile(db, req.profile_id, user.id)

    speech_metrics = analyze_turn_speech(req.transcript, req.duration_seconds)
    webcam_note = ""
    if req.eye_contact_pct is not None or req.posture_pct is not None:
        webcam_note = (
            f"LOCAL WEBCAM SUMMARY (processed on-device): "
            f"Eye Contact={req.eye_contact_pct if req.eye_contact_pct is not None else 'N/A'}%, "
            f"Posture={req.posture_pct if req.posture_pct is not None else 'N/A'}%."
        )

    eval_result = await llm.generate(
        system_prompt=(
            "You are an FMS Delhi & IIM Indore Extempore evaluator. Grade strictly on 0–10: "
            "1) Opening hook & clear thesis, 2) MECE 2–3 pillar structure (no rambling), "
            "3) Crisp conclusion within time, 4) Delivery (WPM ideal 115–155, minimal fillers/hedging)."
        ),
        user_message=f"""EXTEMPORE TOPIC: {req.topic}
SPEAKING DURATION: {req.duration_seconds:.1f}s
TRANSCRIPT:
{req.transcript}

SPEECH TELEMETRY:
{json.dumps(speech_metrics)}
{webcam_note}

Return concrete, actionable coaching and a 3-bullet `improved_outline` (Hook, 2 Pillars, Crisp Conclusion).""",
        schema=ExtemporeEvalSchema,
        temperature=0.2,
    )

    score = round(float(eval_result.get("overall_score", 0.0)), 1)
    attempt = DrillAttempt(
        user_id=user.id,
        profile_id=req.profile_id,
        drill_type="extempore",
        prompt_text=req.topic,
        transcript=[{"role": "candidate", "content": req.transcript}],
        speech_metrics=speech_metrics,
        evaluation=eval_result,
        score=score,
    )
    db.add(attempt)
    await db.commit()

    return {
        "attempt_id": attempt.id,
        "speech_metrics": speech_metrics,
        **eval_result,
    }


@router.post("/profile-defense/start")
@limiter.limit("20/minute")
async def start_profile_defense_drill(
    request: Request,
    req: ProfileDefenseStartRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Launch an auto-tailored 3-turn Profile-Defense Pressure Drill grounded in the user's resume."""
    profile = await _get_owned_profile(db, req.profile_id, user.id)
    parsed = profile.parsed_profile or {}
    mode_info = _detect_profile_defense_mode(parsed)

    if mode_info["mode"] == "work_ex_business_model":
        focus_instruction = (
            "The candidate has full-time work experience. Grill them like an IIM-A/MDI panelist on their "
            "organization's business model, revenue streams, unit economics, OR why they need an MBA now "
            "instead of growing internally. Reference their exact company/role from the profile."
        )
    else:
        focus_instruction = (
            "The candidate is a fresher / student / has low academics or a gap year. Ask ONE direct, "
            "realistic IIM panel question pressing on their biggest profile vulnerability (lack of corporate exposure, "
            "academic dip, career gap, or core graduation subject). Be firm, professional, never abusive."
        )

    today_str = datetime.now().strftime("%B %d, %Y")
    clean_pressure_points = sanitize_stale_future_claims(profile.pressure_points or [])

    # Pull recent Profile-Defense drill prompts AND recent live interview questions to guarantee topic rotation
    recent_drills_res = await db.execute(
        select(DrillAttempt.prompt_text)
        .where(
            DrillAttempt.user_id == user.id,
            DrillAttempt.profile_id == profile.id,
            DrillAttempt.drill_type == "profile_defense",
        )
        .order_by(DrillAttempt.created_at.desc())
        .limit(8)
    )
    recent_interview_res = await db.execute(
        select(AskedQuestionHistory.question_summary)
        .where(AskedQuestionHistory.profile_id == profile.id)
        .order_by(AskedQuestionHistory.asked_at.desc())
        .limit(10)
    )
    recent_prompts = [
        *[str(r) for r in recent_drills_res.scalars().all() if r],
        *[str(r) for r in recent_interview_res.scalars().all() if r],
    ]

    angles = build_profile_defense_angles(parsed, clean_pressure_points)
    chosen_angle, avoid_snippets = select_fresh_defense_angle(
        angles=angles,
        recent_prompts=recent_prompts,
        topic_focus=req.topic_focus,
    )

    avoid_block = ""
    if avoid_snippets and req.topic_focus == "auto":
        avoid_lines = "\n".join(f"- {s}" for s in avoid_snippets)
        avoid_block = (
            "\nRECENTLY GRILLED TOPICS / QUESTIONS (STRICTLY AVOID REPEATING THESE OR FIXATING ON THE SAME COMPANY AGAIN):\n"
            f"{avoid_lines}\n"
        )

    opening = await llm.generate(
        system_prompt=(
            f"You are a senior IIM interview panelist running a focused 3-turn Profile-Defense Pressure Drill. "
            f"Today's date is {today_str}. Any experience or internship dated on or before {today_str} is ALREADY "
            f"COMPLETED or ONGOING — NEVER claim it is in the future or scheduled. "
            "NEVER ask absurd gotcha questions (e.g., never criticize a college student for doing a 2-month internship "
            "during college — internships during undergrad are normal and positive; instead probe substance, depth, "
            "decisions, or other parts of their profile). "
            "Strictly follow the ASSIGNED FOCUS ANGLE below. Ask ONE sharp, realistic, conversational IIM panel question "
            "(2–3 sentences max). Never output speaker labels."
        ),
        user_message=f"""TODAY'S DATE: {today_str}

CANDIDATE PROFILE:
{json.dumps(parsed, default=str)[:2800]}

ASSIGNED FOCUS ANGLE FOR THIS DRILL (MANDATORY — BASE YOUR OPENING QUESTION ON THIS):
- Category: {chosen_angle['label']}
- Target Anchor: {chosen_angle['anchor']}
- Directive: {chosen_angle['instruction']}
{avoid_block}
GENERAL CONTEXT:
{focus_instruction}""",
        temperature=0.75,
    )

    return {
        "focus_mode": mode_info["mode"],
        "title": mode_info["title"],
        "subtitle": mode_info["subtitle"],
        "badges": mode_info["badges"],
        "selected_topic_label": chosen_angle["label"],
        "selected_topic_category": chosen_angle["category"],
        "opening_question": str(opening).strip(),
        "max_turns": 3,
    }


@router.post("/profile-defense/respond")
@limiter.limit("30/minute")
async def respond_profile_defense_drill(
    request: Request,
    req: ProfileDefenseRespondRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Process turns 1–3 of the Profile-Defense drill; turns 1–2 give sharp follow-ups, turn 3 returns full scorecard."""
    profile = await _get_owned_profile(db, req.profile_id, user.id)
    parsed = profile.parsed_profile or {}
    speech_metrics = analyze_turn_speech(req.answer, req.duration_seconds)

    updated_history = [t.model_dump() for t in req.history] + [
        {"role": "candidate", "content": req.answer, "speech": speech_metrics}
    ]
    candidate_turns = [t for t in updated_history if t["role"] == "candidate"]

    # Turns 1 & 2 -> Sharp adaptive follow-up grilling
    if len(candidate_turns) < 3:
        transcript_text = "\n".join(
            f"{t['role'].upper()}: {t['content']}" for t in updated_history
        )
        followup = await llm.generate(
            system_prompt=(
                "You are a sharp IIM panelist in a 3-turn Profile-Defense Drill. "
                "Challenge any vague claim, defensive excuse, or missing business metric from the candidate's last answer. "
                "Ask ONE direct follow-up question (max 45 words). No speaker labels."
            ),
            user_message=f"""PROFILE:
{json.dumps(parsed, default=str)[:2000]}

DRILL TRANSCRIPT SO FAR:
{transcript_text}

Ask Follow-up #{len(candidate_turns)}.""",
            temperature=0.7,
        )
        return {
            "completed": False,
            "turn_number": len(candidate_turns),
            "max_turns": 3,
            "followup_question": str(followup).strip(),
            "speech_metrics": speech_metrics,
        }

    # Turn 3 -> Generate calibrated scorecard & save DrillAttempt
    transcript_text = "\n".join(
        f"{t['role'].upper()}: {t['content']}" for t in updated_history
    )
    scorecard = await llm.generate(
        system_prompt=(
            "You are a senior IIM interview coach grading a 3-turn Profile-Defense Pressure Drill. "
            "Check for: 1) Non-defensive ownership (Acknowledge -> Action -> Proof of Redemption), "
            "2) Concrete metrics/business awareness, 3) Composure under follow-ups, "
            "4) Anti-bluff integrity. Write `model_defense` grounded strictly in their resume."
        ),
        user_message=f"""PROFILE:
{json.dumps(parsed, default=str)[:2500]}

FOCUS MODE: {req.focus_mode}
FULL 3-TURN DRILL TRANSCRIPT:
{transcript_text}

LAST TURN SPEECH TELEMETRY:
{json.dumps(speech_metrics)}""",
        schema=ProfileDefenseScorecardSchema,
        temperature=0.2,
    )

    score = round(float(scorecard.get("overall_score", 0.0)), 1)
    first_q = updated_history[0]["content"] if updated_history else "Profile Defense Drill"
    attempt = DrillAttempt(
        user_id=user.id,
        profile_id=profile.id,
        drill_type="profile_defense",
        prompt_text=first_q[:500],
        transcript=updated_history,
        speech_metrics=speech_metrics,
        evaluation=scorecard,
        score=score,
    )
    db.add(attempt)
    await db.commit()

    return {
        "completed": True,
        "attempt_id": attempt.id,
        "turn_number": 3,
        "max_turns": 3,
        "speech_metrics": speech_metrics,
        "scorecard": scorecard,
    }
