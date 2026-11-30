import { NextResponse, type NextRequest } from "next/server";
import { getUser } from "@/lib/data";
import { createAdminClient } from "@/lib/supabase/server";
import { MAX_UPLOAD_MB, UPLOADS_BUCKET, sanitizeFilename, shortId } from "@/lib/jobs";

const ALLOWED_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm", "video/x-matroska"]);

/**
 * Issues a one-time signed upload URL so the browser can upload the MP4
 * straight to Supabase Storage (no file bytes pass through Next.js).
 */
export async function POST(request: NextRequest) {
  const user = await getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    filename?: string;
    size?: number;
    content_type?: string;
  };

  const size = Number(body.size);
  if (!body.filename || !Number.isFinite(size) || size <= 0) {
    return NextResponse.json({ error: "Missing file details." }, { status: 400 });
  }
  if (body.content_type && !ALLOWED_TYPES.has(body.content_type)) {
    return NextResponse.json({ error: "Please upload an MP4, MOV or WebM video." }, { status: 400 });
  }
  if (size > MAX_UPLOAD_MB * 1024 * 1024) {
    return NextResponse.json({ error: `Max upload size is ${MAX_UPLOAD_MB} MB.` }, { status: 413 });
  }

  const path = `${user.id}/${shortId(10)}/${sanitizeFilename(body.filename)}`;
  const admin = createAdminClient();
  const { data, error } = await admin.storage.from(UPLOADS_BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    return NextResponse.json(
      { error: `Could not prepare upload: ${error?.message ?? "unknown error"}` },
      { status: 500 },
    );
  }

  return NextResponse.json({ bucket: UPLOADS_BUCKET, path: data.path, token: data.token });
}
