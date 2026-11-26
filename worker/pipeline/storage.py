from __future__ import annotations

import os
from pathlib import Path

import httpx
from dotenv import load_dotenv

load_dotenv()


def upload_file_to_storage(
    local_path: Path | str,
    object_key: str,
    content_type: str = "video/mp4",
) -> str:
    local_path = Path(local_path)
    if not local_path.exists():
        raise FileNotFoundError(f"File not found for upload: {local_path}")

    supabase_url = os.getenv("SUPABASE_URL", "").rstrip("/")
    service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
    bucket = os.getenv("SUPABASE_BUCKET", "clips")

    if not supabase_url or not service_key:
        raise RuntimeError("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env")

    upload_url = f"{supabase_url}/storage/v1/object/{bucket}/{object_key}"
    headers = {
        "Authorization": f"Bearer {service_key}",
        "apikey": service_key,
        "Content-Type": content_type,
        "x-upsert": "true",
    }

    print(f"[storage] Uploading {local_path.name} -> {bucket}/{object_key}")
    with local_path.open("rb") as f:
        resp = httpx.post(upload_url, headers=headers, content=f.read(), timeout=300.0)

    if resp.status_code not in (200, 201):
        raise RuntimeError(f"Supabase upload failed ({resp.status_code}): {resp.text}")

    public_url = f"{supabase_url}/storage/v1/object/public/{bucket}/{object_key}"
    return public_url


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python pipeline/storage.py <local_file_path> [object_key]")
        sys.exit(1)

    src = Path(sys.argv[1])
    key = sys.argv[2] if len(sys.argv) > 2 else f"test/{src.name}"
    url = upload_file_to_storage(src, key)
    print(f"Uploaded! Live URL:\n{url}")
