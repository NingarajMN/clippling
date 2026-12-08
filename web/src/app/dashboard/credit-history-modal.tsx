"use client";

import { Clock, Sparkles, X } from "lucide-react";
import type { CreditLedgerEntry, Profile } from "@/lib/types";

function formatReason(reason: string): string {
  if (reason === "job_usage") return "Video clipping usage";
  if (reason === "job_reservation") return "Video minutes reserved";
  if (reason === "job_reservation_adjust") return "Reservation adjusted";
  if (reason === "job_reconcile") return "Final duration adjustment";
  if (reason === "job_refund") return "Unused / failed job refund";
  if (reason.startsWith("dodo:")) return "Dodo subscription credits";
  if (reason.startsWith("razorpay:")) return "Razorpay subscription credits";
  return reason.replace(/_/g, " ");
}

export function CreditHistoryModal({
  profile,
  ledger,
  onClose,
  onUpgrade,
}: {
  profile: Profile;
  ledger: CreditLedgerEntry[];
  onClose: () => void;
  onUpgrade: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Credits and billing history"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-zinc-900 p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Clock className="size-4 text-violet-400" />
              Credits & billing history
            </h2>
            <p className="mt-1 text-xs text-zinc-400">
              Current plan:{" "}
              <span className="font-medium capitalize text-white">{profile.plan_tier}</span> ·{" "}
              <span className="font-medium text-violet-300">
                {profile.credits_remaining} min left
              </span>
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

        <div className="mt-5 max-h-72 overflow-y-auto rounded-xl border border-white/10 bg-zinc-950/60">
          {ledger.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-zinc-500">
              No credit transactions yet. Your 30 free starter minutes are ready to use!
            </p>
          ) : (
            <ul className="divide-y divide-white/5 text-xs">
              {ledger.map((row) => {
                const isCredit = row.delta_minutes > 0;
                return (
                  <li key={row.id} className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium capitalize text-zinc-200">
                        {formatReason(row.reason)}
                      </p>
                      <p className="text-[11px] text-zinc-500" suppressHydrationWarning>
                        {new Date(row.created_at).toLocaleString()}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 font-mono font-semibold ${
                        isCredit ? "text-emerald-400" : "text-zinc-300"
                      }`}
                    >
                      {isCredit ? `+${row.delta_minutes}` : row.delta_minutes} min
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 px-3.5 py-2 text-xs text-zinc-300 hover:bg-white/5"
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onUpgrade();
            }}
            className="flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-violet-500"
          >
            <Sparkles className="size-3.5" />
            Upgrade plan
          </button>
        </div>
      </div>
    </div>
  );
}
