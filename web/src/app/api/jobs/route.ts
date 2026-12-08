import { after, NextResponse, type NextRequest } from "next/server";
import { getDashboardData, getOrCreateProfile, getUser } from "@/lib/data";

export const maxDuration = 300;
import { createAdminClient } from "@/lib/supabase/server";
import {
  MAX_ACTIVE_JOBS,
  MAX_SOURCE_DURATION_SEC,
  MIN_SOURCE_DURATION_SEC,
  UPLOADS_BUCKET,
  UPLOAD_SIGNED_URL_TTL_SEC,
  estimateReservedMinutes,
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
  estimated_duration_sec?: number;
};

type CreateJobReservationResult = {
  ok?: boolean;
  error?: string;
  job_id?: string;
  active_jobs?: number;
  credits_remaining?: number;
  required_minutes?: number;
  reserved_minutes?: number;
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

  // 1. Validate optional estimated duration (used to reserve full upload duration upfront).
  let estimatedDurationSec: number | null = null;
  if (body.estimated_duration_sec !== undefined && body.estimated_duration_sec !== null) {
    const parsed = Number(body.estimated_duration_sec);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return json({ error: "Invalid video duration." }, 400);
    }
    if (parsed < MIN_SOURCE_DURATION_SEC) {
      return json(
        { error: `Video too short (${Math.round(parsed)}s). Minimum is ${MIN_SOURCE_DURATION_SEC}s.` },
        400,
      );
    }
    if (parsed > MAX_SOURCE_DURATION_SEC) {
      return json(
        {
          error: `Video too long (${Math.round(parsed / 60)} min). Maximum is ${MAX_SOURCE_DURATION_SEC / 60} minutes.`,
        },
        400,
      );
    }
    estimatedDurationSec = parsed;
  }
  const reservedMinutes = estimateReservedMinutes(estimatedDurationSec);

  const admin = createAdminClient();

  // 2. Ensure profile exists (returns plan_tier for worker).
  const profile = await getOrCreateProfile(user, admin);

  // 3. Resolve & validate source before locking credits.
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

  // 4. Atomically enforce active-job cap + credit balance, reserve estimated minutes, and insert job row.
  //    Locks public.profiles FOR UPDATE so concurrent requests cannot overspend.
  const jobId = shortId();
  const { data: rpcData, error: rpcError } = await admin.rpc("create_job_with_reservation", {
    p_user_id: user.id,
    p_job_id: jobId,
    p_source_type: sourceType,
    p_source_url: storedSourceUrl,
    p_title: title,
    p_requested_clips: numClips,
    p_reserved_minutes: reservedMinutes,
    p_max_active_jobs: MAX_ACTIVE_JOBS,
  });
  if (rpcError) return json({ error: `Could not create job: ${rpcError.message}` }, 500);

  const reservation = (rpcData ?? {}) as CreateJobReservationResult;
  if (!reservation.ok) {
    if (reservation.error === "too_many_active_jobs") {
      return json(
        {
          error: `You already have ${reservation.active_jobs ?? MAX_ACTIVE_JOBS} jobs running. Wait for one to finish.`,
        },
        429,
      );
    }
    if (reservation.error === "insufficient_credits") {
      const avail = reservation.credits_remaining ?? 0;
      const reqMin = reservation.required_minutes ?? reservedMinutes;
      const msg =
        avail <= 0
          ? "You're out of minutes. Upgrade your plan to keep clipping."
          : `Not enough credits: this video needs ${reqMin} min, but you only have ${avail} min remaining.`;
      return json({ error: msg }, 402);
    }
    return json({ error: `Could not reserve credits: ${reservation.error ?? "unknown error"}` }, 500);
  }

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
    try {
      await admin.rpc("release_job_reservation", {
        p_user_id: user.id,
        p_job_id: jobId,
      });
    } catch {
      // Best effort: job status update below still records the failure.
    }
    await admin
      .from("jobs")
      .update({
        status: "failed",
        error_message: `Could not reach worker: ${message} (reserved minutes refunded)`.slice(0, 500),
      })
      .eq("id", jobId);
    return json({ error: "Our clipping engine is unavailable. Please try again in a minute.", job_id: jobId }, 502);
  }

  return json(
    {
      job_id: jobId,
      status: "queued",
      reserved_minutes: reservation.reserved_minutes ?? reservedMinutes,
      credits_remaining: reservation.credits_remaining,
    },
    201,
  );
}
