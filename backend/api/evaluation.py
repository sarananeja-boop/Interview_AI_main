"""
Evaluation API routes.
Handles post-interview scoring and feedback generation.
"""

import asyncio
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.exc import IntegrityError

from db.database import get_db
from db.tables import User, Interview, Profile, Evaluation
from api.auth import get_current_user
from core.progression_engine import (
    get_or_create_skill_state,
    serialize_skill_state,
    update_skill_state_from_evaluation,
)
from core.rate_limit import limiter
from core.scoring_engine import evaluate_interview

router = APIRouter()
_EVAL_LOCKS: dict[str, asyncio.Lock] = {}


@router.get("/{interview_id}")
@limiter.limit("10/minute")
async def get_evaluation(
    request: Request,
    interview_id: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Get or generate evaluation for a completed interview.

    If evaluation already exists, returns it.
    If not, generates it from the conversation log (with per-interview lock).
    """
    if interview_id not in _EVAL_LOCKS:
        _EVAL_LOCKS[interview_id] = asyncio.Lock()

    async with _EVAL_LOCKS[interview_id]:
        # Verify interview
        result = await db.execute(
            select(Interview).where(Interview.id == interview_id, Interview.user_id == user.id)
        )
        interview = result.scalar_one_or_none()
        if not interview:
            raise HTTPException(status_code=404, detail="Interview not found")
        if interview.status != "completed":
            raise HTTPException(status_code=400, detail="Interview must be completed before evaluation")

        # Check if evaluation already exists
        eval_result = await db.execute(
            select(Evaluation).where(Evaluation.interview_id == interview_id)
        )
        existing_eval = eval_result.scalar_one_or_none()

        if existing_eval:
            if existing_eval.overall_score is None or not existing_eval.dimension_scores:
                # Delete broken evaluation and regenerate
                await db.delete(existing_eval)
                await db.commit()
            else:
                skill_state = serialize_skill_state(
                    await get_or_create_skill_state(db, interview.profile_id, user.id)
                )
                return {
                    "id": existing_eval.id,
                    "interview_id": interview_id,
                    "profile_id": interview.profile_id,
                    "dimension_scores": existing_eval.dimension_scores,
                    "overall_score": existing_eval.overall_score,
                    "overall_assessment": existing_eval.overall_assessment or "",
                    "weak_answers": existing_eval.weak_answers or [],
                    "strengths": existing_eval.strengths or [],
                    "improvement_plan": existing_eval.improvement_plan or [],
                    "panel_perception": existing_eval.panel_perception or "",
                    "candidate_potential": existing_eval.candidate_potential or "",
                    "high_risk_areas": existing_eval.high_risk_areas or [],
                    "behavioral_metrics": interview.behavioral_metrics or {},
                    "conversation_log": interview.conversation_log or [],
                    "skill_state": skill_state,
                    "created_at": str(existing_eval.created_at),
                }

        # Get profile for context
        profile_result = await db.execute(
            select(Profile).where(Profile.id == interview.profile_id)
        )
        profile = profile_result.scalar_one_or_none()
        profile_data = profile.parsed_profile if profile else {}

        # Build memory state from stored data
        tracker = interview.contradiction_tracker or {}
        memory_state = {
            "turn_count": len(interview.conversation_log or []),
            "pressure_level": float(tracker.get("pressure_level", 0.5)),
            "weak_answers": tracker.get("weak_answers", []),
            "strong_answers": tracker.get("strong_answers", []),
            "contradictions": tracker.get("contradictions", []),
            "claims": tracker.get("claims", []),
        }

        # Generate evaluation
        try:
            eval_data = await evaluate_interview(
                conversation_log=interview.conversation_log,
                profile=profile_data,
                memory_state=memory_state,
                behavioral_metrics=interview.behavioral_metrics
            )
            
            if not eval_data or "dimension_scores" not in eval_data:
                raise Exception("LLM failed to generate valid structured data.")
            
            dim_count = len(eval_data.get("dimension_scores", []))
            strength_count = len(eval_data.get("strengths", []))
            weak_count = len(eval_data.get("weak_answers", []))
            plan_count = len(eval_data.get("improvement_plan", []))
            import logging
            logging.info(
                f"Evaluation generated: {dim_count}/12 dimensions, "
                f"{strength_count} strengths, {weak_count} weak answers, "
                f"{plan_count} improvement items, score={eval_data.get('overall_score')}"
            )
                
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Evaluation generation failed: {str(e)}")

        # Save evaluation
        evaluation = Evaluation(
            interview_id=interview_id,
            dimension_scores=eval_data.get("dimension_scores", []),
            overall_score=eval_data.get("overall_score", 0.0),
            overall_assessment=eval_data.get("overall_assessment", ""),
            weak_answers=eval_data.get("weak_answers", []),
            strengths=eval_data.get("strengths", []),
            improvement_plan=eval_data.get("improvement_plan", []),
            panel_perception=eval_data.get("panel_perception", ""),
            candidate_potential=eval_data.get("candidate_potential", ""),
            high_risk_areas=eval_data.get("high_risk_areas", []),
        )
        skill_state = None
        try:
            db.add(evaluation)
            skill_state = await update_skill_state_from_evaluation(
                db=db,
                profile_id=interview.profile_id,
                user_id=user.id,
                interview_id=interview_id,
                eval_data=eval_data,
                conversation_log=interview.conversation_log or [],
            )
            await db.commit()
        except IntegrityError:
            await db.rollback()
            eval_result = await db.execute(
                select(Evaluation).where(Evaluation.interview_id == interview_id)
            )
            existing = eval_result.scalar_one_or_none()
            if existing:
                return {
                    "id": existing.id,
                    "interview_id": interview_id,
                    "profile_id": interview.profile_id,
                    "dimension_scores": existing.dimension_scores,
                    "overall_score": existing.overall_score,
                    "overall_assessment": existing.overall_assessment or "",
                    "weak_answers": existing.weak_answers or [],
                    "strengths": existing.strengths or [],
                    "improvement_plan": existing.improvement_plan or [],
                    "panel_perception": existing.panel_perception or "",
                    "candidate_potential": existing.candidate_potential or "",
                    "high_risk_areas": existing.high_risk_areas or [],
                    "behavioral_metrics": interview.behavioral_metrics or {},
                    "conversation_log": interview.conversation_log or [],
                    "created_at": str(existing.created_at),
                }

        return {
            "id": evaluation.id,
            "interview_id": interview_id,
            "profile_id": interview.profile_id,
            **eval_data,
            "behavioral_metrics": interview.behavioral_metrics or {},
            "conversation_log": interview.conversation_log or [],
            "skill_state": skill_state,
            "created_at": str(evaluation.created_at),
        }
