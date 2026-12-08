import "server-only";
import { randomBytes } from "node:crypto";

export const UPLOADS_BUCKET = process.env.SUPABASE_UPLOADS_BUCKET ?? "uploads";
export const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB ?? 500);
export const MAX_ACTIVE_JOBS = Number(process.env.MAX_ACTIVE_JOBS ?? 3);
export const MIN_SOURCE_DURATION_SEC = 60;
export const MAX_SOURCE_DURATION_SEC = 7200;
/** How long the worker's signed download URL for an uploaded MP4 stays valid. */
export const UPLOAD_SIGNED_URL_TTL_SEC = 60 * 60 * 6;

/** Calculates upfront minutes to reserve from an estimated duration in seconds (minimum 1 min). */
export function estimateReservedMinutes(durationSec?: number | null): number {
  if (typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0) {
    return Math.max(1, Math.ceil(durationSec / 60));
  }
  return 1;
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** Short, URL-safe, unguessable id, e.g. "k3x9q2m7pz1a". */
export function shortId(length = 12): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

/** Returns a normalized YouTube URL or null if the input isn't a single-video YouTube link. */
export function normalizeYouTubeUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol) || !YOUTUBE_HOSTS.has(url.hostname)) return null;

  let videoId: string | null = null;
  if (url.hostname === "youtu.be") {
    videoId = url.pathname.slice(1).split("/")[0] || null;
  } else if (url.pathname === "/watch") {
    videoId = url.searchParams.get("v");
  } else {
    const match = url.pathname.match(/^\/(?:shorts|live|embed)\/([^/?#]+)/);
    videoId = match?.[1] ?? null;
  }
  if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) return null;
  return `https://www.youtube.com/watch?v=${videoId}`;
}

/** Keeps uploaded object keys predictable and safe: "My Podcast #12.mp4" -> "my-podcast-12.mp4". */
export function sanitizeFilename(name: string): string {
  const base = name.replace(/\.[^.]+$/, "");
  const slug = base
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .toLowerCase()
    .slice(0, 60);
  return `${slug || "video"}.mp4`;
}

type WorkerPayload = {
  job_id: string;
  user_id: string;
  source_url: string;
  num_clips: number;
  lang: string;
  plan_tier: string;
  caption_style?: "classic" | "clean" | "neon";
  stream?: boolean;
};

/**
 * Triggers the internal worker service.
 * On Vercel Services, `WORKER_URL` is injected automatically via the service binding on `web`.
 * When `payload.stream` is true, returns a `waitUntilDone` promise that drains the NDJSON
 * heartbeat stream so Vercel keeps both functions active at full CPU until the job completes.
 */
export async function triggerWorker(payload: WorkerPayload): Promise<{ waitUntilDone: () => Promise<void> }> {
  const workerBase = process.env.WORKER_URL?.trim();
  const secret = process.env.WORKER_SECRET?.trim();
  if (!workerBase || !secret) throw new Error("Worker is not configured (WORKER_URL / WORKER_SECRET).");

  const endpoint = new URL("jobs", workerBase.endsWith("/") ? workerBase : `${workerBase}/`);
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(payload.stream ? 295_000 : 75_000),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Worker rejected job (${res.status}): ${text.slice(0, 200)}`);
  }

  if (payload.stream && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    const firstLine = decoder.decode(first.value ?? new Uint8Array(), { stream: true }).split("\n")[0];
    const parsed = (() => {
      try {
        return JSON.parse(firstLine) as { accepted?: boolean };
      } catch {
        return null;
      }
    })();
    if (!parsed?.accepted) {
      reader.cancel().catch(() => {});
      throw new Error("Worker did not accept the job.");
    }
    return {
      waitUntilDone: async () => {
        try {
          while (!(await reader.read()).done) {
            // Drain heartbeats until the worker completes the job.
          }
        } catch {
          // Worker updates Supabase directly; ignore stream read errors on teardown.
        }
      },
    };
  }

  const body = (await res.json().catch(() => null)) as { accepted?: boolean } | null;
  if (!body?.accepted) throw new Error("Worker did not accept the job.");
  return { waitUntilDone: async () => {} };
}
