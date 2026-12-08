from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import cv2

from pipeline.captions import _fmt_ass_time, _group_words, generate_ass
from pipeline.cut import (
    _align_clip_words,
    _can_use_stream_copy,
    _probe_keyframes,
    _slugify,
    cut_clips,
)
from pipeline.db import (
    deduct_job_credits,
    insert_clips,
    reconcile_job_credits,
    release_job_reservation,
    reserve_job_credits,
    update_job,
)
from pipeline.highlight import FALLBACK_MODELS, _call_gemini, _snap_to_words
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

    def test_call_gemini_sets_timeout_and_falls_back_on_timeout(self):
        self.assertNotIn("gemini-2.5-flash", FALLBACK_MODELS)
        good_json = json.dumps(
            {
                "clips": [
                    {
                        "title": "Strong Hook",
                        "start_sec": 0.0,
                        "end_sec": 35.0,
                        "hook_reason": "Clear insight",
                        "virality_score": 88,
                    }
                ]
            }
        )
        fake_client = MagicMock()
        fake_client.models.generate_content.side_effect = [
            TimeoutError("request timed out"),
            MagicMock(text=good_json),
        ]
        with (
            patch.dict(os.environ, {"GEMINI_API_KEY": "test-key", "GEMINI_TIMEOUT_MS": "25000"}, clear=False),
            patch("pipeline.highlight.genai.Client", return_value=fake_client) as m_client,
            patch("pipeline.highlight.time.sleep"),
        ):
            plan = _call_gemini("pick clips")
            self.assertEqual(len(plan.clips), 1)
            self.assertEqual(plan.clips[0].title, "Strong Hook")
            self.assertEqual(m_client.call_args.kwargs["http_options"].timeout, 25000)
            self.assertEqual(fake_client.models.generate_content.call_count, 2)

    def test_can_use_stream_copy_only_near_keyframe(self):
        keyframes = [0.0, 4.0, 8.0]
        ok, kf = _can_use_stream_copy(keyframes, 4.0)
        self.assertTrue(ok)
        self.assertEqual(kf, 4.0)

        ok_close, kf_close = _can_use_stream_copy(keyframes, 4.05)
        self.assertTrue(ok_close)
        self.assertEqual(kf_close, 4.0)

        # Mid-GOP start (2.5s when prev keyframe is 0.0s) must NOT stream-copy
        ok_mid, kf_mid = _can_use_stream_copy(keyframes, 2.5)
        self.assertFalse(ok_mid)
        self.assertEqual(kf_mid, 0.0)

        # Missing keyframes -> conservative fallback
        self.assertEqual(_can_use_stream_copy([], 4.0), (False, None))

    def test_align_clip_words_matches_clip_timeline_and_bounds(self):
        words = [
            {"word": "before", "punctuated_word": "Before", "start": 1.0, "end": 1.4},
            {"word": "first", "punctuated_word": "First", "start": 2.5, "end": 2.9},
            {"word": "middle", "punctuated_word": "Middle", "start": 4.0, "end": 4.5},
            {"word": "after", "punctuated_word": "After", "start": 6.0, "end": 6.4},
        ]
        aligned = _align_clip_words(words, timeline_origin_sec=2.5, clip_duration_sec=3.0)
        self.assertEqual([w["word"] for w in aligned], ["first", "middle"])
        self.assertEqual(aligned[0]["start"], 0.0)
        self.assertEqual(aligned[0]["end"], 0.4)
        self.assertEqual(aligned[1]["start"], 1.5)
        self.assertEqual(aligned[1]["end"], 2.0)

    @staticmethod
    def _build_color_segmented_video(dest: Path) -> None:
        """
        Synthesizes an 8s 30fps H.264+AAC MP4 with strict 4s keyframes (at 0.0s and 4.0s):
          [0s, 2s): RED, [2s, 4s): GREEN, [4s, 8s): BLUE.
        """
        cmd = [
            "ffmpeg",
            "-y",
            "-loglevel", "error",
            "-f", "lavfi", "-i", "color=c=red:s=160x120:r=30:d=2",
            "-f", "lavfi", "-i", "color=c=green:s=160x120:r=30:d=2",
            "-f", "lavfi", "-i", "color=c=blue:s=160x120:r=30:d=4",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=8",
            "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
            "-map", "[v]",
            "-map", "3:a",
            "-c:v", "libx264",
            "-preset", "ultrafast",
            "-g", "120",
            "-keyint_min", "120",
            "-sc_threshold", "0",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac",
            "-b:a", "96k",
            str(dest),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(f"Failed to synthesize test video: {proc.stderr}")

    @staticmethod
    def _dominant_bgr_channel(video_path: Path, frame_index: int = 0) -> str:
        cap = cv2.VideoCapture(str(video_path))
        try:
            cap.set(cv2.CAP_PROP_POS_FRAMES, frame_index)
            ok, frame = cap.read()
            if not ok or frame is None:
                raise RuntimeError(f"Could not read frame {frame_index} from {video_path}")
            b, g, r = frame.mean(axis=(0, 1))
            channels = {"blue": float(b), "green": float(g), "red": float(r)}
            return max(channels, key=channels.get)
        finally:
            cap.release()

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "ffmpeg/ffprobe required")
    def test_cut_clips_non_keyframe_start_uses_accurate_fallback_and_aligns_captions(self):
        with tempfile.TemporaryDirectory() as tmp:
            job_dir = Path(tmp) / "job_timing"
            job_dir.mkdir(parents=True)
            out_root = Path(tmp) / "out"

            src = job_dir / "source.mp4"
            self._build_color_segmented_video(src)

            keyframes = _probe_keyframes(src)
            self.assertIn(0.0, [round(k, 1) for k in keyframes])
            self.assertIn(4.0, [round(k, 1) for k in keyframes])
            # Confirm 2.5s is genuinely NOT near any keyframe
            self.assertFalse(_can_use_stream_copy(keyframes, 2.5)[0])

            (job_dir / "transcript.json").write_text(
                json.dumps(
                    {
                        "words": [
                            {"word": "redpart", "punctuated_word": "RedPart", "start": 0.50, "end": 0.90},
                            {"word": "greenstart", "punctuated_word": "GreenStart", "start": 2.50, "end": 2.95},
                            {"word": "blueturn", "punctuated_word": "BlueTurn", "start": 4.00, "end": 4.45},
                            {"word": "blueword", "punctuated_word": "BlueWord", "start": 4.50, "end": 4.90},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            (job_dir / "highlights.json").write_text(
                json.dumps(
                    [
                        {"title": "Mid GOP Hook", "start_sec": 2.50, "end_sec": 5.50},
                        {"title": "Keyframe Hook", "start_sec": 4.00, "end_sec": 7.00},
                    ]
                ),
                encoding="utf-8",
            )

            results = cut_clips(job_dir, out_root=out_root)
            self.assertEqual(len(results), 2)

            # 1) Non-keyframe start (2.50s -> 5.50s): accurate re-encode, starts in GREEN, turns BLUE at 1.50s
            mid = results[0]
            self.assertEqual(mid["cut_mode"], "reencode")
            self.assertAlmostEqual(mid["start_sec"], 2.5, places=2)
            self.assertAlmostEqual(mid["duration_sec"], 3.0, delta=0.2)
            mid_mp4 = Path(mid["video_path"])
            self.assertEqual(self._dominant_bgr_channel(mid_mp4, frame_index=0), "green")
            self.assertEqual(self._dominant_bgr_channel(mid_mp4, frame_index=50), "blue")

            mid_words = json.loads(Path(mid["words_path"]).read_text(encoding="utf-8"))
            self.assertEqual([w["word"] for w in mid_words], ["greenstart", "blueturn", "blueword"])
            self.assertAlmostEqual(mid_words[0]["start"], 0.0, delta=0.02)
            self.assertAlmostEqual(mid_words[1]["start"], 1.5, delta=0.02)

            ass_mid = Path(tmp) / "mid.ass"
            generate_ass(mid["words_path"], ass_mid)
            ass_text = ass_mid.read_text(encoding="utf-8")
            self.assertIn("Dialogue: 0,0:00:00.00,", ass_text)
            self.assertIn("GREENSTART", ass_text)
            self.assertIn("0:00:01.50", ass_text)
            self.assertIn("BLUETURN", ass_text)
            self.assertNotIn("REDPART", ass_text)

            # 2) Keyframe-aligned start (4.00s -> 7.00s): uses fast stream-copy, starts in BLUE, aligns words
            kf = results[1]
            self.assertEqual(kf["cut_mode"], "copy")
            self.assertAlmostEqual(kf["start_sec"], 4.0, places=2)
            self.assertEqual(self._dominant_bgr_channel(Path(kf["video_path"]), frame_index=0), "blue")
            kf_words = json.loads(Path(kf["words_path"]).read_text(encoding="utf-8"))
            self.assertEqual([w["word"] for w in kf_words], ["blueturn", "blueword"])
            self.assertAlmostEqual(kf_words[0]["start"], 0.0, delta=0.02)
            self.assertAlmostEqual(kf_words[1]["start"], 0.5, delta=0.02)

    def test_cut_clips_falls_back_to_reencode_when_stream_copy_drifts(self):
        with tempfile.TemporaryDirectory() as tmp:
            job_dir = Path(tmp) / "job_drift"
            job_dir.mkdir(parents=True)
            (job_dir / "source.mp4").write_bytes(b"fake")
            (job_dir / "highlights.json").write_text(
                json.dumps([{"title": "Drifted", "start_sec": 4.0, "end_sec": 7.0}]),
                encoding="utf-8",
            )
            (job_dir / "transcript.json").write_text(
                json.dumps({"words": [{"word": "hi", "punctuated_word": "Hi", "start": 4.2, "end": 4.5}]}),
                encoding="utf-8",
            )

            def _fake_run(cmd, **_kwargs):
                out_path = Path(cmd[-1])
                out_path.write_bytes(b"mp4-bytes")
                return MagicMock(returncode=0, stdout="", stderr="")

            # First timing probe (after copy) shows 0.45s A/V drift -> triggers fallback; second probe is clean
            timings = [
                {"duration": 3.0, "video_start": 0.0, "audio_start": 0.45},
                {"duration": 3.0, "video_start": 0.0, "audio_start": 0.0},
            ]
            with (
                patch("pipeline.cut._probe_keyframes", return_value=[0.0, 4.0]),
                patch("pipeline.cut.subprocess.run", side_effect=_fake_run),
                patch("pipeline.cut._probe_clip_timing", side_effect=timings),
            ):
                results = cut_clips(job_dir, out_root=Path(tmp) / "out")
                self.assertEqual(results[0]["cut_mode"], "reencode")
                words = json.loads(Path(results[0]["words_path"]).read_text(encoding="utf-8"))
                self.assertEqual(words[0]["start"], 0.2)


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

    def test_ingest_video_youtube_reserves_before_downloading(self):
        ydl_inst = MagicMock()
        ydl_inst.extract_info.return_value = {"duration": 600, "title": "Long Talk"}
        cm = MagicMock()
        cm.__enter__.return_value = ydl_inst

        def _reject_credits(dur: float) -> None:
            raise RuntimeError(f"Not enough credits for {dur}s")

        with tempfile.TemporaryDirectory() as tmp:
            with patch("pipeline.ingest.yt_dlp.YoutubeDL", return_value=cm):
                with self.assertRaisesRegex(RuntimeError, "Not enough credits"):
                    ingest_video(
                        "https://www.youtube.com/watch?v=abc",
                        tmp_root=tmp,
                        job_id="yt_precheck",
                        on_duration_known=_reject_credits,
                    )
            ydl_inst.extract_info.assert_called_once_with("https://www.youtube.com/watch?v=abc", download=False)
            ydl_inst.process_ie_result.assert_not_called()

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

            reserve_resp = MagicMock(status_code=200, text="{}")
            reserve_resp.json.return_value = {"ok": True, "reserved_minutes": 5, "credits_remaining": 25}
            with patch("pipeline.db.httpx.post", return_value=reserve_resp) as m_res:
                res = reserve_job_credits("user-1", "job123", 5)
                self.assertTrue(res["ok"])
                self.assertTrue(m_res.call_args.args[0].endswith("/rpc/reserve_job_credits"))
                self.assertEqual(
                    m_res.call_args.kwargs["json"],
                    {"p_user_id": "user-1", "p_job_id": "job123", "p_target_minutes": 5},
                )

            rel_resp = MagicMock(status_code=200, text="{}")
            rel_resp.json.return_value = {"ok": True, "refunded_minutes": 5, "credits_remaining": 30}
            with patch("pipeline.db.httpx.post", return_value=rel_resp) as m_rel:
                rel = release_job_reservation("user-1", "job123")
                self.assertEqual(rel["refunded_minutes"], 5)
                self.assertTrue(m_rel.call_args.args[0].endswith("/rpc/release_job_reservation"))
                self.assertEqual(
                    m_rel.call_args.kwargs["json"],
                    {"p_user_id": "user-1", "p_job_id": "job123"},
                )

            rec_resp = MagicMock(status_code=200, text="{}")
            rec_resp.json.return_value = {"ok": True, "charged_minutes": 4, "refunded_minutes": 1}
            with patch("pipeline.db.httpx.post", return_value=rec_resp) as m_rec:
                rec = reconcile_job_credits("user-1", "job123", 4)
                self.assertEqual(rec["charged_minutes"], 4)
                self.assertTrue(m_rec.call_args.args[0].endswith("/rpc/reconcile_job_credits"))
                self.assertEqual(
                    m_rec.call_args.kwargs["json"],
                    {"p_user_id": "user-1", "p_job_id": "job123", "p_final_minutes": 4},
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
