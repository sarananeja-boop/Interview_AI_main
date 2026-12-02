"""Phase 0 Security, Privacy, Deepgram, and Storage Verification Suite."""

import io
import os
import sqlite3
import sys
from pathlib import Path

import fitz
import docx
import pytest
from pydantic import ValidationError

PROJECT_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from api.auth import _create_token, _hash_password, _verify_password, is_token_revoked, revoke_token
from api.stt_proxy import COMMON_BOOSTS, build_deepgram_ws_url, sanitize_profile_keywords
from api.tts import TTSRequest
from core.profile_engine import extract_text_from_bytes
from core.security import mask_pii_enhanced, scrub_parsed_profile_pii
from core.vector_store import vector_store
from models.user import UserRegister


def _make_sample_pdf_bytes(text: str) -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    pdf_bytes = doc.tobytes()
    doc.close()
    return pdf_bytes


def _make_sample_docx_bytes(text: str) -> bytes:
    document = docx.Document()
    document.add_paragraph(text)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


@pytest.mark.asyncio
async def test_in_memory_resume_extraction_and_magic_bytes():
    pdf_bytes = _make_sample_pdf_bytes("Candidate Education: B.Tech Computer Science 2026")
    extracted_pdf = await extract_text_from_bytes(pdf_bytes, ".pdf")
    assert "B.Tech Computer Science 2026" in extracted_pdf

    docx_bytes = _make_sample_docx_bytes("Work Experience: Product Analyst at Acme Corp")
    extracted_docx = await extract_text_from_bytes(docx_bytes, ".docx")
    assert "Product Analyst at Acme Corp" in extracted_docx

    with pytest.raises(ValueError, match="Invalid PDF"):
        await extract_text_from_bytes(b"NOT_A_PDF", ".pdf")

    with pytest.raises(ValueError, match="Invalid DOCX"):
        await extract_text_from_bytes(b"NOT_A_DOCX", ".docx")

    with pytest.raises(ValueError, match="Legacy .doc"):
        await extract_text_from_bytes(b"anything", ".doc")


def test_no_external_ocr_left_in_backend():
    for py_file in BACKEND_DIR.rglob("*.py"):
        if "tests" in py_file.parts:
            continue
        content = py_file.read_text(encoding="utf-8", errors="ignore")
        assert "ocr.space" not in content.lower(), f"Found ocr.space in {py_file}"
        assert "'helloworld'" not in content and '"helloworld"' not in content, f"Found demo OCR key in {py_file}"


def test_pii_masking_and_profile_scrubbing():
    sample = (
        "Email: jane.doe@example.com | Phone: +91-98765-43210 | Alt: 9876543210 | "
        "Aadhaar: 1234 5678 9012 | PAN: ABCDE1234F | GradYear: 2026 | Score: 99.4"
    )
    masked = mask_pii_enhanced(sample)
    assert "jane.doe@example.com" not in masked
    assert "98765" not in masked
    assert "1234 5678 9012" not in masked
    assert "ABCDE1234F" not in masked
    assert "[EMAIL_REDACTED]" in masked
    assert "[PHONE_REDACTED]" in masked
    assert "[AADHAAR_REDACTED]" in masked
    assert "[PAN_REDACTED]" in masked
    assert "2026" in masked
    assert "99.4" in masked

    parsed = {
        "name": "Jane Doe",
        "email": "jane@example.com",
        "phone": "+91 9876543210",
        "summary": "Contact me at jane@example.com",
    }
    scrubbed = scrub_parsed_profile_pii(parsed)
    assert "email" not in scrubbed
    assert "phone" not in scrubbed
    assert "jane@example.com" not in scrubbed["summary"]


def test_tts_request_validation_blocks_injection_and_oversized_text():
    valid = TTSRequest(text="Hello candidate.", voice="aura-stella-en")
    assert valid.voice == "aura-stella-en"

    with pytest.raises(ValidationError):
        TTSRequest(text="Hello", voice="aura-stella-en&callback=https://evil.example")

    with pytest.raises(ValidationError):
        TTSRequest(text="a" * 1501, voice="aura-stella-en")

    with pytest.raises(ValidationError):
        TTSRequest(text="", voice="aura-stella-en")


def test_stt_keyword_sanitizer_and_no_hardcoded_college():
    for boost in COMMON_BOOSTS:
        assert "symbiosis" not in boost.lower()
        assert "scms" not in boost.lower()

    profile = {
        "name": "Rohan Sharma",
        "work_experience": [{"company": "Supple Tek Private Limited (R&D: 2025)"}],
        "education": [{"institution": "Symbiosis Centre for Management Studies, Pune"}],
    }
    kws = sanitize_profile_keywords(profile)
    assert kws
    for kw in kws:
        word, weight = kw.split(":")
        assert word.isalpha()
        assert " " not in kw
        assert float(weight) > 0

    url = build_deepgram_ws_url(kws)
    assert "wss://api.deepgram.com/v1/listen?" in url
    assert "Symbiosis:1.5" not in url


def test_jwt_revocation_and_bcrypt_72_byte_guard():
    token = _create_token("user-test-123")
    from jose import jwt
    from config import settings

    payload = jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
    assert payload.get("jti")
    assert not is_token_revoked(payload)

    revoke_token(token)
    assert is_token_revoked(payload)

    pw_hash = _hash_password("StrongPass#123")
    assert _verify_password("StrongPass#123", pw_hash)
    assert not _verify_password("A" * 100, pw_hash)

    with pytest.raises(ValidationError):
        UserRegister(email="test@example.com", password="A1#" + "x" * 80, name="Tester")


def test_vector_store_delete_resume():
    temp_id = "test_phase0_delete_resume_id"
    vector_store.index_resume(temp_id, ["temporary resume chunk for deletion test"])
    before = vector_store.resume_col.get(where={"profile_id": temp_id})
    assert len(before["ids"]) == 1

    vector_store.delete_resume(temp_id)
    after = vector_store.resume_col.get(where={"profile_id": temp_id})
    assert len(after["ids"]) == 0


def test_dockerignore_excludes_secrets_and_keeps_alembic():
    dockerignore = (BACKEND_DIR / ".dockerignore").read_text(encoding="utf-8").splitlines()
    entries = {line.strip() for line in dockerignore if line.strip() and not line.strip().startswith("#")}
    assert "google-tts.json" in entries
    assert ".env" in entries
    assert "alembic.ini" not in entries


@pytest.mark.asyncio
async def test_live_storage_privacy_and_orm_decryption():
    # 1. Zero residual files in data/uploads
    uploads_dir = PROJECT_ROOT / "data" / "uploads"
    assert not uploads_dir.exists() or list(uploads_dir.iterdir()) == []

    # 2. Zero plaintext rows in SQLite across encrypted columns
    db_path = PROJECT_ROOT / "data" / "interview.db"
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    prof_rows = cur.execute(
        "SELECT id, raw_text, parsed_profile, strengths, weaknesses, pressure_points, likely_questions FROM profiles"
    ).fetchall()
    active_ids = set()
    for row in prof_rows:
        active_ids.add(row[0])
        for col_val in row[1:]:
            if col_val is not None:
                assert str(col_val).startswith("gAAAAA"), f"Unencrypted profile column on {row[0]}"

    iv_rows = cur.execute(
        "SELECT id, conversation_log, active_state, contradiction_tracker FROM interviews"
    ).fetchall()
    for row in iv_rows:
        for col_val in row[1:]:
            if col_val is not None:
                assert str(col_val).startswith("gAAAAA"), f"Unencrypted interview column on {row[0]}"

    eval_rows = cur.execute(
        "SELECT id, overall_assessment, weak_answers, strengths, panel_perception, candidate_potential FROM evaluations"
    ).fetchall()
    for row in eval_rows:
        for col_val in row[1:]:
            if col_val is not None:
                assert str(col_val).startswith("gAAAAA"), f"Unencrypted evaluation column on {row[0]}"
    conn.close()

    # 3. Zero orphaned profile_ids in ChromaDB
    chroma_data = vector_store.resume_col.get(include=["metadatas"])
    chroma_ids = {m.get("profile_id") for m in (chroma_data.get("metadatas") or []) if m and m.get("profile_id")}
    assert chroma_ids - active_ids == set(), f"Orphaned Chroma profile_ids remain: {chroma_ids - active_ids}"

    # 4. End-to-end SQLAlchemy ORM read verification on encrypted columns
    from db.database import async_session
    from db.tables import Evaluation, Interview, Profile
    from sqlalchemy import select

    async with async_session() as session:
        profiles = (await session.execute(select(Profile))).scalars().all()
        assert len(profiles) == len(prof_rows)
        for p in profiles:
            assert isinstance(p.parsed_profile, dict)

        interviews = (await session.execute(select(Interview))).scalars().all()
        assert len(interviews) == len(iv_rows)
        for iv in interviews:
            assert isinstance(iv.conversation_log, list)

        evaluations = (await session.execute(select(Evaluation))).scalars().all()
        assert len(evaluations) == len(eval_rows)
        for ev in evaluations:
            assert ev.weak_answers is None or isinstance(ev.weak_answers, list)
