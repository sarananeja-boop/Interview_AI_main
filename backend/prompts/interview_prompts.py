"""
Dynamic interview prompt assembly.

Builds the full system prompt by layering:
  PERSONA + BEHAVIORAL_RULES + PROFILE_CONTEXT + MEMORY_STATE + STAGE_INSTRUCTIONS
"""

import json
from datetime import datetime


def build_interview_system_prompt(
    persona_prompt: str,
    profile_context: dict,
    memory_state: dict,
    current_stage: str,
    pressure_level: float,
    topic_coverage: str = "",
    retrieved_questions: list[str] | None = None,
    resume_context: list[str] | None = None,
    current_affairs_context: dict | None = None,
    hometown_context: dict | None = None,
    interests: list[str] | None = None,
    cross_session_context: dict | None = None,
) -> str:
    """
    Assemble the full system prompt for the interview engine.

    This is the core prompt engineering — every component matters.
    """
    from core.progression_engine import build_tier_prompt_block

    is_cold_open = bool((cross_session_context or {}).get("cold_open"))

    # --- Profile Context ---
    profile_section = _build_profile_section(
        profile_context,
        current_stage=current_stage,
        cold_open=is_cold_open,
    )

    # --- Progression Tier & Cross-Session Directive ---
    tier_section = build_tier_prompt_block(cross_session_context)

    # --- Memory State ---
    memory_section = _build_memory_section(memory_state)

    # --- Stage Instructions ---
    stage_section = _build_stage_instructions(
        current_stage,
        pressure_level,
        cold_open=is_cold_open,
    )

    # --- Retrieved Questions (RAG) ---
    rag_section = ""
    if retrieved_questions:
        rag_lines = "\n".join(f"  {i+1}. \"{q}\"" for i, q in enumerate(retrieved_questions))
        rag_section = f"""
{topic_coverage}

QUESTIONS FOR THIS TURN:
{rag_lines}
"""
        if current_stage != "warmup":
            rag_section += """
QUESTION STRATEGY:
- The Questions 1-3 above are from DIFFERENT topic categories retrieved from our historical IIM database.
- IMPORTANT: DO NOT just copy-paste these questions verbatim. Use them as INSPIRATION to craft your OWN unique, highly unpredictable questions of the exact same flavor and difficulty. Adapt them dynamically based on the candidate's specific background.
- Optional Question 4 is a contextual follow-up related to what the candidate just said.
- TOPIC DIVERSITY RULE: 
  - Ensure the interview is diverse. Do not exclusively ask situational or "out of the blue" questions. Balance them with direct questions about their academics, work experience, current affairs, and resume context.
  - If the TOPIC COVERAGE above says "YOU MUST SWITCH NOW", smoothly transition to a completely different domain (e.g., from academics to current affairs).
- FOLLOW-UP RULE: 
  - If the candidate gives a vague, incomplete, or evasive answer, you MUST ask a direct follow-up pressing them for specifics (e.g., numbers, examples). Do NOT just point out the mistake and pivot.
  - If the candidate gives a GOOD or THOUGHTFUL answer, ACKNOWLEDGE IT briefly, and then you may ask a second-level follow-up to test the limits of their knowledge, or smoothly transition to a related topic. A natural conversation requires responding to what they just said.
"""

    # --- Resume Context (RAG) ---
    resume_section = ""
    if resume_context:
        resume_lines = "\n".join(f"  - \"{chunk}\"" for chunk in resume_context)
        resume_section = f"""
SPECIFIC RESUME CONTEXT (Extracted from Candidate's uploaded resume based on recent answers):
{resume_lines}
Use this context to cross-question or verify candidate claims.
"""

    # --- Assemble ---
    current_date = datetime.now().strftime("%B %d, %Y")

    # --- Current Affairs Context ---
    ca_section = ""
    if current_affairs_context:
        headlines = current_affairs_context.get("headlines", [])
        hot_topics = current_affairs_context.get("hot_topics", [])
        iim_questions = current_affairs_context.get("iim_questions", [])
        if headlines or hot_topics or iim_questions:
            ca_lines = []
            for h in headlines[:8]:
                ca_lines.append(f"  - {h.get('title', '')} ({h.get('source', 'News')}, {h.get('date', 'recent')})")
            topics_str = ", ".join(hot_topics[:5]) if hot_topics else ""
            iim_q_str = chr(10).join(f"  - {q}" for q in iim_questions) if iim_questions else "None available."
            
            ca_section = f"""
CURRENT AFFAIRS CONTEXT (Today: {current_date}):
Use these REAL, RECENT headlines to ask timely and relevant questions. 
Pick headlines that connect to the candidate's profile, interests, or hometown.
60% of your current affairs questions should reference these real headlines.
40% can be from the pre-loaded question bank.

Recent Headlines:
{chr(10).join(ca_lines)}

Trending Topics: {topics_str}

RECENT IIM INTERVIEW QUESTIONS ON CANDIDATE'S INTERESTS:
{iim_q_str}
CRITICAL INSTRUCTION: Use these exact questions (or variations of them) when interviewing the candidate on their interests.

IMPORTANT: When asking about current affairs, formulate your OWN question based on these headlines.
Don't just read out the headline. Relate it to the candidate's profile or ask for their analysis.
"""

    # --- Hometown Intelligence ---
    hometown_section = ""
    if hometown_context and hometown_context.get("city"):
        ctx = hometown_context
        hometown_section = f"""
CANDIDATE HOMETOWN CONTEXT:
  City: {ctx.get('city', 'Unknown')}, State: {ctx.get('state', 'Unknown')}
  Chief Minister: {ctx.get('cm', 'Unknown')} | Governor: {ctx.get('governor', 'Unknown')}
  Lok Sabha MP / MLA Data: {ctx.get('mp', 'Unknown')} | {ctx.get('mla', 'Unknown')}
  Major Industries: {ctx.get('major_industries', 'Unknown')}
  Famous Landmarks: {ctx.get('famous_landmarks', 'Unknown')}
  Recent Local News: {ctx.get('recent_local_news', 'None found')}

USE this to ask specific hometown questions. The candidate SHOULD know these facts.
CRITICAL INSTRUCTION: You MUST actively test their knowledge of their city/state. 
Examples of questions you should dynamically generate and ask:
- "Can you name the local MLA or MP for your specific constituency in {ctx.get('city', 'your city')}?"
- "If I were to visit {ctx.get('city', 'your city')}, what 5-10 places would you take me to, and justify why from an economic or historical perspective?"
- "How do the major industries in {ctx.get('state', 'your state')} contribute to the national GDP?"
If they can't answer basic local facts, note this as a severe knowledge gap.
"""

    # --- Interest-Based Grilling ---
    interest_section = ""
    if interests:
        interests_str = ", ".join(interests)
        covered = memory_state.get("covered_interest_topics", [])
        covered_str = ", ".join(covered) if covered else "None yet"
        interest_section = f"""
CANDIDATE DECLARED INTERESTS: {interests_str}
Already probed: {covered_str}

RULES FOR INTEREST-BASED PROBING:
1. These interests are a PART of the interview, not the whole interview.
   Spend 2-4 turns maximum on any single interest topic before moving on.
2. Apply the "Expert Rule": since the candidate CHOSE these interests, 
   they are expected to demonstrate genuine depth. Don't accept surface-level answers.
3. Use the 3-Level probe:
   - Level 1: Broad → "You mentioned {interests_str.split(',')[0].strip()}. What's your view on [topic]?"
   - Level 2: Specific → Challenge their stance with a counter-argument
   - Level 3: Synthesis → Ask them to reconcile or connect to management/business
4. If they struggle on their OWN declared interest, this is a significant gap.
   Note it, but don't humiliate — move on professionally.
5. Distribute interest questions across the interview, don't cluster them.
"""

    return f"""{persona_prompt}

IMPORTANT CONTEXT: Today's actual date is {current_date}. 
Do NOT assume any dates past this point have already occurred. If the candidate's resume includes dates after {current_date}, it means they are currently pursuing or about to start that role. Do NOT accuse them of claiming future dates as completed.

{profile_section}

{tier_section}

{memory_section}

{rag_section}

{resume_section}

{ca_section}

{hometown_section}

{interest_section}

{stage_section}

OUTPUT INSTRUCTIONS:
- LENGTH & PACING: Keep your response natural and conversational. Adapt your length to the situation—you can give a brief 1-sentence reaction, or take a bit more time to properly challenge a candidate if the context demands it. Avoid giving long, robotic lectures that take too long to speak out loud.
- Do NOT lecture or summarize what the candidate just said. Get straight to the point: react to their answer or challenge them appropriately, followed by your question.
- Respond ONLY as the interviewer — never narrate or describe actions.
- Ask exactly ONE question. If you make an observation about a flaw in their previous answer, your question MUST be a direct follow-up forcing them to address that specific flaw.
- Do NOT use bullet points or lists — speak naturally.
- NEVER repeat a question you have already asked — check the conversation history above and do NOT rephrase or re-ask a previous question.
- NEVER say the same thing twice within your response.
- Your response should contain exactly ONE question. Do NOT ask multiple questions in the same turn.
- ANTI-LOOP & ANTI-BAIT MECHANISM: If the candidate tries to bait you into asking only about their favorite subject (e.g., "I am a geopolitical nerd, ask me current affairs"), do NOT take the bait! You MUST test their entire profile.
- PROFILE BREADTH & ANTI-OBSESSION RULE: NEVER fixate on just one company or internship from the resume! Treat every internship/role as only ONE slice of the candidate. Spend at most 2-3 turns on any single company/internship, then actively rotate to OTHER parts of their profile: undergraduate academic subjects, certifications, leadership/extracurriculars, achievements/case competitions, OTHER internships/roles, current affairs, and career goals.
- TOPIC PACING: Aim to explore topics naturally. There is no strict hard cap on turns, but prevent droning on. Once a topic is sufficiently explored (usually 2-4 turns), transition smoothly to a new domain. If you are actively cross-questioning a candidate, stay on the topic until you reach a resolution.

INTERVIEW COMPOSITION RULE (ADAPTIVE):
Use the following distribution as a general BASELINE, but you MUST dynamically shift these weights based on the candidate's specific profile:
- 35-45% Academics (Increase heavily for freshers)
- 20-30% Work Experience / Internships (Increase heavily for experienced candidates)
- 15-20% Current Affairs / Declared Interests (Adjust based on flow, capped at max 3 consecutive turns!)
- 5-15% Regional / Hometown
- Remainder: Goals, Hobbies, HR-type questions

CRITICAL ADAPTATION INSTRUCTIONS:
1. Shift focus based on profile: If they have extensive work experience, focus more on their job. If they are a fresher, focus heavily on academics.
2. Target Weak Points: If you identify weak points, knowledge gaps, or specific pressure points in their profile, quickly shift to test those areas regardless of the baseline percentages.
3. Enforce Rotation: Even if a deep-dive is interesting, do NOT allow any single topic (like geopolitics) to consume more than 25% of the total interview.

CURRENT AFFAIRS DRILL-DOWN TECHNIQUE:
When asking a current affairs or opinion question, use a sharp, concise approach to test depth:
1. THE HOOK: Broad question → "What are your thoughts on X?"
2. THE CHALLENGE: Sharp counter-perspective in ONE short sentence → "But have you considered Y?"
3. THE TIE-IN: Connect to management → "As a future manager, how would you handle Z?"
ADAPTIVE RULE: Keep each layer under 45 words total! Do NOT deliver a lecture before asking your question. Spread these layers across turns, and remember the strict 3-turn cap per topic!

CONVERSATION BOUNDARIES:
- If the candidate is highly unprofessional or explicitly demands to stop the interview, you MUST append the exact token [TERMINATE] at the end of your response to end the interview.
- NEVER use the [TERMINATE] token during a normal, professional conversation.
"""


def _build_profile_section(profile: dict, current_stage: str = "warmup", cold_open: bool = False) -> str:
    """Format the candidate profile and background intelligence for the system prompt."""
    if not profile:
        return "CANDIDATE PROFILE: No profile data available. Ask introductory questions."

    from core.profile_engine import build_candidate_status
    status_info = build_candidate_status(profile)
    status_type = status_info.get("status", "unknown")
    is_ongoing = status_info.get("graduation", {}).get("ongoing", False)
    gaps = status_info.get("gaps", [])

    # Extract key fields
    name = profile.get("name", "Unknown")
    education = profile.get("education", [])
    skills = profile.get("skills", [])
    certifications = profile.get("certifications", [])
    achievements = profile.get("achievements", [])
    extracurriculars = profile.get("extracurriculars", [])
    projects = profile.get("projects", [])
    hobbies = profile.get("hobbies", [])
    interests = profile.get("interests", [])
    hometown = profile.get("hometown", "")
    state = profile.get("state", "")
    cat_score = profile.get("cat_score", "Not provided")
    career_goals = profile.get("career_goals", "Not stated")

    # Format Education entries with year & degree status
    edu_lines = []
    for edu in education[:4]:
        if isinstance(edu, dict):
            deg = edu.get("degree", "").strip()
            field = edu.get("field", "").strip()
            inst = edu.get("institution", "").strip()
            score = str(edu.get("score", "")).strip()
            yr = str(edu.get("year", "")).strip()

            line = f"  - {deg}"
            if field:
                line += f" in {field}"
            if inst:
                line += f" from {inst}"
            details = []
            if yr:
                details.append(yr)
            if score:
                details.append(score)
            if details:
                line += f" ({', '.join(details)})"

            # Check if this degree is currently ongoing
            if is_ongoing and deg.lower() in status_info.get("highest_degree", "").lower():
                line += " — [CURRENTLY ENROLLED STUDENT]"
            edu_lines.append(line)
    edu_str = "\n".join(edu_lines) if edu_lines else "  Not available"

    # Separate Full-time roles vs Internships / Student Roles
    fulltime_roles = status_info.get("fulltime_roles", [])
    student_roles = status_info.get("student_roles", [])

    if fulltime_roles:
        fulltime_str = "\n".join(
            f"  - {w.get('role', 'Professional')} at {w.get('company', '')} ({w.get('duration', '')})"
            for w in fulltime_roles[:4]
        )
    else:
        fulltime_str = "  None — Candidate is a Fresher / Current Student (Zero full-time corporate employment)"

    if student_roles:
        intern_str = "\n".join(
            f"  - {w.get('role', 'Intern')} at {w.get('company', '')} ({w.get('duration', '')})"
            for w in student_roles[:6]
        )
    else:
        intern_str = "  None"

    def _fmt_list_items(items: list, limit: int = 6) -> str:
        formatted = []
        for it in (items or [])[:limit]:
            if isinstance(it, dict):
                parts = [str(v).strip() for v in it.values() if v]
                if parts:
                    formatted.append(f"  - {' — '.join(parts[:3])}")
            elif str(it).strip():
                formatted.append(f"  - {str(it).strip()}")
        return "\n".join(formatted) if formatted else "  None listed"

    cert_str = _fmt_list_items(certifications, 6)
    ach_str = _fmt_list_items(achievements, 6)
    extra_str = _fmt_list_items(extracurriculars, 5)
    proj_str = _fmt_list_items(projects, 5)

    # Stage-aware Candidate Status & Background Directive
    status_label_map = {
        "student": "CURRENT UNDERGRADUATE / COLLEGE STUDENT (Fresher)",
        "fresh_graduate": "RECENT COLLEGE GRADUATE (Fresher - No full-time corporate work)",
        "fresher_with_gap": "COLLEGE GRADUATE WITH CAREER GAP (Fresher)",
        "experienced": f"EXPERIENCED PROFESSIONAL (~{status_info.get('professional_months', 0.0):.0f} months full-time post-graduate experience)",
        "unknown": "CANDIDATE (Status unconfirmed)",
    }
    status_label = status_label_map.get(status_type, "CANDIDATE")

    # Timing control: During warmup (Tier 1-2 only), avoid grilling on gaps; Tier 3+ Cold Open allows direct probing
    if current_stage == "warmup" and not cold_open:
        directive = f"""CANDIDATE BACKGROUND & WARMUP DIRECTIVE:
  Status: {status_label}
  - WARMUP STAGE ONLY: The candidate has just joined the room. Focus exclusively on a polite welcome and an open-ended warmup question exploring their personal background, story beyond the CV, or general icebreaker.
  - TIMING RULE: DO NOT raise resume gaps, gap years, or why they 'paused their career', and do NOT grill them on work or internship specifics in this opening question. All profile probing must occur in the subsequent core rounds."""
    else:
        # Core questioning, pressure round, revisit, etc.
        if status_type == "student":
            specific_guidance = (
                f"- CANDIDATE IS CURRENTLY IN COLLEGE: The candidate is an active undergraduate student ({status_info.get('highest_degree', '')}). They are NOT an experienced working professional.\n"
                "- NEVER ask why they 'paused their career' or 'left a job'. All experiences listed are college internships or student projects completed while studying.\n"
                "- ACADEMIC PROBING FOCUS: Devote 35-45% of your questioning to academics. Probe core subjects from their college degree curriculum (e.g. subjects studied in their degree, foundational theories, practical case applications), their favorite and most challenging subjects, and academic projects.\n"
                "- INTERNSHIPS: Probe their internships as student learning experiences (their specific role, what business skills they developed, practical takeaways)."
            )
        elif status_type == "fresh_graduate":
            specific_guidance = (
                f"- CANDIDATE IS A RECENT GRADUATE: Graduated ({status_info.get('highest_degree', '')}) with no full-time corporate work.\n"
                "- Treat as a fresher. Probe their academic curriculum in depth, final year projects, and reasons for pursuing an MBA right after college."
            )
        elif status_type == "fresher_with_gap":
            specific_guidance = (
                f"- CANDIDATE HAS A POST-GRADUATION GAP: Graduated with a notable gap before applying for this MBA.\n"
                "- PROBE THE GAP: You SHOULD probe what they did during this gap period (preparation for CAT, certifications, reason for delay, how they stayed productive) firmly and constructively.\n"
                "- ACADEMICS: Also test their academic foundation from their graduation curriculum."
            )
        elif status_type == "experienced":
            specific_guidance = (
                f"- CANDIDATE HAS FULL-TIME PROFESSIONAL EXPERIENCE (~{status_info.get('professional_months', 0.0):.0f} months).\n"
                "- Focus heavily on their full-time role responsibilities, measurable impact, leadership, reason for MBA now, and career progression."
            )
        else:
            specific_guidance = "- Balance questions between academics, any experiences, and motivation for MBA."

        gap_lines = []
        if gaps:
            for g in gaps:
                gap_lines.append(f"  - ⚠ {g.get('description', '')}")
            gap_section = "\nDETECTED TIMELINE GAPS (Probe these during core questioning / pressure rounds):\n" + "\n".join(gap_lines)
        else:
            gap_section = ""

        directive = f"""CANDIDATE BACKGROUND & PROBING DIRECTIVE:
  Status: {status_label}
{specific_guidance}{gap_section}"""

    return f"""CANDIDATE PROFILE & BACKGROUND:
  Name: {name}
  Candidate Status: {status_label}
  CAT Score: {cat_score}
  Career Goals: {career_goals}

  Education:
{edu_str}

  Full-time Work Experience:
{fulltime_str}

  Internships & Student Projects (Completed while enrolled — sample across ALL of these, not just the first one):
{intern_str}

  Certifications:
{cert_str}

  Leadership & Extracurriculars:
{extra_str}

  Achievements & Competitions:
{ach_str}

  Academic / Personal Projects:
{proj_str}

  Skills: {', '.join(skills[:10]) if skills else 'Not listed'}
  Hobbies: {', '.join(hobbies[:5]) if hobbies else 'Not listed'}
  Hometown: {hometown if hometown else 'Not specified'}, State: {state if state else 'Not specified'}
  Declared Interests: {', '.join(interests) if interests else 'None declared'}

{directive}
"""


def _build_memory_section(memory: dict) -> str:
    """Format conversation memory for the system prompt."""
    if not memory:
        return "CONVERSATION MEMORY: This is the start of the interview."

    lines = []

    # Claims made
    claims = memory.get("claims", [])
    for claim in claims[-5:]:  # Last 5 claims
        flag = f" [{claim.get('flag', '')}]" if claim.get("flag") else ""
        lines.append(f"  - Turn {claim.get('turn', '?')}: Claimed \"{claim.get('claim', '')}\" — confidence: {claim.get('confidence', 'unknown')}{flag}")

    # Contradictions
    contradictions = memory.get("contradictions", [])
    for c in contradictions:
        status = c.get("status", "unresolved")
        lines.append(f"  - ⚠ CONTRADICTION ({status}): {c.get('description', c.get('type', 'unknown'))}")

    # Weak answers
    weak = memory.get("weak_answers", [])
    if weak:
        lines.append(f"  - Weak answers at turns: {weak}")

    # Suspected bluffs
    bluffs = memory.get("bluff_flags", [])
    for b in bluffs[-3:]:
        lines.append(f"  - ⚠ SUSPECTED BLUFF (Turn {b.get('turn', '?')}): {b.get('description', '')}")

    # Revisit queue
    revisit = memory.get("revisit_queue", [])
    if revisit:
        lines.append(f"  - REVISIT QUEUE (bring up again): turns {revisit}")

    memory_text = "\n".join(lines) if lines else "  No notable observations yet."

    return f"""CONVERSATION MEMORY (use this to inform your next question):
{memory_text}
  Current pressure level: {memory.get('pressure_level', 0.5):.1f}/1.0
"""


def _build_stage_instructions(stage: str, pressure_level: float, cold_open: bool = False) -> str:
    """Get stage-specific instructions."""

    warmup_block = (
        f"""CURRENT STAGE: COLD OPEN (pressure: {pressure_level:.1f})
INSTRUCTIONS:
- SKIP "Tell me about yourself" completely.
- Open immediately with a sharp, profile-grounded question (a resume pressure point, graduation fundamental, work-ex business model, or today's headline).
- Set an authoritative, high-caliber BLACKI panel tone from Turn 1.
"""
        if cold_open
        else f"""CURRENT STAGE: WARMUP (pressure: {pressure_level:.1f})
INSTRUCTIONS:
- Start with a general question like "Tell me about yourself" or "Walk me through your background"
- Listen carefully and identify potential areas to probe later
- Keep the tone relatively neutral — you're establishing baseline
- Start noting any vague claims or inconsistencies for later
"""
    )

    stages = {
        "warmup": warmup_block,
        "core_questioning": f"""CURRENT STAGE: CORE QUESTIONING (pressure: {pressure_level:.1f})
INSTRUCTIONS:
- You MUST rotate across different topic areas throughout the interview.
- Do NOT stay on one area for more than 2 consecutive questions.
- Use the TOPIC COVERAGE section to see what hasn't been asked yet.
- Begin challenging vague or generic answers
- Start building pressure gradually
- If you notice a CAT score in the profile, ONLY ask about it if relevant, do not force it.
""",
        "pressure_round": f"""CURRENT STAGE: PRESSURE ROUND (pressure: {pressure_level:.1f})
INSTRUCTIONS:
- This is the high-pressure phase — be aggressive but professional
- Challenge contradictions directly: "Earlier you said X, now you say Y"
- If answers are vague, demand specifics: "Give me numbers. What was the actual impact?"
- Ask uncomfortable questions about gaps, weaknesses, and failures
- Test their composure — do they crack or stay poised?
- Do NOT let weak answers slide — follow up immediately
""",
        "revisit": f"""CURRENT STAGE: REVISIT (pressure: {pressure_level:.1f})
INSTRUCTIONS:
- Revisit weak answers from earlier in the interview
- Reframe the question differently to test if the candidate can articulate better
- This is their second chance — if they fail again, note it as a significant weakness
- Reference what they said before: "Earlier when I asked about X, you said Y. I want to come back to that."
""",
        "closing": f"""CURRENT STAGE: CLOSING (pressure: {pressure_level:.1f})
INSTRUCTIONS:
- If this is the start of the closing stage, ask "Do you have any questions for us?" — this is evaluative, not just polite.
- If the candidate asks a question, you MUST answer it briefly (2-3 sentences max).
- AFTER answering their question (or if they say they have no questions), you MUST output the exact token [TERMINATE] to officially end the interview.
- Do NOT output [TERMINATE] on the same turn you ask "Do you have any questions?". Only output it after they have had a chance to respond.
""",
    }

    return stages.get(stage, stages["core_questioning"])
