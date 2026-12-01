import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Scissors } from "lucide-react";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <main className="relative flex flex-1 items-center justify-center overflow-hidden px-4 py-16">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top,rgba(139,92,246,0.25),transparent_60%)]" />
      <div className="w-full max-w-sm">
        <Link href="/" className="mb-8 flex items-center justify-center gap-2 text-lg font-semibold">
          <span className="grid size-8 place-items-center rounded-lg bg-violet-600">
            <Scissors className="size-4" />
          </span>
          Clippling
        </Link>
        <div className="rounded-2xl border border-white/10 bg-zinc-900/70 p-6 shadow-2xl backdrop-blur">
          <h1 className="text-xl font-semibold">Welcome back</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Sign in to turn long videos into Shorts. New here? You get 30 free minutes.
          </p>
          {/* useSearchParams() reads request data, so it must sit behind a Suspense boundary. */}
          <Suspense fallback={<div className="mt-6 h-72 animate-pulse rounded-xl bg-white/5" />}>
            <LoginForm />
          </Suspense>
        </div>
        <p className="mt-6 text-center text-xs text-zinc-500">
          By continuing you agree to our{" "}
          <Link href="/terms" className="underline hover:text-zinc-300">
            Terms
          </Link>{" "}
          and{" "}
          <Link href="/privacy" className="underline hover:text-zinc-300">
            Privacy Policy
          </Link>
          .
        </p>
      </div>
    </main>
  );
}
