from __future__ import annotations

import hmac
import json
import math
import os
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, Header, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from pipeline.captions import generate_ass
from pipeline.cut import cut_clips
from pipeline.db import (
    insert_clips,
    reconcile_job_credits,
    release_job_reservation,
    reserve_job_credits,
    update_job,
)
from pipeline.highlight import pick_highlights
from pipeline.ingest import ingest_video
from pipeline.reframe import reframe_to_vertical
from pipeline.storage import upload_file_to_storage
from pipeline.transcribe import transcribe_audio

load_dotenv()

app = FastAPI(title="Clippling Worker API")


class InsufficientCreditsError(RuntimeError):
    """Raised when the user's remaining credits cannot cover the source video duration."""


class JobRequest(BaseModel):
    job_id: str
    user_id: str
    source_url: str
    num_clips: int = 5
    lang: str = "multi"
    plan_tier: str = "free"
    caption_style: str = "classic"
    stream: bool = False


def _calculate_billable_minutes(
    duration_sec: float,
    completed_clips: int,
    requested_clips: int,
    is_partial: bool,
) -> int:
    """
    Full completion charges ceil(duration_sec / 60).
    Partial completion charges floor-pro-rated minutes (completed / requested), refunding the rest.
    Zero completed clips charges 0 minutes.
    """
    actual_minutes = max(1, math.ceil(duration_sec / 60.0))
    if completed_clips <= 0:
        return 0
    requested = max(1, requested_clips)
    if not is_partial or completed_clips >= requested:
        return actual_minutes
    return min(actual_minutes, (actual_minutes * completed_clips) // requested)


def _process_single_clip(
    job_id: str,
    user_id: str,
    item: dict,
    meta: dict,
    watermark: bool = False,
    caption_style: str = "classic",
) -> dict:
    raw_mp4 = Path(item["video_path"])
    words_json_path = Path(item["words_path"])
    out_dir = raw_mp4.parent

    final_short = out_dir / raw_mp4.name.replace("clip_", "short_", 1)
    ass_path = final_short.with_suffix(".ass")

    # Single-pass 9:16 largest-face tracking + ASS captions (+ optional free watermark)
    generate_ass(words_json_path, ass_path, watermark=watermark, style=caption_style)
    reframe_to_vertical(raw_mp4, final_short, ass_path=ass_path)

    object_key = f"{user_id}/{job_id}/{final_short.name}"
    video_url = upload_file_to_storage(final_short, object_key)
    words_data = json.loads(words_json_path.read_text(encoding="utf-8"))

    return {
        "job_id": job_id,
        "title": item["title"],
        "virality_score": meta.get("virality_score"),
        "hook_reason": meta.get("hook_reason"),
        "start_sec": item.get("start_sec", meta.get("start_sec", 0.0)),
        "end_sec": item.get("end_sec", meta.get("end_sec", item["duration_sec"])),
        "duration_sec": item["duration_sec"],
        "video_url": video_url,
        "words_json": words_data,
    }


def _run_job(req: JobRequest) -> None:
    tmp_dir = Path("tmp") / req.job_id
    out_dir = Path("output") / req.job_id
    started_at = time.monotonic()
    soft_budget_sec = float(os.getenv("JOB_SOFT_BUDGET_SEC", "255")) if req.stream else float("inf")
    requested_clips = max(1, req.num_clips)
    completed_count = 0
    last_reserved_minutes: int | None = None

    def _ensure_credits_reserved(duration_sec: float) -> None:
        nonlocal last_reserved_minutes
        needed = max(1, math.ceil(duration_sec / 60.0))
        if last_reserved_minutes == needed:
            return
        res = reserve_job_credits(req.user_id, req.job_id, needed)
        if not res.get("ok"):
            if res.get("error") == "insufficient_credits":
                avail = res.get("available_minutes", res.get("credits_remaining", 0))
                raise InsufficientCreditsError(
                    f"Not enough credits: this video is {needed} min, but you only have "
                    f"{avail} min available. Reserved minutes refunded."
                )
            raise RuntimeError(f"Could not reserve credits: {res.get('error', 'unknown')}")
        last_reserved_minutes = needed

    try:
        update_job(
            req.job_id,
            {"status": "processing", "requested_clips": requested_clips, "completed_clips": 0},
        )

        ingest = ingest_video(
            req.source_url,
            job_id=req.job_id,
            on_duration_known=_ensure_credits_reserved,
        )
        # Ensure full source duration is reserved before STT/LLM/rendering (even if ingest mocked/metadata omitted).
        _ensure_credits_reserved(ingest.duration_sec)
        update_job(req.job_id, {"title": ingest.title, "duration_sec": ingest.duration_sec})

        transcribe_audio(ingest.job_dir, language=req.lang)
        highlights = pick_highlights(ingest.job_dir, num_clips=requested_clips)
        cut_items = cut_clips(ingest.job_dir)

        meta_by_title = {h["title"]: h for h in highlights}
        watermark = req.plan_tier.strip().lower() == "free"
        max_workers = max(1, int(os.getenv("CLIP_WORKERS", "1")))
        timed_out = False

        if max_workers == 1:
            for item in cut_items:
                if (time.monotonic() - started_at) >= soft_budget_sec:
                    timed_out = True
                    print(
                        f"[server] Soft time budget reached after {completed_count}/{requested_clips} clips; "
                        f"stopping job {req.job_id}"
                    )
                    break
                row = _process_single_clip(
                    req.job_id,
                    req.user_id,
                    item,
                    meta_by_title.get(item["title"], {}),
                    watermark,
                    req.caption_style,
                )
                insert_clips([row])
                completed_count += 1
                update_job(req.job_id, {"completed_clips": completed_count})
        else:
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                pending = iter(cut_items)
                in_flight = set()

                def _submit_next() -> bool:
                    nonlocal timed_out
                    if (time.monotonic() - started_at) >= soft_budget_sec:
                        timed_out = True
                        return False
                    try:
                        item = next(pending)
                    except StopIteration:
                        return False
                    in_flight.add(
                        pool.submit(
                            _process_single_clip,
                            req.job_id,
                            req.user_id,
                            item,
                            meta_by_title.get(item["title"], {}),
                            watermark,
                            req.caption_style,
                        )
                    )
                    return True

                for _ in range(max_workers):
                    if not _submit_next():
                        break

                while in_flight:
                    finished = next(as_completed(in_flight))
                    in_flight.remove(finished)
                    insert_clips([finished.result()])
                    completed_count += 1
                    update_job(req.job_id, {"completed_clips": completed_count})
                    _submit_next()

        if completed_count == 0:
            release_job_reservation(req.user_id, req.job_id)
            msg = (
                "Time limit reached before any clips could be rendered. Reserved minutes were refunded."
                if timed_out
                else "No clips could be generated from this video. Reserved minutes were refunded."
            )
            update_job(
                req.job_id,
                {"status": "failed", "completed_clips": 0, "credits_charged": 0, "error_message": msg},
            )
            return

        is_partial = timed_out or completed_count < requested_clips
        billable_minutes = _calculate_billable_minutes(
            ingest.duration_sec,
            completed_count,
            requested_clips,
            is_partial,
        )
        settled = reconcile_job_credits(req.user_id, req.job_id, billable_minutes)
        charged = int(settled.get("charged_minutes", billable_minutes))
        refunded = int(settled.get("refunded_minutes", 0))

        if is_partial:
            prefix = "Time limit reached" if timed_out else "Partial results"
            credit_note = (
                f"Charged {charged} min ({refunded} min refunded)."
                if refunded > 0
                else f"Charged {charged} min."
            )
            msg = f"{prefix}: {completed_count} of {requested_clips} clips completed. {credit_note}"
            update_job(
                req.job_id,
                {
                    "status": "partial",
                    "completed_clips": completed_count,
                    "credits_charged": charged,
                    "error_message": msg[:500],
                },
            )
        else:
            update_job(
                req.job_id,
                {
                    "status": "done",
                    "completed_clips": completed_count,
                    "credits_charged": charged,
                    "error_message": None,
                },
            )
    except Exception as exc:
        try:
            release_job_reservation(req.user_id, req.job_id)
        except Exception:
            pass
        try:
            update_job(
                req.job_id,
                {
                    "status": "failed",
                    "completed_clips": completed_count,
                    "credits_charged": 0,
                    "error_message": str(exc)[:500],
                },
            )
        except Exception:
            pass
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        shutil.rmtree(out_dir, ignore_errors=True)


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/jobs")
def enqueue_job(
    req: JobRequest,
    background_tasks: BackgroundTasks,
    authorization: str = Header(default=""),
):
    expected = os.getenv("WORKER_SECRET", "").strip()
    if not expected:
        raise HTTPException(status_code=503, detail="Worker authentication is not configured")
    if not hmac.compare_digest(authorization, f"Bearer {expected}"):
        raise HTTPException(status_code=401, detail="Unauthorized")

    if req.stream:
        # Keeps an HTTP stream open with heartbeats while _run_job runs so serverless
        # containers (e.g. Vercel Services) stay active at full CPU until the job finishes.
        def _stream_job():
            yield json.dumps({"accepted": True, "job_id": req.job_id}) + "\n"
            done_event = threading.Event()

            def _target():
                try:
                    _run_job(req)
                finally:
                    done_event.set()

            worker_thread = threading.Thread(target=_target, daemon=False)
            worker_thread.start()
            while not done_event.wait(timeout=5.0):
                yield json.dumps({"heartbeat": True, "job_id": req.job_id}) + "\n"
            worker_thread.join()
            yield json.dumps({"completed": True, "job_id": req.job_id}) + "\n"

        return StreamingResponse(_stream_job(), media_type="application/x-ndjson")

    background_tasks.add_task(_run_job, req)
    return {"accepted": True, "job_id": req.job_id}
