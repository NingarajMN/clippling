import { NextResponse, type NextRequest } from "next/server";
import {
  downgradeToFree,
  grantSubscriptionCredits,
  isPaidPlanTier,
  verifyRazorpayWebhookSignature,
} from "@/lib/billing";

type RazorpayEvent = {
  event?: string;
  created_at?: number;
  payload?: {
    subscription?: {
      entity?: {
        id?: string;
        customer_id?: string;
        paid_count?: number;
        notes?: { user_id?: string; plan_tier?: string };
      };
    };
    payment?: {
      entity?: {
        id?: string;
      };
    };
  };
};

const GRANT_EVENTS = new Set(["subscription.charged", "subscription.activated"]);
const CANCEL_EVENTS = new Set([
  "subscription.cancelled",
  "subscription.halted",
  "subscription.completed",
]);

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-razorpay-signature");
  const headerEventId = request.headers.get("x-razorpay-event-id");

  const valid = verifyRazorpayWebhookSignature({
    rawBody,
    signature,
    secret: process.env.RAZORPAY_WEBHOOK_SECRET,
  });
  if (!valid) {
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
  }

  let body: RazorpayEvent;
  try {
    body = JSON.parse(rawBody) as RazorpayEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const eventType = body.event ?? "";
  const sub = body.payload?.subscription?.entity;
  const paymentId = body.payload?.payment?.entity?.id;
  const userId = sub?.notes?.user_id;
  const planTier = sub?.notes?.plan_tier;

  try {
    if (GRANT_EVENTS.has(eventType)) {
      if (!userId || !isPaidPlanTier(planTier)) {
        return NextResponse.json({ received: true, ignored: "missing_notes" });
      }
      // Prefer payment ID or x-razorpay-event-id so retries are strictly idempotent.
      const dedupeKey =
        paymentId || headerEventId || `${sub?.id ?? "sub"}:${sub?.paid_count ?? body.created_at ?? 0}`;
      const credits = await grantSubscriptionCredits({
        userId,
        planTier,
        webhookEventId: `razorpay:${dedupeKey}`,
        customerId: sub?.customer_id ?? null,
        reason: `razorpay:${eventType}`,
      });
      return NextResponse.json({ received: true, credits_remaining: credits });
    }

    if (CANCEL_EVENTS.has(eventType) && userId) {
      await downgradeToFree(userId);
      return NextResponse.json({ received: true, downgraded: true });
    }

    return NextResponse.json({ received: true, ignored: eventType || "unknown" });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
