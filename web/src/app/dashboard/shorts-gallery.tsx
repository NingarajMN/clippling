"use client";

import { useState } from "react";
import { Check, Copy, Download, Flame, Film } from "lucide-react";
import type { Clip } from "@/lib/types";

type GalleryClip = Clip & { jobTitle: string | null };

function scoreColor(score: number) {
  if (score >= 80) return "bg-emerald-500 text-emerald-950";
  if (score >= 60) return "bg-amber-400 text-amber-950";
  return "bg-zinc-300 text-zinc-900";
}

function downloadUrl(clip: GalleryClip) {
  // Supabase Storage sets Content-Disposition: attachment when ?download=<name> is present,
  // which works cross-origin (the <a download> attribute alone does not).
  const name =
    (clip.title ?? "clippling-short")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "clippling-short";
  const sep = clip.video_url!.includes("?") ? "&" : "?";
  return `${clip.video_url}${sep}download=${encodeURIComponent(`${name}.mp4`)}`;
}

export function ShortsGallery({ clips }: { clips: GalleryClip[] }) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function copyDetails(clip: GalleryClip) {
    const text = [clip.title, clip.hook_reason].filter(Boolean).join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(clip.id);
      setTimeout(() => setCopiedId((prev) => (prev === clip.id ? null : prev)), 2000);
    } catch {
      // Clipboard blocked in non-HTTPS contexts
    }
  }

  if (clips.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 py-16 text-center">
        <Film className="size-8 text-zinc-600" />
        <p className="mt-3 font-medium">No Shorts yet</p>
        <p className="mt-1 max-w-sm text-sm text-zinc-500">
          Submit a video above. Your 9:16 captioned clips will show up here, ranked by virality.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
      {clips.map((clip) => (
        <article
          key={clip.id}
          className="group flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/60"
        >
          <div className="relative aspect-[9/16] bg-black">
            {clip.video_url ? (
              <video
                src={clip.video_url}
                controls
                playsInline
                preload="metadata"
                className="absolute inset-0 size-full object-cover"
              />
            ) : (
              <div className="absolute inset-0 grid place-items-center text-xs text-zinc-500">
                Video unavailable
              </div>
            )}
            {clip.virality_score != null && (
              <span
                className={`pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${scoreColor(clip.virality_score)}`}
                title="Estimated virality score (1-100)"
              >
                <Flame className="size-3" />
                {clip.virality_score}
              </span>
            )}
          </div>
          <div className="flex flex-1 flex-col gap-2 p-3">
            <h3 className="line-clamp-2 text-sm font-medium leading-snug">{clip.title ?? "Untitled clip"}</h3>
            {clip.hook_reason && (
              <p className="line-clamp-3 text-xs text-zinc-400" title={clip.hook_reason}>
                {clip.hook_reason}
              </p>
            )}
            <div className="mt-auto flex items-center justify-between gap-2 pt-1">
              <span className="text-xs text-zinc-500">
                {clip.duration_sec ? `${Math.round(clip.duration_sec)}s` : ""}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void copyDetails(clip)}
                  title="Copy title and hook"
                  className="flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1.5 text-xs text-zinc-300 transition hover:bg-white/10 hover:text-white"
                >
                  {copiedId === clip.id ? (
                    <Check className="size-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="size-3.5" />
                  )}
                  {copiedId === clip.id ? "Copied" : "Copy"}
                </button>
                {clip.video_url && (
                  <a
                    href={downloadUrl(clip)}
                    className="flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium transition hover:bg-white/20"
                  >
                    <Download className="size-3.5" />
                    Download
                  </a>
                )}
              </div>
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}
