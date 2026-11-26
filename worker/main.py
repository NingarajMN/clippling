from __future__ import annotations

import argparse
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from pipeline.captions import burn_captions
from pipeline.cut import cut_clips
from pipeline.highlight import pick_highlights
from pipeline.ingest import ingest_video
from pipeline.reframe import reframe_to_vertical
from pipeline.transcribe import transcribe_audio


def _produce_short(item: dict) -> Path:
    raw_mp4 = Path(item["video_path"])
    words_json = Path(item["words_path"])
    out_dir = raw_mp4.parent

    vertical_mp4 = out_dir / f"{raw_mp4.stem}_9x16.mp4"
    final_short = out_dir / raw_mp4.name.replace("clip_", "short_", 1)

    reframe_to_vertical(raw_mp4, vertical_mp4)
    burn_captions(vertical_mp4, words_json, final_short)

    # Remove intermediate 9x16 file and .ass file to keep output folder clean
    vertical_mp4.unlink(missing_ok=True)
    final_short.with_suffix(".ass").unlink(missing_ok=True)
    return final_short


def main() -> None:
    parser = argparse.ArgumentParser(description="Clippling: Turn a YouTube link or MP4 into 9:16 captioned Shorts.")
    parser.add_argument("source", help="YouTube URL or path to local MP4 file")
    parser.add_argument("--clips", type=int, default=5, help="Number of Shorts to generate (default: 5)")
    parser.add_argument("--lang", default="multi", help="Deepgram language code, e.g. 'en' or 'multi' (default: multi)")
    parser.add_argument("--workers", type=int, default=3, help="Parallel render workers (default: 3)")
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
        cut_items = cut_clips(ingest.job_dir)
        t_cut = time.perf_counter() - t0

        t0 = time.perf_counter()
        final_shorts: list[Path] = []
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futures = [pool.submit(_produce_short, item) for item in cut_items]
            for fut in as_completed(futures):
                final_shorts.append(fut.result())
        t_shorts = time.perf_counter() - t0
    except Exception as exc:
        print(f"\n[ERROR] Pipeline failed: {exc}", file=sys.stderr)
        sys.exit(1)

    total_time = time.perf_counter() - t_total
    rate_per_min = 0.0043 if args.lang == "en" else 0.0052
    est_stt_cost = (ingest.duration_sec / 60.0) * rate_per_min

    print("\n" + "=" * 60)
    print(f"Clippling Complete | Job ID: {ingest.job_id}")
    print(f"Title: {ingest.title}")
    print(f"Source: {ingest.duration_sec / 60:.1f} min | Final 9:16 Shorts: {len(final_shorts)}")
    print(
        f"Timing: ingest {t_ingest:.1f}s | transcribe {t_transcribe:.1f}s | "
        f"highlight {t_highlight:.1f}s | cut {t_cut:.1f}s | 9:16+captions {t_shorts:.1f}s | total {total_time:.1f}s"
    )
    print(f"Est. Deepgram STT cost: ")
    print(f"Output folder: {final_shorts[0].parent.resolve() if final_shorts else 'none'}")
    print("=" * 60)


if __name__ == "__main__":
    main()
