import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  PAID_PLANS,
  isPaidPlanTier,
  verifyDodoWebhookSignature,
  verifyRazorpayWebhookSignature,
} from "@/lib/billing";

test("isPaidPlanTier validates paid plan tiers and matches minute allocations", () => {
  assert.equal(isPaidPlanTier("creator"), true);
  assert.equal(isPaidPlanTier("pro"), true);
  assert.equal(isPaidPlanTier("agency"), true);
  assert.equal(isPaidPlanTier("free"), false);
  assert.equal(isPaidPlanTier("enterprise"), false);

  assert.equal(PAID_PLANS.creator.minutes, 180);
  assert.equal(PAID_PLANS.pro.minutes, 600);
  assert.equal(PAID_PLANS.agency.minutes, 1500);
});

test("verifyDodoWebhookSignature accepts valid Standard Webhooks signatures and rejects replays/tampering", () => {
  const rawSecretBytes = Buffer.from("dodo-test-secret-key-32-bytes!!!");
  const secret = `whsec_${rawSecretBytes.toString("base64")}`;
  const rawBody = JSON.stringify({ type: "subscription.active" });
  const webhookId = "msg_123";
  const nowSec = 1_750_000_000;
  const ts = String(nowSec - 10);

  const sig = createHmac("sha256", rawSecretBytes)
    .update(`${webhookId}.${ts}.${rawBody}`)
    .digest("base64");

  assert.equal(
    verifyDodoWebhookSignature({
      rawBody,
      webhookId,
      webhookTimestamp: ts,
      webhookSignature: `v1,${sig}`,
      secret,
      nowSec,
    }),
    true,
  );

  // Tampered body fails
  assert.equal(
    verifyDodoWebhookSignature({
      rawBody: rawBody + " ",
      webhookId,
      webhookTimestamp: ts,
      webhookSignature: `v1,${sig}`,
      secret,
      nowSec,
    }),
    false,
  );

  // Replay older than 5 minutes fails
  assert.equal(
    verifyDodoWebhookSignature({
      rawBody,
      webhookId,
      webhookTimestamp: String(nowSec - 600),
      webhookSignature: `v1,${sig}`,
      secret,
      nowSec,
    }),
    false,
  );
});

test("verifyRazorpayWebhookSignature validates hex HMAC-SHA256", () => {
  const secret = "rzp_wh_secret_123";
  const rawBody = JSON.stringify({ event: "subscription.charged" });
  const sig = createHmac("sha256", secret).update(rawBody).digest("hex");

  assert.equal(verifyRazorpayWebhookSignature({ rawBody, signature: sig, secret }), true);
  assert.equal(verifyRazorpayWebhookSignature({ rawBody: rawBody + "x", signature: sig, secret }), false);
  assert.equal(verifyRazorpayWebhookSignature({ rawBody, signature: null, secret }), false);
});
