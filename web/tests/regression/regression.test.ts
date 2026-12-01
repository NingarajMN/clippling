import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
process.env.WORKER_URL = "https://worker.test";
process.env.WORKER_SECRET = "test-worker-secret";
process.env.RAZORPAY_WEBHOOK_SECRET = "rzp_reg_secret";

const jobsRoute = await import("@/app/api/jobs/route");
const uploadsRoute = await import("@/app/api/uploads/route");
const checkoutRoute = await import("@/app/api/billing/checkout/route");
const razorpayWebhook = await import("@/app/api/webhooks/razorpay/route");

function setSignedIn() {
  const store: Map<string, string> =
    (globalThis as unknown as { __testCookies: Map<string, string> }).__testCookies ?? new Map();
  store.clear();
  const session = JSON.stringify({
    access_token: "fake-jwt",
    refresh_token: "fake-refresh",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: "user-123", email: "creator@example.com" },
  });
  store.set("sb-test-auth-token", `base64-${Buffer.from(session).toString("base64url")}`);
  (globalThis as unknown as { __testCookies: Map<string, string> }).__testCookies = store;
}

test("Regression: POST /api/jobs handles upload flow, invalid JSON, and lang/num_clips edge cases", async () => {
  const origFetch = globalThis.fetch;
  setSignedIn();

  let lastWorkerBody: Record<string, unknown> | null = null;
  let signedUrlStatus = 200;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: "user-123", email: "creator@example.com" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/rest/v1/profiles")) {
      return new Response(
        JSON.stringify({ id: "user-123", email: "creator@example.com", plan_tier: "pro", credits_remaining: 1 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/rest/v1/jobs")) {
      if (method === "HEAD") return new Response(null, { status: 200, headers: { "content-range": "0-0/0" } });
      if (method === "POST") return new Response(null, { status: 201 });
    }
    if (url.includes("/storage/v1/object/sign/")) {
      if (signedUrlStatus !== 200) return new Response("Not found", { status: signedUrlStatus });
      return new Response(JSON.stringify({ signedURL: "/object/sign/uploads/user-123/a/vid.mp4?token=ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url === "https://worker.test/jobs") {
      lastWorkerBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(JSON.stringify({ accepted: true }), { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  }) as typeof fetch;

  try {
    // Malformed JSON -> 400
    const badJson = await jobsRoute.POST(
      new NextRequest("http://localhost:3000/api/jobs", { method: "POST", body: "{bad" }),
    );
    assert.equal(badJson.status, 400);

    // Valid upload flow with invalid lang & negative num_clips -> sanitized to lang="multi", num_clips=1, plan_tier="pro"
    const uploadOk = await jobsRoute.POST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_type: "upload",
          storage_path: "user-123/abc/vid.mp4",
          title: "My Podcast",
          num_clips: -3,
          lang: "../../bad",
        }),
      }),
    );
    assert.equal(uploadOk.status, 201);
    assert.equal(lastWorkerBody?.["num_clips"], 1);
    assert.equal(lastWorkerBody?.["lang"], "multi");
    assert.equal(lastWorkerBody?.["plan_tier"], "pro");
    assert.match(String(lastWorkerBody?.["source_url"]), /\/storage\/v1\/object\/sign\//);

    // Missing uploaded file in storage -> 400
    signedUrlStatus = 404;
    const uploadMissing = await jobsRoute.POST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source_type: "upload", storage_path: "user-123/abc/gone.mp4" }),
      }),
    );
    assert.equal(uploadMissing.status, 400);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Regression: POST /api/uploads rejects missing filename/size and POST /api/billing/checkout rejects invalid plan", async () => {
  const origFetch = globalThis.fetch;
  setSignedIn();
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: "user-123", email: "creator@example.com" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const missingFile = await uploadsRoute.POST(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ size: 0 }),
      }),
    );
    assert.equal(missingFile.status, 400);

    const invalidPlan = await checkoutRoute.POST(
      new NextRequest("http://localhost:3000/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "free", provider: "dodo" }),
      }),
    );
    assert.equal(invalidPlan.status, 400);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Regression: Razorpay webhook handles cancellation downgrade and ignored events cleanly", async () => {
  const origFetch = globalThis.fetch;
  const patches: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/rest/v1/profiles")) {
      patches.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const cancelBody = JSON.stringify({
      event: "subscription.cancelled",
      payload: { subscription: { entity: { notes: { user_id: "user-123" } } } },
    });
    const cancelSig = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!).update(cancelBody).digest("hex");
    const cancelRes = await razorpayWebhook.POST(
      new NextRequest("http://localhost:3000/api/webhooks/razorpay", {
        method: "POST",
        headers: { "x-razorpay-signature": cancelSig },
        body: cancelBody,
      }),
    );
    assert.equal(cancelRes.status, 200);
    assert.deepEqual(patches[0], { plan_tier: "free" });

    const ignoredBody = JSON.stringify({ event: "payment.authorized" });
    const ignoredSig = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!).update(ignoredBody).digest("hex");
    const ignoredRes = await razorpayWebhook.POST(
      new NextRequest("http://localhost:3000/api/webhooks/razorpay", {
        method: "POST",
        headers: { "x-razorpay-signature": ignoredSig },
        body: ignoredBody,
      }),
    );
    assert.equal(ignoredRes.status, 200);
    assert.equal((await ignoredRes.json()).ignored, "payment.authorized");
  } finally {
    globalThis.fetch = origFetch;
  }
});
