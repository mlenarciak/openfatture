"""Small, closed contracts for the two private verification functions. Never echo received data."""
from __future__ import annotations

import hashlib
import re
import unicodedata
from datetime import datetime, timedelta, timezone

REQUEST = re.compile(r"vfy_[0-9A-HJKMNP-TV-Z]{26}")
SESSION = re.compile(r"vs_[a-zA-Z0-9]{6,80}")
DIGEST = re.compile(r"[a-f0-9]{64}")
LINK = re.compile(r"https://verify\.stripe\.com/start/[A-Za-z0-9_=-]+(?:#[A-Za-z0-9_=-]+)?")
MAX_FILE = 5 * 1024 * 1024
REVIEW = timedelta(days=1)


class Unavailable(Exception):
    """Retryable infrastructure, provider or protocol failure."""


class Mismatch(Exception):
    """Unsupported document or a conclusive mismatch. Contains no identifying details."""


def require(condition):
    if not condition:
        raise Unavailable()


def match(condition):
    if not condition:
        raise Mismatch()


def valid(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def fingerprint(*parts):
    return hashlib.sha256("\0".join(parts).encode("utf-8")).hexdigest()


def normal(name):
    match(isinstance(name, str) and 0 < len(name) <= 160)
    value = " ".join(unicodedata.normalize("NFC", name).split()).upper()
    match(value and all(c.isalpha() or c in " '-’" for c in value))
    return value


def now():
    return datetime.now(timezone.utc)


def due(text, clock):
    require(isinstance(text, str) and len(text) == 24 and text.endswith("Z"))
    expires = datetime.fromisoformat(text)
    require(clock < expires <= clock + REVIEW + timedelta(seconds=5))
    return expires


def valid_request(payload, clock, *, allow_session=True):
    keys = {"action", "request", "correlation", "holder", "file", "expires"}
    require(isinstance(payload, dict) and payload.get("action") == "check")
    if allow_session and "session" in payload:
        require(valid(SESSION, payload["session"]))
        keys.add("session")
    require(payload.keys() == keys and valid(REQUEST, payload["request"]))
    require(valid(DIGEST, payload["holder"]) and valid(DIGEST, payload["correlation"]))
    f = payload["file"]
    require(isinstance(f, dict) and f.keys() == {"slot", "bytes", "content_type", "sha256"})
    require(f["slot"] == "certificate" and f["content_type"] == "application/pdf")
    require(valid(DIGEST, f["sha256"]) and type(f["bytes"]) is int and 0 < f["bytes"] <= MAX_FILE)
    return due(payload["expires"], clock)
