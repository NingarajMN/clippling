import type { Metadata } from "next";
import Link from "next/link";
import { Scissors } from "lucide-react";

export const metadata: Metadata = { title: "Privacy Policy" };

export default function PrivacyPage() {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-14 text-sm leading-relaxed text-zinc-300">
      <Link href="/" className="mb-8 inline-flex items-center gap-2 text-base font-semibold text-white">
        <span className="grid size-7 place-items-center rounded-lg bg-violet-600">
          <Scissors className="size-3.5" />
        </span>
        Clippling
      </Link>

      <h1 className="text-3xl font-bold text-white">Privacy Policy</h1>
      <p className="mt-2 text-xs text-zinc-500">Last updated: December 2026</p>

      <div className="mt-8 space-y-6">
        <section>
          <h2 className="text-base font-semibold text-white">1. Data We Collect</h2>
          <p className="mt-2">
            We collect your email address for authentication (via Supabase Auth), your subscription
            plan and minute balance, and the video URLs or MP4 files you submit for clipping.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">2. How Media Is Processed</h2>
          <p className="mt-2">
            Audio tracks are transcribed with Deepgram and highlight segments are selected with
            Google Gemini. Temporary working files on the worker are deleted immediately after each
            job finishes; finished Shorts are stored in Supabase Storage so you can preview and
            download them from your dashboard.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">3. Payments</h2>
          <p className="mt-2">
            Payment card and UPI details are handled directly by Dodo Payments or Razorpay. We only
            store your customer identifier, plan tier, and credit ledger history.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">4. Deletion</h2>
          <p className="mt-2">
            You may request deletion of your account and stored clips at any time by contacting
            support.
          </p>
        </section>
      </div>
    </main>
  );
}
