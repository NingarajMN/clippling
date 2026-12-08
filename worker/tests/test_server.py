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

    def test_enqueue_job_fails_closed_when_secret_missing(self):
        req = server.JobRequest(
            job_id="job_no_secret",
            user_id="user-1",
            source_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        )
        for bad_secret in ("", "   "):
            with patch.dict(os.environ, {"WORKER_SECRET": bad_secret}, clear=False):
                bg = BackgroundTasks()
                with self.assertRaises(HTTPException) as ctx:
                    server.enqueue_job(req, bg, authorization="Bearer anything")
                self.assertEqual(ctx.exception.status_code, 503)

    def test_calculate_billable_minutes_consistency(self):
        # Full completion charges ceil(duration / 60)
        self.assertEqual(server._calculate_billable_minutes(180.0, 3, 3, is_partial=False), 3)
        self.assertEqual(server._calculate_billable_minutes(121.0, 3, 3, is_partial=False), 3)
        # Partial completion pro-rates floor(actual * completed / requested)
        self.assertEqual(server._calculate_billable_minutes(600.0, 2, 5, is_partial=True), 4)
        self.assertEqual(server._calculate_billable_minutes(180.0, 2, 3, is_partial=True), 2)
        self.assertEqual(server._calculate_billable_minutes(60.0, 1, 3, is_partial=True), 0)
        # Zero clips charges 0
        self.assertEqual(server._calculate_billable_minutes(600.0, 0, 5, is_partial=True), 0)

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
            patch("server.reserve_job_credits", return_value={"ok": True, "reserved_minutes": 3, "credits_remaining": 27}) as m_reserve,
            patch("server.transcribe_audio"),
            patch("server.pick_highlights", return_value=[{"title": "Hook 1", "virality_score": 91}]),
            patch("server.cut_clips", return_value=[{"title": "Hook 1", "video_path": "clip.mp4", "words_path": "w.json", "duration_sec": 35.0}]),
            patch("server._process_single_clip", return_value=fake_clip) as m_proc,
            patch("server.insert_clips") as m_insert,
            patch("server.reconcile_job_credits", return_value={"ok": True, "charged_minutes": 3, "refunded_minutes": 0, "credits_remaining": 27}) as m_reconcile,
            patch("server.release_job_reservation") as m_release,
            patch("server.shutil.rmtree") as m_rm,
        ):
            server._run_job(req)

            statuses = [c.args[1] for c in m_update.call_args_list]
            self.assertEqual(statuses[0], {"status": "processing", "requested_clips": 1, "completed_clips": 0})
            self.assertEqual(statuses[1], {"title": "Demo Talk", "duration_sec": 180.0})
            self.assertEqual(statuses[2], {"completed_clips": 1})
            self.assertEqual(
                statuses[3],
                {"status": "done", "completed_clips": 1, "credits_charged": 3, "error_message": None},
            )
            # Default plan_tier is 'free' -> watermark=True
            self.assertIs(m_proc.call_args.args[4], True)
            m_insert.assert_called_once_with([fake_clip])
            m_reserve.assert_called_once_with("user-1", "job_ok", 3)
            m_reconcile.assert_called_once_with("user-1", "job_ok", 3)
            m_release.assert_not_called()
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
            patch("server.reserve_job_credits", return_value={"ok": True, "reserved_minutes": 3, "credits_remaining": 597}) as m_reserve,
            patch("server.transcribe_audio"),
            patch("server.pick_highlights", return_value=[{"title": "Hook 1"}]),
            patch("server.cut_clips", return_value=[{"title": "Hook 1", "video_path": "clip.mp4", "words_path": "w.json", "duration_sec": 30.0}]),
            patch("server._process_single_clip", return_value={"job_id": "job_pro"}) as m_proc,
            patch("server.insert_clips"),
            patch("server.reconcile_job_credits", return_value={"ok": True, "charged_minutes": 3, "refunded_minutes": 0, "credits_remaining": 597}) as m_reconcile,
            patch("server.shutil.rmtree"),
        ):
            server._run_job(req)
            self.assertIs(m_proc.call_args.args[4], False)
            m_reserve.assert_called_once_with("user-1", "job_pro", 3)
            m_reconcile.assert_called_once_with("user-1", "job_pro", 3)

    def test_run_job_insufficient_credits_releases_reservation_before_expensive_work(self):
        req = server.JobRequest(
            job_id="job_low_bal",
            user_id="user-1",
            source_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            num_clips=3,
        )
        fake_ingest = IngestResult(
            job_id="job_low_bal",
            job_dir=Path("tmp/job_low_bal"),
            video_path=Path("tmp/job_low_bal/source.mp4"),
            audio_path=Path("tmp/job_low_bal/audio.mp3"),
            duration_sec=600.0,  # 10 min
            title="Long Podcast",
        )
        with (
            patch("server.update_job") as m_update,
            patch("server.ingest_video", return_value=fake_ingest),
            patch(
                "server.reserve_job_credits",
                return_value={"ok": False, "error": "insufficient_credits", "available_minutes": 2, "required_minutes": 10},
            ),
            patch("server.release_job_reservation", return_value={"ok": True, "refunded_minutes": 1}) as m_release,
            patch("server.reconcile_job_credits") as m_reconcile,
            patch("server.transcribe_audio") as m_transcribe,
            patch("server.pick_highlights") as m_highlights,
            patch("server.cut_clips") as m_cut,
            patch("server.shutil.rmtree"),
        ):
            server._run_job(req)

            m_transcribe.assert_not_called()
            m_highlights.assert_not_called()
            m_cut.assert_not_called()
            m_reconcile.assert_not_called()
            m_release.assert_called_once_with("user-1", "job_low_bal")
            final_update = m_update.call_args_list[-1].args[1]
            self.assertEqual(final_update["status"], "failed")
            self.assertIn("Not enough credits", final_update["error_message"])
            self.assertIn("10 min", final_update["error_message"])
            self.assertIn("2 min", final_update["error_message"])

    def test_run_job_soft_timeout_marks_partial_and_reconciles_prorated_credits(self):
        req = server.JobRequest(
            job_id="job_partial",
            user_id="user-1",
            source_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            num_clips=5,
            stream=True,
        )
        fake_ingest = IngestResult(
            job_id="job_partial",
            job_dir=Path("tmp/job_partial"),
            video_path=Path("tmp/job_partial/source.mp4"),
            audio_path=Path("tmp/job_partial/audio.mp3"),
            duration_sec=600.0,  # 10 min
            title="Long Interview",
        )
        items = [
            {"title": f"Hook {i}", "video_path": f"c{i}.mp4", "words_path": f"w{i}.json", "duration_sec": 30.0}
            for i in range(1, 6)
        ]
        # Started at t=0; clips 1 & 2 run under budget (t=10, t=20); before clip 3 time hits t=260 >= 255
        clock = iter([0.0, 10.0, 20.0, 260.0])
        with (
            patch.dict(os.environ, {"JOB_SOFT_BUDGET_SEC": "255", "CLIP_WORKERS": "1"}),
            patch("server.time.monotonic", side_effect=lambda: next(clock)),
            patch("server.update_job") as m_update,
            patch("server.ingest_video", return_value=fake_ingest),
            patch("server.reserve_job_credits", return_value={"ok": True, "reserved_minutes": 10, "credits_remaining": 20}),
            patch("server.transcribe_audio"),
            patch("server.pick_highlights", return_value=[{"title": f"Hook {i}"} for i in range(1, 6)]),
            patch("server.cut_clips", return_value=items),
            patch("server._process_single_clip", side_effect=[{"job_id": "job_partial", "title": "Hook 1"}, {"job_id": "job_partial", "title": "Hook 2"}]),
            patch("server.insert_clips") as m_insert,
            patch("server.reconcile_job_credits", return_value={"ok": True, "charged_minutes": 4, "refunded_minutes": 6, "credits_remaining": 26}) as m_reconcile,
            patch("server.release_job_reservation") as m_release,
            patch("server.shutil.rmtree"),
        ):
            server._run_job(req)

            self.assertEqual(m_insert.call_count, 2)
            # Pro-rated: floor(10 * 2 / 5) = 4 min charged, 6 min refunded
            m_reconcile.assert_called_once_with("user-1", "job_partial", 4)
            m_release.assert_not_called()
            final_update = m_update.call_args_list[-1].args[1]
            self.assertEqual(final_update["status"], "partial")
            self.assertNotEqual(final_update["status"], "done")
            self.assertEqual(final_update["completed_clips"], 2)
            self.assertEqual(final_update["credits_charged"], 4)
            self.assertIn("2 of 5 clips completed", final_update["error_message"])
            self.assertIn("Charged 4 min (6 min refunded)", final_update["error_message"])

    def test_run_job_soft_timeout_with_zero_clips_fails_and_refunds_all(self):
        req = server.JobRequest(
            job_id="job_timeout_zero",
            user_id="user-1",
            source_url="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            num_clips=3,
            stream=True,
        )
        fake_ingest = IngestResult(
            job_id="job_timeout_zero",
            job_dir=Path("tmp/job_timeout_zero"),
            video_path=Path("tmp/job_timeout_zero/source.mp4"),
            audio_path=Path("tmp/job_timeout_zero/audio.mp3"),
            duration_sec=300.0,
            title="Slow Video",
        )
        clock = iter([0.0, 260.0])  # Exceeded budget before clip #1 starts
        with (
            patch.dict(os.environ, {"JOB_SOFT_BUDGET_SEC": "255", "CLIP_WORKERS": "1"}),
            patch("server.time.monotonic", side_effect=lambda: next(clock)),
            patch("server.update_job") as m_update,
            patch("server.ingest_video", return_value=fake_ingest),
            patch("server.reserve_job_credits", return_value={"ok": True, "reserved_minutes": 5, "credits_remaining": 25}),
            patch("server.transcribe_audio"),
            patch("server.pick_highlights", return_value=[{"title": "Hook 1"}]),
            patch("server.cut_clips", return_value=[{"title": "Hook 1", "video_path": "c1.mp4", "words_path": "w1.json", "duration_sec": 30.0}]),
            patch("server._process_single_clip") as m_proc,
            patch("server.reconcile_job_credits") as m_reconcile,
            patch("server.release_job_reservation", return_value={"ok": True, "refunded_minutes": 5}) as m_release,
            patch("server.shutil.rmtree"),
        ):
            server._run_job(req)

            m_proc.assert_not_called()
            m_reconcile.assert_not_called()
            m_release.assert_called_once_with("user-1", "job_timeout_zero")
            final_update = m_update.call_args_list[-1].args[1]
            self.assertEqual(final_update["status"], "failed")
            self.assertEqual(final_update["completed_clips"], 0)
            self.assertEqual(final_update["credits_charged"], 0)
            self.assertIn("refunded", final_update["error_message"].lower())

    def test_run_job_failure_marks_job_failed_releases_reservation_once_and_cleans_up(self):
        req = server.JobRequest(
            job_id="job_fail",
            user_id="user-1",
            source_url="https://www.youtube.com/watch?v=bad",
        )
        with (
            patch("server.update_job") as m_update,
            patch("server.ingest_video", side_effect=RuntimeError("yt_dlp download failed")),
            patch("server.release_job_reservation", return_value={"ok": True, "refunded_minutes": 1}) as m_release,
            patch("server.reconcile_job_credits") as m_reconcile,
            patch("server.shutil.rmtree") as m_rm,
        ):
            server._run_job(req)

            m_release.assert_called_once_with("user-1", "job_fail")
            m_reconcile.assert_not_called()
            last_call = m_update.call_args_list[-1]
            self.assertEqual(last_call.args[0], "job_fail")
            self.assertEqual(last_call.args[1]["status"], "failed")
            self.assertIn("yt_dlp download failed", last_call.args[1]["error_message"])
            self.assertEqual(m_rm.call_count, 2)


if __name__ == "__main__":
    unittest.main()
