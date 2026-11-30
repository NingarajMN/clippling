"""Minimal Supabase PostgREST client for the worker (service role, bypasses RLS)."""
from __future__ import annotations

import os
from typing import Any

import httpx
from dotenv import load_dotenv

load_dotenv()


def _config() -> tuple[str, dict[str, str]]:
    supabase_url = os.getenv("SUPABASE_URL", "").rstrip("/")
    service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
    if not supabase_url or not service_key:
        raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env")
    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
        "Prefer": "return=minimal",
    }
    return f"{supabase_url}/rest/v1", headers


def update_job(job_id: str, fields: dict[str, Any]) -> None:
    base, headers = _config()
    resp = httpx.patch(
        f"{base}/jobs",
        params={"id": f"eq.{job_id}"},
        headers=headers,
        json=fields,
        timeout=30.0,
    )
    if resp.status_code >= 300:
        raise RuntimeError(f"update_job failed ({resp.status_code}): {resp.text}")


def insert_clips(rows: list[dict[str, Any]]) -> None:
    if not rows:
        return
    base, headers = _config()
    resp = httpx.post(f"{base}/clips", headers=headers, json=rows, timeout=60.0)
    if resp.status_code >= 300:
        raise RuntimeError(f"insert_clips failed ({resp.status_code}): {resp.text}")


def deduct_job_credits(user_id: str, job_id: str, minutes: int) -> int:
    """Atomically & idempotently deducts minutes via the public.deduct_job_credits RPC."""
    base, headers = _config()
    rpc_headers = {**headers, "Prefer": "return=representation"}
    resp = httpx.post(
        f"{base}/rpc/deduct_job_credits",
        headers=rpc_headers,
        json={"p_user_id": user_id, "p_job_id": job_id, "p_minutes": max(0, int(minutes))},
        timeout=30.0,
    )
    if resp.status_code >= 300:
        raise RuntimeError(f"deduct_job_credits failed ({resp.status_code}): {resp.text}")
    try:
        return int(resp.json())
    except Exception:
        return 0
