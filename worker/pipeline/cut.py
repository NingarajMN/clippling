from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path


def _slugify(text: str, max_len: int = 36) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")
    return slug[:max_len].strip("_") or "clip"


def cut_clips(job_dir: Path | str, out_root: Path | str = "output") -> list[dict]:
    job_dir = Path(job_dir)
    job_id = job_dir.name
    video_path = job_dir / "source.mp4"
    highlights_path = job_dir / "highlights.json"
    transcript_path = job_dir / "transcript.json"

    if not video_path.exists():
        raise FileNotFoundError(f"Source video not found: {video_path}")
    if not highlights_path.exists():
        raise FileNotFoundError(f"Highlights not found: {highlights_path}")

    highlights = json.loads(highlights_path.read_text(encoding="utf-8"))
    words = []
    if transcript_path.exists():
        words = json.loads(transcript_path.read_text(encoding="utf-8")).get("words", [])

    out_dir = Path(out_root) / job_id
    out_dir.mkdir(parents=True, exist_ok=True)

    results: list[dict] = []
    for idx, clip in enumerate(highlights, 1):
        start_sec = float(clip["start_sec"])
        end_sec = float(clip["end_sec"])
        duration = round(end_sec - start_sec, 2)
        stem = f"clip_{idx}_{_slugify(clip['title'])}"
        clip_mp4 = out_dir / f"{stem}.mp4"
        clip_words_json = out_dir / f"{stem}_words.json"

        print(f"[cut] Extracting #{idx}: {clip['title']} ({start_sec}s -> {end_sec}s)...")
        # Stream-copy first (<0.2s per clip instead of re-encoding twice before reframe.py)
        copy_cmd = [
            "ffmpeg",
            "-y",
            "-loglevel", "error",
            "-ss", f"{start_sec:.2f}",
            "-i", str(video_path),
            "-t", f"{duration:.2f}",
            "-c", "copy",
            "-avoid_negative_ts", "make_zero",
            str(clip_mp4),
        ]
        proc = subprocess.run(copy_cmd, capture_output=True, text=True)
        if proc.returncode != 0 or not clip_mp4.exists() or clip_mp4.stat().st_size == 0:
            fallback_cmd = [
                "ffmpeg",
                "-y",
                "-loglevel", "error",
                "-ss", f"{start_sec:.2f}",
                "-i", str(video_path),
                "-t", f"{duration:.2f}",
                "-c:v", "libx264",
                "-preset", "ultrafast",
                "-crf", "23",
                "-c:a", "aac",
                "-b:a", "128k",
                str(clip_mp4),
            ]
            proc = subprocess.run(fallback_cmd, capture_output=True, text=True)
            if proc.returncode != 0:
                raise RuntimeError(f"FFmpeg failed on clip #{idx}:\n{proc.stderr.strip()}")

        clip_words = [
            {
                "word": w["word"],
                "punctuated_word": w.get("punctuated_word", w["word"]),
                "start": round(max(0.0, float(w["start"]) - start_sec), 3),
                "end": round(max(0.0, float(w["end"]) - start_sec), 3),
            }
            for w in words
            if float(w["start"]) >= start_sec - 0.05 and float(w["end"]) <= end_sec + 0.05
        ]
        clip_words_json.write_text(
            json.dumps(clip_words, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )

        results.append({
            "index": idx,
            "title": clip["title"],
            "video_path": str(clip_mp4),
            "words_path": str(clip_words_json),
            "duration_sec": duration,
        })

    print(f"[cut] Done! {len(results)} clips saved to {out_dir.resolve()}")
    return results


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python pipeline/cut.py <job_id>")
        sys.exit(1)

    cut_clips(Path("tmp") / sys.argv[1])
