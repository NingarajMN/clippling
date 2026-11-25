import os
import shutil
from dotenv import load_dotenv
from google import genai

load_dotenv()

assert shutil.which("ffmpeg"), "FFmpeg not found in PATH"
assert shutil.which("ffprobe"), "FFprobe not found in PATH"
assert shutil.which("yt-dlp"), "yt-dlp not found in virtualenv"

dg_key = os.getenv("DEEPGRAM_API_KEY")
gm_key = os.getenv("GEMINI_API_KEY")
assert dg_key and not dg_key.startswith("your_"), "Missing DEEPGRAM_API_KEY in .env"
assert gm_key and not gm_key.startswith("your_"), "Missing GEMINI_API_KEY in .env"

client = genai.Client(api_key=gm_key)
resp = client.models.generate_content(model="gemini-3.8-flash", contents="Reply with OK only.")
print("Gemini check:", resp.text.strip())
print("All Day 1 checks passed!")
