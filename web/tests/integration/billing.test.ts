import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
process.env.DODO_PAYMENTS_API_KEY = "dodo_live_key";
process.env.DODO_PRODUCT_PRO = "pdt_pro_123";
process.env.DODO_WEBHOOK_SECRET = `whsec_${Buffer.from("dodo-webhook-secret-key").toString("base64")}`;
process.env.RAZORPAY_KEY_ID = "rzp_live_id";
process.env.RAZORPAY_KEY_SECRET = "rzp_live_secret";
process.env.RAZORPAY_PLAN_CREATOR = "plan_creator_123";
process.env.RAZORPAY_WEBHOOK_SECRET = "rzp_webhook_secret_xyz";

const checkoutRoute = await import("@/app/api/billing/checkout/route");
const dodoWebhook = await import("@/app/api/webhooks/dodo/route");
const razorpayWebhook = await import("@/app/api/webhooks/razorpay/route");

function setSignedIn(signedIn: boolean) {
  const store: Map<string, string> =
    (globalThis as unknown as { __testCookies: Map<string, string> }).__testCookies ?? new Map();
  store.clear();
  if (signedIn) {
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

test("POST /api/billing/checkout creates Dodo and Razorpay checkout sessions", async () => {
  const origFetch = globalThis.fetch;
  setSignedIn(true);

  const calls: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: "user-123", email: "creator@example.com" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/checkouts")) {
      calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response(JSON.stringify({ checkout_url: "https://checkout.dodopayments.com/s/1", session_id: "s1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("api.razorpay.com/v1/subscriptions")) {
      calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response(JSON.stringify({ id: "sub_1", short_url: "https://rzp.io/i/sub1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const dodoRes = await checkoutRoute.POST(
      new NextRequest("http://localhost:3000/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "pro", provider: "dodo" }),
      }),
    );
    assert.equal(dodoRes.status, 200);
    const dodoData = await dodoRes.json();
    assert.equal(dodoData.checkout_url, "https://checkout.dodopayments.com/s/1");
    assert.deepEqual(calls[0].body.metadata, { user_id: "user-123", plan_tier: "pro" });

    const rzpRes = await checkoutRoute.POST(
      new NextRequest("http://localhost:3000/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "creator", provider: "razorpay" }),
      }),
    );
    assert.equal(rzpRes.status, 200);
    const rzpData = await rzpRes.json();
    assert.equal(rzpData.checkout_url, "https://rzp.io/i/sub1");
    assert.equal((calls[1].body.notes as Record<string, string>).plan_tier, "creator");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("POST /api/webhooks/dodo rejects invalid signature and idempotently grants credits on subscription.active", async () => {
  const origFetch = globalThis.fetch;
  const rpcCalls: Record<string, unknown>[] = [];
  const profilePatches: Record<string, unknown>[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/rest/v1/rpc/grant_subscription_credits")) {
      rpcCalls.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response("630", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/rest/v1/profiles")) {
      profilePatches.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    // Bad signature -> 401
    const bad = await dodoWebhook.POST(
      new NextRequest("http://localhost:3000/api/webhooks/dodo", {
        method: "POST",
        headers: { "webhook-id": "evt_1", "webhook-timestamp": String(Math.floor(Date.now() / 1000)), "webhook-signature": "v1,bad" },
        body: "{}",
      }),
    );
    assert.equal(bad.status, 401);

    // Valid active event -> grants 600 min for pro
    const rawBody = JSON.stringify({
      type: "subscription.active",
      data: {
        customer: { customer_id: "cus_dodo_1" },
        metadata: { user_id: "user-123", plan_tier: "pro" },
      },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const key = Buffer.from(process.env.DODO_WEBHOOK_SECRET!.slice(6), "base64");
    const sig = createHmac("sha256", key).update(`evt_99.${ts}.${rawBody}`).digest("base64");

    const ok = await dodoWebhook.POST(
      new NextRequest("http://localhost:3000/api/webhooks/dodo", {
        method: "POST",
        headers: { "webhook-id": "evt_99", "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` },
        body: rawBody,
      }),
    );
    assert.equal(ok.status, 200);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].p_minutes, 600);
    assert.equal(rpcCalls[0].p_webhook_event_id, "dodo:evt_99");
    assert.equal(rpcCalls[0].p_customer_id, "cus_dodo_1");

    // Valid cancelled event -> downgrades to free
    const cancelBody = JSON.stringify({
      type: "subscription.cancelled",
      data: { metadata: { user_id: "user-123" } },
    });
    const cancelSig = createHmac("sha256", key).update(`evt_100.${ts}.${cancelBody}`).digest("base64");
    const cancelRes = await dodoWebhook.POST(
      new NextRequest("http://localhost:3000/api/webhooks/dodo", {
        method: "POST",
        headers: { "webhook-id": "evt_100", "webhook-timestamp": ts, "webhook-signature": `v1,${cancelSig}` },
        body: cancelBody,
      }),
    );
    assert.equal(cancelRes.status, 200);
    assert.deepEqual(profilePatches[0], { plan_tier: "free" });
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("POST /api/webhooks/razorpay verifies signature and grants credits keyed by payment id", async () => {
  const origFetch = globalThis.fetch;
  const rpcCalls: Record<string, unknown>[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/rest/v1/rpc/grant_subscription_credits")) {
      rpcCalls.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response("210", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const rawBody = JSON.stringify({
      event: "subscription.charged",
      payload: {
        subscription: {
          entity: {
            id: "sub_abc",
            customer_id: "cust_rzp_1",
            notes: { user_id: "user-123", plan_tier: "creator" },
          },
        },
        payment: { entity: { id: "pay_777" } },
      },
    });
    const sig = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!).update(rawBody).digest("hex");

    const ok = await razorpayWebhook.POST(
      new NextRequest("http://localhost:3000/api/webhooks/razorpay", {
        method: "POST",
        headers: { "x-razorpay-signature": sig },
        body: rawBody,
      }),
    );
    assert.equal(ok.status, 200);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].p_minutes, 180);
    assert.equal(rpcCalls[0].p_plan_tier, "creator");
    assert.equal(rpcCalls[0].p_webhook_event_id, "razorpay:pay_777");
  } finally {
    globalThis.fetch = origFetch;
  }
});
