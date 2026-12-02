"""
Profile Intelligence Engine.

Handles:
- Resume text extraction (PDF/DOCX)
- LLM-powered structured profile parsing
- Vulnerability analysis (strengths, weaknesses, pressure points)
"""

import io
import logging
import re
from datetime import datetime
from pathlib import Path

from core.llm_provider import llm
from models.profile import ParsedProfile, ProfileIntelligence

logger = logging.getLogger(__name__)


# ──────────────────────────────────────────────────────────────
# Candidate Type Classification (Deterministic — NOT LLM-based)
# ──────────────────────────────────────────────────────────────

# Titles that are NEVER professional experience regardless of duration
_INTERN_KEYWORDS = [
    "intern", "internship", "summer intern", "winter intern",
    "trainee intern", "student intern", "research intern",
]

_STUDENT_KEYWORDS = [
    "campus ambassador", "volunteer", "nss", "ncc",
    "club president", "club member", "student coordinator",
    "event organizer", "college representative", "hackathon",
    "teaching assistant", "student researcher", "student",
]

# Titles that ARE professional experience
_PROFESSIONAL_KEYWORDS = [
    "engineer", "developer", "analyst", "consultant", "associate",
    "executive", "manager", "lead", "architect", "designer",
    "accountant", "scientist", "founder", "co-founder",
    "entrepreneur", "freelance", "contract", "officer",
    "coordinator", "specialist", "director", "head",
    "vice president", "vp", "ceo", "cto", "cfo", "coo",
]

# Trainee programs that count as professional
_PROFESSIONAL_TRAINEE = [
    "management trainee", "graduate trainee",
    "graduate engineer trainee", "get",
]


def _parse_duration_months(duration_str: str) -> float:
    """Best-effort parse of a duration string into months."""
    import re
    duration_str = duration_str.lower().strip()

    # Try "X years Y months" pattern
    years = 0.0
    months = 0.0
    y_match = re.search(r"(\d+\.?\d*)\s*(?:year|yr|y)", duration_str)
    m_match = re.search(r"(\d+\.?\d*)\s*(?:month|mo|m\b)", duration_str)
    if y_match:
        years = float(y_match.group(1))
    if m_match:
        months = float(m_match.group(1))
    if y_match or m_match:
        return years * 12 + months

    # Try "X weeks" pattern
    w_match = re.search(r"(\d+)\s*(?:week|wk|w)", duration_str)
    if w_match:
        return float(w_match.group(1)) / 4.0

    # Try date range "Jan 2022 - Jun 2023"
    date_pattern = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\.?\s*\d{4}"
    dates = re.findall(date_pattern, duration_str)
    if len(dates) >= 2:
        from datetime import datetime
        try:
            start = datetime.strptime(re.sub(r"(\w{3})\w*\.?", r"\1", dates[0]), "%b %Y")
            end = datetime.strptime(re.sub(r"(\w{3})\w*\.?", r"\1", dates[1]), "%b %Y")
            diff = (end.year - start.year) * 12 + (end.month - start.month)
            return max(diff, 0)
        except Exception:
            pass

    return 0.0


def _is_intern_title(role: str) -> bool:
    """Check if a role title is an internship."""
    role_lower = role.lower().strip()
    # Direct keyword match
    for kw in _INTERN_KEYWORDS:
        if kw in role_lower:
            return True
    return False


def _is_student_activity(role: str) -> bool:
    """Check if a role is a student/volunteer activity."""
    role_lower = role.lower().strip()
    for kw in _STUDENT_KEYWORDS:
        if kw in role_lower:
            return True
    return False


def _is_professional_trainee(role: str) -> bool:
    """Check if a trainee role counts as professional."""
    role_lower = role.lower().strip()
    for kw in _PROFESSIONAL_TRAINEE:
        if kw in role_lower:
            return True
    return False


def classify_candidate_type(parsed_profile: dict) -> dict:
    """
    Deterministic classification of candidate as Fresher or Experienced Professional.

    Returns dict with:
        - type: "fresher" or "experienced"
        - confidence: "high", "medium", or "low"
        - reason: explanation string
        - professional_months: total months of professional experience
    """
    work_experience = parsed_profile.get("work_experience", [])
    internships = parsed_profile.get("internships", [])

    professional_months = 0.0
    professional_roles = []
    intern_roles = []
    ambiguous_roles = []

    # Step 1: Classify all work_experience entries
    for entry in work_experience:
        if not isinstance(entry, dict):
            continue
        role = str(entry.get("role", "")).strip()
        company = str(entry.get("company", "")).strip()
        duration = str(entry.get("duration", "")).strip()
        responsibilities = entry.get("responsibilities", [])
        achievements = entry.get("achievements", [])
        months = _parse_duration_months(duration)

        # Check all text fields for intern signals
        all_text = f"{role} {company} {' '.join(responsibilities)} {' '.join(achievements)}".lower()
        has_intern_signal = any(kw in all_text for kw in _INTERN_KEYWORDS)

        if _is_intern_title(role) or has_intern_signal:
            # Internship incorrectly placed in work_experience
            intern_roles.append(role)
        elif _is_student_activity(role):
            # Student activity, skip
            continue
        elif _is_professional_trainee(role):
            # Management/Graduate trainee — counts
            professional_months += months if months > 0 else 6
            professional_roles.append(role)
        else:
            # Check if it has a recognizable professional title
            role_lower = role.lower()
            is_prof = any(kw in role_lower for kw in _PROFESSIONAL_KEYWORDS)

            if is_prof and months >= 6:
                # Clear professional role with substantial duration
                professional_months += months
                professional_roles.append(role)
            elif is_prof and months > 0 and months < 6:
                # Short-duration role with professional title — likely internship
                # (e.g., "Analyst" for 2 months is probably an internship)
                intern_roles.append(role)
            elif is_prof and months == 0:
                # Professional title but no duration info — count cautiously
                ambiguous_roles.append(role)
                professional_months += 3  # conservative
            elif months > 0 and months <= 6:
                # Short duration + no professional title = almost certainly internship
                intern_roles.append(role)
            elif months > 6:
                # Long duration but unrecognized title — probably professional
                ambiguous_roles.append(role)
                professional_months += months
            else:
                # No title match, no duration — default to intern (fresher-first)
                intern_roles.append(role)

    # Step 2: Internships array — NEVER counts
    for entry in internships:
        if isinstance(entry, dict):
            intern_roles.append(str(entry.get("role", "Intern")))

    # Step 3: Decision
    if professional_months >= 6 and len(professional_roles) > 0:
        confidence = "high" if professional_months >= 12 else "medium"
        return {
            "type": "experienced",
            "confidence": confidence,
            "reason": f"{len(professional_roles)} professional role(s) totaling ~{professional_months:.0f} months",
            "professional_months": professional_months,
        }
    elif len(ambiguous_roles) > 0 and professional_months >= 6:
        return {
            "type": "experienced",
            "confidence": "low",
            "reason": f"Ambiguous roles ({', '.join(ambiguous_roles)}) with ~{professional_months:.0f} months",
            "professional_months": professional_months,
        }
    else:
        reason_parts = []
        if intern_roles:
            reason_parts.append(f"{len(intern_roles)} internship(s)")
        if not work_experience and not internships:
            reason_parts.append("no work history")
        elif not professional_roles:
            reason_parts.append("no professional roles found")
        reason = "Fresher: " + ", ".join(reason_parts) if reason_parts else "Fresher: no professional experience"
        return {
            "type": "fresher",
            "confidence": "high",
            "reason": reason,
            "professional_months": professional_months,
        }


# ──────────────────────────────────────────────────────────────
# Comprehensive Candidate Status & Timeline Gap Detection
# ──────────────────────────────────────────────────────────────

_MONTH_MAP = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}


def _parse_date_range(text: str) -> tuple[datetime | None, datetime | None]:
    """Parse start and end datetimes from date string or duration text."""
    if not text:
        return None, None
    text = text.lower().strip()
    now = datetime.now()

    # Shared year: e.g. 'june - july 2023' or 'jun-jul 2023'
    m_shared = re.search(r"([a-z]{3,9})\s*[-–—/]\s*([a-z]{3,9})\s+(\d{4})", text)
    if m_shared:
        m1_str, m2_str, y_str = m_shared.group(1)[:3], m_shared.group(2)[:3], m_shared.group(3)
        if m1_str in _MONTH_MAP and m2_str in _MONTH_MAP:
            y = int(y_str)
            return datetime(y, _MONTH_MAP[m1_str], 1), datetime(y, _MONTH_MAP[m2_str], 28)

    # Full month-year range: e.g. 'mar 2026 - may 2026' or 'jun 2026 - present'
    m_full = re.search(
        r"([a-z]{3,9})\.?\s*(\d{4})\s*[-–—/]\s*(present|current|ongoing|now|[a-z]{3,9}\.?\s*\d{4})",
        text,
    )
    if m_full:
        m1_str, y1_str, end_part = m_full.group(1)[:3], m_full.group(2), m_full.group(3)
        start_dt = datetime(int(y1_str), _MONTH_MAP.get(m1_str, 1), 1) if m1_str in _MONTH_MAP else None
        if any(w in end_part for w in ["present", "current", "ongoing", "now"]):
            return start_dt, now
        m_end = re.search(r"([a-z]{3,9})\.?\s*(\d{4})", end_part)
        if m_end:
            m2_str, y2_str = m_end.group(1)[:3], m_end.group(2)
            end_dt = datetime(int(y2_str), _MONTH_MAP.get(m2_str, 1), 28) if m2_str in _MONTH_MAP else None
            return start_dt, end_dt

    # Year range: '2024-27' or '2023-2025' or '2024 - present'
    m_yr = re.search(r"(\d{4})\s*[-–—/]\s*(present|current|ongoing|now|\d{2,4})", text)
    if m_yr:
        y1 = int(m_yr.group(1))
        end_str = m_yr.group(2)
        if any(w in end_str for w in ["present", "current", "ongoing", "now"]):
            return datetime(y1, 1, 1), now
        if len(end_str) == 2:
            y2 = int(str(y1)[:2] + end_str)
        else:
            y2 = int(end_str)
        # College academic years end around June
        return datetime(y1, 1, 1), datetime(y2, 6, 30)

    # Single year: '2025'
    m_single = re.search(r"\b(19\d{2}|20\d{2})\b", text)
    if m_single:
        y = int(m_single.group(1))
        return datetime(y, 1, 1), datetime(y, 6, 30)

    return None, None


def _is_school_entry(degree: str, institution: str) -> tuple[bool, str]:
    """Check if an education entry corresponds to school (10th/12th)."""
    text = f"{degree} {institution}".lower()
    if any(k in text for k in ["class xii", "class 12", "12th", "hsc", "senior secondary", "intermediate"]):
        return True, "12th"
    if any(k in text for k in ["class x", "class 10", "10th", "ssc", "matriculation", "high school", "secondary school"]):
        return True, "10th"
    return False, ""


def build_candidate_status(profile: dict) -> dict:
    """
    Deterministic candidate background profiler.

    Determines:
    - Status: "student" | "fresh_graduate" | "fresher_with_gap" | "experienced" | "unknown"
    - Highest degree details, ongoing status, and graduation timeline
    - Correct partition of roles into student_roles (internships) vs fulltime_roles
    - Timeline gaps: drop year (pre-UG), post-graduation gap, between-job gaps
    """
    parsed = profile.get("parsed_profile", profile)
    education = parsed.get("education", [])
    raw_work = parsed.get("work_experience", [])
    raw_internships = parsed.get("internships", [])
    now = datetime.now()

    # 1. Parse Education
    college_entries = []
    xii_year = None
    x_year = None

    for edu in education:
        if not isinstance(edu, dict):
            continue
        degree = str(edu.get("degree", "")).strip()
        inst = str(edu.get("institution", "")).strip()
        year_str = str(edu.get("year", "")).strip()
        is_sch, sch_type = _is_school_entry(degree, inst)
        s_dt, e_dt = _parse_date_range(year_str)

        if is_sch:
            if sch_type == "12th" and e_dt:
                xii_year = e_dt.year
            elif sch_type == "10th" and e_dt:
                x_year = e_dt.year
        else:
            college_entries.append({
                "entry": edu,
                "degree": degree,
                "institution": inst,
                "field": edu.get("field", ""),
                "score": edu.get("score", ""),
                "year_str": year_str,
                "start_dt": s_dt,
                "end_dt": e_dt,
            })

    highest_degree = None
    grad_end_dt = None
    grad_start_dt = None
    is_ongoing = False

    if college_entries:
        dated_college = [c for c in college_entries if c["end_dt"]]
        if dated_college:
            highest_degree = max(dated_college, key=lambda c: c["end_dt"])
        else:
            highest_degree = college_entries[0]

        grad_end_dt = highest_degree.get("end_dt")
        grad_start_dt = highest_degree.get("start_dt")
        y_text = highest_degree.get("year_str", "").lower()

        if grad_end_dt and grad_end_dt > now:
            is_ongoing = True
        elif any(w in y_text for w in ["pursuing", "present", "ongoing", "expected"]):
            is_ongoing = True

    # 2. Partition all candidate experience into student vs fulltime
    all_raw_roles = []
    for w in raw_work:
        if isinstance(w, dict):
            item = dict(w)
            item["_origin"] = "work_experience"
            all_raw_roles.append(item)
    for i in raw_internships:
        if isinstance(i, dict):
            item = dict(i)
            item["_origin"] = "internships"
            all_raw_roles.append(item)

    student_roles = []
    fulltime_roles = []
    professional_months = 0.0

    for role_item in all_raw_roles:
        role = str(role_item.get("role", "")).strip()
        comp = str(role_item.get("company", "")).strip()
        dur = str(role_item.get("duration", "")).strip()
        s_dt, e_dt = _parse_date_range(dur)
        months = _parse_duration_months(dur)
        all_text = f"{role} {comp}".lower()

        # Check if role occurred while studying in college
        is_during_college = False
        if is_ongoing:
            is_during_college = True
        elif grad_end_dt and e_dt and e_dt <= grad_end_dt:
            is_during_college = True
        elif grad_end_dt and s_dt and s_dt <= grad_end_dt:
            is_during_college = True

        is_intern_signal = (
            role_item["_origin"] == "internships"
            or _is_intern_title(role)
            or any(kw in all_text for kw in _INTERN_KEYWORDS)
            or (months > 0 and months < 6 and is_during_college)
            or is_during_college
        )

        role_summary = {
            "role": role or "Intern",
            "company": comp,
            "duration": dur,
            "months": months,
            "start_dt": s_dt,
            "end_dt": e_dt,
        }

        if is_intern_signal or is_during_college:
            student_roles.append(role_summary)
        else:
            if months >= 6 or any(kw in role.lower() for kw in _PROFESSIONAL_KEYWORDS):
                fulltime_roles.append(role_summary)
                professional_months += months if months > 0 else 6.0
            else:
                student_roles.append(role_summary)

    # 3. Detect Timeline Gaps (>= 6 months)
    gaps = []

    # a) Pre-graduation drop year (12th to college start)
    if xii_year and grad_start_dt:
        diff_years = grad_start_dt.year - xii_year
        if diff_years >= 2:
            gap_months = diff_years * 12
            gaps.append({
                "type": "pre_graduation_drop",
                "from": f"Class XII ({xii_year})",
                "to": f"College Start ({grad_start_dt.year})",
                "months": gap_months,
                "description": f"{diff_years}-year academic gap between Class XII ({xii_year}) and Undergrad admission ({grad_start_dt.year})",
            })

    # b) Post-graduation career gap
    if not is_ongoing and grad_end_dt:
        if fulltime_roles:
            first_job_start = min([r["start_dt"] for r in fulltime_roles if r["start_dt"]], default=None)
            if first_job_start and first_job_start > grad_end_dt:
                diff_mo = (first_job_start.year - grad_end_dt.year) * 12 + (first_job_start.month - grad_end_dt.month)
                if diff_mo >= 6:
                    gaps.append({
                        "type": "post_graduation",
                        "from": f"Graduation ({grad_end_dt.strftime('%b %Y')})",
                        "to": f"First Job ({first_job_start.strftime('%b %Y')})",
                        "months": diff_mo,
                        "description": f"{diff_mo}-month gap between graduation ({grad_end_dt.strftime('%b %Y')}) and first job",
                    })
        else:
            diff_mo = (now.year - grad_end_dt.year) * 12 + (now.month - grad_end_dt.month)
            if diff_mo >= 6:
                gaps.append({
                    "type": "post_graduation",
                    "from": f"Graduation ({grad_end_dt.strftime('%b %Y')})",
                    "to": f"Present ({now.strftime('%b %Y')})",
                    "months": diff_mo,
                    "description": f"{diff_mo}-month career gap since graduation ({grad_end_dt.strftime('%b %Y')}) with no full-time employment",
                })

    # c) Between-jobs gap
    if len(fulltime_roles) >= 2:
        sorted_roles = sorted([r for r in fulltime_roles if r["start_dt"] and r["end_dt"]], key=lambda r: r["start_dt"])
        for idx in range(len(sorted_roles) - 1):
            end_prev = sorted_roles[idx]["end_dt"]
            start_next = sorted_roles[idx + 1]["start_dt"]
            if start_next > end_prev:
                diff_mo = (start_next.year - end_prev.year) * 12 + (start_next.month - end_prev.month)
                if diff_mo >= 6:
                    gaps.append({
                        "type": "between_jobs",
                        "from": f"{sorted_roles[idx]['company']} ({end_prev.strftime('%b %Y')})",
                        "to": f"{sorted_roles[idx + 1]['company']} ({start_next.strftime('%b %Y')})",
                        "months": diff_mo,
                        "description": f"{diff_mo}-month employment gap between {sorted_roles[idx]['company']} and {sorted_roles[idx + 1]['company']}",
                    })

    # 4. Status Decision
    if is_ongoing:
        status = "student"
    elif professional_months >= 6 and len(fulltime_roles) > 0:
        status = "experienced"
    elif grad_end_dt:
        months_since_grad = (now.year - grad_end_dt.year) * 12 + (now.month - grad_end_dt.month)
        if months_since_grad >= 6 and not fulltime_roles:
            status = "fresher_with_gap"
        else:
            status = "fresh_graduate"
    else:
        status = "unknown"

    deg_label = ""
    if highest_degree:
        deg_label = f"{highest_degree['degree']} in {highest_degree.get('field', '')} from {highest_degree['institution']}"
        if highest_degree.get("year_str"):
            deg_label += f" ({highest_degree['year_str']})"

    return {
        "status": status,
        "highest_degree": deg_label,
        "graduation": {
            "end_year": grad_end_dt.year if grad_end_dt else None,
            "start_year": grad_start_dt.year if grad_start_dt else None,
            "ongoing": is_ongoing,
        },
        "fulltime_roles": fulltime_roles,
        "student_roles": student_roles,
        "professional_months": professional_months,
        "gaps": gaps,
    }


async def extract_text_from_bytes(content: bytes, ext: str) -> str:
    """Extract text strictly in memory from PDF, DOCX, or TXT bytes.

    Never writes uploaded candidate resumes to disk and never transmits
    documents to external third-party OCR services.
    """
    ext = ext.lower().strip()
    if ext == ".pdf":
        if not content.startswith(b"%PDF-"):
            raise ValueError("Invalid PDF file header.")
        return _extract_pdf_bytes(content)
    elif ext == ".docx":
        if not content.startswith(b"PK\x03\x04"):
            raise ValueError("Invalid DOCX file header.")
        return _extract_docx_bytes(content)
    elif ext == ".doc":
        raise ValueError("Legacy .doc format is not supported. Please convert to .docx or .pdf.")
    elif ext == ".txt":
        return content.decode("utf-8", errors="replace").strip()
    else:
        raise ValueError(f"Unsupported file format: {ext}")


async def extract_text_from_file(file_path: str) -> str:
    """Thin wrapper over extract_text_from_bytes for local file paths."""
    path = Path(file_path)
    return await extract_text_from_bytes(path.read_bytes(), path.suffix)


def _extract_pdf_bytes(content: bytes) -> str:
    """Extract selectable text from PDF bytes using PyMuPDF (in memory)."""
    import fitz  # PyMuPDF

    text_parts = []
    with fitz.open(stream=content, filetype="pdf") as doc:
        for page in doc:
            text_parts.append(page.get_text())

    return "\n".join(text_parts).strip()


def _extract_docx_bytes(content: bytes) -> str:
    """Extract text from DOCX bytes including tables (in memory)."""
    try:
        import docx
    except ImportError as exc:
        raise RuntimeError("python-docx is required to parse .docx resumes.") from exc

    doc = docx.Document(io.BytesIO(content))
    text_parts = []
    for p in doc.paragraphs:
        if p.text.strip():
            text_parts.append(p.text.strip())
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                if cell.text.strip():
                    text_parts.append(cell.text.strip())
    return "\n".join(text_parts).strip()


async def parse_profile(raw_text: str) -> dict:
    """
    Use LLM to extract structured profile from resume text.
    Returns a ParsedProfile dict.
    """
    system_prompt = """You are a precise resume parsing engine for IIM MBA admission interviews.

Extract ALL relevant information from the candidate's resume into the structured JSON format.

EXTRACTION RULES:
- Extract EVERY education entry — 10th, 12th, graduation, post-graduation. Include degree, field of study, institution name, year of passing, and score (CGPA or percentage). Do NOT leave institution or field empty if it's mentioned anywhere in the resume.
- Extract full-time work experience ONLY under "work_experience". Include company, role, duration, responsibilities, and achievements.
- Extract internships SEPARATELY under "internships" — NOT under work_experience. Internships are student-level work placements or ANY roles held while the candidate was still enrolled in college/undergrad (even if titled "Corporate Finance", "Analyst", "R&D", etc. and regardless of duration). Full-time work experience is ONLY post-graduation full-time employment.
- Extract skills, certifications, hobbies, extracurriculars, and achievements
- If CAT score is mentioned, extract it. If NOT mentioned, leave it as empty string — do NOT flag its absence.
- If career goals or MBA motivation is stated, extract it. If NOT mentioned, leave as empty string.
- If information is not present in the resume, leave the field empty or as an empty list
- Do NOT fabricate or infer information that isn't in the resume
- Read the ENTIRE resume carefully. Many resumes list education at the bottom — make sure you don't miss it.
"""

    result = await llm.generate(
        system_prompt=system_prompt,
        user_message=f"Parse this resume:\n\n{raw_text}",
        schema=ParsedProfile,
        temperature=0.1,  # Low temperature for precise extraction
    )

    return result if isinstance(result, dict) else result.model_dump() if hasattr(result, 'model_dump') else result


def sanitize_stale_future_claims(items: list[str] | None, now: datetime | None = None) -> list[str]:
    """
    Filter out LLM-hallucinated 'future-dated / scheduled / upcoming' timeline accusations
    when the referenced date is actually on or before `now` (caused by model training cutoff).
    Preserves legitimate forward-looking career questions (e.g., 'your future role in consulting').
    """
    if not items:
        return []
    dt = now or datetime.now()
    future_date_markers = (
        "in the future",
        "future-dated",
        "future dated",
        "future experience",
        "future work",
        "future entry",
        "future date",
        "scheduled for",
        "scheduled work",
        "scheduled internship",
        "upcoming ",
        "hasn't happened yet",
        "has not happened yet",
        "unverified, future",
        "unverified future",
    )
    cleaned: list[str] = []
    for raw in items:
        text = str(raw).strip()
        if not text:
            continue
        # Normalize unicode hyphens/dashes (e.g. U+2011 non-breaking hyphen)
        normalized = re.sub(r"[\u2010-\u2015\u2212]", "-", text)
        low = normalized.lower()
        if any(m in low for m in future_date_markers):
            years = [int(y) for y in re.findall(r"\b(20\d{2})\b", normalized)]
            s_dt, e_dt = _parse_date_range(normalized)
            is_false_future = False
            if s_dt and s_dt <= dt:
                is_false_future = True
            elif e_dt and e_dt <= dt:
                is_false_future = True
            elif years and min(years) <= dt.year:
                is_false_future = True
            elif not years and ("future-dated" in low or "future work" in low or "future entry" in low):
                is_false_future = True
            if is_false_future:
                logger.info(f"Filtered stale/hallucinated future-date claim: {text[:120]}")
                continue
        cleaned.append(text)
    return cleaned


async def analyze_profile(parsed_profile: dict) -> dict:
    """
    Use LLM to generate intelligence report: strengths, weaknesses,
    pressure points, and likely panel questions.
    """
    import json

    status_info = build_candidate_status(parsed_profile)
    status_type = status_info.get("status", "unknown")
    prof_months = status_info.get("professional_months", 0.0)
    today_str = datetime.now().strftime("%B %d, %Y")

    system_prompt = f"""You are a senior IIM interview panel preparation system.
TODAY'S REAL DATE IS: {today_str}.
Any month or year on or before {today_str} is ALREADY IN THE PAST OR PRESENT (completed/ongoing) — NEVER flag it as a "future" or "scheduled" entry or timeline discrepancy!

Given a candidate's parsed profile, generate a comprehensive intelligence report.

CRITICAL RULES — READ BEFORE ANALYZING:
1. FRESHER vs EXPERIENCED: Candidate background is verified as '{status_type.upper()}'.
   - If 'student', 'fresh_graduate', or 'fresher_with_gap': The candidate is a fresher / college student. Any short-term roles or internships completed during college are student learning experiences, NOT full-time corporate employment. Do NOT criticize a student/fresher for 'lack of full-time work experience' or accuse them of pausing a career.
   - If 'experienced': The candidate has ~{prof_months:.0f} months of verified full-time professional experience.
2. DO NOT flag the absence of CAT score, target IIM list, or admission test scores as a weakness. These are NEVER included in resumes. That's not how resumes work.
3. DO NOT flag the absence of career goals unless the candidate explicitly wrote vague or contradictory goals. If the field is simply empty, ignore it — resumes often don't include career goal statements.
4. Every pressure point MUST reference something the candidate ACTUALLY wrote. Do not invent hypothetical gaps. If the resume says they interned somewhere, probe that internship. If their CGPA is low, probe that. But don't say "unexplained future work entry" when it's clearly an internship.
5. INTERNSHIPS listed separately from work_experience are clearly labeled as internships. Treat them as student-level learning experiences, NOT as unexplained job entries.

WHAT TO ANALYZE:
1. STRENGTHS: What the panel might acknowledge or find impressive based on ACTUAL resume content. **High scores (≥80% or ≥8.0 CGPA) are strengths, NOT pressure points.**
2. WEAKNESSES: Real gaps or inconsistencies PRESENT in the data (low scores, skill mismatches, career gaps between dated entries)
3. PRESSURE POINTS: Specific areas where the panel can create maximum pressure based on what the candidate ACTUALLY claims. **These must be actionable interview questions**, not abstract commentary. Each pressure point should be phrased as a specific question the panel would ask.
4. LIKELY QUESTIONS: 10-15 specific questions the panel would likely ask THIS candidate based on their actual background
5. CAREER TRANSITION RISKS: ONLY if the candidate has work experience in one field and is switching to another
6. TECHNICAL DEEP DIVES: Specific technical areas to probe based on their stated skills and academic background

EXAMPLES OF GOOD PRESSURE POINTS (based on actual data):
- "With a CGPA of 6.8, how do you justify this lower score and reassure the panel about your academic rigor?"
- "Regarding your internship at [Company], what were the specific measurable outcomes of your work, and how did you add tangible business value?"
- "You claim leadership in [Activity] — can you provide specific examples of difficult decisions you made and their impact?"

EXAMPLES OF BAD PRESSURE POINTS (DO NOT generate these):
- "Explaining the BBA 92% score – why it is not 100%" ← High scores are strengths, not pressure points
- "Absence of CAT score" ← Never on resumes
- "No target IIM list" ← Never on resumes
- "Unexplained future work entry" ← That's an internship, not unexplained
- "Lack of full-time work experience" ← Normal for a fresher

Be ruthless but FAIR. Only probe what's actually there.
"""

    status_summary = {
        "candidate_status": status_type,
        "highest_degree": status_info.get("highest_degree", ""),
        "fulltime_experience_months": prof_months,
        "student_roles_count": len(status_info.get("student_roles", [])),
        "detected_gaps": [g.get("description", "") for g in status_info.get("gaps", [])],
    }

    result = await llm.generate(
        system_prompt=system_prompt,
        user_message=f"Candidate Background Analysis:\n{json.dumps(status_summary, indent=2)}\n\nParsed Profile:\n{json.dumps(parsed_profile, indent=2)}",
        schema=ProfileIntelligence,
        temperature=0.3,
    )

    data = result if isinstance(result, dict) else result.model_dump() if hasattr(result, 'model_dump') else result

    # Robust flattening in case the LLM returned the schema structure itself
    flat = {}
    source = data.get("properties", data) if isinstance(data, dict) else {}
    for key in ["strengths", "weaknesses", "pressure_points", "likely_questions", "career_transition_risks", "technical_deep_dives"]:
        val = source.get(key, [])
        if isinstance(val, dict):
            if "items" in val:
                flat[key] = val["items"]
            elif "default" in val:
                flat[key] = val["default"]
            else:
                flat[key] = []
        elif isinstance(val, list):
            flat[key] = val
        else:
            flat[key] = []

    flat["weaknesses"] = sanitize_stale_future_claims(flat.get("weaknesses", []))
    flat["pressure_points"] = sanitize_stale_future_claims(flat.get("pressure_points", []))
    return flat
