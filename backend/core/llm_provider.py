"""
LLM Provider Abstraction Layer with Automatic Backup.

Uses OpenRouter API (OpenAI-compatible) with auto-routing to the best
available free model via 'openrouter/free'.
If OpenRouter fails or is rate-limited (429), immediately switches to Groq API
as a ultra-fast backup.
"""

import asyncio
from datetime import datetime
import json
import logging
import re
from typing import AsyncIterator, Type

import httpx
from pydantic import BaseModel, ValidationError

from config import settings
from core.circuit_breaker import CircuitBreaker, CircuitOpenError

logger = logging.getLogger(__name__)

# Groq free-tier TPM ceiling guard (~8,000 TPM per model)
GROQ_SAFE_INPUT_TOKEN_LIMIT = 5200
_THINK_TAG_RE = re.compile(r"<think>[\s\S]*?(?:</think>|$)", re.IGNORECASE)


def get_temporal_grounding_note(now: datetime | None = None) -> str:
    """Authoritative live date anchor injected into every LLM system prompt."""
    dt = now or datetime.now()
    today_str = dt.strftime("%B %d, %Y")
    return (
        f"CURRENT DATE: {today_str} (Year {dt.year}). "
        f"Treat {today_str} as today's real calendar date. Any month or year on or before {today_str} "
        f"is in the PAST or PRESENT (completed or ongoing) — NEVER call dates on or before {today_str} "
        f"'in the future', 'upcoming', 'scheduled', or 'unverified future experience'."
    )


def _with_temporal_context(system_prompt: str) -> str:
    if system_prompt and "CURRENT DATE:" in system_prompt:
        return system_prompt
    anchor = get_temporal_grounding_note()
    return f"{anchor}\n\n{system_prompt}" if system_prompt else anchor


def _strip_think_blocks(text: str) -> str:
    if not text:
        return ""
    return _THINK_TAG_RE.sub("", text).strip()


def _estimate_payload_tokens(payload: dict) -> int:
    """Fast heuristic (~4 chars/token) to avoid blowing Groq's 8k TPM ceiling."""
    total_chars = 0
    for msg in payload.get("messages", []) or []:
        total_chars += len(str(msg.get("content", "")))
    return total_chars // 4


def _extract_and_validate_json(text: str, schema: Type[BaseModel] | None) -> dict:
    cleaned = _strip_think_blocks(text)
    match = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", cleaned)
    if match:
        cleaned = match.group(1).strip()
    else:
        match = re.search(r"(\{[\s\S]*\}|\[[\s\S]*\])", cleaned)
        if match:
            cleaned = match.group(1).strip()
    parsed = json.loads(cleaned)
    if schema is not None:
        return schema.model_validate(parsed).model_dump()
    return parsed


class RateLimitError(Exception):
    """Raised when all AI providers (primary and backup) are rate limited."""
    pass


class LLMProvider:
    """Unified LLM interface.

    Architecture:
      Interview: Groq (primary, free) → Gemini 3.5 Flash (backup) → OpenRouter Llama 3.3 70B (third backup, cheap paid)
      News:      OpenRouter Llama 3.3 70B (primary, cheap paid) — NO Gemini
      Eval:      Gemini 3.5 Flash (primary) → Groq (fallback)
    """

    def __init__(self):
        self.provider = settings.LLM_PROVIDER
        self.model = settings.LLM_MODEL
        self.api_keys = [k for k in [settings.OPENROUTER_API_KEY, getattr(settings, 'OPENROUTER_API_KEY_2', '')] if k]
        self.current_key_idx = 0
        self.base_url = "https://openrouter.ai/api/v1"
            
        self.api_key = self.api_keys[self.current_key_idx] if self.api_keys else ""

        # OpenRouter models: Llama 3.3 70B for fast chat/news, Qwen3 235B for deep evaluation
        self.openrouter_model = getattr(settings, 'OPENROUTER_MODEL', '') or "meta-llama/llama-3.3-70b-instruct"
        self.openrouter_eval_model = getattr(settings, 'OPENROUTER_EVAL_MODEL', '') or "qwen/qwen3-235b-a22b-2507"

        # Groq configuration (with multi-key rotation & separate Interview vs Eval models)
        self.groq_api_keys = [
            k for k in [
                getattr(settings, 'GROQ_API_KEY', ''),
                getattr(settings, 'GROQ_API_KEY_2', ''),
                getattr(settings, 'GROQ_API_KEY_3', ''),
            ] if k
        ]
        self.current_groq_key_idx = 0
        self.groq_api_key = self.groq_api_keys[0] if self.groq_api_keys else ""
        self.groq_model = getattr(settings, 'GROQ_MODEL', '') or "qwen/qwen3.8-27b"
        self.groq_eval_model = getattr(settings, 'GROQ_EVAL_MODEL', '') or "openai/gpt-oss-120b"
        
        # Gemini configuration (Tier 3 backup: gemini-3.5-flash-lite)
        self.gemini_api_key = getattr(settings, 'GEMINI_API_KEY', '')
        self.gemini_eval_model = getattr(settings, 'GEMINI_EVAL_MODEL', '') or "gemini-3.5-flash-lite"

        self.headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": "http://localhost:3000",
            "X-Title": "IIM Interview Simulator",
        }

        # Shared per-event-loop HTTP client pool & per-provider circuit breakers
        self._http_client: httpx.AsyncClient | None = None
        self._http_client_loop: asyncio.AbstractEventLoop | None = None
        self.groq_circuit = CircuitBreaker(failure_threshold=3, recovery_timeout=30.0, name="groq")
        self.openrouter_circuit = CircuitBreaker(failure_threshold=3, recovery_timeout=30.0, name="openrouter")
        self.gemini_circuit = CircuitBreaker(failure_threshold=3, recovery_timeout=30.0, name="gemini")

        logger.info(
            f"LLM Provider initialized | "
            f"Interview: Groq ({self.groq_model}) → OpenRouter ({self.openrouter_model}) → Gemini ({self.gemini_eval_model}) | "
            f"Eval: Groq ({self.groq_eval_model}) → OpenRouter ({self.openrouter_eval_model}) → Gemini ({self.gemini_eval_model})"
        )

    def _get_http_client(self) -> httpx.AsyncClient:
        """Return a pooled httpx.AsyncClient bound to the current running event loop."""
        loop = asyncio.get_running_loop()
        if (
            self._http_client is None
            or self._http_client.is_closed
            or self._http_client_loop is not loop
        ):
            self._http_client = httpx.AsyncClient(
                timeout=35.0,
                limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
            )
            self._http_client_loop = loop
        return self._http_client

    def _rotate_key(self):
        if not self.api_keys:
            return
        self.current_key_idx = (self.current_key_idx + 1) % len(self.api_keys)
        self.api_key = self.api_keys[self.current_key_idx]

    def _rotate_groq_key(self):
        if not self.groq_api_keys:
            return
        self.current_groq_key_idx = (self.current_groq_key_idx + 1) % len(self.groq_api_keys)
        self.groq_api_key = self.groq_api_keys[self.current_groq_key_idx]

    def _mask_key(self, text: str) -> str:
        """Redact API keys from any strings for secure logging."""
        if not text or not isinstance(text, str):
            return str(text)
        if self.api_key:
            text = text.replace(self.api_key, "[OPENROUTER_KEY_REDACTED]")
        for k in self.api_keys:
            if k:
                text = text.replace(k, "[OPENROUTER_KEY_REDACTED]")
        for gk in getattr(self, 'groq_api_keys', []):
            if gk:
                text = text.replace(gk, "[GROQ_KEY_REDACTED]")
        if getattr(self, 'gemini_api_key', None):
            text = text.replace(self.gemini_api_key, "[GEMINI_KEY_REDACTED]")
        return text

    def _log_token_usage(self, provider: str, model: str, result: dict, headers: dict | None = None) -> None:
        """Log exact measured token usage (including hidden reasoning/thinking tokens) to token_usage.jsonl & token_usage.csv."""
        try:
            from datetime import datetime, timezone
            from pathlib import Path

            usage = result.get("usage") or {}
            prompt_tokens = int(usage.get("prompt_tokens") or 0)
            completion_tokens = int(usage.get("completion_tokens") or 0)
            total_tokens = int(usage.get("total_tokens") or (prompt_tokens + completion_tokens))

            # Capture explicit reasoning_tokens (Groq/OpenAI) OR hidden thinking tokens (Gemini total - prompt - completion)
            details = usage.get("completion_tokens_details") or {}
            reasoning_tokens = int(details.get("reasoning_tokens") or 0)
            if reasoning_tokens == 0 and total_tokens > (prompt_tokens + completion_tokens):
                reasoning_tokens = total_tokens - (prompt_tokens + completion_tokens)

            rem_req = headers.get("x-ratelimit-remaining-requests", "") if headers else ""
            rem_tok = headers.get("x-ratelimit-remaining-tokens", "") if headers else ""

            ts = datetime.now(timezone.utc).isoformat()
            backend_dir = Path(__file__).parent.parent
            jsonl_path = backend_dir / "token_usage.jsonl"
            csv_path = backend_dir / "token_usage.csv"

            record = {
                "timestamp": ts,
                "provider": provider,
                "model": model,
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "reasoning_tokens": reasoning_tokens,
                "total_tokens": total_tokens,
                "remaining_requests": rem_req,
                "remaining_tokens": rem_tok,
            }
            with open(jsonl_path, "a", encoding="utf-8") as f:
                f.write(json.dumps(record) + "\n")

            write_header = not csv_path.exists()
            with open(csv_path, "a", encoding="utf-8") as cf:
                if write_header:
                    cf.write("timestamp,provider,model,prompt_tokens,completion_tokens,reasoning_tokens,total_tokens,remaining_requests,remaining_tokens\n")
                cf.write(f"{ts},{provider},{model},{prompt_tokens},{completion_tokens},{reasoning_tokens},{total_tokens},{rem_req},{rem_tok}\n")
        except Exception as log_err:
            logger.debug(f"Token usage log error: {log_err}")

    async def _make_groq_request(self, payload: dict, model_override: str | None = None) -> dict:
        """Make API request to Groq with automatic key rotation and circuit breaker."""
        if not self.groq_api_keys:
            raise RateLimitError("AI service rate limited and no GROQ_API_KEY is configured.")

        async def _execute() -> dict:
            target_model = model_override or self.groq_model
            groq_payload = dict(payload)
            groq_payload["model"] = target_model

            attempts = len(self.groq_api_keys)
            logger.info(f"⚡ Using Groq API ({target_model})...")
            client = self._get_http_client()

            for attempt in range(attempts):
                headers = {
                    "Authorization": f"Bearer {self.groq_api_key}",
                    "Content-Type": "application/json",
                }
                try:
                    response = await client.post(
                        "https://api.groq.com/openai/v1/chat/completions",
                        headers=headers,
                        json=groq_payload,
                    )
                    if response.status_code == 200:
                        logger.info(f"✓ Groq API ({target_model}) request successful!")
                        result = response.json()
                        self._log_token_usage("groq", target_model, result, dict(response.headers))
                        for choice in result.get("choices", []):
                            content = choice.get("message", {}).get("content", "")
                            if content and "<think>" in content.lower():
                                choice["message"]["content"] = _strip_think_blocks(content)
                                logger.info("Stripped <think> block from Groq response.")
                        return result
                    if response.status_code == 429 and attempt < attempts - 1:
                        logger.warning(f"Groq hit rate limit on key {self.current_groq_key_idx+1}, rotating key... (attempt {attempt+1}/{attempts})")
                        self._rotate_groq_key()
                        await asyncio.sleep(0.5)
                        continue
                    try:
                        error_data = response.json()
                        error_msg = error_data.get("error", {}).get("message", f"HTTP {response.status_code}")
                    except Exception:
                        error_msg = f"HTTP {response.status_code}: {response.text}"
                    raise Exception(self._mask_key(f"Groq API error: {error_msg}"))
                except Exception as e:
                    if attempt < attempts - 1 and ("timeout" in str(e).lower() or "429" in str(e) or "connection" in str(e).lower()):
                        self._rotate_groq_key()
                        await asyncio.sleep(0.5)
                        continue
                    raise Exception(self._mask_key(f"Groq failed: {str(e)}"))

            raise RateLimitError("AI services (Groq) are currently busy. Please try again in 15 seconds.")

        return await self.groq_circuit.call(_execute)

    async def _make_gemini_request(self, payload: dict) -> dict:
        """Make API request to Gemini API through pooled client and circuit breaker."""
        if not self.gemini_api_key:
            raise RateLimitError("GEMINI_API_KEY is missing.")

        async def _execute() -> dict:
            gemini_payload = dict(payload)
            req_model = payload.get("model", "")
            if not req_model or not req_model.startswith("gemini"):
                req_model = self.gemini_eval_model or "gemini-flash-lite-latest"
            gemini_payload["model"] = req_model

            headers = {
                "Authorization": f"Bearer {self.gemini_api_key}",
                "Content-Type": "application/json",
            }
            logger.info(f"⚡ Using Gemini API ({req_model})...")
            client = self._get_http_client()

            for attempt in range(2):
                try:
                    response = await client.post(
                        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
                        headers=headers,
                        json=gemini_payload,
                    )
                    if response.status_code == 200:
                        logger.info("✓ Gemini API request successful!")
                        res_json = response.json()
                        self._log_token_usage("gemini", req_model, res_json, dict(response.headers))
                        return res_json
                    if response.status_code == 429 and attempt < 1:
                        logger.warning(f"Gemini hit rate limit, retrying in 1s... (attempt {attempt+1}/2)")
                        await asyncio.sleep(1)
                        continue
                    try:
                        error_data = response.json()
                        error_msg = error_data.get("error", {}).get("message", f"HTTP {response.status_code}")
                    except Exception:
                        error_msg = f"HTTP {response.status_code}: {response.text}"
                    raise Exception(self._mask_key(f"Gemini API error: {error_msg}"))
                except Exception as e:
                    if attempt < 1 and ("timeout" in str(e).lower() or "429" in str(e) or "connection" in str(e).lower()):
                        await asyncio.sleep(1)
                        continue
                    raise Exception(self._mask_key(f"Gemini failed: {str(e)}"))

            raise RateLimitError("Gemini services are currently busy. Please try again in 15 seconds.")

        return await self.gemini_circuit.call(_execute)

    async def _make_openrouter_request(self, payload: dict, model_override: str | None = None) -> dict:
        """Make API request to OpenRouter with automatic key rotation and circuit breaker."""
        if not self.api_keys:
            raise Exception("No OpenRouter API keys configured.")

        async def _execute() -> dict:
            target_model = model_override or self.openrouter_model
            or_payload = dict(payload)
            or_payload["model"] = target_model

            logger.info(f"🦙 Using OpenRouter ({target_model})...")
            client = self._get_http_client()

            openrouter_attempts = max(len(self.api_keys), 2)
            for attempt in range(openrouter_attempts):
                request_headers = {
                    "Authorization": f"Bearer {self.api_key}",
                    "Content-Type": "application/json",
                    "HTTP-Referer": "http://localhost:3000",
                    "X-Title": "IIM Interview Simulator",
                }
                try:
                    response = await client.post(
                        f"{self.base_url}/chat/completions",
                        headers=request_headers,
                        json=or_payload,
                    )

                    if response.status_code == 200:
                        logger.info(f"✓ OpenRouter ({target_model}) request successful!")
                        res_json = response.json()
                        self._log_token_usage("openrouter", target_model, res_json, dict(response.headers))
                        return res_json

                    if response.status_code == 429:
                        if attempt < openrouter_attempts - 1:
                            logger.warning(f"OpenRouter key {attempt+1} rate limited. Rotating...")
                            self._rotate_key()
                            await asyncio.sleep(0.5)
                            continue
                        raise RateLimitError("OpenRouter rate limited on all keys.")

                    try:
                        error_data = response.json()
                        error_msg = error_data.get("error", {}).get("message", f"HTTP {response.status_code}")
                    except Exception:
                        error_msg = f"HTTP {response.status_code}: {response.text}"
                    raise Exception(self._mask_key(f"OpenRouter error: {error_msg}"))

                except Exception as e:
                    if attempt < openrouter_attempts - 1 and not isinstance(e, RateLimitError):
                        logger.warning(f"OpenRouter attempt {attempt+1} failed ({self._mask_key(str(e))}). Rotating...")
                        self._rotate_key()
                        await asyncio.sleep(0.5)
                        continue
                    raise

            raise RateLimitError("OpenRouter exhausted all attempts.")

        return await self.openrouter_circuit.call(_execute)

    async def _make_request(self, payload: dict) -> dict:
        """Route live interview requests with Groq 8k-TPM guard:
        Tier 1 (Free): Groq (skipped automatically if estimated prompt > 5,200 tokens)
        Tier 2: OpenRouter (Llama 3.3 70B across keys)
        Tier 3: Gemini (gemini-3.5-flash-lite)
        """
        est_tokens = _estimate_payload_tokens(payload)
        if est_tokens <= GROQ_SAFE_INPUT_TOKEN_LIMIT:
            groq_free_chain = [self.groq_model, "openai/gpt-oss-120b", "openai/gpt-oss-20b"]
            seen = set()
            for g_model in groq_free_chain:
                if not g_model or g_model in seen:
                    continue
                seen.add(g_model)
                try:
                    return await self._make_groq_request(payload, model_override=g_model)
                except CircuitOpenError:
                    logger.warning("Groq circuit breaker OPEN — fast-failing to OpenRouter.")
                    break
                except Exception as e_groq:
                    logger.warning(f"Groq ({g_model}) hit limit ({self._mask_key(str(e_groq))}). Trying next free option...")
        else:
            logger.info(f"Skipping Groq free tier (estimated prompt {est_tokens} tokens > {GROQ_SAFE_INPUT_TOKEN_LIMIT} TPM guard); routing directly to OpenRouter.")

        # Tier 2: OpenRouter (Key 1 -> Key 2)
        try:
            return await self._make_openrouter_request(payload, model_override=self.openrouter_model)
        except Exception as e_or:
            logger.warning(f"All Groq & OpenRouter options failed ({self._mask_key(str(e_or))}). Using LAST RESORT Gemini ({self.gemini_eval_model})...")
            return await self._make_gemini_request(payload)


    async def generate(
        self,
        system_prompt: str,
        user_message: str,
        schema: Type[BaseModel] | None = None,
        temperature: float = 0.7,
    ) -> dict | str:
        """
        Generate a response from the LLM.

        Args:
            system_prompt: System instructions (persona, rules, context)
            user_message: The user's input
            schema: Optional Pydantic model for structured JSON output
            temperature: Creativity control (0.0-1.0)

        Returns:
            dict if schema is provided (parsed JSON), str otherwise
        """
        messages = [
            {"role": "system", "content": _with_temporal_context(system_prompt)},
            {"role": "user", "content": user_message},
        ]

        payload: dict = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": 4096,
        }

        if schema is not None:
            schema_json = json.dumps(schema.model_json_schema(), indent=2)
            messages[0]["content"] += f"\n\nYou MUST respond with valid JSON matching this schema:\n```json\n{schema_json}\n```\nRespond ONLY with the JSON object, no markdown fences or extra text."

        for attempt in range(2):
            data = await self._make_request(payload)

            if "choices" not in data or not data["choices"]:
                error_msg = data.get("error", {}).get("message", str(data))
                logger.error(f"LLM returned no choices: {error_msg}")
                if attempt == 0:
                    logger.warning("Retrying LLM call after empty choices...")
                    await asyncio.sleep(1)
                    continue
                raise Exception("Interview engine error: LLM returned no valid response. Try again.")

            text = _strip_think_blocks(data["choices"][0]["message"]["content"] or "")

            if schema is not None:
                try:
                    return _extract_and_validate_json(text, schema)
                except (json.JSONDecodeError, ValidationError) as e:
                    if attempt == 0:
                        logger.warning(f"JSON decode/validation failed, retrying generation. Error: {e}")
                        continue
                    logger.error(f"Failed to parse/validate JSON: {e}\nRaw text: {text[:500]}")
                    raise Exception("LLM returned malformed JSON that could not be parsed.")
            else:
                return text

    async def generate_with_history(
        self,
        system_prompt: str,
        conversation_history: list[dict],
        schema: Type[BaseModel] | None = None,
        temperature: float = 0.7,
    ) -> dict | str:
        """
        Generate with full conversation history (for multi-turn interviews).

        Args:
            system_prompt: System instructions
            conversation_history: List of {"role": "user"|"model"|"assistant", "content": "..."}
            schema: Optional Pydantic schema for structured output
            temperature: Creativity control
        """
        messages = [{"role": "system", "content": _with_temporal_context(system_prompt)}]

        for msg in conversation_history:
            role = msg["role"]
            if role in ("model", "interviewer"):
                role = "assistant"
            elif role in ("candidate",):
                role = "user"
            messages.append({"role": role, "content": msg["content"]})

        payload: dict = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": 4096,
        }

        if schema is not None:
            schema_json = json.dumps(schema.model_json_schema(), indent=2)
            messages[0]["content"] += f"\n\nRespond with valid JSON matching this schema:\n```json\n{schema_json}\n```"

        for attempt in range(2):
            data = await self._make_request(payload)

            if "choices" not in data or not data["choices"]:
                error_msg = data.get("error", {}).get("message", str(data))
                logger.error(f"LLM returned no choices (history): {error_msg}")
                if attempt == 0:
                    logger.warning("Retrying LLM call after empty choices...")
                    await asyncio.sleep(1)
                    continue
                raise Exception("Interview engine error: LLM returned no valid response. Try again.")

            text = _strip_think_blocks(data["choices"][0]["message"]["content"] or "")

            if schema is not None:
                try:
                    return _extract_and_validate_json(text, schema)
                except (json.JSONDecodeError, ValidationError) as e:
                    if attempt == 0:
                        logger.warning(f"JSON decode/validation failed in history, retrying generation. Error: {e}")
                        continue
                    logger.error(f"Failed to parse/validate JSON in history generate: {e}\nRaw text: {text[:500]}")
                    raise Exception("LLM returned malformed JSON that could not be parsed.")
            else:
                return text

    async def _stream_openai_compat(
        self,
        url: str,
        headers: dict[str, str],
        payload: dict,
    ) -> AsyncIterator[str]:
        """Yield raw text deltas from an OpenAI-compatible SSE chat completion stream."""
        stream_payload = dict(payload)
        stream_payload["stream"] = True
        client = self._get_http_client()

        async with client.stream("POST", url, headers=headers, json=stream_payload) as response:
            if response.status_code != 200:
                body = (await response.aread()).decode("utf-8", errors="ignore")[:300]
                raise Exception(self._mask_key(f"Stream HTTP {response.status_code}: {body}"))

            async for line in response.aiter_lines():
                if not line or not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_str)
                except json.JSONDecodeError:
                    continue
                choices = chunk.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                content = delta.get("content")
                if content:
                    yield content

    async def stream_with_history(
        self,
        system_prompt: str,
        conversation_history: list[dict],
        temperature: float = 0.7,
    ) -> AsyncIterator[str]:
        """
        Stream interviewer tokens with <think>...</think> suppression.
        Falls back cleanly across Groq -> OpenRouter -> Gemini before emitting text.
        """
        messages = [{"role": "system", "content": _with_temporal_context(system_prompt)}]
        for msg in conversation_history:
            role = msg["role"]
            if role in ("model", "interviewer"):
                role = "assistant"
            elif role == "candidate":
                role = "user"
            messages.append({"role": role, "content": msg["content"]})

        base_payload: dict = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": 1024,
        }

        est_tokens = _estimate_payload_tokens(base_payload)
        candidates: list[tuple[str, str, dict[str, str], dict]] = []

        if est_tokens <= GROQ_SAFE_INPUT_TOKEN_LIMIT and self.groq_api_keys and not self.groq_circuit.is_open:
            candidates.append((
                "groq",
                "https://api.groq.com/openai/v1/chat/completions",
                {"Authorization": f"Bearer {self.groq_api_key}", "Content-Type": "application/json"},
                {**base_payload, "model": self.groq_model},
            ))
        if self.api_keys and not self.openrouter_circuit.is_open:
            candidates.append((
                "openrouter",
                f"{self.base_url}/chat/completions",
                {
                    "Authorization": f"Bearer {self.api_key}",
                    "Content-Type": "application/json",
                    "HTTP-Referer": "http://localhost:3000",
                    "X-Title": "IIM Interview Simulator",
                },
                {**base_payload, "model": self.openrouter_model},
            ))
        if self.gemini_api_key and not self.gemini_circuit.is_open:
            candidates.append((
                "gemini",
                "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
                {"Authorization": f"Bearer {self.gemini_api_key}", "Content-Type": "application/json"},
                {**base_payload, "model": self.gemini_eval_model},
            ))

        last_err: Exception | None = None
        for provider_name, url, headers, payload in candidates:
            emitted_any = False
            in_think = False
            pending = ""
            try:
                async for delta in self._stream_openai_compat(url, headers, payload):
                    pending += delta
                    while pending:
                        if in_think:
                            end_idx = pending.lower().find("</think>")
                            if end_idx == -1:
                                # Keep trailing 8 chars in case </think> splits across chunks
                                pending = pending[-8:] if len(pending) > 8 else pending
                                break
                            pending = pending[end_idx + 8:]
                            in_think = False
                        else:
                            start_idx = pending.lower().find("<think>")
                            if start_idx != -1:
                                before = pending[:start_idx]
                                if before:
                                    emitted_any = True
                                    yield before
                                pending = pending[start_idx + 7:]
                                in_think = True
                            else:
                                # Hold back up to 7 chars in case "<think>" starts at chunk boundary
                                safe_len = len(pending) - 7
                                if safe_len > 0:
                                    out = pending[:safe_len]
                                    pending = pending[safe_len:]
                                    emitted_any = True
                                    yield out
                                break
                if not in_think and pending:
                    emitted_any = True
                    yield pending
                if emitted_any:
                    return
            except Exception as exc:
                last_err = exc
                logger.warning(
                    f"Streaming provider {provider_name} failed ({self._mask_key(str(exc))}); emitted={emitted_any}"
                )
                if emitted_any:
                    return
                continue

        # Fallback to non-streaming generate_with_history if all streaming attempts failed before emitting
        if last_err:
            logger.info("Falling back to non-streaming generate_with_history after stream errors.")
        full = await self.generate_with_history(
            system_prompt=system_prompt,
            conversation_history=conversation_history,
            temperature=temperature,
        )
        if isinstance(full, str) and full:
            yield full

    async def generate_news(
        self,
        system_prompt: str,
        user_message: str,
        schema: Type[BaseModel] | None = None,
        temperature: float = 0.4,
    ) -> dict | str:
        """
        Generate response using OpenRouter Llama as primary, with Groq as backup (used for news analysis).
        """
        logger.info("📰 Running news analysis with OpenRouter Llama (Groq backup)...")
        messages = [
            {"role": "system", "content": _with_temporal_context(system_prompt)},
            {"role": "user", "content": user_message},
        ]

        payload: dict = {
            "model": self.openrouter_model,
            "messages": messages,
            "temperature": temperature,
        }

        if schema is not None:
            schema_json = json.dumps(schema.model_json_schema(), indent=2)
            messages[0]["content"] += f"\n\nYou MUST respond with valid JSON matching this schema:\n```json\n{schema_json}\n```\nRespond ONLY with the JSON object, no markdown fences or extra text."
            # Set response format to json_object for OpenRouter if possible
            payload["response_format"] = {"type": "json_object"}

        for attempt in range(2):
            try:
                try:
                    data = await self._make_openrouter_request(payload)
                except Exception as or_err:
                    logger.warning(
                        f"OpenRouter news failed ({self._mask_key(str(or_err))}). Falling back to Groq for news..."
                    )
                    groq_fallback_payload = {k: v for k, v in payload.items() if k != "response_format"}
                    try:
                        data = await self._make_groq_request(groq_fallback_payload)
                    except Exception as gr_err:
                        logger.warning(f"Groq news also failed ({self._mask_key(str(gr_err))}). Falling back to Gemini...")
                        data = await self._make_gemini_request(groq_fallback_payload)

                if "choices" not in data or not data["choices"]:
                    if attempt < 1:
                        await asyncio.sleep(1)
                        continue
                    raise Exception("News LLM returned no choices.")

                text = _strip_think_blocks(data["choices"][0]["message"].get("content") or "")

                if schema is not None:
                    try:
                        return _extract_and_validate_json(text, schema)
                    except (json.JSONDecodeError, ValidationError) as e:
                        if attempt < 1:
                            continue
                        raise Exception(f"News LLM returned malformed JSON: {e}")
                else:
                    return text
            except Exception as e:
                if attempt < 1:
                    await asyncio.sleep(1)
                    continue
                raise

    async def generate_eval(
        self,
        system_prompt: str,
        user_message: str,
        schema: Type[BaseModel] | None = None,
        temperature: float = 0.2,
    ) -> dict | str:
        """
        Generate a post-interview evaluation.
        Tier 1: Groq (openai/gpt-oss-120b, 120B, Free separate pool)
        Tier 2: Google Gemini (gemini-3.5-flash-lite, ₹1,000 prepaid balance, 2,000+ RPM / 4M TPM)
        Tier 3: OpenRouter (qwen/qwen3-235b-a22b-2507, 235B)
        """
        logger.info(
            f"📊 Running evaluation with Groq ({self.groq_eval_model}) → "
            f"Gemini ({self.gemini_eval_model}) → OpenRouter ({self.openrouter_eval_model})..."
        )

        messages = [
            {"role": "system", "content": _with_temporal_context(system_prompt)},
            {"role": "user", "content": user_message},
        ]

        payload: dict = {
            "model": self.groq_eval_model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": 8192,
        }

        if schema is not None:
            schema_json = json.dumps(schema.model_json_schema(), indent=2)
            messages[0]["content"] += f"\n\nYou MUST respond with valid JSON matching this schema:\n```json\n{schema_json}\n```\nRespond ONLY with the JSON object, no markdown fences or extra text."

        est_tokens = _estimate_payload_tokens(payload)
        for attempt in range(2):
            try:
                data = None
                # Tier 1 (Free): Try Groq only when prompt fits safely under Groq's 8k TPM ceiling
                if est_tokens <= GROQ_SAFE_INPUT_TOKEN_LIMIT:
                    for g_eval_model in [self.groq_eval_model, self.groq_model]:
                        try:
                            data = await self._make_groq_request(payload, model_override=g_eval_model)
                            break
                        except CircuitOpenError:
                            logger.warning("Groq circuit breaker OPEN — skipping Groq for eval.")
                            break
                        except Exception as e_groq:
                            logger.warning(f"Groq eval ({g_eval_model}) hit limit ({self._mask_key(str(e_groq))}). Trying next...")
                else:
                    logger.info(f"Skipping Groq eval free tier (estimated prompt {est_tokens} tokens > {GROQ_SAFE_INPUT_TOKEN_LIMIT} TPM guard).")

                # Tier 2: OpenRouter (qwen/qwen3-235b-a22b-2507 across both keys)
                if data is None:
                    try:
                        data = await self._make_openrouter_request(payload, model_override=self.openrouter_eval_model)
                    except Exception as e_or:
                        logger.warning(f"All Groq & OpenRouter eval options failed ({self._mask_key(str(e_or))}). Falling back to LAST RESORT Gemini ({self.gemini_eval_model})...")
                        gemini_payload = dict(payload)
                        gemini_payload["model"] = self.gemini_eval_model
                        data = await self._make_gemini_request(gemini_payload)

                if "choices" not in data or not data["choices"]:
                    error_msg = data.get("error", {}).get("message", str(data))
                    logger.error(f"Eval LLM returned no choices: {error_msg}")
                    if attempt < 1:
                        await asyncio.sleep(1)
                        continue
                    raise Exception("Evaluation engine error: LLM returned no valid response.")

                text = _strip_think_blocks(data["choices"][0]["message"].get("content") or "")

                if schema is not None:
                    try:
                        return _extract_and_validate_json(text, schema)
                    except (json.JSONDecodeError, ValidationError) as e:
                        if attempt < 1:
                            logger.warning(f"Eval JSON decode/validation failed, retrying. Error: {e}")
                            continue
                        logger.error(f"Eval failed to parse/validate JSON: {e}\nRaw: {text[:500]}")
                        raise Exception("Evaluation LLM returned malformed JSON.")
                else:
                    return text

            except Exception as e:
                if attempt < 1:
                    await asyncio.sleep(1)
                    continue
                raise


_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")
_ABBREV_END_RE = re.compile(r"\b(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|e\.g|i\.e)\.$", re.IGNORECASE)


async def iter_sentences(token_stream: AsyncIterator[str], min_chars: int = 24) -> AsyncIterator[str]:
    """Buffer streamed tokens and yield clean sentences ready for immediate TTS."""
    buf = ""
    async for chunk in token_stream:
        buf += chunk
        while True:
            match = _SENTENCE_SPLIT_RE.search(buf)
            if not match:
                break
            candidate = buf[:match.start()].strip()
            if len(candidate) < min_chars or _ABBREV_END_RE.search(candidate):
                next_match = _SENTENCE_SPLIT_RE.search(buf, match.end())
                if not next_match:
                    break
                candidate = buf[:next_match.start()].strip()
                buf = buf[next_match.end():]
            else:
                buf = buf[match.end():]
            if candidate:
                yield candidate
    tail = buf.strip()
    if tail:
        yield tail


# Singleton instance
llm = LLMProvider()
