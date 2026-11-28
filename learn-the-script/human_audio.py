"""Serve only explicitly catalogued human pronunciation recordings."""

import json
from pathlib import Path

SITE_DIR = Path(__file__).resolve().parent / "site"
MANIFEST_PATH = SITE_DIR / "audio" / "human" / "manifest.json"


def load_recordings():
    if not MANIFEST_PATH.exists():
        return {}
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))["letters"]


def apply_recordings(letter, recordings):
    """Never fall back to legacy TTS, including after a database rebuild."""
    recording = recordings.get(str(letter["letter_id"]), {})
    for kind in ("name", "sound", "example"):
        clip = recording.get(kind)
        path = clip.get("path") if clip else None
        if path and (not path.startswith("audio/human/") or ".." in Path(path).parts):
            path = None
        if path and not (SITE_DIR / path).is_file():
            path = None
        if kind in ("name", "example") and clip and clip.get("text") != letter.get(kind):
            path = None
        letter[f"{kind}_audio_path"] = path
    letter["audio_pronunciation"] = recording.get("pronunciation", "")
