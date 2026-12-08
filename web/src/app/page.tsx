import Link from "next/link";
import {
  ArrowRight,
  Captions,
  Download,
  Flame,
  Link2,
  ScanFace,
  Scissors,
  Sparkles,
  Zap,
} from "lucide-react";
import { PricingSection } from "./pricing-section";

const STEPS = [
  {
    step: "01",
    icon: Link2,
    title: "Paste a YouTube link or upload MP4",
    description:
      "Drop in any podcast, interview, or stream up to 2 hours long. No timeline editing required.",
  },
  {
    step: "02",
    icon: ScanFace,
    title: "AI finds hooks, tracks faces & captions",
    description:
      "Deepgram transcribes word-by-word, Gemini picks viral moments, OpenCV tracks the largest face in frame to center 9:16 video, and animated captions are burned in.",
  },
  {
    step: "03",
    icon: Download,
    title: "Preview scores & download ready-to-post",
    description:
      "Review each Short with its 1–100 virality score and hook breakdown, then download crisp 720×1280 HD MP4s.",
  },
] as const;

export default function HomePage() {
  return (
    <div className="flex flex-1 flex-col overflow-x-clip">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-white/10 bg-zinc-950/80 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-2 px-4">
          <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold">
            <span className="grid size-8 place-items-center rounded-lg bg-violet-600">
              <Scissors className="size-4" />
            </span>
            Clippling
          </Link>

          <nav className="hidden items-center gap-6 text-sm text-zinc-400 md:flex">
            <a href="#demo" className="transition hover:text-white">
              Demo
            </a>
            <a href="#how-it-works" className="transition hover:text-white">
              How it works
            </a>
            <a href="#pricing" className="transition hover:text-white">
              Pricing
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2 text-sm sm:gap-3">
            <Link
              href="/login"
              className="whitespace-nowrap px-2.5 py-1.5 text-zinc-300 transition hover:text-white sm:px-3"
            >
              Sign in
            </Link>
            <Link
              href="/login"
              className="whitespace-nowrap rounded-xl bg-violet-600 px-3 py-2 font-medium text-white transition hover:bg-violet-500 sm:px-4"
            >
              Start free
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero */}
        <section className="relative overflow-hidden">
          <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top,rgba(139,92,246,0.28),transparent_60%)]" />
          <div className="mx-auto grid w-full max-w-6xl items-center gap-12 px-4 py-16 lg:grid-cols-12 lg:py-24">
            <div className="min-w-0 lg:col-span-7">
              <span className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-full border border-violet-500/30 bg-violet-500/10 px-3 py-1 text-xs font-medium text-violet-300">
                <Sparkles className="size-3.5 shrink-0" />
                AI Shorts generator for YouTube, Reels & TikTok
              </span>
              <h1 className="mt-5 text-4xl font-bold tracking-tight sm:text-5xl lg:text-6xl">
                Turn long videos into{" "}
                <span className="bg-gradient-to-r from-violet-400 to-fuchsia-400 bg-clip-text text-transparent">
                  viral 9:16 Shorts
                </span>{" "}
                in minutes.
              </h1>
              <p className="mt-5 max-w-xl text-base text-zinc-400 sm:text-lg">
                Paste a YouTube link or upload an MP4. Clippling finds the highest-retention hooks,
                tracks the largest face in frame to reframe into vertical 9:16, and burns in
                word-by-word animated captions.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-violet-600/25 transition hover:bg-violet-500"
                >
                  Start clipping free
                  <ArrowRight className="size-4" />
                </Link>
                <a
                  href="#pricing"
                  className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-6 py-3 text-sm font-medium text-zinc-200 transition hover:bg-white/10"
                >
                  View pricing
                </a>
              </div>
              <p className="mt-3 text-xs text-zinc-500">
                30 free minutes included · No credit card required
              </p>

              <div className="mt-8 grid max-w-md grid-cols-3 gap-3 border-t border-white/10 pt-6 text-xs text-zinc-400 sm:gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white sm:text-base">9:16 HD</p>
                  Largest-face crop
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white sm:text-base">Word-synced</p>
                  ASS animated subs
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white sm:text-base">1–100</p>
                  AI virality score
                </div>
              </div>
            </div>

            {/* Product Demo Visual */}
            <div id="demo" className="min-w-0 lg:col-span-5">
              <div className="rounded-3xl border border-white/10 bg-zinc-900/70 p-4 shadow-2xl backdrop-blur">
                {/* Source bar */}
                <div className="flex min-w-0 items-center gap-2 rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-400">
                  <Link2 className="size-3.5 shrink-0 text-violet-400" />
                  <span className="min-w-0 flex-1 truncate">youtube.com/watch?v=founder-podcast-ep42</span>
                  <span className="shrink-0 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                    5 clips ready
                  </span>
                </div>

                {/* 9:16 Short preview mock */}
                <div className="mt-4 grid grid-cols-1 items-center gap-3 sm:grid-cols-5">
                  <div className="mx-auto w-full max-w-[240px] min-w-0 sm:col-span-3 sm:max-w-none">
                    <div className="relative aspect-[9/16] overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-zinc-800 via-zinc-900 to-black p-3">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500 px-2 py-0.5 text-[11px] font-bold text-emerald-950">
                          <Flame className="size-3" />
                          94
                        </span>
                        <span className="rounded-full bg-black/60 px-2 py-0.5 text-[10px] text-zinc-300">
                          0:38
                        </span>
                      </div>

                      {/* Largest-face tracking frame indicator */}
                      <div className="mx-auto mt-10 flex size-24 items-center justify-center rounded-2xl border border-dashed border-violet-400/70 bg-violet-500/10">
                        <ScanFace className="size-10 text-violet-300" />
                      </div>
                      <p className="mt-2 text-center text-[10px] uppercase tracking-wider text-violet-300/80">
                        Largest face tracked
                      </p>

                      {/* Animated caption preview */}
                      <div className="absolute inset-x-3 bottom-6 text-center">
                        <p className="text-lg font-extrabold uppercase leading-tight tracking-tight drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
                          THIS ONE{" "}
                          <span className="text-yellow-300">HOOK</span>{" "}
                          DOUBLED VIEWS
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Clip metadata side column */}
                  <div className="min-w-0 space-y-2.5 text-xs sm:col-span-2">
                    <div className="rounded-xl border border-white/10 bg-zinc-950/90 p-3">
                      <p className="flex items-center gap-1.5 font-semibold text-white">
                        <Zap className="size-3.5 shrink-0 text-amber-400" />
                        Hook reason
                      </p>
                      <p className="mt-1 leading-relaxed text-zinc-400">
                        Opens with a contrarian metric in the first 2 seconds and resolves with a
                        concrete takeaway.
                      </p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-zinc-950/90 p-3">
                      <p className="flex items-center gap-1.5 font-semibold text-white">
                        <Captions className="size-3.5 shrink-0 text-violet-400" />
                        Output specs
                      </p>
                      <p className="mt-1 text-zinc-400">720×1280 HD · 30fps · Word-level ASS captions</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="border-y border-white/10 bg-zinc-900/30">
          <div className="mx-auto w-full max-w-6xl px-4 py-20">
            <div className="text-center">
              <span className="text-xs font-semibold uppercase tracking-wider text-violet-400">
                How it works
              </span>
              <h2 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">
                From 1-hour video to 5 Shorts in three steps
              </h2>
            </div>

            <div className="mt-12 grid gap-6 md:grid-cols-3">
              {STEPS.map(({ step, icon: Icon, title, description }) => (
                <div
                  key={step}
                  className="rounded-2xl border border-white/10 bg-zinc-900/60 p-6"
                >
                  <div className="flex items-center justify-between">
                    <span className="grid size-10 place-items-center rounded-xl bg-violet-600/20 text-violet-300">
                      <Icon className="size-5" />
                    </span>
                    <span className="font-mono text-xs text-zinc-500">{step}</span>
                  </div>
                  <h3 className="mt-5 text-lg font-semibold">{title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-zinc-400">{description}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Pricing */}
        <PricingSection />
      </main>

      {/* Footer */}
      <footer className="border-t border-white/10 py-8">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-4 px-4 text-xs text-zinc-500 sm:flex-row">
          <div className="flex items-center gap-2 text-zinc-300">
            <Scissors className="size-3.5 text-violet-400" />
            <span className="font-semibold">Clippling</span>
          </div>
          <p className="text-center">© 2026 Clippling. Built for creators & agencies.</p>
          <div className="flex flex-wrap justify-center gap-x-5 gap-y-2">
            <a href="#how-it-works" className="hover:text-zinc-300">
              How it works
            </a>
            <a href="#pricing" className="hover:text-zinc-300">
              Pricing
            </a>
            <Link href="/terms" className="hover:text-zinc-300">
              Terms
            </Link>
            <Link href="/privacy" className="hover:text-zinc-300">
              Privacy
            </Link>
            <Link href="/login" className="hover:text-zinc-300">
              Sign in
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
