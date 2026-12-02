"""
Deepgram STT WebSocket Proxy.

Proxies audio from the browser to Deepgram's real-time transcription API.
The Deepgram API key stays server-side only — never exposed to the frontend.

Flow: Browser Mic → Backend WS → Deepgram WS → Transcripts → Browser
"""

import asyncio
from collections import OrderedDict
import json
import logging
import re
import ssl
import urllib.parse

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState
from jose import jwt, JWTError

from api.auth import is_token_revoked
from config import settings

logger = logging.getLogger(__name__)

router = APIRouter()

# Bounded per-(user_id, interview_id) keyword cache (prevents IDOR & unbounded growth)
_MAX_KEYWORDS_CACHE = 128
_INTERVIEW_KEYWORDS_CACHE: OrderedDict[str, set[str]] = OrderedDict()

# Track concurrent active STT streams per user to prevent credit exhaustion
_MAX_CONCURRENT_STREAMS_PER_USER = 2
_ACTIVE_USER_STREAMS: dict[str, int] = {}

DEEPGRAM_WS_URL = "wss://api.deepgram.com/v1/listen"
DEEPGRAM_PARAMS = {
    "model": "nova-2",
    "language": "en-IN",
    "smart_format": "true",
    "punctuate": "true",
    "interim_results": "true",
    "utterance_end_ms": "1500",
    "vad_events": "true",
    "encoding": "linear16",
    "sample_rate": "16000",
    "channels": "1",
    "filler_words": "true",
}

COMMON_BOOSTS = (
    "MBA:2",
    "IIM:2",
    "CAT:1.5",
    "BBA:2",
    "CGPA:2",
    "Ahmedabad:1.5",
    "Bangalore:1.5",
    "Calcutta:1.5",
    "Lucknow:1.5",
    "internship:1.3",
    "percentile:1.5",
    "semester:1.3",
)

_KEYWORD_STOPWORDS = frozenset({
    "limited", "private", "technologies", "technology", "university",
    "college", "institute", "school", "india", "management", "studies",
    "centre", "center", "services", "solutions", "group", "global",
    "national", "public", "board", "higher", "secondary", "degree",
    "bachelor", "master", "science", "commerce", "engineering",
})


def sanitize_profile_keywords(profile_data: dict, max_keywords: int = 15) -> set[str]:
    """Extract clean single-word alphabetic keywords safe for Deepgram nova-2 `keywords`."""
    raw_sources: list[tuple[str, str]] = []
    name = profile_data.get("name")
    if isinstance(name, str) and name.strip():
        raw_sources.append((name, "1.2"))

    for exp in profile_data.get("work_experience", []) or []:
        if isinstance(exp, dict) and isinstance(exp.get("company"), str):
            raw_sources.append((exp["company"], "1.2"))

    for intern in profile_data.get("internships", []) or []:
        if isinstance(intern, dict) and isinstance(intern.get("company"), str):
            raw_sources.append((intern["company"], "1.2"))

    for edu in profile_data.get("education", []) or []:
        if isinstance(edu, dict) and isinstance(edu.get("institution"), str):
            raw_sources.append((edu["institution"], "1.1"))

    seen_lower: set[str] = set()
    boosted: set[str] = set()
    for text, weight in raw_sources:
        for token in re.findall(r"[A-Za-z]{5,20}", text):
            low = token.lower()
            if low in _KEYWORD_STOPWORDS or low in seen_lower:
                continue
            seen_lower.add(low)
            boosted.add(f"{token}:{weight}")
            if len(boosted) >= max_keywords:
                return boosted
    return boosted


def evict_interview_keywords(interview_id: str) -> None:
    """Remove cached profile keywords for a deleted or ended interview."""
    suffix = f":{interview_id}"
    keys_to_remove = [k for k in _INTERVIEW_KEYWORDS_CACHE if k.endswith(suffix)]
    for k in keys_to_remove:
        _INTERVIEW_KEYWORDS_CACHE.pop(k, None)


def _extract_ws_token(ws: WebSocket) -> str | None:
    """Extract JWT from HttpOnly cookie or Authorization header (never query params)."""
    token = ws.cookies.get("auth_token")
    if not token:
        auth_header = ws.headers.get("authorization")
        if auth_header and auth_header.startswith("Bearer "):
            token = auth_header.split(" ", 1)[1].strip()
    return token


async def _safe_send_json(ws: WebSocket, payload: dict) -> bool:
    if ws.client_state != WebSocketState.CONNECTED:
        return False
    try:
        await ws.send_json(payload)
        return True
    except Exception:
        return False


async def _safe_close(ws: WebSocket, code: int = 1000) -> None:
    if ws.client_state == WebSocketState.CONNECTED:
        try:
            await ws.close(code=code)
        except Exception:
            pass


def build_deepgram_ws_url(extra_keywords: set[str] | None = None) -> str:
    params_dict: dict = dict(DEEPGRAM_PARAMS)
    keywords = list(COMMON_BOOSTS)
    if extra_keywords:
        keywords.extend(sorted(extra_keywords))
    params_dict["keywords"] = keywords
    query_string = urllib.parse.urlencode(params_dict, doseq=True)
    return f"{DEEPGRAM_WS_URL}?{query_string}"


@router.websocket("/stream")
async def stt_stream(ws: WebSocket):
    """
    WebSocket proxy for Deepgram STT.

    The browser sends raw audio bytes. We forward them to Deepgram and
    relay transcription results back to the browser.
    """
    # Validate Origin header before accepting (prevents Cross-Site WebSocket Hijacking)
    origin = ws.headers.get("origin")
    if origin and origin not in settings.CORS_ORIGINS:
        await ws.close(code=1008)
        return

    # Authenticate via HttpOnly cookie or Authorization header (never query param)
    token = _extract_ws_token(ws)
    if not token:
        await ws.accept()
        await _safe_send_json(ws, {"type": "error", "message": "Authentication required"})
        await _safe_close(ws, code=1008)
        return

    try:
        payload = jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
        user_id = payload.get("sub")
        if not user_id or is_token_revoked(payload):
            raise JWTError()
    except JWTError:
        await ws.accept()
        await _safe_send_json(ws, {"type": "error", "message": "Invalid or expired token"})
        await _safe_close(ws, code=1008)
        return

    await ws.accept()

    if not settings.DEEPGRAM_API_KEY:
        await _safe_send_json(ws, {"type": "error", "message": "Deepgram API key not configured"})
        await _safe_close(ws, code=1011)
        return

    # Require either an active user-owned interview_id OR mode=drill (still authenticated & rate-limited)
    mode = (ws.query_params.get("mode") or "interview").strip().lower()
    interview_id = (ws.query_params.get("interview_id") or "").strip()
    profile_id = (ws.query_params.get("profile_id") or "").strip()

    if mode != "drill" and not interview_id:
        await _safe_send_json(ws, {"type": "error", "message": "Active interview_id is required"})
        await _safe_close(ws, code=1008)
        return

    # Enforce per-user concurrent stream limit
    current_streams = _ACTIVE_USER_STREAMS.get(user_id, 0)
    if current_streams >= _MAX_CONCURRENT_STREAMS_PER_USER:
        await _safe_send_json(ws, {"type": "error", "message": "Too many concurrent voice streams active."})
        await _safe_close(ws, code=1008)
        return

    # Verify session/profile ownership in DB on every connection
    cache_key = f"{user_id}:drill:{profile_id}" if mode == "drill" else f"{user_id}:{interview_id}"
    extracted_kws: set[str] = set()
    try:
        from db import async_session
        from db.tables import Interview, Profile
        from sqlalchemy import select

        async with async_session() as db:
            if mode == "drill":
                if profile_id:
                    profile_result = await db.execute(
                        select(Profile).where(
                            Profile.id == profile_id,
                            Profile.user_id == user_id,
                        )
                    )
                    profile = profile_result.scalar_one_or_none()
                    if not profile:
                        await _safe_send_json(ws, {"type": "error", "message": "Profile not found or unauthorized"})
                        await _safe_close(ws, code=1008)
                        return
                    if profile.parsed_profile:
                        extracted_kws = sanitize_profile_keywords(profile.parsed_profile)
            else:
                result = await db.execute(
                    select(Interview).where(
                        Interview.id == interview_id,
                        Interview.user_id == user_id,
                    )
                )
                interview = result.scalar_one_or_none()
                if not interview or interview.status != "active":
                    await _safe_send_json(ws, {"type": "error", "message": "Active interview not found or unauthorized"})
                    await _safe_close(ws, code=1008)
                    return

                if cache_key in _INTERVIEW_KEYWORDS_CACHE:
                    _INTERVIEW_KEYWORDS_CACHE.move_to_end(cache_key)
                    extracted_kws = set(_INTERVIEW_KEYWORDS_CACHE[cache_key])
                else:
                    profile_result = await db.execute(
                        select(Profile).where(Profile.id == interview.profile_id)
                    )
                    profile = profile_result.scalar_one_or_none()
                    if profile and profile.parsed_profile:
                        extracted_kws = sanitize_profile_keywords(profile.parsed_profile)
                    _INTERVIEW_KEYWORDS_CACHE[cache_key] = set(extracted_kws)
                    while len(_INTERVIEW_KEYWORDS_CACHE) > _MAX_KEYWORDS_CACHE:
                        _INTERVIEW_KEYWORDS_CACHE.popitem(last=False)
    except Exception as e:
        logger.error(f"Failed to verify session for STT: {e}")
        await _safe_send_json(ws, {"type": "error", "message": "Unable to verify voice session"})
        await _safe_close(ws, code=1011)
        return

    deepgram_url = build_deepgram_ws_url(extracted_kws)
    _ACTIVE_USER_STREAMS[user_id] = current_streams + 1

    try:
        import websockets

        extra_headers = {
            "Authorization": f"Token {settings.DEEPGRAM_API_KEY}",
        }

        ssl_context = ssl.create_default_context()
        try:
            import certifi
            ssl_context.load_verify_locations(certifi.where())
        except ImportError:
            logger.warning("certifi not installed, SSL verification might fail on some platforms.")

        async with websockets.connect(
            deepgram_url,
            additional_headers=extra_headers,
            ssl=ssl_context,
        ) as dg_ws:
            browser_closed = asyncio.Event()

            async def browser_to_deepgram():
                """Forward audio bytes from browser → Deepgram."""
                try:
                    while True:
                        data = await ws.receive_bytes()
                        await dg_ws.send(data)
                except WebSocketDisconnect:
                    browser_closed.set()
                    try:
                        await dg_ws.send(json.dumps({"type": "CloseStream"}))
                    except Exception:
                        pass
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    browser_closed.set()
                    logger.debug(f"Browser→Deepgram relay ended: {e}")

            async def deepgram_to_browser():
                """Forward transcription results from Deepgram → browser."""
                try:
                    async for message in dg_ws:
                        if browser_closed.is_set() or ws.client_state != WebSocketState.CONNECTED:
                            break
                        result = json.loads(message)
                        msg_type = result.get("type")
                        if msg_type == "Results":
                            channel = result.get("channel", {})
                            alternatives = channel.get("alternatives", [])
                            if alternatives:
                                transcript = alternatives[0].get("transcript", "")
                                is_final = result.get("is_final", False)
                                speech_final = result.get("speech_final", False)

                                if transcript:
                                    ok = await _safe_send_json(ws, {
                                        "type": "transcript",
                                        "transcript": transcript,
                                        "is_final": is_final,
                                        "speech_final": speech_final,
                                    })
                                    if not ok:
                                        break
                        elif msg_type == "UtteranceEnd":
                            if not await _safe_send_json(ws, {"type": "utterance_end"}):
                                break
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    if not browser_closed.is_set():
                        logger.warning(f"Deepgram→Browser relay interrupted: {e}")

            t1 = asyncio.create_task(browser_to_deepgram())
            t2 = asyncio.create_task(deepgram_to_browser())
            try:
                done, pending = await asyncio.wait(
                    {t1, t2},
                    timeout=settings.INTERVIEW_MAX_SECONDS,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for task in pending:
                    task.cancel()
                if pending:
                    await asyncio.gather(*pending, return_exceptions=True)
            finally:
                for task in (t1, t2):
                    if not task.done():
                        task.cancel()

    except Exception as e:
        err_text = str(e)
        logger.error(f"Deepgram proxy error: {err_text}")
        is_quota_error = "402" in err_text or "429" in err_text or "insufficient" in err_text.lower()
        msg = (
            "Deepgram streaming quota or rate limit reached. Switching to browser speech recognition."
            if is_quota_error
            else "Voice streaming connection interrupted. Switching to browser speech recognition."
        )
        await _safe_send_json(ws, {
            "type": "error",
            "code": "stt_fallback",
            "message": msg,
        })
        await _safe_close(ws, code=1011)
    finally:
        remaining = _ACTIVE_USER_STREAMS.get(user_id, 1) - 1
        if remaining <= 0:
            _ACTIVE_USER_STREAMS.pop(user_id, None)
        else:
            _ACTIVE_USER_STREAMS[user_id] = remaining
