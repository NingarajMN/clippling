from __future__ import annotations

import json
import subprocess
from pathlib import Path


ASS_HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Shorts,Arial,74,&H00FFFFFF,&H0000FFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,6,2,2,60,60,420,1
Style: Watermark,Arial,36,&H88FFFFFF,&H88FFFFFF,&HB0000000,&H00000000,-1,0,0,0,100,100,1,0,1,2,0,9,44,44,56,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def _fmt_ass_time(sec: float) -> str:
    sec = max(0.0, sec)
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = sec % 60
    return f"{h}:{m:02d}:{s:05.2f}"


def _group_words(words: list[dict], max_words: int = 3, max_gap: float = 0.45) -> list[list[dict]]:
    groups: list[list[dict]] = []
    current: list[dict] = []

    for w in words:
        if current:
            gap = float(w["start"]) - float(current[-1]["end"])
            prev_text = current[-1].get("punctuated_word", current[-1]["word"])
            ends_sentence = prev_text.endswith((".", "!", "?"))
            if len(current) >= max_words or gap > max_gap or ends_sentence:
                groups.append(current)
                current = []
        current.append(w)

    if current:
        groups.append(current)
    return groups


CAPTION_STYLES: dict[str, str] = {
    "classic": "&H0000FFFF&",  # Yellow Pop (BGR)
    "clean": "&H00FFFF00&",    # Crisp Cyan (BGR)
    "neon": "&H00F65C8B&",     # Neon Violet (#8B5CF6 in BGR)
}


def generate_ass(
    words_json: Path | str,
    ass_path: Path | str,
    watermark: bool = False,
    style: str = "classic",
) -> Path:
    words_json = Path(words_json)
    ass_path = Path(ass_path)
    words = json.loads(words_json.read_text(encoding="utf-8"))
    highlight_color = CAPTION_STYLES.get(style.strip().lower(), CAPTION_STYLES["classic"])

    groups = _group_words(words)
    events: list[str] = []

    if watermark:
        events.append("Dialogue: 1,0:00:00.00,9:59:59.00,Watermark,,0,0,0,,clippling")

    for group in groups:
        for active_idx, active_word in enumerate(group):
            t_start = float(active_word["start"])
            if active_idx + 1 < len(group):
                t_end = float(group[active_idx + 1]["start"])
            else:
                t_end = float(active_word["end"]) + 0.08

            if t_end <= t_start:
                t_end = t_start + 0.12

            parts: list[str] = []
            for idx, w in enumerate(group):
                txt = (w.get("punctuated_word") or w["word"]).upper()
                # Escape ASS braces if any
                txt = txt.replace("{", "(").replace("}", ")")
                if idx == active_idx:
                    parts.append(r"{\c" + highlight_color + "}" + txt + r"{\c&H00FFFFFF&}")
                else:
                    parts.append(txt)

            line_text = " ".join(parts)
            events.append(
                f"Dialogue: 0,{_fmt_ass_time(t_start)},{_fmt_ass_time(t_end)},Shorts,,0,0,0,,{line_text}"
            )

    ass_path.write_text(ASS_HEADER + "\n".join(events) + "\n", encoding="utf-8")
    return ass_path


def burn_captions(
    vertical_mp4: Path | str,
    words_json: Path | str,
    output_mp4: Path | str,
    watermark: bool = False,
) -> Path:
    vertical_mp4 = Path(vertical_mp4).resolve()
    words_json = Path(words_json).resolve()
    output_mp4 = Path(output_mp4).resolve()

    ass_path = output_mp4.with_suffix(".ass")
    generate_ass(words_json, ass_path, watermark=watermark)

    # Run FFmpeg from ass_path.parent so 'ass=filename.ass' avoids Windows drive-letter escaping bugs
    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel", "error",
        "-i", str(vertical_mp4),
        "-vf", f"ass={ass_path.name}",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "22",
        "-threads", "2",
        "-c:a", "copy",
        "-movflags", "+faststart",
        str(output_mp4),
    ]
    proc = subprocess.run(cmd, cwd=str(ass_path.parent), capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg caption burn failed:\n{proc.stderr.strip()}")

    print(f"[captions] Burned Shorts captions -> {output_mp4}")
    return output_mp4


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 3:
        print("Usage: python pipeline/captions.py <vertical_clip.mp4> <clip_words.json> [output_captioned.mp4]")
        sys.exit(1)

    v_path = Path(sys.argv[1])
    w_path = Path(sys.argv[2])
    out_path = Path(sys.argv[3]) if len(sys.argv) > 3 else v_path.with_name(f"{v_path.stem}_captioned.mp4")
    burn_captions(v_path, w_path, out_path)
