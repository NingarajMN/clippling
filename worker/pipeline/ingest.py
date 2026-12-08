from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote, urlparse

import httpx
import yt_dlp


MIN_DURATION_SEC = 60
MAX_DURATION_SEC = 7200


@dataclass
class IngestResult:
    job_id: str
    job_dir: Path
    video_path: Path
    audio_path: Path
    duration_sec: float
    title: str


def _is_url(value: str) -> bool:
    return bool(re.match(r"^https?://", value.strip(), re.IGNORECASE))


def _prepare_cookie_file(job_dir: Path) -> tuple[Path | None, bool]:
    """
    Returns (cookie_path, should_delete) for yt-dlp's --cookies auth.
    Supports YOUTUBE_COOKIES_B64 (base64-encoded Netscape cookies.txt)
    or YOUTUBE_COOKIES_PATH (path to an existing cookies.txt file).
    """
    b64 = os.getenv("YOUTUBE_COOKIES_B64", "").strip()
    if b64:
        raw = base64.b64decode(b64)
        cookie_path = job_dir / "yt_cookies.txt"
        cookie_path.write_bytes(raw)
        try:
            os.chmod(cookie_path, 0o600)
        except OSError:
            pass
        return cookie_path, True

    path_env = os.getenv("YOUTUBE_COOKIES_PATH", "").strip()
    if path_env:
        p = Path(path_env).expanduser().resolve()
        if p.exists():
            return p, False

    return None, False


def _is_direct_video_url(value: str) -> bool:
    """True for direct MP4/MOV/WebM/MKV URLs or Supabase signed storage URLs."""
    parsed = urlparse(value.strip())
    path_lower = parsed.path.lower()
    if "/storage/v1/object/" in path_lower:
        return True
    return path_lower.endswith((".mp4", ".mov", ".webm", ".mkv"))


def _download_direct_video(url: str, dest: Path) -> str:
    """Streams a direct video URL (e.g. Supabase signed upload URL) to disk."""
    parsed = urlparse(url.strip())
    stem = Path(unquote(parsed.path)).stem or "Uploaded Video"
    with httpx.stream("GET", url.strip(), follow_redirects=True, timeout=300.0) as resp:
        if resp.status_code >= 300:
            raise RuntimeError(f"Direct video download failed ({resp.status_code})")
        with dest.open("wb") as f:
            for chunk in resp.iter_bytes(chunk_size=1024 * 1024):
                f.write(chunk)
    return stem


def _run(cmd: list[str]) -> subprocess.CompletedProcess[str]:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed ({' '.join(cmd[:3])}):\n{proc.stderr.strip()}")
    return proc


def _probe_video(video_path: Path) -> float:
    proc = _run([
        "ffprobe",
        "-v", "error",
        "-show_entries", "format=duration",
        "-of", "json",
        str(video_path),
    ])
    data = json.loads(proc.stdout)
    duration = float(data["format"]["duration"])

    audio_check = _run([
        "ffprobe",
        "-v", "error",
        "-select_streams", "a:0",
        "-show_entries", "stream=codec_type",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(video_path),
    ])
    if "audio" not in audio_check.stdout:
        raise ValueError("Source video has no audio track to transcribe.")
    return duration


def ingest_video(
    source: str,
    tmp_root: Path | str = "tmp",
    job_id: str | None = None,
    on_duration_known: Callable[[float], None] | None = None,
) -> IngestResult:
    job_id = job_id or uuid.uuid4().hex[:10]
    job_dir = Path(tmp_root) / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    video_path = job_dir / "source.mp4"
    audio_path = job_dir / "audio.mp3"

    if _is_url(source):
        if _is_direct_video_url(source):
            print(f"[ingest] Downloading direct video via HTTP -> {video_path}")
            title = _download_direct_video(source, video_path)
        else:
            print(f"[ingest] Downloading video via yt_dlp -> {video_path}")
            cookie_path, cleanup_cookie = _prepare_cookie_file(job_dir)
            ydl_opts: dict = {
                "format": (
                    "bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]"
                    "/bestvideo[height<=720]+bestaudio"
                    "/best[height<=720]"
                    "/bestvideo+bestaudio"
                    "/best"
                ),
                "merge_output_format": "mp4",
                "noplaylist": True,
                "outtmpl": str(video_path),
                "quiet": True,
                "no_warnings": True,
            }
            if cookie_path is not None:
                ydl_opts["cookiefile"] = str(cookie_path)
            try:
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    if on_duration_known is not None:
                        meta = ydl.extract_info(source.strip(), download=False)
                        est_dur = meta.get("duration") if isinstance(meta, dict) else None
                        if est_dur is not None:
                            est_dur_f = float(est_dur)
                            if est_dur_f < MIN_DURATION_SEC:
                                raise ValueError(
                                    f"Video too short ({est_dur_f:.1f}s). Minimum is {MIN_DURATION_SEC}s."
                                )
                            if est_dur_f > MAX_DURATION_SEC:
                                raise ValueError(
                                    f"Video too long ({est_dur_f:.1f}s). Maximum is {MAX_DURATION_SEC}s."
                                )
                            # Reserve full estimated source duration BEFORE downloading the video.
                            on_duration_known(est_dur_f)
                        info = ydl.process_ie_result(meta, download=True)
                    else:
                        info = ydl.extract_info(source.strip(), download=True)
                    title = (info or {}).get("title", "YouTube Video")
            except yt_dlp.utils.DownloadError as exc:
                msg = str(exc)
                if "Sign in to confirm" in msg:
                    if cookie_path is not None:
                        raise RuntimeError(
                            "YouTube rejected the configured cookies (they may have expired). "
                            "Refresh YOUTUBE_COOKIES_B64 or upload the MP4 directly."
                        ) from exc
                    raise RuntimeError(
                        "YouTube requires sign-in from cloud servers. "
                        "Set YOUTUBE_COOKIES_B64 in Vercel env vars, or switch to the Upload MP4 tab."
                    ) from exc
                raise
            finally:
                if cleanup_cookie and cookie_path and cookie_path.exists():
                    cookie_path.unlink(missing_ok=True)
    else:
        src_path = Path(source).expanduser().resolve()
        if not src_path.exists():
            raise FileNotFoundError(f"Local video not found: {src_path}")
        print(f"[ingest] Copying local video -> {video_path}")
        shutil.copy2(src_path, video_path)
        title = src_path.stem

    duration_sec = _probe_video(video_path)
    if duration_sec < MIN_DURATION_SEC:
        raise ValueError(f"Video too short ({duration_sec:.1f}s). Minimum is {MIN_DURATION_SEC}s.")
    if duration_sec > MAX_DURATION_SEC:
        raise ValueError(f"Video too long ({duration_sec:.1f}s). Maximum is {MAX_DURATION_SEC}s.")

    # Confirm/adjust credit reservation against probed source duration BEFORE expensive audio/STT/LLM work.
    if on_duration_known is not None:
        on_duration_known(duration_sec)

    print(f"[ingest] Extracting 16 kHz mono audio -> {audio_path}")
    _run([
        "ffmpeg",
        "-y",
        "-i", str(video_path),
        "-vn",
        "-ac", "1",
        "-ar", "16000",
        "-b:a", "64k",
        str(audio_path),
    ])

    return IngestResult(
        job_id=job_id,
        job_dir=job_dir,
        video_path=video_path,
        audio_path=audio_path,
        duration_sec=duration_sec,
        title=title,
    )


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python pipeline/ingest.py <youtube_url_or_local_mp4>")
        sys.exit(1)

    res = ingest_video(sys.argv[1])
    print(f"Done! job_id={res.job_id} | duration={res.duration_sec:.1f}s | title={res.title}")
    print(f"Files: {res.video_path} ({res.video_path.stat().st_size / 1e6:.1f} MB), {res.audio_path} ({res.audio_path.stat().st_size / 1e6:.1f} MB)")
