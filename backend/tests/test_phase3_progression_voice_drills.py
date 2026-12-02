"""Phase 3 backend tests: progression ladder, speech analytics, streaming splitter, and drills."""

import asyncio
import os
import subprocess
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from api.drills import _detect_profile_defense_mode
from api.stt_proxy import DEEPGRAM_PARAMS
from core.llm_provider import iter_sentences
from core.progression_engine import (
    build_tier_prompt_block,
    compute_next_tier,
    select_panelist_voice,
)
from core.speech_analytics import (
    aggregate_session_speech_metrics,
    analyze_turn_speech,
)


def test_speech_analytics_wpm_fillers_hedging_ramble_and_honesty():
    # Ideal pace + fillers + self-doubt hedging
    sample = (
        "Umm, basically I might be wrong, but I think our quarterly revenue grew "
        "by twenty percent, you know, after we rebuilt the onboarding funnel."
    )
    res = analyze_turn_speech(sample, duration_seconds=11.0)
    assert res["word_count"] >= 20
    assert res["wpm"] is not None and 105 <= res["wpm"] <= 165
    assert res["filler_count"] >= 3  # um, basically, you know
    assert "um" in res["filler_breakdown"]
    assert res["hedging_count"] >= 1
    assert "i might be wrong" in res["hedging_phrases"]
    assert res["ramble_flag"] is False

    # Graceful "I don't know" detection
    honest = "Honestly, I don't recall the exact repo rate figure right now, but I would verify it before deciding."
    honest_res = analyze_turn_speech(honest, duration_seconds=7.0)
    assert honest_res["graceful_unknown"] is True

    # Ramble flag (>200 words)
    rambling = " ".join(["revenue"] * 210)
    ramble_res = analyze_turn_speech(rambling, duration_seconds=90.0)
    assert ramble_res["ramble_flag"] is True

    # Session aggregation
    agg = aggregate_session_speech_metrics([res, honest_res, ramble_res])
    assert agg["turns_measured"] == 3
    assert agg["ramble_turns"] == 1
    assert agg["graceful_unknown_count"] == 1
    assert agg["total_fillers"] >= 3
    assert agg["avg_wpm"] is not None


def test_deepgram_filler_words_enabled():
    assert DEEPGRAM_PARAMS["filler_words"] == "true"


def test_five_tier_earned_progression_and_multi_panelist_voices():
    # Incomplete session (<4 answers) never promotes even with high score
    assert compute_next_tier(1, completed_sessions=1, latest_overall_score=8.5, candidate_turn_count=2) == 1
    # Tier 1 -> 2 requires >= 6.0 and >= 1 session
    assert compute_next_tier(1, completed_sessions=1, latest_overall_score=5.9, candidate_turn_count=6) == 1
    assert compute_next_tier(1, completed_sessions=1, latest_overall_score=6.2, candidate_turn_count=6) == 2
    # Tier 2 -> 3 requires >= 6.8 and >= 2 sessions
    assert compute_next_tier(2, completed_sessions=2, latest_overall_score=7.0, candidate_turn_count=6) == 3
    # Tier 3 -> 4 requires >= 7.4 and >= 3 sessions
    assert compute_next_tier(3, completed_sessions=3, latest_overall_score=7.5, candidate_turn_count=6) == 4
    # Tier 4 -> 5 requires >= 8.0 and >= 4 sessions
    assert compute_next_tier(4, completed_sessions=4, latest_overall_score=8.2, candidate_turn_count=6) == 5
    # Caps cleanly at Tier 5
    assert compute_next_tier(5, completed_sessions=10, latest_overall_score=9.5, candidate_turn_count=8) == 5

    # Tier 1-4 returns None voice override; Tier 5 alternates two distinct Aura voices
    assert select_panelist_voice(3, 0) == (None, None)
    r0, v0 = select_panelist_voice(5, 0)
    r1, v1 = select_panelist_voice(5, 1)
    assert r0 != r1
    assert v0 != v1
    assert v0.startswith("aura-") and v1.startswith("aura-")

    # Tier 3+ prompt includes Cold Open mandate + anti-repetition + carry-forward
    block = build_tier_prompt_block({
        "tier": 3,
        "tier_name": "Deep Probe (Cold Open)",
        "cold_open": True,
        "weakest_dimensions": ["answer_precision", "technical_depth"],
        "carry_forward_weaknesses": [
            {"question": "Explain WACC.", "issue": "Bluffed formula"}
        ],
        "recent_question_summaries": ["Walk me through your B.Tech final project."],
    })
    assert "COLD OPEN MANDATE" in block
    assert "Explain WACC." in block
    assert "DO NOT REPEAT THESE" in block
    assert "ANTI-BLUFF RULE" in block


@pytest.mark.asyncio
async def test_iter_sentences_preserves_abbreviations_and_splits_cleanly():
    async def fake_tokens():
        chunks = [
            "Prof. Sharma here, ",
            "let us skip the basics and dive into your project. ",
            "How did you measure ROI? ",
            "Give me exact numbers.",
        ]
        for c in chunks:
            yield c

    sentences = [s async for s in iter_sentences(fake_tokens())]
    assert len(sentences) == 3
    assert sentences[0].startswith("Prof. Sharma here")
    assert sentences[1] == "How did you measure ROI?"
    assert sentences[2] == "Give me exact numbers."


def test_profile_defense_mode_auto_routing():
    experienced_profile = {
        "education": [{"degree": "B.Tech", "field": "CS", "year": "2021", "score": "8.4"}],
        "work_experience": [
            {"role": "Product Analyst", "company": "Razorpay", "duration": "2022 - 2025"}
        ],
    }
    mode_exp = _detect_profile_defense_mode(experienced_profile)
    assert mode_exp["mode"] == "work_ex_business_model"
    assert "Razorpay" in mode_exp["subtitle"]

    fresher_low_acad_profile = {
        "education": [{"degree": "B.Com", "field": "Commerce", "year": "2023", "score": "58%"}],
        "work_experience": [],
    }
    mode_fresh = _detect_profile_defense_mode(fresher_low_acad_profile)
    assert mode_fresh["mode"] == "fresher_gap_acads"
    assert "Low Acads" in mode_fresh["badges"]


def test_phase3_alembic_upgrade_on_fresh_sqlite():
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "fresh_phase3.db")
        env = dict(os.environ)
        env["ALEMBIC_DATABASE_URL"] = f"sqlite+aiosqlite:///{db_path}"
        env["DATABASE_URL"] = f"sqlite+aiosqlite:///{db_path}"
        backend_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
        alembic_bin = os.path.abspath(os.path.join(backend_dir, "..", "venv", "bin", "alembic"))
        proc = subprocess.run(
            [alembic_bin, "upgrade", "head"],
            cwd=backend_dir,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, f"alembic upgrade failed: {proc.stderr}"
        import sqlite3

        conn = sqlite3.connect(db_path)
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        conn.close()
        assert "candidate_skill_state" in tables
        assert "asked_question_history" in tables
        assert "drill_attempts" in tables


def test_temporal_grounding_and_stale_future_sanitizer():
    from datetime import datetime
    from core.llm_provider import _with_temporal_context, get_temporal_grounding_note
    from core.profile_engine import sanitize_stale_future_claims

    note = get_temporal_grounding_note(datetime(2026, 12, 2))
    assert "December 02, 2026" in note
    assert "Year 2026" in note

    grounded = _with_temporal_context("You are an IIM panelist.")
    assert "CURRENT DATE:" in grounded
    # Idempotent: does not double-prepend
    assert _with_temporal_context(grounded).count("CURRENT DATE:") == 1

    now = datetime(2026, 12, 2)
    items = [
        "Upcoming Supple Tek internship (Mar-May 2026)",
        "Overlapping timeline: scheduled work period (Mar 2026\u2011May 2026)",
        "Listed for 2024\u20112026, which appears future\u2011dated — explain?",
        "How does your internship connect to your future role in business analytics?",
        "Why is your internship scheduled for March 2028 already on your resume?",
    ]
    cleaned = sanitize_stale_future_claims(items, now=now)
    assert len(cleaned) == 2
    assert "future role in business analytics" in cleaned[0]
    assert "March 2028" in cleaned[1]


def test_profile_defense_topic_rotation_and_full_profile_prompt_exposure():
    from api.drills import build_profile_defense_angles, select_fresh_defense_angle
    from prompts.interview_prompts import _build_profile_section

    profile = {
        "name": "Test Candidate",
        "education": [{"degree": "BBA", "field": "Finance", "institution": "NMIMS", "year": "2024-2027", "score": "8.9"}],
        "internships": [
            {"role": "Corporate Finance Intern", "company": "Supple Tek Limited", "duration": "Mar 2026 - May 2026"},
            {"role": "Market Analyst Intern", "company": "itmtb Technologies", "duration": "Dec 2024 - Feb 2025"},
            {"role": "Research Intern", "company": "Page21", "duration": "May 2023 - Jul 2023"},
        ],
        "certifications": ["NISM XV Research Analyst", "NISM VIII Equity Derivatives"],
        "extracurriculars": ["Finance Dept. Head, Conoscienza 2025", "TEDx Finance Core Member"],
        "achievements": ["1st / 800 at IIT Kanpur Case Competition", "Finlatics Equity Portfolio +8.43%"],
        "skills": ["Financial Modeling", "Equity Research"],
    }

    angles = build_profile_defense_angles(profile, pressure_points=[
        "Tell us about measurable outcomes at Supple Tek Limited.",
        "How did you apply NISM VIII derivatives knowledge?",
    ])
    categories = {a["category"] for a in angles}
    assert {"academics", "experience", "leadership", "achievements", "mba_motivation"} <= categories

    # If Supple Tek was just grilled, auto-rotate must NOT select Supple Tek again
    recent = ["You are in BBA and highlighted a two-month stint at Supple Tek Limited..."]
    for _ in range(15):
        chosen, avoid = select_fresh_defense_angle(angles, recent_prompts=recent, topic_focus="auto")
        assert "supple tek" not in f"{chosen['label']} {chosen['anchor']}".lower()
        assert len(avoid) == 1

    # Explicit topic focus must honor the requested category
    chosen_lead, _ = select_fresh_defense_angle(angles, recent_prompts=recent, topic_focus="leadership")
    assert chosen_lead["category"] == "leadership"

    # Live interview profile section must expose certifications, leadership, and achievements
    section = _build_profile_section(profile, current_stage="core")
    assert "NISM XV Research Analyst" in section
    assert "Conoscienza 2025" in section
    assert "IIT Kanpur Case Competition" in section
    assert "itmtb Technologies" in section
    assert "Page21" in section
