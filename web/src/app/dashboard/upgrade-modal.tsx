"use client";

import { useState } from "react";
import { Check, Loader2, Sparkles, X } from "lucide-react";

type Provider = "dodo" | "razorpay";
type PaidTier = "creator" | "pro" | "agency";

const PLANS: {
  tier: PaidTier;
  name: string;
  minutes: string;
  usd: string;
  inr: string;
  featured?: boolean;
}[] = [
  { tier: "creator", name: "Creator", minutes: "180 min / mo", usd: "$19", inr: "₹999" },
  { tier: "pro", name: "Pro", minutes: "600 min / mo", usd: "$39", inr: "₹2,499", featured: true },
  { tier: "agency", name: "Agency", minutes: "1,500 min / mo", usd: "$79", inr: "₹4,999" },
];

export function UpgradeModal({
  currentTier,
  initialProvider = "dodo",
  highlightedTier,
  onClose,
}: {
  currentTier: string;
  initialProvider?: Provider;
  highlightedTier?: PaidTier;
  onClose: () => void;
}) {
  const [provider, setProvider] = useState<Provider>(initialProvider);
  const [busyTier, setBusyTier] = useState<PaidTier | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function startCheckout(tier: PaidTier) {
    setError(null);
    setBusyTier(tier);
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: tier, provider }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        checkout_url?: string;
        error?: string;
      };
      if (!res.ok || !data.checkout_url) {
        throw new Error(data.error ?? `Checkout failed (${res.status})`);
      }
      window.location.assign(data.checkout_url);
    } catch (err) {
      setError((err as Error).message);
      setBusyTier(null);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Upgrade plan"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-white/10 bg-zinc-900 p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Sparkles className="size-4 text-violet-400" />
              Upgrade your Clippling plan
            </h2>
            <p className="mt-1 text-xs text-zinc-400">
              Remove the watermark and unlock monthly clipping minutes.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-white"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="mt-4 inline-grid grid-cols-2 gap-1 rounded-xl bg-white/5 p-1 text-xs">
          <button
            type="button"
            onClick={() => setProvider("dodo")}
            className={`rounded-lg px-3 py-1.5 font-medium transition ${
              provider === "dodo" ? "bg-violet-600 text-white" : "text-zinc-400 hover:text-white"
            }`}
          >
            Global · USD ($)
          </button>
          <button
            type="button"
            onClick={() => setProvider("razorpay")}
            className={`rounded-lg px-3 py-1.5 font-medium transition ${
              provider === "razorpay" ? "bg-violet-600 text-white" : "text-zinc-400 hover:text-white"
            }`}
          >
            India · INR (₹ UPI AutoPay)
          </button>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          {PLANS.map((p) => {
            const isCurrent = currentTier === p.tier;
            const isHighlighted = highlightedTier ? highlightedTier === p.tier : Boolean(p.featured);
            return (
              <div
                key={p.tier}
                className={`flex flex-col rounded-xl border p-4 ${
                  isHighlighted ? "border-violet-500/60 bg-violet-950/30" : "border-white/10 bg-zinc-950/60"
                }`}
              >
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold">{p.name}</h3>
                  {highlightedTier === p.tier ? (
                    <span className="rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-semibold">
                      Selected
                    </span>
                  ) : (
                    p.featured && (
                      <span className="rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-semibold">
                        Popular
                      </span>
                    )
                  )}
                </div>
                <p className="mt-3 text-2xl font-bold">
                  {provider === "dodo" ? p.usd : p.inr}
                  <span className="text-xs font-normal text-zinc-400">/mo</span>
                </p>
                <p className="mt-1 text-xs text-violet-300">{p.minutes}</p>
                <p className="mt-2 flex items-center gap-1.5 text-xs text-zinc-400">
                  <Check className="size-3.5 text-violet-400" />
                  No watermark
                </p>
                <button
                  type="button"
                  disabled={busyTier !== null || isCurrent}
                  onClick={() => startCheckout(p.tier)}
                  className={`mt-4 flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition disabled:opacity-50 ${
                    p.featured
                      ? "bg-violet-600 text-white hover:bg-violet-500"
                      : "bg-white/10 text-white hover:bg-white/20"
                  }`}
                >
                  {busyTier === p.tier && <Loader2 className="size-3.5 animate-spin" />}
                  {isCurrent ? "Current plan" : `Choose ${p.name}`}
                </button>
              </div>
            );
          })}
        </div>

        {error && (
          <p role="alert" className="mt-4 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
