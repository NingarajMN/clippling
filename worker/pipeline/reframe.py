from __future__ import annotations

import subprocess
from pathlib import Path

import cv2
import numpy as np


OUT_W = 1080
OUT_H = 1920


def _detect_face_center_x(frame_bgr: np.ndarray, cascade: cv2.CascadeClassifier) -> float | None:
    src_h, src_w = frame_bgr.shape[:2]
    # Downscale to ~320px wide before Haar cascade (~20x faster on CPU with identical center accuracy)
    scale = 320.0 / src_w if src_w > 320 else 1.0
    if scale < 1.0:
        small = cv2.resize(frame_bgr, (320, max(1, int(round(src_h * scale)))), interpolation=cv2.INTER_AREA)
    else:
        small = frame_bgr
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    min_face = max(20, int(round(60 * scale)))
    faces = cascade.detectMultiScale(
        gray,
        scaleFactor=1.15,
        minNeighbors=5,
        minSize=(min_face, min_face),
    )
    if len(faces) == 0:
        return None
    # Pick the largest detected face (active/primary subject) and map X back to source pixels
    x, y, w, h = max(faces, key=lambda f: f[2] * f[3])
    return float((x + w / 2.0) / scale)


def reframe_to_vertical(
    input_mp4: Path | str,
    output_mp4: Path | str,
    detect_every_n: int = 10,
    smoothing: float = 0.14,
    ass_path: Path | str | None = None,
) -> Path:
    input_mp4 = Path(input_mp4).resolve()
    output_mp4 = Path(output_mp4).resolve()
    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    ass_file = Path(ass_path).resolve() if ass_path else None

    cap = cv2.VideoCapture(str(input_mp4))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video: {input_mp4}")

    src_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    src_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0

    # 9:16 crop width based on source height
    crop_h = src_h
    crop_w = int(round(crop_h * (9.0 / 16.0)))
    if crop_w > src_w:
        crop_w = src_w
        crop_h = int(round(crop_w * (16.0 / 9.0)))

    cascade = cv2.CascadeClassifier(
        cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
    )

    # Pipe raw 1080x1920 BGR frames into FFmpeg, optionally burning ASS captions in the same single pass
    ffmpeg_cmd = [
        "ffmpeg",
        "-y",
        "-loglevel", "error",
        "-f", "rawvideo",
        "-vcodec", "rawvideo",
        "-pix_fmt", "bgr24",
        "-s", f"{OUT_W}x{OUT_H}",
        "-r", f"{fps:.3f}",
        "-i", "-",
        "-i", str(input_mp4),
        "-map", "0:v:0",
        "-map", "1:a:0?",
    ]
    if ass_file is not None:
        ffmpeg_cmd.extend(["-vf", f"ass={ass_file.name}"])
    ffmpeg_cmd.extend([
        "-c:v", "libx264",
        "-preset", "superfast",
        "-crf", "23",
        "-threads", "2",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "128k",
        "-shortest",
        "-movflags", "+faststart",
        str(output_mp4),
    ])

    proc = subprocess.Popen(
        ffmpeg_cmd,
        cwd=str(ass_file.parent) if ass_file is not None else None,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )

    target_cx = src_w / 2.0
    smooth_cx = src_w / 2.0
    frame_idx = 0
    broken_pipe = False

    try:
        while True:
            ret, frame = cap.read()
            if not ret:
                break

            if frame_idx % detect_every_n == 0:
                detected_x = _detect_face_center_x(frame, cascade)
                if detected_x is not None:
                    target_cx = detected_x

            smooth_cx = (1.0 - smoothing) * smooth_cx + smoothing * target_cx

            x1 = int(round(smooth_cx - crop_w / 2.0))
            x1 = max(0, min(src_w - crop_w, x1))
            y1 = max(0, (src_h - crop_h) // 2)

            cropped = frame[y1 : y1 + crop_h, x1 : x1 + crop_w]
            resized = cv2.resize(cropped, (OUT_W, OUT_H), interpolation=cv2.INTER_LINEAR)
            if proc.stdin:
                try:
                    proc.stdin.write(resized.tobytes())
                except BrokenPipeError:
                    broken_pipe = True
                    break

            frame_idx += 1
    finally:
        cap.release()
        if proc.stdin:
            try:
                proc.stdin.close()
            except BrokenPipeError:
                pass

    stderr = proc.stderr.read().decode("utf-8", errors="ignore") if proc.stderr else ""
    retcode = proc.wait()
    if retcode != 0 or broken_pipe:
        raise RuntimeError(f"FFmpeg reframe failed (code {retcode}):\n{stderr.strip() or 'process exited early'}")

    print(f"[reframe] Saved 9:16 vertical clip -> {output_mp4}")
    return output_mp4


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python pipeline/reframe.py <input_clip.mp4> [output_vertical.mp4]")
        sys.exit(1)

    in_path = Path(sys.argv[1])
    out_path = Path(sys.argv[2]) if len(sys.argv) > 2 else in_path.with_name(f"{in_path.stem}_9x16.mp4")
    reframe_to_vertical(in_path, out_path)
