import { after, NextResponse, type NextRequest } from "next/server";
import { getDashboardData, getOrCreateProfile, getUser } from "@/lib/data";

export const maxDuration = 300;
import { createAdminClient } from "@/lib/supabase/server";
import {
  MAX_ACTIVE_JOBS,
  UPLOADS_BUCKET,
  UPLOAD_SIGNED_URL_TTL_SEC,
  normalizeYouTubeUrl,
  shortId,
  triggerWorker,
} from "@/lib/jobs";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Polled by the dashboard every 4s while jobs are active. */
export async function GET() {
  const user = await getUser();
  if (!user) return json({ error: "Unauthorized" }, 401);
  try {
    return json(await getDashboardData(user));
  } catch (err) {
    return json({ error: (err as Error).message }, 500);
  }
}

type CreateJobBody = {
  source_type?: "youtube" | "upload";
  source_url?: string;
  storage_path?: string;
  title?: string;
  num_clips?: number;
  lang?: string;
  caption_style?: string;
};

export async function POST(request: NextRequest) {
  const user = await getUser();
  if (!user) return json({ error: "Unauthorized" }, 401);

  let body: CreateJobBody;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  const admin = createAdminClient();

  // 1. Credits
  const profile = await getOrCreateProfile(user, admin);
  if (profile.credits_remaining <= 0) {
    return json({ error: "You're out of minutes. Upgrade your plan to keep clipping." }, 402);
  }

  // 2. Abuse guard: cap concurrent jobs per user.
  const { count: activeCount, error: countError } = await admin
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id)
    .in("status", ["queued", "processing"]);
  if (countError) return json({ error: countError.message }, 500);
  if ((activeCount ?? 0) >= MAX_ACTIVE_JOBS) {
    return json({ error: `You already have ${activeCount} jobs running. Wait for one to finish.` }, 429);
  }

  // 3. Resolve the source.
  const numClips = Math.min(Math.max(Math.round(Number(body.num_clips) || 5), 1), 10);
  const lang = typeof body.lang === "string" && /^[a-z-]{2,8}$/i.test(body.lang) ? body.lang : "multi";
  const captionStyle: "classic" | "clean" | "neon" =
    body.caption_style === "clean" || body.caption_style === "neon" ? body.caption_style : "classic";

  let sourceType: "youtube" | "upload";
  let storedSourceUrl: string; // what we persist in jobs.source_url
  let workerSourceUrl: string; // what the worker downloads
  let title: string | null = null;

  if (body.source_type === "upload") {
    const path = body.storage_path ?? "";
    if (!path.startsWith(`${user.id}/`) || path.includes("..")) {
      return json({ error: "Invalid upload path." }, 400);
    }
    const { data: signed, error } = await admin.storage
      .from(UPLOADS_BUCKET)
      .createSignedUrl(path, UPLOAD_SIGNED_URL_TTL_SEC);
    if (error || !signed) {
      return json({ error: "Uploaded file not found. Please upload it again." }, 400);
    }
    sourceType = "upload";
    storedSourceUrl = `storage://${UPLOADS_BUCKET}/${path}`;
    workerSourceUrl = signed.signedUrl;
    title = typeof body.title === "string" ? body.title.slice(0, 200) : null;
  } else {
    const normalized = normalizeYouTubeUrl(body.source_url ?? "");
    if (!normalized) return json({ error: "Please paste a valid YouTube video URL." }, 400);
    sourceType = "youtube";
    storedSourceUrl = normalized;
    workerSourceUrl = normalized;
  }

  // 4. Insert job row.
  const jobId = shortId();
  const { error: insertError } = await admin.from("jobs").insert({
    id: jobId,
    user_id: user.id,
    source_type: sourceType,
    source_url: storedSourceUrl,
    title,
    status: "queued",
  });
  if (insertError) return json({ error: `Could not create job: ${insertError.message}` }, 500);

  // 5. Trigger worker. On Vercel, stream heartbeats inside `after()` so the serverless worker
  //    container stays active at full CPU until the video job finishes (up to maxDuration).
  const useStream = Boolean(process.env.VERCEL);
  try {
    const { waitUntilDone } = await triggerWorker({
      job_id: jobId,
      user_id: user.id,
      source_url: workerSourceUrl,
      num_clips: numClips,
      lang,
      plan_tier: profile.plan_tier,
      caption_style: captionStyle,
      ...(useStream ? { stream: true } : {}),
    });
    if (useStream) {
      after(async () => {
        await waitUntilDone();
      });
    }
  } catch (err) {
    const message = (err as Error).message;
    await admin
      .from("jobs")
      .update({ status: "failed", error_message: `Could not reach worker: ${message}`.slice(0, 500) })
      .eq("id", jobId);
    return json({ error: "Our clipping engine is unavailable. Please try again in a minute.", job_id: jobId }, 502);
  }

  return json({ job_id: jobId, status: "queued" }, 201);
}
