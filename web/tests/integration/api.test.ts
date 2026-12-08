import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

// Configure test env before importing routes
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
process.env.WORKER_URL = "https://worker.test";
process.env.WORKER_SECRET = "test-worker-secret";

const jobsRoute = await import("@/app/api/jobs/route");
const uploadsRoute = await import("@/app/api/uploads/route");
const callbackRoute = await import("@/app/auth/callback/route");

type MockState = {
  user: { id: string; email: string } | null;
  credits: number;
  activeJobs: number;
  workerStatus: number;
  workerAccepted: boolean;
  signedUrlOk: boolean;
  insertedJobs: Record<string, unknown>[];
  updatedJobs: { url: string; body: Record<string, unknown> }[];
  workerPayloads: Record<string, unknown>[];
  reservations: Map<string, number>;
  releasedJobIds: string[];
};

function makeState(overrides: Partial<MockState> = {}): MockState {
  return {
    user: { id: "user-123", email: "creator@example.com" },
    credits: 30,
    activeJobs: 0,
    workerStatus: 200,
    workerAccepted: true,
    signedUrlOk: true,
    insertedJobs: [],
    updatedJobs: [],
    workerPayloads: [],
    reservations: new Map(),
    releasedJobIds: [],
    ...overrides,
  };
}

function setAuthCookie(signedIn: boolean) {
  const store: Map<string, string> =
    (globalThis as unknown as { __testCookies: Map<string, string> }).__testCookies ??
    new Map();
  store.clear();
  if (signedIn) {
    // @supabase/ssr reads sb-<project-ref>-auth-token cookies
    const session = JSON.stringify({
      access_token: "fake-jwt",
      refresh_token: "fake-refresh",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "user-123", email: "creator@example.com" },
    });
    store.set("sb-test-auth-token", `base64-${Buffer.from(session).toString("base64url")}`);
  }
  (globalThis as unknown as { __testCookies: Map<string, string> }).__testCookies = store;
}

function withMockFetch(state: MockState, fn: () => Promise<void>) {
  return async () => {
    const origFetch = globalThis.fetch;
    setAuthCookie(Boolean(state.user));

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      // Supabase Auth: getUser()
      if (url.includes("/auth/v1/user")) {
        if (!state.user) return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
        return new Response(JSON.stringify(state.user), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      // Supabase PostgREST: profiles
      if (url.includes("/rest/v1/profiles")) {
        return new Response(
          JSON.stringify({
            id: state.user?.id,
            email: state.user?.email,
            plan_tier: "free",
            credits_remaining: state.credits,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Supabase PostgREST: credit_ledger
      if (url.includes("/rest/v1/credit_ledger")) {
        return new Response(
          JSON.stringify([
            { id: "led-1", delta_minutes: -5, reason: "job_usage", created_at: new Date().toISOString() },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Supabase PostgREST RPC: create_job_with_reservation (atomic lock simulation)
      if (url.includes("/rest/v1/rpc/create_job_with_reservation")) {
        const args = JSON.parse(String(init?.body ?? "{}")) as {
          p_job_id: string;
          p_source_type: string;
          p_source_url: string;
          p_title: string | null;
          p_requested_clips: number;
          p_reserved_minutes: number;
          p_max_active_jobs: number;
        };
        if (state.activeJobs >= args.p_max_active_jobs) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "too_many_active_jobs",
              active_jobs: state.activeJobs,
              credits_remaining: state.credits,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (state.credits < args.p_reserved_minutes) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "insufficient_credits",
              credits_remaining: state.credits,
              required_minutes: args.p_reserved_minutes,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        state.credits -= args.p_reserved_minutes;
        state.activeJobs += 1;
        state.reservations.set(args.p_job_id, args.p_reserved_minutes);
        state.insertedJobs.push({
          id: args.p_job_id,
          source_type: args.p_source_type,
          source_url: args.p_source_url,
          title: args.p_title,
          requested_clips: args.p_requested_clips,
          reserved_minutes: args.p_reserved_minutes,
        });
        return new Response(
          JSON.stringify({
            ok: true,
            job_id: args.p_job_id,
            reserved_minutes: args.p_reserved_minutes,
            credits_remaining: state.credits,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Supabase PostgREST RPC: release_job_reservation (idempotent refund once)
      if (url.includes("/rest/v1/rpc/release_job_reservation")) {
        const args = JSON.parse(String(init?.body ?? "{}")) as { p_job_id: string };
        const reserved = state.reservations.get(args.p_job_id) ?? 0;
        if (reserved > 0) {
          state.credits += reserved;
          state.reservations.set(args.p_job_id, 0);
          state.releasedJobIds.push(args.p_job_id);
        }
        return new Response(
          JSON.stringify({
            ok: true,
            refunded_minutes: reserved,
            already_released: reserved === 0,
            credits_remaining: state.credits,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Supabase PostgREST: jobs
      if (url.includes("/rest/v1/jobs")) {
        if (method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: { "content-range": `0-0/${state.activeJobs}` },
          });
        }
        if (method === "GET") {
          return new Response(
            JSON.stringify([
              {
                id: "job1",
                source_type: "youtube",
                source_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                title: "Test Video",
                duration_sec: 120,
                status: "done",
                error_message: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                clips: [
                  { id: "c1", job_id: "job1", title: "Low", virality_score: 60, hook_reason: "ok", start_sec: 0, end_sec: 30, duration_sec: 30, video_url: "https://cdn/1.mp4", created_at: new Date().toISOString() },
                  { id: "c2", job_id: "job1", title: "High", virality_score: 92, hook_reason: "great", start_sec: 30, end_sec: 60, duration_sec: 30, video_url: "https://cdn/2.mp4", created_at: new Date().toISOString() },
                ],
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (method === "POST") {
          state.insertedJobs.push(JSON.parse(String(init?.body ?? "{}")));
          return new Response(null, { status: 201 });
        }
        if (method === "PATCH") {
          state.updatedJobs.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
          return new Response(null, { status: 204 });
        }
      }

      // Supabase Storage: createSignedUploadUrl
      if (url.includes("/storage/v1/object/upload/sign/")) {
        return new Response(JSON.stringify({ url: "/object/upload/sign/uploads/p?token=tok123" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      // Supabase Storage: createSignedUrl
      if (url.includes("/storage/v1/object/sign/")) {
        if (!state.signedUrlOk) {
          return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
        }
        return new Response(JSON.stringify({ signedURL: "/object/sign/uploads/file.mp4?token=dl" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      // Worker: POST /jobs
      if (url === "https://worker.test/jobs") {
        state.workerPayloads.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(JSON.stringify({ accepted: state.workerAccepted }), {
          status: state.workerStatus,
          headers: { "Content-Type": "application/json" },
        });
      }

      throw new Error(`Unexpected fetch in test: ${method} ${url}`);
    }) as typeof fetch;

    try {
      await fn();
    } finally {
      globalThis.fetch = origFetch;
    }
  };
}

function jsonReq(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("GET /api/jobs returns 401 when unauthenticated", withMockFetch(makeState({ user: null }), async () => {
  const res = await jobsRoute.GET();
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("cache-control"), "no-store");
}));

test("GET /api/jobs returns profile and jobs with clips sorted by virality_score desc", withMockFetch(makeState(), async () => {
  const res = await jobsRoute.GET();
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.profile.credits_remaining, 30);
  assert.equal(data.jobs[0].clips[0].title, "High");
  assert.equal(data.jobs[0].clips[1].title, "Low");
}));

test("POST /api/jobs returns 402 when user has 0 credits", withMockFetch(makeState({ credits: 0 }), async () => {
  const res = await jobsRoute.POST(
    jsonReq("http://localhost:3000/api/jobs", {
      source_type: "youtube",
      source_url: "https://youtu.be/dQw4w9WgXcQ",
    }),
  );
  assert.equal(res.status, 402);
}));

test("POST /api/jobs returns 429 when active jobs hit limit", withMockFetch(makeState({ activeJobs: 3 }), async () => {
  const res = await jobsRoute.POST(
    jsonReq("http://localhost:3000/api/jobs", {
      source_type: "youtube",
      source_url: "https://youtu.be/dQw4w9WgXcQ",
    }),
  );
  assert.equal(res.status, 429);
}));

test("POST /api/jobs rejects invalid YouTube URL and path-traversal upload paths", withMockFetch(makeState(), async () => {
  const badYt = await jobsRoute.POST(
    jsonReq("http://localhost:3000/api/jobs", { source_type: "youtube", source_url: "https://vimeo.com/123" }),
  );
  assert.equal(badYt.status, 400);

  const badUpload = await jobsRoute.POST(
    jsonReq("http://localhost:3000/api/jobs", { source_type: "upload", storage_path: "other-user/vid.mp4" }),
  );
  assert.equal(badUpload.status, 400);

  const traversal = await jobsRoute.POST(
    jsonReq("http://localhost:3000/api/jobs", { source_type: "upload", storage_path: "user-123/../secret.mp4" }),
  );
  assert.equal(traversal.status, 400);
}));

test("POST /api/jobs creates queued YouTube job and triggers worker with clamped num_clips", async () => {
  const state = makeState();
  await withMockFetch(state, async () => {
    const res = await jobsRoute.POST(
      jsonReq("http://localhost:3000/api/jobs", {
        source_type: "youtube",
        source_url: "https://youtu.be/dQw4w9WgXcQ?t=10",
        num_clips: 99,
        lang: "en",
        caption_style: "neon",
      }),
    );
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.status, "queued");
    assert.match(body.job_id, /^[a-z0-9]{12}$/);
    assert.equal(state.insertedJobs.length, 1);
    assert.equal(state.insertedJobs[0].source_url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    assert.equal(state.workerPayloads.length, 1);
    assert.equal(state.workerPayloads[0].num_clips, 10);
    assert.equal(state.workerPayloads[0].lang, "en");
    assert.equal(state.workerPayloads[0].plan_tier, "free");
    assert.equal(state.workerPayloads[0].caption_style, "neon");
  })();
});

test("POST /api/jobs marks job failed, refunds reservation, and returns 502 if worker rejects", async () => {
  const state = makeState({ credits: 10, workerStatus: 500, workerAccepted: false });
  await withMockFetch(state, async () => {
    const res = await jobsRoute.POST(
      jsonReq("http://localhost:3000/api/jobs", {
        source_type: "upload",
        storage_path: "user-123/abc/talk.mp4",
        estimated_duration_sec: 240, // 4 min
      }),
    );
    assert.equal(res.status, 502);
    assert.equal(state.credits, 10); // 4 reserved minutes refunded!
    assert.equal(state.releasedJobIds.length, 1);
    assert.equal(state.updatedJobs.length, 1);
    assert.equal(state.updatedJobs[0].body.status, "failed");
    assert.match(String(state.updatedJobs[0].body.error_message), /Could not reach worker/);
  })();
});

test("POST /api/jobs blocks jobs exceeding available credits and prevents concurrent overspending", async () => {
  // Single submission exceeding remaining credits (7 min > 5 min available)
  const overState = makeState({ credits: 5 });
  await withMockFetch(overState, async () => {
    const res = await jobsRoute.POST(
      jsonReq("http://localhost:3000/api/jobs", {
        source_type: "upload",
        storage_path: "user-123/abc/long.mp4",
        estimated_duration_sec: 420,
      }),
    );
    assert.equal(res.status, 402);
    const body = await res.json();
    assert.match(body.error, /needs 7 min.*5 min remaining/);
    assert.equal(overState.credits, 5);
    assert.equal(overState.workerPayloads.length, 0);
  })();

  // Two concurrent 3-min submissions against 5 remaining credits -> only 1 succeeds, balance never negative
  const raceState = makeState({ credits: 5 });
  await withMockFetch(raceState, async () => {
    const [r1, r2] = await Promise.all([
      jobsRoute.POST(
        jsonReq("http://localhost:3000/api/jobs", {
          source_type: "upload",
          storage_path: "user-123/abc/a.mp4",
          estimated_duration_sec: 180,
        }),
      ),
      jobsRoute.POST(
        jsonReq("http://localhost:3000/api/jobs", {
          source_type: "upload",
          storage_path: "user-123/abc/b.mp4",
          estimated_duration_sec: 180,
        }),
      ),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [201, 402]);
    assert.equal(raceState.credits, 2);
    assert.equal(raceState.workerPayloads.length, 1);
  })();

  // Duration out of allowed bounds -> 400 before reserving credits
  const boundsState = makeState({ credits: 30 });
  await withMockFetch(boundsState, async () => {
    const tooShort = await jobsRoute.POST(
      jsonReq("http://localhost:3000/api/jobs", {
        source_type: "upload",
        storage_path: "user-123/abc/short.mp4",
        estimated_duration_sec: 30,
      }),
    );
    assert.equal(tooShort.status, 400);

    const tooLong = await jobsRoute.POST(
      jsonReq("http://localhost:3000/api/jobs", {
        source_type: "upload",
        storage_path: "user-123/abc/huge.mp4",
        estimated_duration_sec: 9000,
      }),
    );
    assert.equal(tooLong.status, 400);
    assert.equal(boundsState.credits, 30);
  })();
});

test("POST /api/uploads validates MIME type, size limit, and returns user-scoped upload path", withMockFetch(makeState(), async () => {
  const badMime = await uploadsRoute.POST(
    jsonReq("http://localhost:3000/api/uploads", { filename: "a.exe", size: 1000, content_type: "application/x-msdownload" }),
  );
  assert.equal(badMime.status, 400);

  const tooBig = await uploadsRoute.POST(
    jsonReq("http://localhost:3000/api/uploads", { filename: "big.mp4", size: 600 * 1024 * 1024, content_type: "video/mp4" }),
  );
  assert.equal(tooBig.status, 413);

  const ok = await uploadsRoute.POST(
    jsonReq("http://localhost:3000/api/uploads", { filename: "My Video.mp4", size: 10_000_000, content_type: "video/mp4" }),
  );
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.bucket, "uploads");
  assert.match(data.path, /^user-123\/[a-z0-9]{10}\/my-video\.mp4$/);
  assert.equal(data.token, "tok123");
}));

test("GET /auth/callback redirects to /login with error when code is missing or provider returns error", async () => {
  const missing = await callbackRoute.GET(new NextRequest("http://localhost:3000/auth/callback"));
  assert.equal(missing.status, 307);
  assert.match(missing.headers.get("location") ?? "", /\/login\?error=Missing/);

  const denied = await callbackRoute.GET(
    new NextRequest("http://localhost:3000/auth/callback?error=access_denied"),
  );
  assert.equal(denied.status, 307);
  assert.match(denied.headers.get("location") ?? "", /\/login\?error=access_denied/);
});
