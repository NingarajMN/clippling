"use client";

import { useRef, useState, type FormEvent } from "react";
import { FileVideo, Link2, Loader2, Upload, Wand2, X } from "lucide-react";

type Tab = "youtube" | "upload";

export function NewJobForm({
  disabled,
  creditsRemaining,
  onCreated,
}: {
  disabled: boolean;
  creditsRemaining?: number;
  onCreated: () => Promise<void> | void;
}) {
  const [tab, setTab] = useState<Tab>("youtube");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileDurationSec, setFileDurationSec] = useState<number | null>(null);
  const [numClips, setNumClips] = useState(3);
  const [captionStyle, setCaptionStyle] = useState<"classic" | "clean" | "neon">("classic");
  const [phase, setPhase] = useState<null | "uploading" | "submitting">(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  const [dragOver, setDragOver] = useState(false);

  const busy = phase !== null;
  const estimatedUploadMinutes =
    fileDurationSec != null && fileDurationSec > 0 ? Math.max(1, Math.ceil(fileDurationSec / 60)) : null;
  const exceedsCredits =
    tab === "upload" &&
    estimatedUploadMinutes != null &&
    creditsRemaining != null &&
    estimatedUploadMinutes > creditsRemaining;

  async function createJob(body: Record<string, unknown>) {
    setPhase("submitting");
    const res = await fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, num_clips: numClips, caption_style: captionStyle }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; job_id?: string };
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
    return data.job_id!;
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setError(null);
    setSuccess(null);
    setPhase("submitting");
    try {
      if (tab === "youtube") {
        await createJob({ source_type: "youtube", source_url: url });
        setUrl("");
      } else {
        if (!file) throw new Error("Choose a video file first.");
        if (exceedsCredits && estimatedUploadMinutes != null && creditsRemaining != null) {
          throw new Error(
            `Not enough credits: this video is ~${estimatedUploadMinutes} min, but you only have ${creditsRemaining} min remaining.`,
          );
        }
        const path = await uploadFile(file, setProgress, () => setPhase("uploading"));
        await createJob({
          source_type: "upload",
          storage_path: path,
          title: file.name.replace(/\.[^.]+$/, ""),
          ...(fileDurationSec != null ? { estimated_duration_sec: fileDurationSec } : {}),
        });
        setFile(null);
        setFileDurationSec(null);
        if (fileInput.current) fileInput.current.value = "";
      }
      setSuccess("Job queued! Clips usually appear in a few minutes.");
      await onCreated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      submittingRef.current = false;
      setPhase(null);
      setProgress(0);
    }
  }

  function clearFile() {
    setFile(null);
    setFileDurationSec(null);
    if (fileInput.current) fileInput.current.value = "";
  }

  async function pickFile(f: File | undefined) {
    if (!f) return;
    if (!f.type.startsWith("video/")) {
      setError("Please choose a video file (MP4, MOV, WebM).");
      return;
    }
    setError(null);
    setFile(f);
    setFileDurationSec(null);
    const dur = await readVideoDuration(f);
    setFileDurationSec(dur);
  }

  return (
    <form
      onSubmit={onSubmit}
      className="rounded-2xl border border-white/10 bg-zinc-900/60 p-4 sm:p-5"
    >
      <div className="mb-4 inline-grid grid-cols-2 gap-1 rounded-xl bg-white/5 p-1 text-sm">
        {(
          [
            ["youtube", "YouTube link", Link2],
            ["upload", "Upload MP4", Upload],
          ] as const
        ).map(([value, label, Icon]) => (
          <button
            key={value}
            type="button"
            disabled={busy}
            onClick={() => {
              setTab(value);
              setError(null);
            }}
            className={`flex items-center justify-center gap-2 rounded-lg px-4 py-1.5 transition ${
              tab === value ? "bg-zinc-800 text-white shadow" : "text-zinc-400 hover:text-white"
            }`}
          >
            <Icon className="size-3.5" />
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-3 lg:flex-row">
        <div className="min-w-0 flex-1">
          {tab === "youtube" ? (
            <input
              type="url"
              required
              inputMode="url"
              placeholder="https://www.youtube.com/watch?v=..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              disabled={busy || disabled}
              className="h-12 w-full rounded-xl border border-white/10 bg-zinc-950 px-4 text-sm outline-none placeholder:text-zinc-600 focus:border-violet-500 disabled:opacity-60"
            />
          ) : (
            <div
              onDragOver={(e) => {
                if (busy || disabled) return;
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (busy || disabled) return;
                void pickFile(e.dataTransfer.files?.[0]);
              }}
              className={`flex h-12 items-center gap-2 rounded-xl border border-dashed px-3 text-sm transition focus-within:border-violet-500 focus-within:ring-2 focus-within:ring-violet-500/40 ${
                dragOver
                  ? "border-violet-400 bg-violet-500/10"
                  : "border-white/15 bg-zinc-950 hover:border-white/30"
              } ${busy || disabled ? "opacity-60" : ""}`}
            >
              <input
                ref={fileInput}
                type="file"
                accept="video/mp4,video/quicktime,video/webm"
                tabIndex={-1}
                aria-hidden="true"
                disabled={busy || disabled}
                className="sr-only"
                onChange={(e) => void pickFile(e.target.files?.[0])}
              />
              <button
                type="button"
                disabled={busy || disabled}
                onClick={() => fileInput.current?.click()}
                aria-label={
                  file
                    ? `Selected video ${file.name}. Press Enter or Space to choose a different video.`
                    : "Upload video file. Drop a video here or press Enter or Space to browse."
                }
                className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-3 text-left focus:outline-none disabled:cursor-not-allowed"
              >
                <FileVideo className="size-4 shrink-0 text-zinc-500" />
                {file ? (
                  <>
                    <span className="truncate">{file.name}</span>
                    <span className="shrink-0 text-zinc-500">
                      {(file.size / 1024 / 1024).toFixed(1)} MB
                      {estimatedUploadMinutes != null ? ` · ~${estimatedUploadMinutes} min` : ""}
                    </span>
                  </>
                ) : (
                  <span className="truncate text-zinc-500">Drop a video here or click to browse</span>
                )}
              </button>
              {file && !busy && (
                <button
                  type="button"
                  aria-label="Remove file"
                  onClick={clearFile}
                  className="shrink-0 rounded-md p-1 text-zinc-500 transition hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-3">
          <label className="flex h-12 items-center gap-2 rounded-xl border border-white/10 bg-zinc-950 px-3 text-sm text-zinc-400">
            Style
            <select
              value={captionStyle}
              onChange={(e) => setCaptionStyle(e.target.value as "classic" | "clean" | "neon")}
              disabled={busy}
              className="bg-transparent text-white outline-none"
            >
              <option value="classic" className="bg-zinc-900">
                Yellow Pop
              </option>
              <option value="clean" className="bg-zinc-900">
                Clean Cyan
              </option>
              <option value="neon" className="bg-zinc-900">
                Neon Violet
              </option>
            </select>
          </label>
          <label className="flex h-12 items-center gap-2 rounded-xl border border-white/10 bg-zinc-950 px-3 text-sm text-zinc-400">
            Clips
            <select
              value={numClips}
              onChange={(e) => setNumClips(Number(e.target.value))}
              disabled={busy}
              className="bg-transparent text-white outline-none"
            >
              {[3, 5, 8, 10].map((n) => (
                <option key={n} value={n} className="bg-zinc-900">
                  {n}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={busy || disabled || exceedsCredits || (tab === "upload" && !file)}
            className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-violet-600 px-5 text-sm font-medium transition hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50 lg:flex-none"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Wand2 className="size-4" />}
            {phase === "uploading"
              ? `Uploading ${progress}%`
              : phase === "submitting"
                ? "Starting…"
                : "Generate Shorts"}
          </button>
        </div>
      </div>

      {phase === "uploading" && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full bg-violet-500 transition-[width]" style={{ width: `${progress}%` }} />
        </div>
      )}
      {disabled && (
        <p className="mt-3 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          You&apos;ve used all your minutes. Upgrade to keep creating Shorts.
        </p>
      )}
      {!disabled && exceedsCredits && estimatedUploadMinutes != null && creditsRemaining != null && (
        <p role="alert" className="mt-3 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          This video is ~{estimatedUploadMinutes} min, which exceeds your {creditsRemaining} min remaining.
          Choose a shorter video or upgrade your plan.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="mt-3 rounded-lg bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">
          {success}
        </p>
      )}
    </form>
  );
}

/**
 * 1) Ask our API for a signed upload URL (scoped to {user_id}/...).
 * 2) PUT the file directly to Supabase Storage with XHR so we can show progress.
 * Returns the storage object path.
 */
async function uploadFile(
  file: File,
  onProgress: (pct: number) => void,
  onStart: () => void,
): Promise<string> {
  const res = await fetch("/api/uploads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name, size: file.size, content_type: file.type || "video/mp4" }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    bucket?: string;
    path?: string;
    token?: string;
  };
  if (!res.ok || !data.path || !data.token || !data.bucket) {
    throw new Error(data.error ?? "Could not start upload.");
  }

  onStart();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/+$/, "");
  const endpoint =
    `${supabaseUrl}/storage/v1/object/upload/sign/${data.bucket}/` +
    `${data.path.split("/").map(encodeURIComponent).join("/")}?token=${encodeURIComponent(data.token)}`;

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", endpoint);
    xhr.setRequestHeader("apikey", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
    xhr.setRequestHeader("Content-Type", file.type || "video/mp4");
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`Upload failed (${xhr.status}): ${xhr.responseText.slice(0, 200)}`));
    xhr.onerror = () => reject(new Error("Upload failed: network error."));
    xhr.send(file);
  });

  return data.path;
}

/** Reads local video duration via HTMLVideoElement metadata (returns null if unreadable). */
function readVideoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined" || typeof URL === "undefined") {
      resolve(null);
      return;
    }
    const video = document.createElement("video");
    const objectUrl = URL.createObjectURL(file);
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(objectUrl);
      video.removeAttribute("src");
      video.load();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 5000);
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      clearTimeout(timer);
      finish(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null);
    };
    video.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    video.src = objectUrl;
  });
}
