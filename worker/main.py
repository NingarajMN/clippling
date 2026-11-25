from __future__ import annotations

import argparse
import sys
import time

from pipeline.cut import cut_clips
from pipeline.highlight import pick_highlights
from pipeline.ingest import ingest_video
from pipeline.transcribe import transcribe_audio


def main() -> None:
    parser = argparse.ArgumentParser(description="Clippling: Turn a YouTube link or MP4 into highlight clips.")
    parser.add_argument("source", help="YouTube URL or path to local MP4 file")
    parser.add_argument("--clips", type=int, default=5, help="Number of highlight clips to extract (default: 5)")
    parser.add_argument("--lang", default="multi", help="Deepgram language code, e.g. 'en' or 'multi' (default: multi)")
    args = parser.parse_args()

    t_total = time.perf_counter()

    try:
        t0 = time.perf_counter()
        ingest = ingest_video(args.source)
        t_ingest = time.perf_counter() - t0

        t0 = time.perf_counter()
        transcribe_audio(ingest.job_dir, language=args.lang)
        t_transcribe = time.perf_counter() - t0

        t0 = time.perf_counter()
        pick_highlights(ingest.job_dir, num_clips=args.clips)
        t_highlight = time.perf_counter() - t0

        t0 = time.perf_counter()
        results = cut_clips(ingest.job_dir)
        t_cut = time.perf_counter() - t0
    except Exception as exc:
        print(f"\n[ERROR] Pipeline failed: {exc}", file=sys.stderr)
        sys.exit(1)

    total_time = time.perf_counter() - t_total
    rate_per_min = 0.0043 if args.lang == "en" else 0.0052
    est_stt_cost = (ingest.duration_sec / 60.0) * rate_per_min

    print("\n" + "=" * 54)
    print(f"Clippling Complete | Job ID: {ingest.job_id}")
    print(f"Title: {ingest.title}")
    print(f"Source duration: {ingest.duration_sec / 60:.1f} min | Clips created: {len(results)}")
    print(
        f"Timing: ingest {t_ingest:.1f}s | transcribe {t_transcribe:.1f}s | "
        f"highlight {t_highlight:.1f}s | cut {t_cut:.1f}s | total {total_time:.1f}s"
    )
    print(f"Est. Deepgram STT cost: ")
    print("=" * 54)


if __name__ == "__main__":
    main()
