from __future__ import annotations

import os
import time
import unittest
from unittest.mock import patch

import httpx

import server


class TestWorkerHttpApi(unittest.IsolatedAsyncioTestCase):
    async def test_health_endpoint_ok_and_fast(self):
        transport = httpx.ASGITransport(app=server.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            t0 = time.perf_counter()
            resp = await client.get("/health")
            elapsed_ms = (time.perf_counter() - t0) * 1000
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.json(), {"status": "ok"})
            self.assertLess(elapsed_ms, 500.0)

    async def test_post_jobs_auth_validation_and_enqueue(self):
        payload = {
            "job_id": "http_job_1",
            "user_id": "user-1",
            "source_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "num_clips": 3,
            "lang": "en",
            "plan_tier": "pro",
        }
        transport = httpx.ASGITransport(app=server.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            with patch.dict(os.environ, {"WORKER_SECRET": "api-test-secret"}):
                # Missing / wrong Bearer -> 401
                r_unauth = await client.post("/jobs", json=payload)
                self.assertEqual(r_unauth.status_code, 401)

                r_wrong = await client.post(
                    "/jobs",
                    json=payload,
                    headers={"Authorization": "Bearer wrong-secret"},
                )
                self.assertEqual(r_wrong.status_code, 401)

                # Malformed body -> 422
                r_bad = await client.post(
                    "/jobs",
                    json={"job_id": "only_id"},
                    headers={"Authorization": "Bearer api-test-secret"},
                )
                self.assertEqual(r_bad.status_code, 422)

                # Valid request -> 200 accepted and invokes _run_job in background
                with patch("server._run_job") as m_run:
                    r_ok = await client.post(
                        "/jobs",
                        json=payload,
                        headers={"Authorization": "Bearer api-test-secret"},
                    )
                    self.assertEqual(r_ok.status_code, 200)
                    self.assertEqual(r_ok.json(), {"accepted": True, "job_id": "http_job_1"})
                    m_run.assert_called_once()
                    self.assertEqual(m_run.call_args.args[0].plan_tier, "pro")

                # Streaming mode -> NDJSON accepted + completed lines while keeping request open
                with patch("server._run_job") as m_stream_run:
                    r_stream = await client.post(
                        "/jobs",
                        json={**payload, "job_id": "http_job_stream", "stream": True},
                        headers={"Authorization": "Bearer api-test-secret"},
                    )
                    self.assertEqual(r_stream.status_code, 200)
                    lines = [line for line in r_stream.text.strip().splitlines() if line]
                    self.assertIn('"accepted": true', lines[0])
                    self.assertIn('"completed": true', lines[-1])
                    m_stream_run.assert_called_once()

    async def test_post_jobs_fails_closed_when_worker_secret_unset(self):
        payload = {
            "job_id": "http_job_no_secret",
            "user_id": "user-1",
            "source_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        }
        transport = httpx.ASGITransport(app=server.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            for missing in ("", "   "):
                with patch.dict(os.environ, {"WORKER_SECRET": missing}, clear=False):
                    with patch("server._run_job") as m_run:
                        resp = await client.post(
                            "/jobs",
                            json=payload,
                            headers={"Authorization": "Bearer anything"},
                        )
                        self.assertEqual(resp.status_code, 503)
                        m_run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
