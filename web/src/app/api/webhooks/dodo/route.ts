import { NextResponse, type NextRequest } from "next/server";
import {
  downgradeToFree,
  grantSubscriptionCredits,
  isPaidPlanTier,
  verifyDodoWebhookSignature,
} from "@/lib/billing";

type DodoEvent = {
  type?: string;
  data?: {
    subscription_id?: string;
    customer?: { customer_id?: string };
    metadata?: { user_id?: string; plan_tier?: string };
  };
};

const GRANT_EVENTS = new Set(["subscription.active", "subscription.renewed"]);
const CANCEL_EVENTS = new Set([
  "subscription.cancelled",
  "subscription.expired",
  "subscription.failed",
]);

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const webhookId = request.headers.get("webhook-id");
  const webhookTimestamp = request.headers.get("webhook-timestamp");
  const webhookSignature = request.headers.get("webhook-signature");

  const valid = verifyDodoWebhookSignature({
    rawBody,
    webhookId,
    webhookTimestamp,
    webhookSignature,
    secret: process.env.DODO_WEBHOOK_SECRET,
  });
  if (!valid) {
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
  }

  let event: DodoEvent;
  try {
    event = JSON.parse(rawBody) as DodoEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const eventType = event.type ?? "";
  const userId = event.data?.metadata?.user_id;
  const planTier = event.data?.metadata?.plan_tier;
  const customerId = event.data?.customer?.customer_id ?? null;

  try {
    if (GRANT_EVENTS.has(eventType)) {
      if (!userId || !isPaidPlanTier(planTier)) {
        return NextResponse.json({ received: true, ignored: "missing_metadata" });
      }
      const credits = await grantSubscriptionCredits({
        userId,
        planTier,
        webhookEventId: `dodo:${webhookId}`,
        customerId,
        reason: `dodo:${eventType}`,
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
