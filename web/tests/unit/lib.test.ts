import test from "node:test";
import assert from "node:assert/strict";
import { safeNext } from "@/lib/safe-next";
import {
  estimateReservedMinutes,
  normalizeYouTubeUrl,
  sanitizeFilename,
  shortId,
  triggerWorker,
} from "@/lib/jobs";

test("safeNext allows same-origin relative paths and blocks open redirects", () => {
  assert.equal(safeNext("/dashboard"), "/dashboard");
  assert.equal(safeNext("/dashboard?tab=clips"), "/dashboard?tab=clips");
  assert.equal(safeNext("/login"), "/login");

  // Open-redirect attempts and invalid values fall back safely
  assert.equal(safeNext("//evil.com"), "/dashboard");
  assert.equal(safeNext("/\\evil.com"), "/dashboard");
  assert.equal(safeNext("https://evil.com/phish"), "/dashboard");
  assert.equal(safeNext("javascript:alert(1)"), "/dashboard");
  assert.equal(safeNext(""), "/dashboard");
  assert.equal(safeNext(null), "/dashboard");
  assert.equal(safeNext(undefined, "/home"), "/home");
});

test("normalizeYouTubeUrl accepts standard YouTube formats and strips extra params", () => {
  assert.equal(
    normalizeYouTubeUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL123"),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  );
  assert.equal(
    normalizeYouTubeUrl("https://youtu.be/dQw4w9WgXcQ?si=abc123"),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  );
  assert.equal(
    normalizeYouTubeUrl("https://m.youtube.com/shorts/abcDEF_1234?feature=share"),
    "https://www.youtube.com/watch?v=abcDEF_1234",
  );
  assert.equal(
    normalizeYouTubeUrl("https://youtube.com/live/xyz98765432"),
    "https://www.youtube.com/watch?v=xyz98765432",
  );
  assert.equal(
    normalizeYouTubeUrl("https://www.youtube.com/embed/dQw4w9WgXcQ"),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  );
  assert.equal(
    normalizeYouTubeUrl("  https://music.youtube.com/watch?v=dQw4w9WgXcQ  "),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  );
});

test("normalizeYouTubeUrl rejects non-YouTube URLs, playlists, and malformed IDs", () => {
  assert.equal(normalizeYouTubeUrl("https://vimeo.com/12345678"), null);
  assert.equal(normalizeYouTubeUrl("https://www.youtube.com/playlist?list=PL123"), null);
  assert.equal(normalizeYouTubeUrl("https://www.youtube.com/watch?v=short"), null);
  assert.equal(normalizeYouTubeUrl("ftp://youtube.com/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(normalizeYouTubeUrl("not a url"), null);
  assert.equal(normalizeYouTubeUrl(""), null);
});

test("sanitizeFilename produces safe lowercase mp4 names", () => {
  assert.equal(sanitizeFilename("My Podcast #12 (Final!).mov"), "my-podcast-12-final.mp4");
  assert.equal(sanitizeFilename("Café_Résumé.mp4"), "cafe-resume.mp4");
  assert.equal(sanitizeFilename("!!!.mp4"), "video.mp4");
  const longName = `${"a".repeat(120)}.mp4`;
  assert.equal(sanitizeFilename(longName), `${"a".repeat(60)}.mp4`);
});

test("shortId generates URL-safe lowercase alphanumeric IDs of requested length", () => {
  const id1 = shortId();
  const id2 = shortId();
  assert.match(id1, /^[a-z0-9]{12}$/);
  assert.notEqual(id1, id2);
  assert.match(shortId(10), /^[a-z0-9]{10}$/);
});

test("estimateReservedMinutes rounds up positive durations and defaults to 1 min", () => {
  assert.equal(estimateReservedMinutes(undefined), 1);
  assert.equal(estimateReservedMinutes(null), 1);
  assert.equal(estimateReservedMinutes(0), 1);
  assert.equal(estimateReservedMinutes(-30), 1);
  assert.equal(estimateReservedMinutes(Number.NaN), 1);
  assert.equal(estimateReservedMinutes(60), 1);
  assert.equal(estimateReservedMinutes(61), 2);
  assert.equal(estimateReservedMinutes(600), 10);
});

test("triggerWorker validates env vars, sends Bearer auth, and handles responses", async () => {
  const origUrl = process.env.WORKER_URL;
  const origSecret = process.env.WORKER_SECRET;
  const origFetch = globalThis.fetch;

  const payload = {
    job_id: "abc123456789",
    user_id: "user-1",
    source_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    num_clips: 5,
    lang: "multi",
    plan_tier: "free",
  };

  try {
    // Missing env or whitespace-only secret fails closed
    delete process.env.WORKER_URL;
    await assert.rejects(() => triggerWorker(payload), /Worker is not configured/);

    process.env.WORKER_URL = "https://worker.example.com/";
    process.env.WORKER_SECRET = "   ";
    await assert.rejects(() => triggerWorker(payload), /Worker is not configured/);

    process.env.WORKER_SECRET = "super-secret";

    // Happy path
    let seenUrl = "";
    let seenAuth = "";
    let seenBody = "";
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenAuth = (init?.headers as Record<string, string>)?.Authorization ?? "";
      seenBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ accepted: true, job_id: payload.job_id }), { status: 200 });
    }) as typeof fetch;

    await triggerWorker(payload);
    assert.equal(seenUrl, "https://worker.example.com/jobs");
    assert.equal(seenAuth, "Bearer super-secret");
    assert.deepEqual(JSON.parse(seenBody), payload);

    // Non-2xx response
    globalThis.fetch = (async () => new Response("Unauthorized", { status: 401 })) as typeof fetch;
    await assert.rejects(() => triggerWorker(payload), /Worker rejected job \(401\)/);

    // Accepted: false
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ accepted: false }), { status: 200 })) as typeof fetch;
    await assert.rejects(() => triggerWorker(payload), /Worker did not accept the job/);

    // Streaming NDJSON mode: resolves immediately on accepted line and drains heartbeats in waitUntilDone
    const encoder = new TextEncoder();
    let drained = false;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(JSON.stringify({ accepted: true, job_id: payload.job_id }) + "\n"));
            controller.enqueue(encoder.encode(JSON.stringify({ heartbeat: true }) + "\n"));
            controller.enqueue(encoder.encode(JSON.stringify({ completed: true }) + "\n"));
            drained = true;
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "application/x-ndjson" } },
      )) as typeof fetch;
    const { waitUntilDone } = await triggerWorker({ ...payload, stream: true });
    await waitUntilDone();
    assert.equal(drained, true);
  } finally {
    globalThis.fetch = origFetch;
    if (origUrl === undefined) delete process.env.WORKER_URL;
    else process.env.WORKER_URL = origUrl;
    if (origSecret === undefined) delete process.env.WORKER_SECRET;
    else process.env.WORKER_SECRET = origSecret;
  }
});
