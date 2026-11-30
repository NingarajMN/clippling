from __future__ import annotations

import os
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

# Provide a lightweight FastAPI stub if fastapi isn't installed in the local venv yet.
try:
    import fastapi  # noqa: F401
except ModuleNotFoundError:
    fake_fastapi = types.ModuleType("fastapi")

    class HTTPException(Exception):
        def __init__(self, status_code: int, detail: str = ""):
            super().__init__(detail)
            self.status_code = status_code
            self.detail = detail

    class BackgroundTasks:
        def __init__(self):
            self.tasks = []

        def add_task(self, func, *args, **kwargs):
            self.tasks.append((func, args, kwargs))

    class FastAPI:
        def __init__(self, **_kwargs):
            pass

        def get(self, _path):
            return lambda fn: fn

        def post(self, _path):
            return lambda fn: fn

    def Header(default=""):
        return default

    fake_fastapi.FastAPI = FastAPI
    fake_fastapi.BackgroundTasks = BackgroundTasks
    fake_fastapi.Header = Header
    fake_fastapi.HTTPException = HTTPException
    sys.modules["fastapi"] = fake_fastapi

import server  # noqa: E402
from fastapi import BackgroundTasks, HTTPException  # noqa: E402
from pipeline.ingest import IngestResult  # noqa: E402


class TestWorkerServer(unittest.TestCase):
    def test_health(self):
        self.assertEqual(server.health(), {"status": "ok"})

    def test_enqueue_job_checks_bearer_secret(self):
        req = server.JobRequest(
            job_id="job123",
            user_id="user-1",
            source_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        )
        with patch.dict(os.environ, {"WORKER_SECRET": "top-secret"}):
            bg = BackgroundTasks()
            with self.assertRaises(HTTPException) as ctx:
                server.enqueue_job(req, bg, authorization="Bearer wrong")
            self.assertEqual(ctx.exception.status_code, 401)

            bg2 = BackgroundTasks()
            res = server.enqueue_job(req, bg2, authorization="Bearer top-secret")
            self.assertEqual(res, {"accepted": True, "job_id": "job123"})

    def test_run_job_happy_path_updates_db_and_inserts_clips(self):
        req = server.JobRequest(
            job_id="job_ok",
            user_id="user-1",
            source_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            num_clips=1,
            lang="en",
        )
        fake_ingest = IngestResult(
            job_id="job_ok",
            job_dir=Path("tmp/job_ok"),
            video_path=Path("tmp/job_ok/source.mp4"),
            audio_path=Path("tmp/job_ok/audio.mp3"),
            duration_sec=180.0,
            title="Demo Talk",
        )
        fake_clip = {
            "job_id": "job_ok",
            "title": "Hook 1",
            "virality_score": 91,
            "hook_reason": "Strong opening",
            "start_sec": 10.0,
            "end_sec": 45.0,
            "duration_sec": 35.0,
            "video_url": "https://cdn/short_1.mp4",
            "words_json": [],
        }

        with (
            patch("server.update_job") as m_update,
            patch("server.ingest_video", return_value=fake_ingest),
            patch("server.transcribe_audio"),
            patch("server.pick_highlights", return_value=[{"title": "Hook 1", "virality_score": 91}]),
            patch("server.cut_clips", return_value=[{"title": "Hook 1", "video_path": "clip.mp4", "words_path": "w.json", "duration_sec": 35.0}]),
            patch("server._process_single_clip", return_value=fake_clip) as m_proc,
            patch("server.insert_clips") as m_insert,
            patch("server.deduct_job_credits", return_value=27) as m_deduct,
            patch("server.shutil.rmtree") as m_rm,
        ):
            server._run_job(req)

            statuses = [c.args[1] for c in m_update.call_args_list]
            self.assertEqual(statuses[0], {"status": "processing"})
            self.assertEqual(statuses[1], {"title": "Demo Talk", "duration_sec": 180.0})
            self.assertEqual(statuses[2], {"status": "done"})
            # Default plan_tier is 'free' -> watermark=True
            self.assertIs(m_proc.call_args.args[4], True)
            m_insert.assert_called_once_with([fake_clip])
            m_deduct.assert_called_once_with("user-1", "job_ok", 3)
            self.assertEqual(m_rm.call_count, 2)

    def test_run_job_paid_tier_skips_watermark_and_rounds_up_minutes(self):
        req = server.JobRequest(
            job_id="job_pro",
            user_id="user-1",
            source_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            num_clips=1,
            lang="en",
            plan_tier="pro",
        )
        fake_ingest = IngestResult(
            job_id="job_pro",
            job_dir=Path("tmp/job_pro"),
            video_path=Path("tmp/job_pro/source.mp4"),
            audio_path=Path("tmp/job_pro/audio.mp3"),
            duration_sec=121.0,  # ceil(121 / 60) == 3 minutes
            title="Pro Video",
        )
        with (
            patch("server.update_job"),
            patch("server.ingest_video", return_value=fake_ingest),
            patch("server.transcribe_audio"),
            patch("server.pick_highlights", return_value=[{"title": "Hook 1"}]),
            patch("server.cut_clips", return_value=[{"title": "Hook 1", "video_path": "clip.mp4", "words_path": "w.json", "duration_sec": 30.0}]),
            patch("server._process_single_clip", return_value={"job_id": "job_pro"}) as m_proc,
            patch("server.insert_clips"),
            patch("server.deduct_job_credits", return_value=597) as m_deduct,
            patch("server.shutil.rmtree"),
        ):
            server._run_job(req)
            self.assertIs(m_proc.call_args.args[4], False)
            m_deduct.assert_called_once_with("user-1", "job_pro", 3)

    def test_run_job_failure_marks_job_failed_and_cleans_up(self):
        req = server.JobRequest(
            job_id="job_fail",
            user_id="user-1",
            source_url="https://www.youtube.com/watch?v=bad",
        )
        with (
            patch("server.update_job") as m_update,
            patch("server.ingest_video", side_effect=RuntimeError("yt_dlp download failed")),
            patch("server.shutil.rmtree") as m_rm,
        ):
            server._run_job(req)

            last_call = m_update.call_args_list[-1]
            self.assertEqual(last_call.args[0], "job_fail")
            self.assertEqual(last_call.args[1]["status"], "failed")
            self.assertIn("yt_dlp download failed", last_call.args[1]["error_message"])
            self.assertEqual(m_rm.call_count, 2)


if __name__ == "__main__":
    unittest.main()
