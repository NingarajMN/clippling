"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Clock, LogOut, Scissors, Sparkles } from "lucide-react";
import { ACTIVE_STATUSES, type DashboardData } from "@/lib/types";
import { NewJobForm } from "./new-job-form";
import { JobList } from "./job-list";
import { ShortsGallery } from "./shorts-gallery";
import { UpgradeModal } from "./upgrade-modal";
import { CreditHistoryModal } from "./credit-history-modal";

const POLL_MS = 4000;

function readInitialBillingParams(): {
  plan?: "creator" | "pro" | "agency";
  provider: "dodo" | "razorpay";
  upgraded?: string;
} {
  if (typeof window === "undefined") return { provider: "dodo" };
  const params = new URLSearchParams(window.location.search);
  const rawPlan = params.get("plan");
  const plan =
    rawPlan === "creator" || rawPlan === "pro" || rawPlan === "agency" ? rawPlan : undefined;
  const provider = params.get("provider") === "razorpay" ? "razorpay" : "dodo";
  const upgraded = params.get("upgraded") ?? undefined;
  return { plan, provider, upgraded };
}

export function Dashboard({ initialData, email }: { initialData: DashboardData; email: string }) {
  const router = useRouter();
  const [data, setData] = useState(initialData);
  const [initialBilling] = useState(readInitialBillingParams);
  const [showUpgrade, setShowUpgrade] = useState(() => Boolean(initialBilling.plan));
  const [showHistory, setShowHistory] = useState(false);
  const [upgradeProvider] = useState<"dodo" | "razorpay">(initialBilling.provider);
  const [upgradePlan] = useState<"creator" | "pro" | "agency" | undefined>(initialBilling.plan);
  const [upgradeNotice, setUpgradeNotice] = useState<string | null>(() =>
    initialBilling.upgraded
      ? `Thanks for upgrading to ${initialBilling.upgraded}! Your plan and minutes will refresh automatically once payment confirms.`
      : null,
  );

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/jobs", { cache: "no-store" });
      if (res.status === 401) {
        router.replace("/login?next=/dashboard");
        return;
      }
      if (res.ok) setData((await res.json()) as DashboardData);
    } catch {
      // Transient network error: the next tick retries.
    }
  }, [router]);

  // Clean ?plan / ?upgraded query params from the URL and refresh credits shortly after checkout return.
  useEffect(() => {
    if (!initialBilling.plan && !initialBilling.upgraded) return;
    router.replace("/dashboard");
    if (!initialBilling.upgraded) return;
    const id = setTimeout(() => {
      void refresh();
    }, 1500);
    return () => clearTimeout(id);
  }, [initialBilling.plan, initialBilling.upgraded, refresh, router]);

  const hasActiveJobs = data.jobs.some((j) => ACTIVE_STATUSES.includes(j.status));

  // Poll every 4s only while something is queued/processing, and only when the tab is visible.
  useEffect(() => {
    if (!hasActiveJobs) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [hasActiveJobs, refresh]);

  const clips = useMemo(
    () =>
      data.jobs
        .filter((j) => j.clips.length > 0)
        .flatMap((j) => j.clips.map((c) => ({ ...c, jobTitle: j.title }))),
    [data.jobs],
  );

  const { profile } = data;
  const outOfCredits = profile.credits_remaining <= 0;

  return (
    <div className="flex flex-1 flex-col">
      <header className="sticky top-0 z-20 border-b border-white/10 bg-zinc-950/80 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-4 px-4">
          <Link href="/dashboard" className="flex items-center gap-2 font-semibold">
            <span className="grid size-7 place-items-center rounded-lg bg-violet-600">
              <Scissors className="size-3.5" />
            </span>
            Clippling
          </Link>
          <div className="flex items-center gap-3 text-sm">
            <button
              type="button"
              onClick={() => setShowHistory(true)}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1 font-medium transition hover:opacity-90 ${
                outOfCredits ? "bg-red-500/15 text-red-300" : "bg-violet-500/15 text-violet-200"
              }`}
              title="Click to view credit & billing history"
            >
              <Clock className="size-3.5" />
              {profile.credits_remaining} min left
            </button>
            <span className="hidden rounded-full border border-white/10 px-2.5 py-1 text-xs capitalize text-zinc-400 sm:inline">
              {profile.plan_tier}
            </span>
            <button
              type="button"
              onClick={() => setShowUpgrade(true)}
              className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-violet-500"
            >
              Upgrade
            </button>
            <span className="hidden max-w-48 truncate text-zinc-400 md:inline">{email}</span>
            <form action="/auth/signout" method="post">
              <button
                type="submit"
                className="grid size-8 place-items-center rounded-lg text-zinc-400 transition hover:bg-white/5 hover:text-white"
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut className="size-4" />
              </button>
            </form>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-10 px-4 py-8">
        {upgradeNotice && (
          <div
            role="status"
            className="flex items-center justify-between gap-4 rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200"
          >
            <span>{upgradeNotice}</span>
            <button
              type="button"
              onClick={() => setUpgradeNotice(null)}
              className="text-xs text-emerald-300/80 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}
        <section>
          <h1 className="text-2xl font-semibold tracking-tight">Create Shorts</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Paste a YouTube link or upload an MP4. We find the most viral moments, reframe them to 9:16 and
            burn in animated captions.
          </p>
          {profile.plan_tier === "free" && (
            <p className="mt-3 flex items-center gap-2 text-xs text-zinc-500">
              <Sparkles className="size-3.5 text-violet-400" />
              Free plan clips include a small Clippling watermark.
            </p>
          )}
          <div className="mt-5">
            <NewJobForm
              disabled={outOfCredits}
              creditsRemaining={profile.credits_remaining}
              onCreated={refresh}
            />
          </div>
        </section>

        {data.jobs.length > 0 && (
          <section>
            <h2 className="mb-3 text-lg font-semibold">Recent jobs</h2>
            <JobList jobs={data.jobs} />
          </section>
        )}

        <section>
          <div className="mb-4 flex items-baseline justify-between">
            <h2 className="text-lg font-semibold">Your Shorts</h2>
            <span className="text-sm text-zinc-500">{clips.length} clips</span>
          </div>
          <ShortsGallery clips={clips} />
        </section>
      </main>

      {showUpgrade && (
        <UpgradeModal
          currentTier={profile.plan_tier}
          initialProvider={upgradeProvider}
          highlightedTier={upgradePlan}
          onClose={() => setShowUpgrade(false)}
        />
      )}

      {showHistory && (
        <CreditHistoryModal
          profile={profile}
          ledger={data.ledger ?? []}
          onClose={() => setShowHistory(false)}
          onUpgrade={() => setShowUpgrade(true)}
        />
      )}
    </div>
  );
}
