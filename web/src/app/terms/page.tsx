import type { Metadata } from "next";
import Link from "next/link";
import { Scissors } from "lucide-react";

export const metadata: Metadata = { title: "Terms of Service" };

export default function TermsPage() {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-14 text-sm leading-relaxed text-zinc-300">
      <Link href="/" className="mb-8 inline-flex items-center gap-2 text-base font-semibold text-white">
        <span className="grid size-7 place-items-center rounded-lg bg-violet-600">
          <Scissors className="size-3.5" />
        </span>
        Clippling
      </Link>

      <h1 className="text-3xl font-bold text-white">Terms of Service</h1>
      <p className="mt-2 text-xs text-zinc-500">Last updated: December 2026</p>

      <div className="mt-8 space-y-6">
        <section>
          <h2 className="text-base font-semibold text-white">1. Use of the Service</h2>
          <p className="mt-2">
            Clippling converts long-form videos you own or have permission to repurpose into 9:16
            captioned vertical Shorts. You are solely responsible for ensuring you have the rights
            to any YouTube link or MP4 file you submit.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">2. Credits & Subscriptions</h2>
          <p className="mt-2">
            Usage is measured in whole source-video minutes (rounded up to the nearest minute) upon
            successful job completion. Free accounts include 30 one-time minutes with a Clippling
            watermark. Paid plans renew monthly via Dodo Payments (USD) or Razorpay (INR) and may
            be cancelled anytime before the next billing cycle.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">3. Content Ownership</h2>
          <p className="mt-2">
            You retain full ownership of your source videos and generated Shorts. We process your
            media solely to deliver the clipping, reframing, and captioning features.
          </p>
        </section>

        <section>
          <h2 className="text-base font-semibold text-white">4. Fair Use & Availability</h2>
          <p className="mt-2">
            We may throttle abusive concurrency or suspend accounts that attempt to bypass credit
            limits or submit unlawful content. The service is provided &ldquo;as is&rdquo;.
          </p>
        </section>
      </div>
    </main>
  );
}
