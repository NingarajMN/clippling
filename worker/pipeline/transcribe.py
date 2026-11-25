from __future__ import annotations

import json
import os
from pathlib import Path

import httpx
from dotenv import load_dotenv

load_dotenv()

DEEPGRAM_URL = "https://api.deepgram.com/v1/listen"


def transcribe_audio(job_dir: Path | str, language: str = "multi", force: bool = False) -> dict:
    job_dir = Path(job_dir)
    audio_path = job_dir / "audio.mp3"
    cache_path = job_dir / "transcript.json"

    if cache_path.exists() and not force:
        print(f"[transcribe] Using cached transcript -> {cache_path}")
        return json.loads(cache_path.read_text(encoding="utf-8"))

    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file not found: {audio_path}")

    api_key = os.getenv("DEEPGRAM_API_KEY")
    if not api_key:
        raise RuntimeError("Missing DEEPGRAM_API_KEY in .env")

    print(f"[transcribe] Sending {audio_path.name} to Deepgram Nova-3...")
    params = {
        "model": "nova-3",
        "smart_format": "true",
        "punctuate": "true",
        "utterances": "true",
        "language": language,
    }
    headers = {
        "Authorization": f"Token {api_key}",
        "Content-Type": "audio/mpeg",
    }

    with audio_path.open("rb") as f:
        resp = httpx.post(
            DEEPGRAM_URL,
            params=params,
            headers=headers,
            content=f.read(),
            timeout=300.0,
        )

    if resp.status_code != 200:
        raise RuntimeError(f"Deepgram API error {resp.status_code}: {resp.text}")

    raw = resp.json()
    results = raw.get("results", {})
    alt = (results.get("channels") or [{}])[0].get("alternatives", [{}])[0]

    words = [
        {
            "word": w.get("word", ""),
            "punctuated_word": w.get("punctuated_word", w.get("word", "")),
            "start": float(w["start"]),
            "end": float(w["end"]),
        }
        for w in alt.get("words", [])
    ]

    utterances = [
        {
            "start": float(u["start"]),
            "end": float(u["end"]),
            "text": u.get("transcript", "").strip(),
        }
        for u in results.get("utterances", [])
        if u.get("transcript", "").strip()
    ]

    data = {"utterances": utterances, "words": words}
    cache_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[transcribe] Saved {len(utterances)} utterances and {len(words)} words -> {cache_path}")
    return data


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python pipeline/transcribe.py <job_id>")
        sys.exit(1)

    job_dir = Path("tmp") / sys.argv[1]
    out = transcribe_audio(job_dir)
    for u in out["utterances"][:5]:
        print(f"  [{u['start']:.1f}s - {u['end']:.1f}s] {u['text']}")
