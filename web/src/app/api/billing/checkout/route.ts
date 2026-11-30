import { NextResponse, type NextRequest } from "next/server";
import { getUser } from "@/lib/data";
import {
  getDodoProductId,
  getRazorpayPlanId,
  isPaidPlanTier,
  type PaidPlanTier,
  type PaymentProvider,
} from "@/lib/billing";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function createDodoCheckout(params: {
  plan: PaidPlanTier;
  userId: string;
  email: string;
  returnUrl: string;
}): Promise<{ checkout_url: string; session_id?: string }> {
  const apiKey = process.env.DODO_PAYMENTS_API_KEY?.trim();
  const productId = getDodoProductId(params.plan);
  if (!apiKey || !productId) {
    throw new Error("Dodo Payments is not configured yet (missing API key or product ID).");
  }

  const baseUrl =
    process.env.DODO_PAYMENTS_API_URL?.replace(/\/+$/, "") ||
    (process.env.DODO_PAYMENTS_ENVIRONMENT === "test"
      ? "https://test.dodopayments.com"
      : "https://live.dodopayments.com");

  const res = await fetch(`${baseUrl}/checkouts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      product_cart: [{ product_id: productId, quantity: 1 }],
      customer: { email: params.email },
      return_url: params.returnUrl,
      metadata: {
        user_id: params.userId,
        plan_tier: params.plan,
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Dodo checkout failed (${res.status}): ${text.slice(0, 200)}`);
  }

  const data = (await res.json()) as { checkout_url?: string; session_id?: string };
  if (!data.checkout_url) throw new Error("Dodo did not return a checkout URL.");
  return { checkout_url: data.checkout_url, session_id: data.session_id };
}

async function createRazorpayCheckout(params: {
  plan: PaidPlanTier;
  userId: string;
  email: string;
}): Promise<{ checkout_url: string; subscription_id: string }> {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  const planId = getRazorpayPlanId(params.plan);
  if (!keyId || !keySecret || !planId) {
    throw new Error("Razorpay is not configured yet (missing keys or plan ID).");
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const res = await fetch("https://api.razorpay.com/v1/subscriptions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${auth}`,
    },
    body: JSON.stringify({
      plan_id: planId,
      total_count: 120,
      customer_notify: 1,
      notes: {
        user_id: params.userId,
        plan_tier: params.plan,
        email: params.email,
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Razorpay subscription failed (${res.status}): ${text.slice(0, 200)}`);
  }

  const data = (await res.json()) as { id?: string; short_url?: string };
  if (!data.short_url || !data.id) throw new Error("Razorpay did not return a subscription URL.");
  return { checkout_url: data.short_url, subscription_id: data.id };
}

export async function POST(request: NextRequest) {
  const user = await getUser();
  if (!user) return json({ error: "Unauthorized" }, 401);

  const body = (await request.json().catch(() => null)) as {
    plan?: unknown;
    provider?: unknown;
  } | null;

  if (!body || !isPaidPlanTier(body.plan)) {
    return json({ error: "Invalid plan. Choose creator, pro, or agency." }, 400);
  }
  const provider: PaymentProvider = body.provider === "razorpay" ? "razorpay" : "dodo";
  const email = user.email ?? "";
  const origin = request.nextUrl.origin;

  try {
    if (provider === "razorpay") {
      const result = await createRazorpayCheckout({ plan: body.plan, userId: user.id, email });
      return json({ provider, ...result }, 200);
    }
    const result = await createDodoCheckout({
      plan: body.plan,
      userId: user.id,
      email,
      returnUrl: `${origin}/dashboard?upgraded=${body.plan}`,
    });
    return json({ provider, ...result }, 200);
  } catch (err) {
    return json({ error: (err as Error).message }, 502);
  }
}
