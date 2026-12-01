from __future__ import annotations

import json
import os
import time
from pathlib import Path

from dotenv import load_dotenv
from google import genai
from google.genai import errors, types
from pydantic import BaseModel, Field

load_dotenv()

FALLBACK_MODELS = [
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash",
]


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

    client = genai.Client(api_key=api_key)
    last_err: Exception | None = None

    for model_name in FALLBACK_MODELS:
        for attempt in range(2):
            try:
                print(f"[highlight] Calling {model_name} (attempt {attempt + 1})...")
                resp = client.models.generate_content(
                    model=model_name,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        response_mime_type="application/json",
                        response_schema=HighlightPlan,
                        temperature=0.3,
                    ),
                )
                return HighlightPlan.model_validate_json(resp.text)
            except errors.ServerError as exc:
                last_err = exc
                if attempt == 0:
                    print(f"[highlight] {model_name} 5xx ({exc}); retrying in 3s...")
                    time.sleep(3)
                else:
                    print(f"[highlight] {model_name} still failing; trying next fallback...")
            except errors.ClientError as exc:
                print(f"[highlight] {model_name} client error ({exc}); trying next fallback...")
                last_err = exc
                break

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
