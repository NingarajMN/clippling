"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Loader2 } from "lucide-react";

type Currency = "USD" | "INR";
type PaidTier = "creator" | "pro" | "agency";

const TIERS = [
  {
    id: "free",
    name: "Free",
    tagline: "Try Clippling on your first videos.",
    minutes: "30 min",
    cadence: "one-time",
    usd: "$0",
    inr: "₹0",
    cta: "Start for free",
    featured: false,
    features: [
      "30 minutes of source video",
      "9:16 face-tracking crop",
      "Animated word-highlighted captions",
      "AI virality score & hook reason",
      "Subtle Clippling watermark",
    ],
  },
  {
    id: "creator",
    name: "Creator",
    tagline: "For solo YouTubers & podcasters.",
    minutes: "180 min / mo",
    cadence: "/mo",
    usd: "$19",
    inr: "₹999",
    cta: "Get Creator",
    featured: false,
    features: [
      "180 minutes / month",
      "No watermark",
      "YouTube links & MP4 uploads",
      "1080×1920 HD exports",
      "Multi-language captions",
    ],
  },
  {
    id: "pro",
    name: "Pro",
    tagline: "For high-output channels & editors.",
    minutes: "600 min / mo",
    cadence: "/mo",
    usd: "$39",
    inr: "₹2,499",
    cta: "Get Pro",
    featured: true,
    features: [
      "600 minutes / month",
      "No watermark",
      "Up to 10 Shorts per video",
      "Priority worker queue",
      "Multi-language captions",
    ],
  },
  {
    id: "agency",
    name: "Agency",
    tagline: "For clipping agencies & media teams.",
    minutes: "1,500 min / mo",
    cadence: "/mo",
    usd: "$79",
    inr: "₹4,999",
    cta: "Get Agency",
    featured: false,
    features: [
      "1,500 minutes / month",
      "No watermark",
      "Higher concurrent jobs",
      "1080×1920 HD exports",
      "Priority support",
    ],
  },
] as const;

export function PricingSection() {
  const router = useRouter();
  const [currency, setCurrency] = useState<Currency>("USD");
  const [busyTier, setBusyTier] = useState<PaidTier | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handlePaidClick(tier: PaidTier) {
    const provider = currency === "USD" ? "dodo" : "razorpay";
    setError(null);
    setBusyTier(tier);
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: tier, provider }),
      });
      if (res.status === 401) {
        const next = `/dashboard?plan=${tier}&provider=${provider}`;
        router.push(`/login?next=${encodeURIComponent(next)}`);
        return;
      }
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
    <section id="pricing" className="mx-auto w-full max-w-6xl px-4 py-20">
      <div className="flex flex-col items-center text-center">
        <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-3 py-1 text-xs font-medium text-violet-300">
          Simple minute-based pricing
        </span>
        <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
          Pay only for the video minutes you clip
        </h2>
        <p className="mt-2 max-w-xl text-sm text-zinc-400">
          Start free with 30 minutes—no credit card required. Upgrade anytime with card or UPI AutoPay.
        </p>

        <div
          role="group"
          aria-label="Select currency"
          className="mt-6 inline-grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-zinc-900 p-1 text-sm"
        >
          {(
            [
              ["USD", "USD ($)"],
              ["INR", "INR (₹)"],
            ] as const
          ).map(([code, label]) => (
            <button
              key={code}
              type="button"
              onClick={() => setCurrency(code)}
              className={`rounded-lg px-4 py-1.5 font-medium transition ${
                currency === code ? "bg-violet-600 text-white shadow" : "text-zinc-400 hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {TIERS.map((tier) => {
          const price = currency === "USD" ? tier.usd : tier.inr;
          return (
            <div
              key={tier.id}
              className={`relative flex flex-col rounded-2xl border p-6 ${
                tier.featured
                  ? "border-violet-500/60 bg-gradient-to-b from-violet-950/40 to-zinc-900/80 shadow-xl shadow-violet-950/30"
                  : "border-white/10 bg-zinc-900/50"
              }`}
            >
              {tier.featured && (
                <span className="absolute -top-3 left-6 rounded-full bg-violet-600 px-3 py-0.5 text-xs font-semibold">
                  Most popular
                </span>
              )}
              <h3 className="text-lg font-semibold">{tier.name}</h3>
              <p className="mt-1 text-xs text-zinc-400">{tier.tagline}</p>

              <div className="mt-5 flex items-baseline gap-1">
                <span className="text-3xl font-bold tracking-tight">{price}</span>
                {tier.cadence === "/mo" && <span className="text-sm text-zinc-400">/mo</span>}
              </div>
              <p className="mt-1 text-xs font-medium text-violet-300">{tier.minutes}</p>

              <ul className="mt-6 flex-1 space-y-2.5 text-sm text-zinc-300">
                {tier.features.map((f) => (
                  <li key={f} className="flex items-start gap-2">
                    <Check className="mt-0.5 size-4 shrink-0 text-violet-400" />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>

              {tier.id === "free" ? (
                <Link
                  href="/login?next=%2Fdashboard"
                  className="mt-6 flex items-center justify-center rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-white/10"
                >
                  {tier.cta}
                </Link>
              ) : (
                <button
                  type="button"
                  disabled={busyTier !== null}
                  onClick={() => handlePaidClick(tier.id)}
                  className={`mt-6 flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
                    tier.featured
                      ? "bg-violet-600 text-white hover:bg-violet-500"
                      : "border border-white/15 bg-white/5 text-white hover:bg-white/10"
                  }`}
                >
                  {busyTier === tier.id && <Loader2 className="size-4 animate-spin" />}
                  {busyTier === tier.id ? "Redirecting…" : tier.cta}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {error && (
        <p
          role="alert"
          className="mx-auto mt-6 max-w-xl rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-center text-sm text-red-300"
        >
          {error}
        </p>
      )}
    </section>
  );
}
