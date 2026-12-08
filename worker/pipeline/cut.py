from __future__ import annotations

from bisect import bisect_right
import json
import re
import subprocess
from pathlib import Path


# Stream-copy is only accurate when a video keyframe lands right at the requested start.
KEYFRAME_START_TOLERANCE_SEC = 0.08
STREAM_AV_DRIFT_TOLERANCE_SEC = 0.12
DURATION_TOLERANCE_SEC = 0.5


def _slugify(text: str, max_len: int = 36) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")
    return slug[:max_len].strip("_") or "clip"


def _probe_keyframes(video_path: Path) -> list[float]:
    """Reads video keyframe timestamps from container packet metadata (no video decoding)."""
    cmd = [
        "ffprobe",
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "packet=pts_time,dts_time,flags",
        "-of", "csv=p=0",
        str(video_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        return []

    keyframes: list[float] = []
    for raw_line in proc.stdout.splitlines():
        parts = [p.strip() for p in raw_line.split(",")]
        if len(parts) < 3 or "K" not in parts[2]:
            continue
        ts_str = parts[0] if parts[0] and parts[0] != "N/A" else parts[1]
        try:
            keyframes.append(float(ts_str))
        except ValueError:
            continue

    return sorted(set(keyframes))


def _find_preceding_keyframe(keyframes: list[float], start_sec: float) -> float | None:
    """Returns the latest keyframe at or immediately before start_sec."""
    if not keyframes:
        return None
    idx = bisect_right(keyframes, start_sec + 0.005) - 1
    if idx < 0:
        return None
    return keyframes[idx]


def _can_use_stream_copy(
    keyframes: list[float],
    start_sec: float,
    tolerance: float = KEYFRAME_START_TOLERANCE_SEC,
) -> tuple[bool, float | None]:
    """
    FFmpeg `-ss <t> -i <src> -c copy` snaps backward to the preceding keyframe.
    Stream copy is accurate only when that keyframe is within `tolerance` of `start_sec`.
    """
    prev_kf = _find_preceding_keyframe(keyframes, start_sec)
    if prev_kf is None:
        return False, None
    return abs(start_sec - prev_kf) <= tolerance, prev_kf


def _probe_clip_timing(clip_mp4: Path) -> dict[str, float | None] | None:
    """Inspects output duration and video/audio start_time to verify stream-copy accuracy."""
    cmd = [
        "ffprobe",
        "-v", "error",
        "-show_entries", "format=duration:stream=codec_type,start_time,duration",
        "-of", "json",
        str(clip_mp4),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        return None
    try:
        data = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return None

    fmt_dur_raw = (data.get("format") or {}).get("duration")
    try:
        fmt_duration = float(fmt_dur_raw)
    except (TypeError, ValueError):
        return None

    video_start: float | None = None
    audio_start: float | None = None
    for stream in data.get("streams") or []:
        codec_type = stream.get("codec_type")
        try:
            st = float(stream["start_time"]) if stream.get("start_time") is not None else 0.0
        except (TypeError, ValueError):
            st = 0.0
        if codec_type == "video" and video_start is None:
            video_start = st
        elif codec_type == "audio" and audio_start is None:
            audio_start = st

    return {
        "duration": fmt_duration,
        "video_start": video_start,
        "audio_start": audio_start,
    }


def _stream_copy_is_accurate(
    timing: dict[str, float | None] | None,
    expected_duration: float,
) -> bool:
    if not timing:
        return False
    actual_dur = timing.get("duration")
    video_start = timing.get("video_start")
    audio_start = timing.get("audio_start")
    if actual_dur is None or actual_dur <= 0 or video_start is None:
        return False
    if abs(actual_dur - expected_duration) > DURATION_TOLERANCE_SEC:
        return False
    if abs(video_start) > 0.15:
        return False
    if audio_start is not None and abs(video_start - audio_start) > STREAM_AV_DRIFT_TOLERANCE_SEC:
        return False
    return True


def _align_clip_words(
    words: list[dict],
    timeline_origin_sec: float,
    clip_duration_sec: float,
) -> list[dict]:
    """Projects source-timeline words onto the exact [0, clip_duration_sec] clip timeline."""
    clip_end_sec = timeline_origin_sec + max(0.0, clip_duration_sec)
    aligned: list[dict] = []
    for w in words:
        w_start = float(w["start"])
        w_end = float(w["end"])
        if w_start < timeline_origin_sec - 0.05 or w_end > clip_end_sec + 0.05:
            continue
        rel_start = round(max(0.0, w_start - timeline_origin_sec), 3)
        if rel_start >= clip_duration_sec:
            continue
        rel_end = round(min(clip_duration_sec, max(rel_start + 0.01, w_end - timeline_origin_sec)), 3)
        aligned.append({
            "word": w["word"],
            "punctuated_word": w.get("punctuated_word", w["word"]),
            "start": rel_start,
            "end": rel_end,
        })
    return aligned


def _reencode_clip(video_path: Path, clip_mp4: Path, start_sec: float, duration: float) -> None:
    """Frame-accurate cut via fast x264 re-encode when stream copy would drift from start_sec."""
    fallback_cmd = [
        "ffmpeg",
        "-y",
        "-loglevel", "error",
        "-ss", f"{start_sec:.3f}",
        "-i", str(video_path),
        "-t", f"{duration:.3f}",
        "-map", "0:v:0",
        "-map", "0:a:0?",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-crf", "23",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        str(clip_mp4),
    ]
    proc = subprocess.run(fallback_cmd, capture_output=True, text=True)
    if proc.returncode != 0 or not clip_mp4.exists() or clip_mp4.stat().st_size == 0:
        raise RuntimeError(f"FFmpeg failed while cutting {clip_mp4.name}:\n{proc.stderr.strip()}")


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

    keyframes = _probe_keyframes(video_path)

    out_dir = Path(out_root) / job_id
    out_dir.mkdir(parents=True, exist_ok=True)

    results: list[dict] = []
    for idx, clip in enumerate(highlights, 1):
        start_sec = max(0.0, float(clip["start_sec"]))
        end_sec = float(clip["end_sec"])
        duration = round(max(0.1, end_sec - start_sec), 3)
        stem = f"clip_{idx}_{_slugify(clip['title'])}"
        clip_mp4 = out_dir / f"{stem}.mp4"
        clip_words_json = out_dir / f"{stem}_words.json"

        print(f"[cut] Extracting #{idx}: {clip['title']} ({start_sec}s -> {end_sec}s)...")
        allow_copy, prev_kf = _can_use_stream_copy(keyframes, start_sec)
        cut_mode = "reencode"
        timeline_origin = start_sec

        if allow_copy and prev_kf is not None:
            copy_cmd = [
                "ffmpeg",
                "-y",
                "-loglevel", "error",
                "-ss", f"{start_sec:.3f}",
                "-i", str(video_path),
                "-t", f"{duration:.3f}",
                "-map", "0:v:0",
                "-map", "0:a:0?",
                "-c", "copy",
                "-avoid_negative_ts", "make_zero",
                str(clip_mp4),
            ]
            proc = subprocess.run(copy_cmd, capture_output=True, text=True)
            if proc.returncode == 0 and clip_mp4.exists() and clip_mp4.stat().st_size > 0:
                timing = _probe_clip_timing(clip_mp4)
                if _stream_copy_is_accurate(timing, duration):
                    cut_mode = "copy"
                    timeline_origin = prev_kf

        if cut_mode != "copy":
            _reencode_clip(video_path, clip_mp4, start_sec, duration)
            timeline_origin = start_sec

        final_timing = _probe_clip_timing(clip_mp4)
        actual_duration = (
            round(float(final_timing["duration"]), 3)
            if final_timing and final_timing.get("duration")
            else duration
        )

        clip_words = _align_clip_words(words, timeline_origin, actual_duration)
        clip_words_json.write_text(
            json.dumps(clip_words, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )

        results.append({
            "index": idx,
            "title": clip["title"],
            "video_path": str(clip_mp4),
            "words_path": str(clip_words_json),
            "start_sec": round(timeline_origin, 3),
            "end_sec": round(timeline_origin + actual_duration, 3),
            "duration_sec": actual_duration,
            "cut_mode": cut_mode,
        })

    print(f"[cut] Done! {len(results)} clips saved to {out_dir.resolve()}")
    return results


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python pipeline/cut.py <job_id>")
        sys.exit(1)

    cut_clips(Path("tmp") / sys.argv[1])
