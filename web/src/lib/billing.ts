import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/server";

export type PaidPlanTier = "creator" | "pro" | "agency";
export type PaymentProvider = "dodo" | "razorpay";

export type PlanSpec = {
  tier: PaidPlanTier;
  name: string;
  minutes: number;
  usdPrice: number;
  inrPrice: number;
};

export const PAID_PLANS: Record<PaidPlanTier, PlanSpec> = {
  creator: { tier: "creator", name: "Creator", minutes: 180, usdPrice: 19, inrPrice: 999 },
  pro: { tier: "pro", name: "Pro", minutes: 600, usdPrice: 39, inrPrice: 2499 },
  agency: { tier: "agency", name: "Agency", minutes: 1500, usdPrice: 79, inrPrice: 4999 },
};

export function isPaidPlanTier(value: unknown): value is PaidPlanTier {
  return value === "creator" || value === "pro" || value === "agency";
}

export function getDodoProductId(tier: PaidPlanTier): string | null {
  const map: Record<PaidPlanTier, string | undefined> = {
    creator: process.env.DODO_PRODUCT_CREATOR,
    pro: process.env.DODO_PRODUCT_PRO,
    agency: process.env.DODO_PRODUCT_AGENCY,
  };
  return map[tier]?.trim() || null;
}

export function getRazorpayPlanId(tier: PaidPlanTier): string | null {
  const map: Record<PaidPlanTier, string | undefined> = {
    creator: process.env.RAZORPAY_PLAN_CREATOR,
    pro: process.env.RAZORPAY_PLAN_PRO,
    agency: process.env.RAZORPAY_PLAN_AGENCY,
  };
  return map[tier]?.trim() || null;
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a Standard Webhooks signature (used by Dodo Payments).
 * Signed payload: `${webhookId}.${webhookTimestamp}.${rawBody}`
 * Header `webhook-signature` may contain multiple space-separated `v1,<base64>` signatures.
 */
export function verifyDodoWebhookSignature(params: {
  rawBody: string;
  webhookId: string | null;
  webhookTimestamp: string | null;
  webhookSignature: string | null;
  secret: string | undefined;
  nowSec?: number;
  toleranceSec?: number;
}): boolean {
  const { rawBody, webhookId, webhookTimestamp, webhookSignature, secret } = params;
  if (!webhookId || !webhookTimestamp || !webhookSignature || !secret) return false;

  const ts = Number(webhookTimestamp);
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const toleranceSec = params.toleranceSec ?? 300;
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > toleranceSec) return false;

  const rawKey = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const keyBytes = Buffer.from(rawKey, "base64");
  const expected = createHmac("sha256", keyBytes)
    .update(`${webhookId}.${webhookTimestamp}.${rawBody}`)
    .digest("base64");

  const candidates = webhookSignature.split(/\s+/).filter(Boolean);
  return candidates.some((entry) => {
    const [version, sig] = entry.split(",", 2);
    return version === "v1" && Boolean(sig) && safeEqual(sig, expected);
  });
}

/**
 * Verifies a Razorpay webhook signature (`x-razorpay-signature` hex HMAC-SHA256 of raw body).
 */
export function verifyRazorpayWebhookSignature(params: {
  rawBody: string;
  signature: string | null;
  secret: string | undefined;
}): boolean {
  const { rawBody, signature, secret } = params;
  if (!signature || !secret) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeEqual(signature.trim().toLowerCase(), expected.toLowerCase());
}

/**
 * Atomically & idempotently grants monthly minutes via public.grant_subscription_credits RPC.
 * Duplicate `webhookEventId` values are silently ignored by Postgres ON CONFLICT.
 */
export async function grantSubscriptionCredits(params: {
  userId: string;
  planTier: PaidPlanTier;
  webhookEventId: string;
  customerId?: string | null;
  reason?: string;
}): Promise<number> {
  const plan = PAID_PLANS[params.planTier];
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("grant_subscription_credits", {
    p_user_id: params.userId,
    p_plan_tier: plan.tier,
    p_minutes: plan.minutes,
    p_webhook_event_id: params.webhookEventId,
    p_customer_id: params.customerId ?? null,
    p_reason: params.reason ?? "subscription_renewal",
  });
  if (error) throw new Error(`grant_subscription_credits failed: ${error.message}`);
  return Number(data ?? 0);
}

/** Downgrades a user's plan tier back to 'free' on cancellation/expiry (keeps remaining minutes). */
export async function downgradeToFree(userId: string): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("profiles")
    .update({ plan_tier: "free" })
    .eq("id", userId);
  if (error) throw new Error(`downgradeToFree failed: ${error.message}`);
}
