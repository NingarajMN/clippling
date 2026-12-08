"use client";

import { AlertCircle, AlertTriangle, CheckCircle2, Clock, Loader2, SquarePlay, Upload } from "lucide-react";
import type { Job, JobStatus } from "@/lib/types";

const STATUS_STYLES: Record<JobStatus, { label: string; className: string }> = {
  queued: { label: "Queued", className: "bg-zinc-500/15 text-zinc-300" },
  processing: { label: "Processing", className: "bg-violet-500/15 text-violet-200" },
  done: { label: "Done", className: "bg-emerald-500/15 text-emerald-300" },
  partial: { label: "Partial", className: "bg-amber-500/15 text-amber-300" },
  failed: { label: "Failed", className: "bg-red-500/15 text-red-300" },
};

function StatusIcon({ status }: { status: JobStatus }) {
  if (status === "processing") return <Loader2 className="size-3.5 animate-spin" />;
  if (status === "queued") return <Clock className="size-3.5" />;
  if (status === "done") return <CheckCircle2 className="size-3.5" />;
  if (status === "partial") return <AlertTriangle className="size-3.5" />;
  return <AlertCircle className="size-3.5" />;
}

function timeAgo(iso: string) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function formatDuration(sec: number | null) {
  if (!sec) return null;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function JobList({ jobs }: { jobs: Job[] }) {
  return (
    <ul className="divide-y divide-white/5 overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/40">
      {jobs.slice(0, 10).map((job) => {
        const style = STATUS_STYLES[job.status] ?? STATUS_STYLES.queued;
        const SourceIcon = job.source_type === "upload" ? Upload : SquarePlay;
        const title =
          job.title ?? (job.source_type === "youtube" ? job.source_url : "Uploaded video");
        const completedClips = Math.max(job.completed_clips ?? 0, job.clips.length);
        const requestedClips = job.requested_clips ?? null;
        const clipSummary =
          requestedClips != null
            ? `${completedClips} of ${requestedClips} clips`
            : `${completedClips} clips`;
        const badgeLabel =
          job.status === "partial" && requestedClips != null
            ? `Partial (${completedClips}/${requestedClips})`
            : style.label;

        return (
          <li key={job.id} className="flex items-start gap-3 px-4 py-3 text-sm sm:items-center">
            <SourceIcon className="mt-0.5 size-4 shrink-0 text-zinc-500 sm:mt-0" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{title}</p>
              <p className="break-words text-xs text-zinc-500" suppressHydrationWarning>
                {timeAgo(job.created_at)}
                {formatDuration(job.duration_sec) && ` · ${formatDuration(job.duration_sec)} source`}
                {job.status === "queued" &&
                  job.reserved_minutes != null &&
                  job.reserved_minutes > 0 &&
                  ` · ${job.reserved_minutes} min reserved`}
                {job.status === "processing" &&
                  ` · ${requestedClips != null ? `${clipSummary} · ` : ""}finding highlights, reframing & captioning…`}
                {job.status === "done" && (
                  <>
                    {` · ${clipSummary}`}
                    {job.credits_charged != null && job.credits_charged > 0 && ` · ${job.credits_charged} min`}
                  </>
                )}
                {job.status === "partial" && (
                  <span className="text-amber-300/90">
                    {` · ${clipSummary}`}
                    {job.error_message
                      ? ` · ${job.error_message}`
                      : job.credits_charged != null
                        ? ` · Charged ${job.credits_charged} min (unused reserved minutes refunded)`
                        : " · Partial results (unused reserved minutes refunded)"}
                  </span>
                )}
                {job.status === "failed" && job.error_message && (
                  <span className="text-red-300/80"> · {job.error_message}</span>
                )}
              </p>
            </div>
            <span
              className={`flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${style.className}`}
            >
              <StatusIcon status={job.status} />
              {badgeLabel}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
