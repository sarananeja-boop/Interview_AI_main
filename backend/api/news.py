from fastapi import APIRouter, Query, Depends
from typing import List
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from pydantic import BaseModel
from core.current_affairs_engine import (
    get_relevant_headlines,
    _ensure_cache_loaded,
    update_headline_analysis,
    fetch_and_cache_news,
)
from core.news_analysis_engine import generate_story_analysis
from api.auth import get_current_user
from db.database import get_db
from db.tables import Profile, User

router = APIRouter()

@router.get("/")
async def get_daily_news(
    categories: str = Query(""),
    state: str = Query(""),
    n: int = Query(50),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Fetch relevant daily news based on selected categories and optional state.
    Also returns the daily big picture synthesis, personalized priority topics, and cache timestamp.
    """
    interest_list = [c.strip() for c in categories.split(",")] if categories else []
    
    # Fetch user's latest profile to get priority interests
    priority_topics = []
    result = await db.execute(
        select(Profile).where(Profile.user_id == user.id).order_by(Profile.created_at.desc()).limit(1)
    )
    profile = result.scalar_one_or_none()
    
    if profile and profile.parsed_profile:
        # Use existing interests categories filed by candidates
        priority_topics = profile.parsed_profile.get("interests", [])
        
    headlines = get_relevant_headlines(interests=interest_list, state=state, n=n)
    
    cache = _ensure_cache_loaded()
    big_picture = cache.get("big_picture", {
        "synthesis": "Current affairs are evolving rapidly across major sectors today.",
        "themes": ["Current Affairs"]
    })
    
    return {
        "headlines": headlines,
        "big_picture": big_picture,
        "priority_topics": priority_topics,
        "fetched_at": cache.get("fetched_at")
    }

@router.post("/refresh")
async def refresh_daily_news(
    user: User = Depends(get_current_user),
):
    """
    Force a live refresh of news from RSS feeds and regenerate daily synthesis.
    """
    cache_data = await fetch_and_cache_news()
    return {
        "success": True,
        "fetched_at": cache_data.get("fetched_at"),
        "total_headlines": len(cache_data.get("headlines", []))
    }


class AnalyzeRequest(BaseModel):
    title: str
    summary: str
    category: str

@router.post("/analyze")
async def analyze_news_story(req: AnalyzeRequest, user: User = Depends(get_current_user)):
    """
    On-demand analysis of a single news story for 'Understand' and 'Quiz Me' features.
    """
    analysis = await generate_story_analysis(req.title, req.summary, req.category)
    if analysis:
        update_headline_analysis(req.title, analysis)
    return {"ai_analysis": analysis}
