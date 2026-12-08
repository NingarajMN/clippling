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


def _call_rpc(name: str, payload: dict[str, Any]) -> Any:
    base, headers = _config()
    rpc_headers = {**headers, "Prefer": "return=representation"}
    resp = httpx.post(
        f"{base}/rpc/{name}",
        headers=rpc_headers,
        json=payload,
        timeout=30.0,
    )
    if resp.status_code >= 300:
        raise RuntimeError(f"{name} failed ({resp.status_code}): {resp.text}")
    try:
        return resp.json()
    except Exception:
        return {}


def deduct_job_credits(user_id: str, job_id: str, minutes: int) -> int:
    """Atomically & idempotently deducts minutes via the public.deduct_job_credits RPC."""
    result = _call_rpc(
        "deduct_job_credits",
        {"p_user_id": user_id, "p_job_id": job_id, "p_minutes": max(0, int(minutes))},
    )
    try:
        return int(result)
    except Exception:
        return 0


def reserve_job_credits(user_id: str, job_id: str, target_minutes: int) -> dict[str, Any]:
    """Atomically adjusts a job's reserved minutes before expensive processing starts."""
    res = _call_rpc(
        "reserve_job_credits",
        {"p_user_id": user_id, "p_job_id": job_id, "p_target_minutes": max(1, int(target_minutes))},
    )
    return res if isinstance(res, dict) else {"ok": False, "error": "invalid_response"}


def release_job_reservation(user_id: str, job_id: str) -> dict[str, Any]:
    """Releases/refunds a failed job's reservation exactly once (idempotent)."""
    res = _call_rpc(
        "release_job_reservation",
        {"p_user_id": user_id, "p_job_id": job_id},
    )
    return res if isinstance(res, dict) else {"ok": False, "error": "invalid_response"}


def reconcile_job_credits(user_id: str, job_id: str, final_minutes: int) -> dict[str, Any]:
    """Reconciles a job's reservation with final billable minutes without negative balances."""
    res = _call_rpc(
        "reconcile_job_credits",
        {"p_user_id": user_id, "p_job_id": job_id, "p_final_minutes": max(0, int(final_minutes))},
    )
    return res if isinstance(res, dict) else {"ok": False, "error": "invalid_response"}
