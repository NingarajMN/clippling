from __future__ import annotations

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
from pipeline.db import deduct_job_credits, insert_clips, update_job
from pipeline.highlight import pick_highlights
from pipeline.ingest import ingest_video
from pipeline.reframe import reframe_to_vertical
from pipeline.storage import upload_file_to_storage
from pipeline.transcribe import transcribe_audio

load_dotenv()

app = FastAPI(title="Clippling Worker API")


class JobRequest(BaseModel):
    job_id: str
    user_id: str
    source_url: str
    num_clips: int = 5
    lang: str = "multi"
    plan_tier: str = "free"
    caption_style: str = "classic"
    stream: bool = False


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

    # Single-pass 9:16 face-tracking + ASS captions (+ optional free watermark) cuts encoding time in half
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
        "start_sec": meta.get("start_sec", 0.0),
        "end_sec": meta.get("end_sec", item["duration_sec"]),
        "duration_sec": item["duration_sec"],
        "video_url": video_url,
        "words_json": words_data,
    }


def _run_job(req: JobRequest) -> None:
    tmp_dir = Path("tmp") / req.job_id
    out_dir = Path("output") / req.job_id
    started_at = time.monotonic()
    soft_budget_sec = float(os.getenv("JOB_SOFT_BUDGET_SEC", "255")) if req.stream else float("inf")
    try:
        update_job(req.job_id, {"status": "processing"})

        ingest = ingest_video(req.source_url, job_id=req.job_id)
        update_job(req.job_id, {"title": ingest.title, "duration_sec": ingest.duration_sec})

        transcribe_audio(ingest.job_dir, language=req.lang)
        highlights = pick_highlights(ingest.job_dir, num_clips=req.num_clips)
        cut_items = cut_clips(ingest.job_dir)

        meta_by_title = {h["title"]: h for h in highlights}
        completed_count = 0
        watermark = req.plan_tier.strip().lower() == "free"
        max_workers = max(1, int(os.getenv("CLIP_WORKERS", "1")))

        if max_workers == 1:
            for item in cut_items:
                if completed_count > 0 and (time.monotonic() - started_at) >= soft_budget_sec:
                    print(f"[server] Soft time budget reached after {completed_count} clips; finalizing job {req.job_id}")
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
        else:
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                futures = [
                    pool.submit(
                        _process_single_clip,
                        req.job_id,
                        req.user_id,
                        item,
                        meta_by_title.get(item["title"], {}),
                        watermark,
                        req.caption_style,
                    )
                    for item in cut_items
                ]
                for fut in as_completed(futures):
                    insert_clips([fut.result()])
                    completed_count += 1

        minutes_used = max(1, math.ceil(ingest.duration_sec / 60.0))
        deduct_job_credits(req.user_id, req.job_id, minutes_used)
        update_job(req.job_id, {"status": "done"})
    except Exception as exc:
        try:
            update_job(req.job_id, {"status": "failed", "error_message": str(exc)[:500]})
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
    expected = os.getenv("WORKER_SECRET", "")
    if expected and authorization != f"Bearer {expected}":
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
