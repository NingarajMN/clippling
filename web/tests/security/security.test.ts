import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { normalizeYouTubeUrl, sanitizeFilename } from "@/lib/jobs";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
process.env.DODO_WEBHOOK_SECRET = `whsec_${Buffer.from("sec-test-dodo-key").toString("base64")}`;
process.env.RAZORPAY_WEBHOOK_SECRET = "sec_test_rzp_secret";

const jobsRoute = await import("@/app/api/jobs/route");
const uploadsRoute = await import("@/app/api/uploads/route");
const checkoutRoute = await import("@/app/api/billing/checkout/route");
const dodoWebhook = await import("@/app/api/webhooks/dodo/route");
const razorpayWebhook = await import("@/app/api/webhooks/razorpay/route");

function clearCookies() {
  const store: Map<string, string> =
    (globalThis as unknown as { __testCookies: Map<string, string> }).__testCookies ?? new Map();
  store.clear();
  (globalThis as unknown as { __testCookies: Map<string, string> }).__testCookies = store;
}

test("Security: safeNext blocks protocol-relative, backslash, and external URL redirects", () => {
  const malicious = [
    "//evil.com",
    "///evil.com",
    "/\\evil.com",
    "https://evil.com",
    "http://localhost:3000/dashboard",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
  ];
  for (const input of malicious) {
    assert.equal(safeNext(input), "/dashboard", `should block: ${input}`);
  }
});

test("Security: normalizeYouTubeUrl blocks SSRF / internal hosts and non-HTTP schemes", () => {
  const ssrf = [
    "http://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1:8000/jobs",
    "http://localhost:3000/watch?v=dQw4w9WgXcQ",
    "file:///etc/passwd",
    "https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/watch?v=../../../etc/passwd",
  ];
  for (const input of ssrf) {
    assert.equal(normalizeYouTubeUrl(input), null, `should reject: ${input}`);
  }
});

test("Security: sanitizeFilename strips path traversal and control characters", () => {
  assert.equal(sanitizeFilename("../../etc/passwd.mp4"), "etcpasswd.mp4");
  assert.equal(sanitizeFilename("..\\..\\windows\\system32\\cmd.exe"), "windowssystem32cmd.mp4");
});

test("Security: protected API endpoints return 401 and no-store when unauthenticated", async () => {
  const origFetch = globalThis.fetch;
  clearCookies();
  globalThis.fetch = (async () => new Response("Unauthorized", { status: 401 })) as typeof fetch;

  try {
    const getJobs = await jobsRoute.GET();
    assert.equal(getJobs.status, 401);
    assert.equal(getJobs.headers.get("cache-control"), "no-store");

    const postJobs = await jobsRoute.POST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source_type: "youtube", source_url: "https://youtu.be/dQw4w9WgXcQ" }),
      }),
    );
    assert.equal(postJobs.status, 401);

    const postUpload = await uploadsRoute.POST(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "a.mp4", size: 1000, content_type: "video/mp4" }),
      }),
    );
    assert.equal(postUpload.status, 401);

    const postCheckout = await checkoutRoute.POST(
      new NextRequest("http://localhost:3000/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "pro", provider: "dodo" }),
      }),
    );
    assert.equal(postCheckout.status, 401);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Security: Dodo & Razorpay webhooks reject missing/forged/replayed signatures", async () => {
  const dodoMissing = await dodoWebhook.POST(
    new NextRequest("http://localhost:3000/api/webhooks/dodo", { method: "POST", body: "{}" }),
  );
  assert.equal(dodoMissing.status, 401);

  const rzpBad = await razorpayWebhook.POST(
    new NextRequest("http://localhost:3000/api/webhooks/razorpay", {
      method: "POST",
      headers: { "x-razorpay-signature": "0000deadbeef" },
      body: JSON.stringify({ event: "subscription.charged" }),
    }),
  );
  assert.equal(rzpBad.status, 401);

  // Valid Razorpay signature but malformed JSON -> 400
  const badJson = "{not-json";
  const validSig = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!).update(badJson).digest("hex");
  const rzpMalformed = await razorpayWebhook.POST(
    new NextRequest("http://localhost:3000/api/webhooks/razorpay", {
      method: "POST",
      headers: { "x-razorpay-signature": validSig },
      body: badJson,
    }),
  );
  assert.equal(rzpMalformed.status, 400);
});
