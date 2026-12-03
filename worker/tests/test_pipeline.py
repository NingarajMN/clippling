from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from pipeline.captions import _fmt_ass_time, _group_words, generate_ass
from pipeline.cut import _slugify
from pipeline.db import deduct_job_credits, insert_clips, update_job
from pipeline.highlight import _snap_to_words
from pipeline.ingest import (
    MAX_DURATION_SEC,
    MIN_DURATION_SEC,
    _is_direct_video_url,
    _is_url,
    _prepare_cookie_file,
    _probe_video,
    ingest_video,
)
from pipeline.storage import upload_file_to_storage


class TestCaptions(unittest.TestCase):
    def test_fmt_ass_time(self):
        self.assertEqual(_fmt_ass_time(-5.0), "0:00:00.00")
        self.assertEqual(_fmt_ass_time(0.0), "0:00:00.00")
        self.assertEqual(_fmt_ass_time(65.5), "0:01:05.50")
        self.assertEqual(_fmt_ass_time(3661.25), "1:01:01.25")

    def test_group_words_splits_on_max_words_gap_and_punctuation(self):
        words = [
            {"word": "hello", "punctuated_word": "Hello", "start": 0.0, "end": 0.3},
            {"word": "world", "punctuated_word": "world.", "start": 0.35, "end": 0.6},
            {"word": "next", "punctuated_word": "Next", "start": 0.65, "end": 0.9},
            {"word": "big", "punctuated_word": "big", "start": 2.0, "end": 2.2},
            {"word": "one", "punctuated_word": "one", "start": 2.25, "end": 2.4},
            {"word": "two", "punctuated_word": "two", "start": 2.45, "end": 2.6},
            {"word": "three", "punctuated_word": "three", "start": 2.65, "end": 2.9},
        ]
        groups = _group_words(words, max_words=3, max_gap=0.45)
        self.assertEqual(len(groups), 4)
        self.assertEqual([w["word"] for w in groups[0]], ["hello", "world"])
        self.assertEqual([w["word"] for w in groups[1]], ["next"])
        self.assertEqual([w["word"] for w in groups[2]], ["big", "one", "two"])
        self.assertEqual([w["word"] for w in groups[3]], ["three"])

    def test_generate_ass_creates_dialogue_events(self):
        with tempfile.TemporaryDirectory() as tmp:
            words_path = Path(tmp) / "words.json"
            ass_path = Path(tmp) / "out.ass"
            words_path.write_text(
                json.dumps(
                    [
                        {"word": "watch", "punctuated_word": "Watch", "start": 0.0, "end": 0.4},
                        {"word": "this", "punctuated_word": "this!", "start": 0.45, "end": 0.8},
                    ]
                ),
                encoding="utf-8",
            )
            res = generate_ass(words_path, ass_path, watermark=False)
            self.assertEqual(res, ass_path)
            content = ass_path.read_text(encoding="utf-8")
            self.assertIn("[Script Info]", content)
            self.assertIn("Dialogue:", content)
            self.assertIn("WATCH", content)
            self.assertNotIn("Watermark,,0,0,0,,clippling", content)

            wm_path = Path(tmp) / "out_wm.ass"
            generate_ass(words_path, wm_path, watermark=True, style="neon")
            wm_content = wm_path.read_text(encoding="utf-8")
            self.assertIn("Watermark,,0,0,0,,clippling", wm_content)
            self.assertIn("&H00F65C8B&", wm_content)


class TestCutAndHighlight(unittest.TestCase):
    def test_slugify(self):
        self.assertEqual(_slugify("Top 5 AI Tips!"), "top_5_ai_tips")
        self.assertEqual(_slugify("!!!"), "clip")
        self.assertLessEqual(len(_slugify("a" * 80, max_len=36)), 36)

    def test_snap_to_words(self):
        words = [
            {"start": 10.0, "end": 10.4},
            {"start": 10.5, "end": 11.0},
            {"start": 45.0, "end": 45.6},
        ]
        start, end = _snap_to_words(10.1, 45.4, words)
        self.assertEqual(start, 9.85)
        self.assertEqual(end, 45.75)

        # Empty word list returns rounded inputs
        self.assertEqual(_snap_to_words(1.234, 9.876, []), (1.23, 9.88))


class TestIngest(unittest.TestCase):
    def test_is_url(self):
        self.assertTrue(_is_url("https://www.youtube.com/watch?v=abc"))
        self.assertTrue(_is_url("  http://example.com/v.mp4 "))
        self.assertFalse(_is_url("C:/videos/test.mp4"))

    def test_is_direct_video_url(self):
        self.assertTrue(
            _is_direct_video_url(
                "https://proj.supabase.co/storage/v1/object/sign/uploads/u1/v.mp4?token=abc"
            )
        )
        self.assertTrue(_is_direct_video_url("https://cdn.example.com/clip.mov"))
        self.assertFalse(_is_direct_video_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ"))

    def test_prepare_cookie_file_decodes_b64_and_handles_unset(self):
        import base64

        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"YOUTUBE_COOKIES_B64": "", "YOUTUBE_COOKIES_PATH": ""}, clear=False):
                path, cleanup = _prepare_cookie_file(Path(tmp))
                self.assertIsNone(path)
                self.assertFalse(cleanup)

            sample = b"# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\ttest\n"
            encoded = base64.b64encode(sample).decode("ascii")
            with patch.dict(os.environ, {"YOUTUBE_COOKIES_B64": encoded}, clear=False):
                path, cleanup = _prepare_cookie_file(Path(tmp))
                self.assertIsNotNone(path)
                self.assertTrue(cleanup)
                self.assertEqual(path.read_bytes(), sample)

    def test_ingest_video_youtube_signin_error_message(self):
        import base64
        import yt_dlp

        sample = b"# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\ttest\n"
        encoded = base64.b64encode(sample).decode("ascii")

        def _fake_ydl(_opts):
            cm = MagicMock()
            ydl_inst = cm.__enter__.return_value
            ydl_inst.extract_info.side_effect = yt_dlp.utils.DownloadError(
                "ERROR: [youtube] abc: Sign in to confirm you’re not a bot"
            )
            return cm

        with tempfile.TemporaryDirectory() as tmp:
            # Without cookies
            with patch.dict(os.environ, {"YOUTUBE_COOKIES_B64": "", "YOUTUBE_COOKIES_PATH": ""}, clear=False):
                with patch("pipeline.ingest.yt_dlp.YoutubeDL", side_effect=_fake_ydl):
                    with self.assertRaisesRegex(RuntimeError, "Set YOUTUBE_COOKIES_B64 in Vercel env vars"):
                        ingest_video("https://www.youtube.com/watch?v=abc", tmp_root=tmp, job_id="yt_no_cookie")

            # With cookies: expired/rejected message AND temp cookie file cleaned up
            with patch.dict(os.environ, {"YOUTUBE_COOKIES_B64": encoded}, clear=False):
                with patch("pipeline.ingest.yt_dlp.YoutubeDL", side_effect=_fake_ydl):
                    with self.assertRaisesRegex(RuntimeError, "YouTube rejected the configured cookies"):
                        ingest_video("https://www.youtube.com/watch?v=abc", tmp_root=tmp, job_id="yt_with_cookie")
                self.assertFalse((Path(tmp) / "yt_with_cookie" / "yt_cookies.txt").exists())

    def test_probe_video_requires_audio_track(self):
        dur_proc = MagicMock(returncode=0, stdout=json.dumps({"format": {"duration": "120.5"}}), stderr="")
        no_audio = MagicMock(returncode=0, stdout="", stderr="")
        with patch("pipeline.ingest.subprocess.run", side_effect=[dur_proc, no_audio]):
            with self.assertRaisesRegex(ValueError, "no audio track"):
                _probe_video(Path("fake.mp4"))

    def test_ingest_video_validates_file_and_duration_bounds(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(FileNotFoundError):
                ingest_video(str(Path(tmp) / "missing.mp4"), tmp_root=tmp)

            src = Path(tmp) / "input.mp4"
            src.write_bytes(b"fake-mp4")

            with patch("pipeline.ingest._probe_video", return_value=MIN_DURATION_SEC - 10):
                with self.assertRaisesRegex(ValueError, "too short"):
                    ingest_video(str(src), tmp_root=tmp, job_id="short1")

            with patch("pipeline.ingest._probe_video", return_value=MAX_DURATION_SEC + 10):
                with self.assertRaisesRegex(ValueError, "too long"):
                    ingest_video(str(src), tmp_root=tmp, job_id="long1")


class TestDbAndStorage(unittest.TestCase):
    def test_update_job_and_insert_clips(self):
        env = {"SUPABASE_URL": "https://proj.supabase.co/", "SUPABASE_SERVICE_ROLE_KEY": "srv-key"}
        ok_resp = MagicMock(status_code=204, text="")
        err_resp = MagicMock(status_code=500, text="boom")

        with patch.dict(os.environ, env, clear=False):
            with patch("pipeline.db.httpx.patch", return_value=ok_resp) as m_patch:
                update_job("job123", {"status": "processing"})
                m_patch.assert_called_once()
                _, kwargs = m_patch.call_args
                self.assertEqual(kwargs["params"], {"id": "eq.job123"})
                self.assertEqual(kwargs["json"], {"status": "processing"})

            with patch("pipeline.db.httpx.patch", return_value=err_resp):
                with self.assertRaisesRegex(RuntimeError, "update_job failed"):
                    update_job("job123", {"status": "done"})

            with patch("pipeline.db.httpx.post") as m_post:
                insert_clips([])
                m_post.assert_not_called()

            with patch("pipeline.db.httpx.post", return_value=MagicMock(status_code=201, text="")) as m_post:
                insert_clips([{"job_id": "job123", "title": "Clip 1"}])
                m_post.assert_called_once()

            rpc_resp = MagicMock(status_code=200, text="27")
            rpc_resp.json.return_value = 27
            with patch("pipeline.db.httpx.post", return_value=rpc_resp) as m_rpc:
                remaining = deduct_job_credits("user-1", "job123", 3)
                self.assertEqual(remaining, 27)
                self.assertTrue(m_rpc.call_args.args[0].endswith("/rpc/deduct_job_credits"))
                self.assertEqual(
                    m_rpc.call_args.kwargs["json"],
                    {"p_user_id": "user-1", "p_job_id": "job123", "p_minutes": 3},
                )

    def test_upload_file_to_storage(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / "short.mp4"
            f.write_bytes(b"video-bytes")

            env = {
                "SUPABASE_URL": "https://proj.supabase.co",
                "SUPABASE_SERVICE_ROLE_KEY": "srv-key",
                "SUPABASE_BUCKET": "clips",
            }
            with patch.dict(os.environ, env, clear=False):
                with patch("pipeline.storage.httpx.post", return_value=MagicMock(status_code=200, text="")) as m_post:
                    url = upload_file_to_storage(f, "u1/j1/short.mp4")
                    self.assertEqual(
                        url,
                        "https://proj.supabase.co/storage/v1/object/public/clips/u1/j1/short.mp4",
                    )
                    m_post.assert_called_once()

            with self.assertRaises(FileNotFoundError):
                upload_file_to_storage(Path(tmp) / "nope.mp4", "k")


if __name__ == "__main__":
    unittest.main()
