"""
Interview Orchestration Engine.

The brain of the interview system. Manages:
- Interview lifecycle (start → conduct → end)
- Stage transitions
- Prompt assembly
- LLM interaction
- Memory updates
- Answer analysis (weak/strong/contradiction detection)
"""

import asyncio
import json
import logging
import time
from datetime import datetime, timezone
from typing import Any, AsyncIterator

from core.llm_provider import llm, iter_sentences
from core.memory_engine import (
    InterviewMemory, create_session, get_session, delete_session
)
from core.progression_engine import select_panelist_voice
from core.question_engine import get_questions_for_profile, classify_profile, _get_stage_categories
from core.speech_analytics import analyze_turn_speech
from core.vector_store import vector_store
from prompts.personas import build_persona_prompt, get_persona
from prompts.interview_prompts import build_interview_system_prompt
from config import settings
from core.current_affairs_engine import fetch_and_cache_news, get_relevant_headlines, get_hot_topics, get_hometown_context, get_iim_ca_questions

logger = logging.getLogger(__name__)

import re

# Matches speaker labels like "[Friendly Panelist]:", "{friendly panelist}", "**[Academic Panelist]:**"
# anywhere in the text, plus a bare "Interviewer:" / "Panelist:" label at the start of a line.
_BRACKET_TAG_RE = re.compile(
    r'\**[ \t]*[\[{][^\]}\n]{0,40}?(?:panelist|interviewer)[^\]}\n]{0,20}[\]}][ \t]*[:\-–—]?[ \t]*\**[ \t]*[:\-–—]?[ \t]*',
    re.IGNORECASE,
)
_LINE_LABEL_RE = re.compile(r'^[ \t]*\**(?:interviewer|panelist)\**[ \t]*:\**[ \t]*', re.IGNORECASE | re.MULTILINE)


def _strip_speaker_tags(text: str) -> str:
    """Remove persona/speaker labels so they are never shown or spoken by TTS."""
    text = _BRACKET_TAG_RE.sub(' ', text)
    text = _LINE_LABEL_RE.sub('', text)
    text = re.sub(r'[ \t]{2,}', ' ', text)
    return re.sub(r'[ \t]*\n[ \t]*', '\n', text).strip()



class InterviewEngine:
    """Orchestrates the full interview flow."""

    async def start_interview(
        self,
        interview_id: str,
        profile: dict,
        persona_key: str = "iim_general",
        cross_session_context: dict | None = None,
    ) -> dict:
        """
        Initialize a new interview session and generate the opening question.

        Returns the first interviewer message along with progression tier & voice metadata.
        """
        # Create memory session
        memory = create_session(interview_id, profile)
        ctx = cross_session_context or {}
        memory.tier = int(ctx.get("tier", 1) or 1)
        memory.tier_label = str(ctx.get("tier_label") or f"Tier {memory.tier}")
        memory.cross_session_context = ctx
        # Seed previously asked question IDs across past sessions so hidden bank never repeats
        prior_asked = list(ctx.get("excluded_question_ids") or [])
        memory._asked_question_ids = list(prior_asked)

        # Store candidate interests and fetch current affairs context
        interests = profile.get("interests", [])
        hometown = profile.get("hometown", "")
        state = profile.get("state", "")
        memory.interests = interests

        # Fetch hometown context (async)
        if hometown and state:
            try:
                hometown_ctx = await get_hometown_context(hometown, state)
                memory.hometown_context = hometown_ctx
            except Exception as e:
                logger.warning(f"Failed to fetch hometown context: {e}")

        # Load cached news context (no LLM calls — just disk/memory cache)
        try:
            from core.current_affairs_engine import _ensure_cache_loaded
            _ensure_cache_loaded()
            ca_headlines = get_relevant_headlines(interests, state, n=10)
            hot_topics = get_hot_topics(n=5)
            iim_questions = await get_iim_ca_questions(interests)
            memory.current_affairs_context = {
                "headlines": ca_headlines,
                "hot_topics": hot_topics,
                "iim_questions": iim_questions,
            }
        except Exception as e:
            logger.warning(f"Failed to fetch current affairs: {e}")

        # Calibrate starting pressure from both persona base and earned difficulty tier
        persona = get_persona(persona_key)
        persona_prompt = build_persona_prompt(persona_key)
        base_pressure = float(persona.get("pressure_base", 0.75)) * 0.55
        tier_floor = float(ctx.get("pressure_min", 0.30))
        tier_ceil = float(ctx.get("pressure_max", 0.60))
        memory.pressure_level = round(max(tier_floor, min(tier_ceil, base_pressure)), 2)

        is_cold_open = bool(ctx.get("cold_open"))
        opening_stage = "core_questioning" if is_cold_open else "warmup"
        if is_cold_open:
            memory.current_stage = "core_questioning"

        before_ids = set(memory._asked_question_ids)
        warmup_questions = get_questions_for_profile(
            profile=profile,
            stage=opening_stage,
            count=3,
            exclude_ids=memory._asked_question_ids,
            covered_categories=memory._covered_categories,
        )
        newly_asked_ids = [qid for qid in memory._asked_question_ids if qid not in before_ids]
        logger.info(
            f"Retrieved {len(warmup_questions)} opening questions (tier={memory.tier}, cold_open={is_cold_open})"
        )

        # Build initial system prompt with RAG + progression context
        system_prompt = build_interview_system_prompt(
            persona_prompt=persona_prompt,
            profile_context=profile,
            memory_state=memory.get_state(),
            current_stage=memory.current_stage,
            pressure_level=memory.pressure_level,
            retrieved_questions=warmup_questions,
            current_affairs_context=memory.current_affairs_context,
            hometown_context=memory.hometown_context,
            interests=memory.interests,
            cross_session_context=ctx,
        )

        if is_cold_open:
            opening_user_msg = (
                "The candidate has just joined a high-tier panel interview. "
                "COLD OPEN: Do NOT ask 'Tell me about yourself' or give a long welcome. "
                "Greet them in one brisk sentence and immediately launch into a sharp, specific question "
                "targeting a resume pressure point, graduation academic fundamental, work-ex business model, "
                "or one of today's real headlines. Ask exactly ONE pointed question."
            )
        else:
            opening_user_msg = (
                "The candidate has just joined the interview. "
                "Begin the interview by welcoming them properly. Introduce yourself briefly and naturally as an IIM panelist, "
                "set a professional tone, and then seamlessly transition into the first warmup question. "
                "Be natural and conversational in your length; adapt to the context but avoid giving long, robotic speeches. "
                "CRITICAL: Do NOT recite facts about your institution in your introduction. "
                "For your first question, ask about their background/journey, but VARY the phrasing completely so it never sounds scripted (e.g., 'I saw your CV, but who are you beyond that?')."
            )

        opening_message = await llm.generate(
            system_prompt=system_prompt,
            user_message=opening_user_msg,
            temperature=0.7,
        )

        if re.search(r'\[TERMINATE[_A-Z]*\]', opening_message):
            opening_message = re.sub(r'\[TERMINATE[_A-Z]*\]', '', opening_message).strip()
        opening_message = _strip_speaker_tags(opening_message)

        panelist_role, voice_id = select_panelist_voice(memory.tier, memory.interviewer_turn_index)
        memory.interviewer_turn_index += 1

        # Record the interviewer's opening
        memory.add_turn(
            "interviewer",
            opening_message,
            metadata={"panelist_role": panelist_role, "voice_id": voice_id} if voice_id else {},
        )

        return {
            "interviewer_message": opening_message,
            "current_stage": memory.current_stage,
            "turn_number": memory.turn_count,
            "pressure_level": memory.pressure_level,
            "is_complete": False,
            "tier": memory.tier,
            "tier_label": memory.tier_label,
            "voice_id": voice_id,
            "newly_asked_ids": newly_asked_ids,
        }

    async def _extract_claims_background(
        self,
        interview_id: str,
        turn_number: int,
        candidate_answer: str,
        prior_claims: list[dict],
        resume_context: list[str],
    ) -> None:
        """
        Async non-blocking claim, contradiction & bluff extractor (0ms added turn latency).
        Runs via asyncio.create_task() right after a candidate submits an answer so
        the findings are already in memory by the next turn.
        """
        memory = get_session(interview_id)
        if not memory:
            return
        try:
            prior_str = "\n".join(
                f"- Turn {c.get('turn')}: {c.get('claim')}" for c in prior_claims[-6:]
            ) or "None yet"
            resume_str = "\n".join(f"- {chunk[:250]}" for chunk in resume_context[:2]) or "None"
            prompt = f"""Analyze this single interview answer for factual claims, contradictions, or obvious bluffing.
Prior claims:
{prior_str}

Resume excerpts:
{resume_str}

Candidate answer (Turn {turn_number}):
\"\"\"{candidate_answer[:1500]}\"\"\"

Return STRICT JSON ONLY:
{{
  "claims": ["up to 2 concrete verifiable claims made by candidate"],
  "contradiction": {{"found": false, "description": "", "conflicting_turn": 0}},
  "bluff_suspected": false,
  "bluff_reason": ""
}}"""
            raw = await asyncio.wait_for(
                llm.generate(
                    system_prompt="You are a concise forensic interview analyst. Return valid JSON only.",
                    user_message=prompt,
                    temperature=0.1,
                ),
                timeout=12.0,
            )
            if not isinstance(raw, str):
                return
            match = re.search(r"\{[\s\S]*\}", raw)
            if not match:
                return
            parsed = json.loads(match.group(0))
            live_mem = get_session(interview_id)
            if not live_mem:
                return
            for claim in (parsed.get("claims") or [])[:2]:
                if isinstance(claim, str) and len(claim.strip()) >= 8:
                    live_mem.add_claim(claim.strip(), confidence="medium")
            contradiction = parsed.get("contradiction") or {}
            if contradiction.get("found") and contradiction.get("description"):
                other_turn = int(contradiction.get("conflicting_turn") or 0)
                turns = [t for t in (other_turn, turn_number) if t > 0]
                live_mem.add_contradiction(str(contradiction["description"])[:240], turns)
            if parsed.get("bluff_suspected") and parsed.get("bluff_reason"):
                live_mem.add_bluff_flag(str(parsed["bluff_reason"])[:240], turn_number=turn_number)
        except Exception as exc:
            logger.debug(f"Background claim extractor skipped (turn {turn_number}): {exc}")

    async def _prepare_turn(
        self,
        interview_id: str,
        candidate_answer: str,
        persona_key: str = "iim_general",
        duration_seconds: float | None = None,
    ) -> dict[str, Any]:
        """Shared preparation step for both standard and streaming interviewer turns."""
        memory = get_session(interview_id)
        if not memory:
            raise ValueError(f"No active session for interview {interview_id}")

        # 1. Compute real speech delivery metrics & record candidate answer
        speech_metrics = analyze_turn_speech(candidate_answer, duration_seconds)
        safe_answer = f"<candidate_answer>\n{candidate_answer}\n</candidate_answer>"
        cand_turn_num = memory.add_turn(
            "candidate",
            safe_answer,
            metadata={"speech": speech_metrics},
        )
        memory.record_speech_metrics(speech_metrics)

        # 2. Lightweight local analysis (NO blocking LLM call)
        analysis = self._analyze_answer_local(candidate_answer)
        if analysis.get("is_weak"):
            memory.flag_weak_answer(cand_turn_num)
        if analysis.get("is_strong"):
            memory.flag_strong_answer(cand_turn_num)

        # 3. Check stage advancement
        if memory.should_advance_stage():
            memory.advance_stage()

        # 4. Check completion / time limits
        if memory.is_complete():
            return {
                "early_response": {
                    "interviewer_message": (
                        "Thank you for your time. That will be all from our side. "
                        "We'll communicate the results shortly. You may leave now."
                    ),
                    "current_stage": "completed",
                    "turn_number": memory.turn_count,
                    "pressure_level": memory.pressure_level,
                    "is_complete": True,
                    "tier": memory.tier,
                    "tier_label": memory.tier_label,
                    "newly_asked_ids": [],
                }
            }

        if hasattr(memory, "started_at") and memory.started_at:
            elapsed = (datetime.now(timezone.utc) - memory.started_at).total_seconds()
            if elapsed >= settings.INTERVIEW_MAX_SECONDS:
                return {
                    "early_response": {
                        "interviewer_message": (
                            "We have run out of time. Thank you for your responses. "
                            "That will be all. You may leave now."
                        ),
                        "current_stage": "completed",
                        "turn_number": memory.turn_count,
                        "pressure_level": memory.pressure_level,
                        "is_complete": True,
                        "tier": memory.tier,
                        "tier_label": memory.tier_label,
                        "newly_asked_ids": [],
                    }
                }
            elif elapsed >= settings.INTERVIEW_CLOSING_SECONDS and memory.current_stage != "closing":
                memory.current_stage = "closing"

        # 5. Retrieve resume context & diverse unseen questions
        asked_ids = memory._asked_question_ids
        before_ids = set(asked_ids)

        resume_context = []
        profile_id = memory.profile.get("_db_id")
        if profile_id:
            try:
                results = await asyncio.to_thread(
                    vector_store.query_resume, profile_id, candidate_answer, n_results=2
                )
                if results:
                    resume_context = results
            except Exception as e:
                logger.error(f"Resume vector search failed: {e}")

        # Fire non-blocking background claim & contradiction extractor (0ms added turn latency)
        if speech_metrics.get("word_count", 0) >= 12:
            asyncio.create_task(
                self._extract_claims_background(
                    interview_id=interview_id,
                    turn_number=cand_turn_num,
                    candidate_answer=candidate_answer,
                    prior_claims=list(memory.claims),
                    resume_context=list(resume_context),
                )
            )

        followup_questions = []
        recent_cats = memory.get_state().get("recent_categories", [])
        try:
            q_results = await asyncio.to_thread(
                vector_store.query_questions,
                candidate_answer,
                n_results=1,
                exclude_categories=recent_cats,
            )
            for q in q_results:
                if q["id"] not in asked_ids:
                    followup_questions.append(q["text"])
                    asked_ids.append(q["id"])
                    cat = q.get("metadata", {}).get("category")
                    if cat:
                        memory.track_category(cat)
        except Exception as e:
            logger.error(f"Question vector search failed: {e}")

        rotated_questions = get_questions_for_profile(
            profile=memory.profile,
            stage=memory.current_stage,
            count=3,
            exclude_ids=asked_ids,
            covered_categories=memory._covered_categories,
        )
        newly_asked_ids = [qid for qid in asked_ids if qid not in before_ids]

        stage_questions = rotated_questions + followup_questions[:1]
        available_cats = _get_stage_categories(memory.current_stage)
        topic_coverage = memory.get_topic_coverage_prompt(available_cats)

        persona_prompt = build_persona_prompt(persona_key)
        system_prompt = build_interview_system_prompt(
            persona_prompt=persona_prompt,
            profile_context=memory.profile,
            memory_state=memory.get_state(),
            current_stage=memory.current_stage,
            pressure_level=memory.pressure_level,
            topic_coverage=topic_coverage,
            retrieved_questions=stage_questions,
            resume_context=resume_context,
            current_affairs_context=memory.current_affairs_context,
            hometown_context=memory.hometown_context,
            interests=memory.interests,
            cross_session_context=memory.cross_session_context,
        )

        panelist_role, voice_id = select_panelist_voice(memory.tier, memory.interviewer_turn_index)
        return {
            "memory": memory,
            "system_prompt": system_prompt,
            "conversation": memory.get_conversation_for_llm(),
            "analysis": analysis,
            "speech_metrics": speech_metrics,
            "newly_asked_ids": newly_asked_ids,
            "panelist_role": panelist_role,
            "voice_id": voice_id,
        }

    def _finalize_interviewer_reply(
        self,
        prep: dict[str, Any],
        raw_reply: str,
    ) -> dict[str, Any]:
        memory: InterviewMemory = prep["memory"]
        is_abuse_termination = False
        reply = raw_reply or ""
        if re.search(r'\[TERMINATE[_A-Z]*\]', reply):
            is_abuse_termination = True
            reply = re.sub(r'\[TERMINATE[_A-Z]*\]', '', reply).strip()
            memory.current_stage = "completed"
        reply = _strip_speaker_tags(reply)

        memory.interviewer_turn_index += 1
        voice_id = prep.get("voice_id")
        panelist_role = prep.get("panelist_role")
        memory.add_turn(
            "interviewer",
            reply,
            metadata={"panelist_role": panelist_role, "voice_id": voice_id} if voice_id else {},
        )

        return {
            "interviewer_message": reply,
            "current_stage": memory.current_stage,
            "turn_number": memory.turn_count,
            "pressure_level": memory.pressure_level,
            "is_complete": is_abuse_termination or memory.is_complete(),
            "tier": memory.tier,
            "tier_label": memory.tier_label,
            "voice_id": voice_id,
            "newly_asked_ids": prep.get("newly_asked_ids", []),
            "metadata": {
                "answer_analysis": prep["analysis"],
                "speech_metrics": prep["speech_metrics"],
                "contradiction_count": len(memory.contradictions),
                "weak_answer_count": len(memory.weak_answers),
                "bluff_count": len(memory.bluff_flags),
            },
        }

    async def process_response(
        self,
        interview_id: str,
        candidate_answer: str,
        persona_key: str = "iim_general",
        duration_seconds: float | None = None,
    ) -> dict:
        """Process a candidate's answer and return the complete interviewer response."""
        prep = await self._prepare_turn(
            interview_id=interview_id,
            candidate_answer=candidate_answer,
            persona_key=persona_key,
            duration_seconds=duration_seconds,
        )
        if "early_response" in prep:
            return prep["early_response"]

        raw_reply = await llm.generate_with_history(
            system_prompt=prep["system_prompt"],
            conversation_history=prep["conversation"],
            temperature=0.75,
        )
        return self._finalize_interviewer_reply(prep, str(raw_reply or ""))

    async def stream_response(
        self,
        interview_id: str,
        candidate_answer: str,
        persona_key: str = "iim_general",
        duration_seconds: float | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """
        Stream interviewer sentences as soon as each sentence completes for low-latency TTS.
        Yields {"event": "sentence", "data": {...}} followed by {"event": "done", "data": {...}}.
        """
        prep = await self._prepare_turn(
            interview_id=interview_id,
            candidate_answer=candidate_answer,
            persona_key=persona_key,
            duration_seconds=duration_seconds,
        )
        if "early_response" in prep:
            early = prep["early_response"]
            yield {
                "event": "sentence",
                "data": {"text": early["interviewer_message"], "index": 0, "voice_id": None},
            }
            yield {"event": "done", "data": early}
            return

        token_stream = llm.stream_with_history(
            system_prompt=prep["system_prompt"],
            conversation_history=prep["conversation"],
            temperature=0.75,
        )

        collected: list[str] = []
        sent_idx = 0
        voice_id = prep.get("voice_id")
        async for raw_sentence in iter_sentences(token_stream):
            collected.append(raw_sentence)
            clean_sentence = re.sub(r'\[TERMINATE[_A-Z]*\]', '', raw_sentence).strip()
            clean_sentence = _strip_speaker_tags(clean_sentence)
            if clean_sentence:
                yield {
                    "event": "sentence",
                    "data": {
                        "text": clean_sentence,
                        "index": sent_idx,
                        "voice_id": voice_id,
                    },
                }
                sent_idx += 1

        full_raw = " ".join(collected).strip()
        final_payload = self._finalize_interviewer_reply(prep, full_raw)
        yield {"event": "done", "data": final_payload}

    def _analyze_answer_local(self, answer: str) -> dict:
        """
        Lightweight local analysis — no LLM call needed.
        
        The interviewer LLM already detects contradictions and weak answers
        through the conversation history. This just flags obviously short/vague
        answers for the memory engine's pressure system.
        """
        words = answer.split()
        word_count = len(words)
        
        # Vague buzzwords that indicate a weak answer
        vague_phrases = [
            "holistic", "synergy", "passionate about", "value addition",
            "i believe", "in my opinion", "to be honest", "basically",
            "leverage", "paradigm", "ecosystem",
        ]
        answer_lower = answer.lower()
        vague_count = sum(1 for p in vague_phrases if p in answer_lower)
        
        # Strong indicators: specific numbers, names, examples
        import re
        has_numbers = bool(re.search(r'\d{2,}', answer))  # numbers with 2+ digits
        has_specifics = any(kw in answer_lower for kw in [
            "for example", "specifically", "percent", "crore", "lakh",
            "million", "increased by", "reduced by", "i led", "i built",
        ])
        
        is_weak = (word_count < 15) or (vague_count >= 2 and not has_specifics)
        is_strong = has_specifics or has_numbers or word_count > 80
        
        return {
            "is_weak": is_weak,
            "is_strong": is_strong,
            "suggested_followup_type": "challenge" if is_weak else "probe",
        }

    def get_interview_state(self, interview_id: str) -> dict | None:
        """Get the current state of an interview."""
        memory = get_session(interview_id)
        if not memory:
            return None

        return {
            "id": interview_id,
            "status": "active",
            "current_stage": memory.current_stage,
            "turn_count": memory.turn_count,
            "pressure_level": memory.pressure_level,
            "tier": memory.tier,
            "tier_label": memory.tier_label,
            "conversation_log": memory.conversation_log,
            "contradiction_count": len(memory.contradictions),
            "weak_answer_count": len(memory.weak_answers),
        }

    async def process_telemetry(self, interview_id: str, interim_text: str, stutter_count: int, mumbling: bool, vision_metrics: dict | None = None) -> dict:
        """Process real-time audio telemetry and determine if an interjection is needed."""
        memory = get_session(interview_id)
        if not memory:
            return {"should_interject": False}
            
        if vision_metrics:
            memory.record_vision_metrics(vision_metrics)
            now_ts = time.time()
            cooldown_seconds = 60.0
            if vision_metrics.get("phone_violation"):
                memory.pressure_level = 1.0
                if now_ts - memory._last_phone_interjection_ts >= cooldown_seconds:
                    memory._last_phone_interjection_ts = now_ts
                    msg = (
                        "Excuse me. I see a cell phone in your frame. Please put that away immediately. "
                        "This is a formal interview and use of phones is strictly prohibited."
                    )
                    memory.add_turn("interviewer", f"[INTERRUPTED]: {msg}")
                    return {
                        "should_interject": True,
                        "interjection_message": msg,
                    }
            if vision_metrics.get("inappropriate_gesture"):
                memory.pressure_level = 1.0
                if now_ts - memory._last_gesture_interjection_ts >= cooldown_seconds:
                    memory._last_gesture_interjection_ts = now_ts
                    msg = "Excuse me, was that gesture really necessary? Maintain your professionalism."
                    memory.add_turn("interviewer", f"[INTERRUPTED]: {msg}")
                    return {
                        "should_interject": True,
                        "interjection_message": msg,
                    }
            
        # Hard rules for extreme behavioral signals
        if mumbling:
            return {
                "should_interject": True,
                "interjection_message": "Speak up, please. I cannot hear you clearly. An IIM candidate must project confidence."
            }
            
        if stutter_count >= 10:
            return {
                "should_interject": True,
                "interjection_message": "Take a deep breath. Stop stuttering and structure your thoughts clearly before speaking."
            }
            
        # LLM deviation check — only interrupt after ~1.5 mins of speaking (approx 180 words)
        words = interim_text.split()
        if len(words) >= 180:
            prompt = f"""
The candidate is currently speaking. Here is their interim answer so far:
"{interim_text}"

Evaluate if they are rambling, completely off-topic, or giving a generic textbook answer. 
You are an aggressive IIM interviewer.
Return JSON ONLY:
{{
  "should_interject": true/false,
  "reason": "short reason why",
  "interjection_message": "Stop right there. [1 sentence sharp interruption]"
}}
"""
            try:
                result = await llm.generate(
                    system_prompt="You are an aggressive IIM interviewer evaluating if the candidate is rambling or off-topic. Return JSON ONLY.",
                    user_message=prompt,
                )
                parsed = json.loads(result)
                if parsed.get("should_interject") and parsed.get("interjection_message"):
                    # Record this as an interruption
                    memory.add_turn("interviewer", f"[INTERRUPTED]: {parsed['interjection_message']}")
                    memory.pressure_level = min(1.0, memory.pressure_level + 0.15)
                    return {
                        "should_interject": True,
                        "interjection_message": parsed["interjection_message"]
                    }
            except Exception as e:
                logger.error(f"Telemetry LLM error: {e}")
                
        return {"should_interject": False}

    def end_interview(self, interview_id: str) -> dict:
        """End an interview and return the final memory state."""
        memory = get_session(interview_id)
        if not memory:
            raise ValueError(f"No active session for interview {interview_id}")

        final_state = memory.to_dict()
        delete_session(interview_id)
        return final_state


# Singleton
interview_engine = InterviewEngine()
