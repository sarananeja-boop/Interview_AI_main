"""
Security utilities for Database Encryption and PII Masking.
"""

import json
import re
from typing import Any
from cryptography.fernet import Fernet
from sqlalchemy.types import TypeDecorator, String, Text

from config import settings

# Initialize Fernet with the secure key from .env
if not settings.DB_ENCRYPTION_KEY:
    raise ValueError("DB_ENCRYPTION_KEY must be set in production")
    
# Fernet keys must be 32 URL-safe base64-encoded bytes. 
# We ensure the key meets this by padding or slicing if necessary, 
# though secrets.token_urlsafe(32) provides 43 chars.
key_bytes = settings.DB_ENCRYPTION_KEY.encode('utf-8')
if len(key_bytes) != 44:
    import base64
    import hashlib
    # Derive a valid 32-byte fernet key from the env variable
    key_bytes = base64.urlsafe_b64encode(hashlib.sha256(key_bytes).digest())

cipher = Fernet(key_bytes)


class EncryptedText(TypeDecorator):
    """
    SQLAlchemy TypeDecorator that encrypts text on the way into the DB
    and decrypts it on the way out.
    Used for storing PII (like resumes) securely at rest.
    """
    impl = Text
    cache_ok = True

    def process_bind_param(self, value: str | None, dialect: Any) -> str | None:
        if value is None:
            return None
        return cipher.encrypt(value.encode('utf-8')).decode('utf-8')

    def process_result_value(self, value: str | None, dialect: Any) -> str | None:
        if value is None:
            return None
        try:
            return cipher.decrypt(value.encode('utf-8')).decode('utf-8')
        except Exception:
            # Fallback if the data was already in the DB unencrypted
            # (e.g. before we added encryption)
            return value


class EncryptedJSON(TypeDecorator):
    """
    SQLAlchemy TypeDecorator that encrypts JSON on the way into the DB.
    """
    impl = Text
    cache_ok = True

    def process_bind_param(self, value: dict | list | None, dialect: Any) -> str | None:
        if value is None:
            return None
        json_str = json.dumps(value)
        return cipher.encrypt(json_str.encode('utf-8')).decode('utf-8')

    def process_result_value(self, value: str | None, dialect: Any) -> dict | list | None:
        if value is None:
            return None
        try:
            decrypted = cipher.decrypt(value.encode('utf-8')).decode('utf-8')
            return json.loads(decrypted)
        except Exception:
            # Fallback for old unencrypted data
            try:
                return json.loads(value)
            except Exception:
                return None


def mask_pii_enhanced(text: str) -> str:
    """
    Advanced PII masking function for resumes before sending to LLM or vector store.
    Masks emails, phone numbers, Aadhaar numbers, and PAN cards.
    """
    if not text:
        return text

    # Mask Emails
    text = re.sub(r'\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b', '[EMAIL_REDACTED]', text)

    # Mask Aadhaar (12 digits, optional space/hyphen separators) before phone matching
    text = re.sub(r'(?<!\d)\d{4}[\s\-]?\d{4}[\s\-]?\d{4}(?!\d)', '[AADHAAR_REDACTED]', text)

    # Mask Indian & formatted phone numbers (+91 98765 43210, +91-98765-43210, 09876543210, 98765-43210)
    text = re.sub(
        r'(?<!\d)(?:(?:\+|0{0,2})91[\s\-]?|0)?[6-9]\d{4}[\s\-]?\d{5}(?!\d)',
        '[PHONE_REDACTED]',
        text,
    )

    # Mask PAN Card (5 uppercase letters, 4 digits, 1 uppercase letter)
    text = re.sub(r'\b[A-Z]{5}[0-9]{4}[A-Z]\b', '[PAN_REDACTED]', text)

    return text


_SENSITIVE_PROFILE_KEYS = frozenset({
    "email", "email_address", "phone", "phone_number",
    "mobile", "mobile_number", "contact", "contact_number", "address",
})


def scrub_parsed_profile_pii(data: Any) -> Any:
    """Recursively remove direct contact fields and redact PII strings from parsed profiles."""
    if isinstance(data, dict):
        cleaned = {}
        for k, v in data.items():
            if str(k).lower().strip() in _SENSITIVE_PROFILE_KEYS:
                continue
            cleaned[k] = scrub_parsed_profile_pii(v)
        return cleaned
    if isinstance(data, list):
        return [scrub_parsed_profile_pii(item) for item in data]
    if isinstance(data, str):
        return mask_pii_enhanced(data)
    return data
