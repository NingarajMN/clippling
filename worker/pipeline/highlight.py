from __future__ import annotations

import json
import os
import time
from pathlib import Path

import httpx
from dotenv import load_dotenv
from google import genai
from google.genai import errors, types
from pydantic import BaseModel, Field

load_dotenv()

FALLBACK_MODELS = [
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.7-flash",
    "gemini-3.8-flash",
]
DEFAULT_GEMINI_TIMEOUT_MS = 35_000


class ClipCandidate(BaseModel):
    title: str = Field(description="Punchy 4-8 word Shorts title")
    start_sec: float = Field(description="Exact start timestamp in seconds")
    end_sec: float = Field(description="Exact end timestamp in seconds")
    hook_reason: str = Field(description="Why the opening 3 seconds grab attention")
    virality_score: int = Field(ge=1, le=100, description="Estimated Shorts retention score 1-100")


class HighlightPlan(BaseModel):
    clips: list[ClipCandidate]


def _snap_to_words(start_sec: float, end_sec: float, words: list[dict]) -> tuple[float, float]:
    if not words:
        return round(start_sec, 2), round(end_sec, 2)

    snapped_start = min(words, key=lambda w: abs(w["start"] - start_sec))["start"]
    snapped_end = min(words, key=lambda w: abs(w["end"] - end_sec))["end"]

    snapped_start = max(0.0, snapped_start - 0.15)
    snapped_end = snapped_end + 0.15
    return round(snapped_start, 2), round(snapped_end, 2)


def _call_gemini(prompt: str) -> HighlightPlan:
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise RuntimeError("Missing GEMINI_API_KEY in .env")

    timeout_ms = max(5_000, int(os.getenv("GEMINI_TIMEOUT_MS", str(DEFAULT_GEMINI_TIMEOUT_MS))))
    client = genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(timeout=timeout_ms),
    )
    last_err: Exception | None = None

    for model_name in FALLBACK_MODELS:
        try:
            print(f"[highlight] Calling {model_name}...")
            cfg_kwargs: dict = {
                "response_mime_type": "application/json",
                "response_schema": HighlightPlan,
                "temperature": 0.3,
            }
            # Bound latency on Flash reasoning models; -lite models reject thinking_budget=0 with 400.
            if not model_name.endswith("-lite"):
                cfg_kwargs["thinking_config"] = types.ThinkingConfig(thinking_budget=0)

            resp = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(**cfg_kwargs),
            )
            return HighlightPlan.model_validate_json(resp.text)
        except (errors.ServerError, errors.ClientError, httpx.HTTPError, TimeoutError, ValueError) as exc:
            print(f"[highlight] {model_name} failed ({exc}); trying next fallback immediately...")
            last_err = exc
            time.sleep(0.5)

    raise RuntimeError(f"All Gemini fallback models failed. Last error: {last_err}")


def pick_highlights(job_dir: Path | str, num_clips: int = 5, force: bool = False) -> list[dict]:
    job_dir = Path(job_dir)
    transcript_path = job_dir / "transcript.json"
    cache_path = job_dir / "highlights.json"

    if cache_path.exists() and not force:
        print(f"[highlight] Using cached highlights -> {cache_path}")
        return json.loads(cache_path.read_text(encoding="utf-8"))

    if not transcript_path.exists():
        raise FileNotFoundError(f"Transcript not found: {transcript_path}")

    transcript = json.loads(transcript_path.read_text(encoding="utf-8"))
    utterances = transcript.get("utterances", [])
    words = transcript.get("words", [])
    if not utterances:
        raise ValueError("Transcript has 0 utterances; cannot pick highlights.")

    lines = [f"[{u['start']:.2f} - {u['end']:.2f}] {u['text']}" for u in utterances]
    transcript_text = "\n".join(lines)

    prompt = f"""You are an expert YouTube Shorts and TikTok video editor.
Analyze the timestamped transcript below and select the {num_clips} strongest, self-contained short clips.

Rules:
1. Each clip MUST be between 30 and 60 seconds long (end_sec - start_sec between 30 and 60).
2. Clips must NOT overlap with each other.
3. Start every clip on a strong hook sentence (a bold claim, counterintuitive insight, or clear question)—never mid-sentence or with filler like "so anyway".
4. End every clip cleanly after a complete thought or punchline.
5. Use only timestamps that appear in the transcript.

Transcript:
{transcript_text}
"""

    plan = _call_gemini(prompt)

    max_end = words[-1]["end"] if words else utterances[-1]["end"]
    cleaned: list[dict] = []
    for clip in plan.clips:
        s, e = _snap_to_words(clip.start_sec, clip.end_sec, words)
        e = min(e, round(max_end, 2))
        if e - s < 15:
            continue
        cleaned.append({
            "title": clip.title,
            "start_sec": s,
            "end_sec": e,
            "duration_sec": round(e - s, 2),
            "virality_score": clip.virality_score,
            "hook_reason": clip.hook_reason,
        })

    cleaned.sort(key=lambda c: c["virality_score"], reverse=True)
    cache_path.write_text(json.dumps(cleaned, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[highlight] Saved {len(cleaned)} clips -> {cache_path}")
    return cleaned


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python pipeline/highlight.py <job_id>")
        sys.exit(1)

    clips = pick_highlights(Path("tmp") / sys.argv[1])
    for idx, c in enumerate(clips, 1):
        print(f"\n#{idx} [{c['virality_score']}/100] {c['title']} ({c['start_sec']}s -> {c['end_sec']}s, {c['duration_sec']}s)")
        print(f"   Hook: {c['hook_reason']}")
