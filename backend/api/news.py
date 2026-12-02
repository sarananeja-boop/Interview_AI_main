from datetime import datetime, timezone
from fastapi import APIRouter, Query, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from pydantic import BaseModel, Field

from core.current_affairs_engine import (
    get_relevant_headlines,
    _ensure_cache_loaded,
    update_headline_analysis,
    fetch_and_cache_news,
)
from core.news_analysis_engine import generate_story_analysis
from core.rate_limit import limiter
from api.auth import get_current_user
from db.database import get_db
from db.tables import Profile, User

router = APIRouter()

_REFRESH_COOLDOWN_SECONDS = 600  # 10 minutes between forced refreshes


@router.get("/")
async def get_daily_news(
    categories: str = Query(""),
    state: str = Query(""),
    n: int = Query(50, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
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
        priority_topics = profile.parsed_profile.get("interests", [])

    headlines = get_relevant_headlines(interests=interest_list, state=state, n=n)

    cache = _ensure_cache_loaded()
    big_picture = cache.get("big_picture", {
        "synthesis": "Current affairs are evolving rapidly across major sectors today.",
        "themes": ["Current Affairs"],
    })

    return {
        "headlines": headlines,
        "big_picture": big_picture,
        "priority_topics": priority_topics,
        "fetched_at": cache.get("fetched_at"),
    }


@router.post("/refresh")
@limiter.limit("3/minute")
async def refresh_daily_news(
    request: Request,
    user: User = Depends(get_current_user),
):
    """
    Force a live refresh of news from RSS feeds and regenerate daily synthesis.
    Enforces a server-side 10-minute cooldown to prevent LLM/scraping abuse.
    """
    cache = _ensure_cache_loaded()
    fetched_at_str = cache.get("fetched_at")
    if fetched_at_str and cache.get("headlines"):
        try:
            fetched_at = datetime.fromisoformat(fetched_at_str)
            if fetched_at.tzinfo is None:
                fetched_at = fetched_at.replace(tzinfo=timezone.utc)
            age_seconds = (datetime.now(timezone.utc) - fetched_at).total_seconds()
            if age_seconds < _REFRESH_COOLDOWN_SECONDS:
                return {
                    "success": True,
                    "cached": True,
                    "fetched_at": fetched_at_str,
                    "total_headlines": len(cache.get("headlines", [])),
                }
        except Exception:
            pass

    cache_data = await fetch_and_cache_news()
    return {
        "success": True,
        "cached": False,
        "fetched_at": cache_data.get("fetched_at"),
        "total_headlines": len(cache_data.get("headlines", [])),
    }


class AnalyzeRequest(BaseModel):
    title: str = Field(..., min_length=3, max_length=300)
    summary: str = Field(default="", max_length=2000)
    category: str = Field(default="general", max_length=60)


@router.post("/analyze")
@limiter.limit("10/minute")
async def analyze_news_story(
    request: Request,
    req: AnalyzeRequest,
    user: User = Depends(get_current_user),
):
    """
    On-demand analysis of a single news story for 'Understand' and 'Quiz Me' features.
    Returns cached analysis if already generated for this headline.
    """
    cache = _ensure_cache_loaded()
    for item in cache.get("headlines", []):
        if item.get("title") == req.title and item.get("ai_analysis"):
            return {"ai_analysis": item["ai_analysis"], "cached": True}

    analysis = await generate_story_analysis(req.title, req.summary, req.category)
    if analysis:
        update_headline_analysis(req.title, analysis)
    return {"ai_analysis": analysis, "cached": False}
