from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel
import httpx
import logging
import os

from config import settings
from api.auth import get_current_user
from db.tables import User
from fastapi import Depends

logger = logging.getLogger(__name__)
router = APIRouter()

class TTSRequest(BaseModel):
    text: str
    voice: str = "aura-stella-en"  # Default female professional voice

async def generate_deepgram_tts(req: TTSRequest):
    if not settings.DEEPGRAM_API_KEY:
        raise HTTPException(status_code=500, detail="Deepgram API key not configured")

    url = f"https://api.deepgram.com/v1/speak?model={req.voice}"
    headers = {
        "Authorization": f"Token {settings.DEEPGRAM_API_KEY}",
        "Content-Type": "application/json"
    }
    payload = {"text": req.text}

    logger.info(f"Deepgram TTS request: voice={req.voice}, text_length={len(req.text)}")

    async with httpx.AsyncClient(timeout=30.0) as client:
        response = await client.post(url, headers=headers, json=payload)
        if response.status_code != 200:
            logger.error(f"Deepgram TTS error: {response.text}")
            raise HTTPException(status_code=500, detail="TTS generation failed")
            
        return Response(
            content=response.content, 
            media_type="audio/mpeg",
            headers={"Cache-Control": "no-cache", "Accept-Ranges": "bytes"}
        )

# Initialize Google Client once
_google_tts_client = None

def get_google_tts_client():
    global _google_tts_client
    if _google_tts_client is None:
        from google.cloud import texttospeech
        from google.oauth2 import service_account
        
        credentials = None
        if hasattr(settings, "GOOGLE_TTS_CREDENTIALS_PATH") and os.path.exists(settings.GOOGLE_TTS_CREDENTIALS_PATH):
            credentials = service_account.Credentials.from_service_account_file(settings.GOOGLE_TTS_CREDENTIALS_PATH)
            logger.info("Loaded Google TTS credentials from JSON file.")
        
        # We use the sync client here in a separate thread if needed, or async client.
        # google-cloud-texttospeech provides an Async client!
        _google_tts_client = texttospeech.TextToSpeechAsyncClient(credentials=credentials)
    return _google_tts_client

async def generate_google_tts(req: TTSRequest):
    from google.cloud import texttospeech
    
    try:
        client = get_google_tts_client()
    except Exception as e:
        logger.error(f"Failed to init Google TTS Client: {e}")
        raise HTTPException(status_code=500, detail="Google TTS misconfigured")

    # Map deepgram voices to Google Indian English voices
    google_voice = "en-IN-Neural2-C" # Premium Neural2 Indian male voice

    synthesis_input = texttospeech.SynthesisInput(text=req.text)
    voice = texttospeech.VoiceSelectionParams(
        language_code="en-IN",
        name=google_voice
    )
    audio_config = texttospeech.AudioConfig(
        audio_encoding=texttospeech.AudioEncoding.MP3
    )

    logger.info(f"Google TTS request: voice={google_voice}, text_length={len(req.text)}")

    try:
        response = await client.synthesize_speech(
            input=synthesis_input, voice=voice, audio_config=audio_config
        )
        
        return Response(
            content=response.audio_content, 
            media_type="audio/mpeg",
            headers={"Cache-Control": "no-cache", "Accept-Ranges": "bytes"}
        )
    except Exception as e:
        logger.error(f"Google TTS error: {e}")
        raise HTTPException(status_code=500, detail=f"Google TTS failed: {str(e)}")

@router.post("/")
async def generate_tts(req: TTSRequest, user: User = Depends(get_current_user)):
    """
    Generate Text-to-Speech using Deepgram as primary (with Google TTS fallback).
    Proxies the request so the API key stays server-side.
    """
    try:
        if getattr(settings, "TTS_PROVIDER", "deepgram") == "google":
            try:
                return await generate_google_tts(req)
            except Exception as e:
                logger.warning(f"Google TTS failed ({e}), falling back to Deepgram TTS...")
                return await generate_deepgram_tts(req)
        else:
            try:
                return await generate_deepgram_tts(req)
            except Exception as e:
                logger.warning(f"Deepgram TTS failed ({e}), falling back to Google TTS...")
                return await generate_google_tts(req)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"TTS proxy error: {e}")
        raise HTTPException(status_code=500, detail="An internal error occurred during TTS generation")
