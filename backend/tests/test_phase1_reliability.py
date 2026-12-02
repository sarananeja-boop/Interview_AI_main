"""Phase 1 Reliability, Calibration, Migration, Cooldown, and LLM Routing Tests."""

import asyncio
import os
import sqlite3
import subprocess
import sys
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from core.circuit_breaker import CircuitBreaker, CircuitOpenError
from core.interview_engine import interview_engine
from core.llm_provider import (
    GROQ_SAFE_INPUT_TOKEN_LIMIT,
    LLMProvider,
    _estimate_payload_tokens,
    _strip_think_blocks,
)
from core.memory_engine import InterviewMemory, create_session, delete_session
from core.scoring_engine import (
    DELIVERY_DIMENSIONS,
    SCORING_DIMENSIONS,
    SUBSTANCE_DIMENSIONS,
    _is_evaluation_critically_incomplete,
    _validate_and_repair_evaluation,
    compute_weighted_overall_score,
    evaluate_interview,
)


@pytest.mark.asyncio
async def test_minimum_turn_guard_blocks_llm_fabrication():
    with patch("core.scoring_engine.llm.generate_eval", new_callable=AsyncMock) as mock_eval:
        # 0 candidate answers
        res0 = await evaluate_interview(
            conversation_log=[{"role": "interviewer", "content": "Hello", "turn_number": 1, "stage": "warmup"}],
            profile={},
            memory_state={},
        )
        assert res0["overall_score"] == 0.0
        assert len(res0["dimension_scores"]) == 12
        assert all(d["score"] == 0.0 for d in res0["dimension_scores"])
        assert mock_eval.call_count == 0

        # 1 candidate answer
        res1 = await evaluate_interview(
            conversation_log=[
                {"role": "interviewer", "content": "Hello", "turn_number": 1, "stage": "warmup"},
                {"role": "candidate", "content": "Hi there", "turn_number": 2, "stage": "warmup"},
            ],
            profile={},
            memory_state={},
        )
        assert res1["overall_score"] == 0.0
        assert mock_eval.call_count == 0


def test_deterministic_weighted_overall_score_and_no_5_fabrication():
    # Substance dims = 8.0 (weight 1.5), Delivery dims = 4.0 (weight 1.0)
    # Expected = (6 * 8.0 * 1.5 + 6 * 4.0 * 1.0) / (6 * 1.5 + 6 * 1.0) = (72 + 24) / 15 = 6.4
    dims = [
        {"dimension": d, "score": 8.0 if d in SUBSTANCE_DIMENSIONS else 4.0, "reasoning": "ok"}
        for d in SCORING_DIMENSIONS
    ]
    assert compute_weighted_overall_score(dims) == 6.4

    raw_eval = {
        "dimension_scores": dims,
        "overall_score": 9.9,  # Wrong LLM arithmetic must be overwritten deterministically
        "overall_assessment": "Solid structured responses with some delivery hesitation.",
        "weak_answers": [{"turn_number": 2, "original": "x", "issue": "y", "suggested_rewrite": "z"}],
        "strengths": [{"turn_number": 4, "original": "a", "strength": "b", "impact": "c"}],
        "improvement_plan": ["1", "2", "3", "4", "5"],
        "panel_perception": "Strong analytical candidate who needs polish.",
        "candidate_potential": "High upside with structured delivery practice.",
    }
    repaired, _ = _validate_and_repair_evaluation(raw_eval)
    assert repaired["overall_score"] == 6.4

    # Missing dimensions must NOT fabricate 5.0 and must trigger critically_incomplete (<10 present)
    partial_eval = {
        "dimension_scores": dims[:7],
        "overall_score": 8.0,
        "weak_answers": [{"turn_number": 2, "original": "x", "issue": "y", "suggested_rewrite": "z"}],
        "strengths": [],
        "improvement_plan": ["1", "2", "3", "4", "5"],
    }
    repaired_partial, _ = _validate_and_repair_evaluation(partial_eval)
    assert _is_evaluation_critically_incomplete(repaired_partial) is True
    missing_scores = [d["score"] for d in repaired_partial["dimension_scores"][7:]]
    assert all(s == 0.0 for s in missing_scores)


@pytest.mark.asyncio
async def test_circuit_breaker_and_groq_tpm_guard_and_think_stripper():
    cb = CircuitBreaker(failure_threshold=3, recovery_timeout=60.0, name="test_cb")

    async def always_fail():
        raise RuntimeError("boom")

    for _ in range(3):
        with pytest.raises(RuntimeError):
            await cb.call(always_fail)

    with pytest.raises(CircuitOpenError):
        await cb.call(always_fail)

    # Unclosed <think> block stripped cleanly
    assert _strip_think_blocks("<think>internal chain of thought without end") == ""
    assert _strip_think_blocks("<think>reasoning</think>Final answer.") == "Final answer."

    # Large payload (> 5200 estimated tokens) skips Groq free tier directly to OpenRouter
    provider = LLMProvider()
    big_payload = {"messages": [{"role": "user", "content": "x" * ((GROQ_SAFE_INPUT_TOKEN_LIMIT + 500) * 4)}]}
    assert _estimate_payload_tokens(big_payload) > GROQ_SAFE_INPUT_TOKEN_LIMIT

    with (
        patch.object(provider, "_make_groq_request", new_callable=AsyncMock) as mock_groq,
        patch.object(
            provider,
            "_make_openrouter_request",
            new_callable=AsyncMock,
            return_value={"choices": [{"message": {"content": "ok"}}]},
        ) as mock_or,
    ):
        res = await provider._make_request(big_payload)
        assert res["choices"][0]["message"]["content"] == "ok"
        assert mock_groq.call_count == 0
        assert mock_or.call_count == 1


@pytest.mark.asyncio
async def test_phone_interjection_cooldown_and_transcript_logging_and_memory_roundtrip():
    iid = "test_phase1_cooldown_session"
    mem = create_session(iid, {"name": "Test Candidate"})
    try:
        # First phone violation fires interjection AND logs it to conversation_log
        r1 = await interview_engine.process_telemetry(
            interview_id=iid,
            interim_text="",
            stutter_count=0,
            mumbling=False,
            vision_metrics={"phone_violation": True, "tab_switch_count": 2, "paste_detected": True},
        )
        assert r1["should_interject"] is True
        assert any("[INTERRUPTED]:" in t["content"] for t in mem.conversation_log)

        # Second phone violation within 60s cooldown does NOT spam interjection
        r2 = await interview_engine.process_telemetry(
            interview_id=iid,
            interim_text="",
            stutter_count=0,
            mumbling=False,
            vision_metrics={"phone_violation": True, "tab_switch_count": 1, "paste_detected": False},
        )
        assert r2["should_interject"] is False

        agg = mem.get_aggregated_vision_metrics()
        assert agg is not None
        assert agg["phone_violation"] is True
        assert agg["tab_switch_count"] == 3
        assert agg["paste_detected"] is True

        # Round-trip serialization preserves cooldown timestamps
        serialized = mem.to_dict()
        restored = InterviewMemory.from_dict(iid, serialized, {"name": "Test Candidate"})
        assert restored._last_phone_interjection_ts == mem._last_phone_interjection_ts
        assert len(restored.conversation_log) == len(mem.conversation_log)
    finally:
        delete_session(iid)


def test_alembic_upgrade_head_on_fresh_sqlite_db(tmp_path: Path):
    fresh_db = tmp_path / "fresh_alembic_test.db"
    env = dict(os.environ)
    env["ALEMBIC_DATABASE_URL"] = f"sqlite+aiosqlite:///{fresh_db}"

    proc = subprocess.run(
        [str(PROJECT_ROOT / "venv" / "bin" / "alembic"), "upgrade", "head"],
        cwd=str(BACKEND_DIR),
        env=env,
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0, f"Alembic upgrade failed: {proc.stderr}"

    conn = sqlite3.connect(fresh_db)
    prof_cols = {r[1] for r in conn.execute("PRAGMA table_info(profiles)").fetchall()}
    eval_cols = {r[1] for r in conn.execute("PRAGMA table_info(evaluations)").fetchall()}
    ver = conn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
    conn.close()

    assert ver == "a8c4e91f02b3"
    assert "persona_name" in prof_cols
    assert "high_risk_areas" in eval_cols


@pytest.mark.asyncio
async def test_swot_newest_first_high_risk_areas_and_excludes_zero_score(tmp_path: Path):
    from datetime import datetime, timedelta, timezone
    from types import SimpleNamespace
    from api.profile import get_profile_analytics

    t0 = datetime(2026, 1, 1, tzinfo=timezone.utc)
    older_iv = SimpleNamespace(id="iv1", started_at=t0, target_iim="IIM-A", panel_config={"persona": "iim_a"})
    older_ev = SimpleNamespace(
        overall_score=4.0,
        dimension_scores=[{"dimension": "confidence", "score": 4.0}],
        strengths=[{"strength": "Old strength from session 1"}],
        weak_answers=[{"issue": "Old weakness from session 1"}],
        improvement_plan=["Old plan item"],
        high_risk_areas=["Old threat"],
    )
    newer_iv = SimpleNamespace(id="iv2", started_at=t0 + timedelta(days=5), target_iim="IIM-A", panel_config={"persona": "iim_a"})
    newer_ev = SimpleNamespace(
        overall_score=8.0,
        dimension_scores=[{"dimension": "confidence", "score": 8.0}],
        strengths=[{"strength": "Newest strength from session 2"}],
        weak_answers=[{"issue": "Newest weakness from session 2"}],
        improvement_plan=["Newest plan item"],
        high_risk_areas=["Macroeconomics depth gap"],
    )
    abandoned_iv = SimpleNamespace(id="iv3", started_at=t0 + timedelta(days=6), target_iim="IIM-A", panel_config={"persona": "iim_a"})
    abandoned_ev = SimpleNamespace(
        overall_score=0.0,
        dimension_scores=[{"dimension": "confidence", "score": 0.0}],
        strengths=[],
        weak_answers=[],
        improvement_plan=["Complete full session"],
        high_risk_areas=[],
    )

    class _FakeResult:
        def __init__(self, scalar=None, rows=None):
            self._scalar = scalar
            self._rows = rows or []

        def scalar_one_or_none(self):
            return self._scalar

        def all(self):
            return self._rows

    class _FakeDB:
        def __init__(self):
            self.calls = 0

        async def execute(self, _stmt):
            self.calls += 1
            if self.calls == 1:
                return _FakeResult(scalar=SimpleNamespace(id="p1", user_id="u1"))
            return _FakeResult(rows=[(older_iv, older_ev), (newer_iv, newer_ev), (abandoned_iv, abandoned_ev)])

    res = await get_profile_analytics("p1", user=SimpleNamespace(id="u1"), db=_FakeDB())
    # Median ignores 0.0 abandoned session -> median([4.0, 8.0]) == 6.0
    assert res["median_score"] == 6.0
    assert res["dimension_averages"]["confidence"] == 6.0
    # SWOT is newest-first and populates threats from high_risk_areas
    assert res["swot"]["strengths"][0] == "Newest strength from session 2"
    assert res["swot"]["weaknesses"][0] == "Newest weakness from session 2"
    assert res["swot"]["threats"][0] == "Macroeconomics depth gap"
