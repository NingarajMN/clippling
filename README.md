<div align="center">

# ✂️ Clippling

### Turn 1-hour YouTube videos & MP4s into viral 9:16 captioned Shorts — in under a minute.

[![Live App](https://img.shields.io/badge/Live_App-clippling--siby.vercel.app-7C3AED?style=for-the-badge&logo=vercel&logoColor=white)](https://clippling-siby.vercel.app)
[![CI](https://github.com/NingarajMN/clippling/actions/workflows/ci.yml/badge.svg)](https://github.com/NingarajMN/clippling/actions/workflows/ci.yml)
![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs)
![Python 3.11](https://img.shields.io/badge/Python-3.11-3776AB?style=flat-square&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Container-009688?style=flat-square&logo=fastapi&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-Auth%20%7C%20DB%20%7C%20Storage-3ECF8E?style=flat-square&logo=supabase&logoColor=white)
![Tests](https://img.shields.io/badge/Tests-64_Passing-22C55E?style=flat-square)

[Live Demo](https://clippling-siby.vercel.app) · [How It Works](#-how-it-works) · [Architecture](#-architecture) · [Pricing](#-plans--pricing) · [Quickstart](#-local-development) · [Deploy](#-deploy-on-vercel-services)

</div>

---

## ⚡ Why Clippling?

Editing a single podcast or YouTube video into vertical Shorts usually takes hours of scrubbing timelines, reframing speakers, and styling captions. **Clippling automates the entire post-production pipeline end-to-end:**

| Capability | What Clippling Does |
|---|---|
| 🎯 **AI Viral Hook Detection** | **Gemini Flash** (with multi-model fallback) picks self-contained 30–60s hooks, scores virality (`1–100`), explains *why* the opening grabs attention, and snaps cuts to exact word boundaries. |
| 🎙️ **Word-Level Transcription** | **Deepgram Nova-3** transcribes multi-language audio with millisecond-accurate word timestamps. |
| 🎥 **Largest-Face 9:16 Tracking** | **OpenCV** detects faces (downscaled 320px Haar pass — ~20× faster on CPU), tracks the largest face in frame, and smoothly pans the vertical crop. |
| 💬 **Single-Pass Animated Captions** | Word-highlighted ASS subtitles burned in a **single FFmpeg pass** with 3 creator presets: **Yellow Pop**, **Clean Cyan**, and **Neon Violet** (plus a subtle watermark on the Free tier). |
| 📥 **YouTube + Direct MP4 Uploads** | Paste any YouTube link or drag-and-drop MP4/MOV/WebM files straight to Supabase Storage via signed upload URLs. |
| 🚀 **Live Progressive Shorts** | Clips appear in your 9:16 gallery **one-by-one as they render** (~25s for the first Short), with inline HTML5 preview, MP4 download, and 1-click **Copy title & hook**. |
| 💳 **Global + India Monetization** | Minute-based subscription billing via **Dodo Payments (USD)** and **Razorpay Subscriptions (INR / UPI AutoPay)** with atomic, idempotent Postgres credit ledgers. |

---

## 🎬 How It Works

```text
  1. Ingest        YouTube link (yt-dlp) or direct MP4 upload (signed Supabase Storage URL)
       │
  2. Transcribe    Deepgram Nova-3 generates word-level timestamps & utterances
       │
  3. Pick Hooks    Gemini Flash ranks the top viral 30–60s segments + virality score (1–100)
       │
  4. Accurate Cut  FFmpeg stream-copy (-c copy) when keyframe-aligned; frame-accurate x264 fallback otherwise
       │
  5. Render 9:16   Single-pass OpenCV largest-face tracking + ASS word-highlighted captions + upload
       │
  6. Ship          Shorts stream live into /dashboard · reserved credits reconcile atomically via RPC
```

### Engineering Highlights
- **Zero-Freeze Serverless Video Processing:** On Vercel Services, `web` calls the private `worker` container over an NDJSON heartbeat stream held open by Next.js `after()` (`maxDuration = 300`), keeping the container at full CPU until encoding completes while returning `201 Queued` to the browser in `<1s`. Worker auth fails closed (`503`) if `WORKER_SECRET` is unset.
- **Frame-Accurate Cutting & Single-Pass Encoding:** `cut.py` probes video keyframes via `ffprobe` before stream-copying so clips never snap backward off-keyframe or drift from word-level captions; non-keyframe starts use a frame-accurate `ultrafast` fallback, followed by single-pass `720×1280` reframing, ASS captions, and free-tier watermarking.
- **Atomic Credit Reservations & Partial-Job Reconciliation:** Jobs lock the user's `profiles` row (`FOR UPDATE`), reserve estimated video minutes upfront before expensive processing, refund reservations exactly once on failure, and reconcile against actual source duration (or pro-rated partial completion on soft timeout) without ever allowing a negative balance.

---

## 🏗️ Architecture

```mermaid
flowchart LR
  User["Browser<br/>Landing · Login · Dashboard"] --> Web["web · Next.js 16 App Router<br/>Vercel Services (Public)"]
  Web <-->|"Auth · RLS Reads · Signed Uploads"| Supa["Supabase<br/>Auth · Postgres · Storage"]
  Web -->|"POST /jobs (NDJSON stream)<br/>via WORKER_URL binding + after()"| Worker["worker · FastAPI + Docker<br/>FFmpeg + OpenCV (Private)"]
  Worker -->|"Nova-3 STT"| DG["Deepgram"]
  Worker -->|"Highlight JSON"| Gem["Google Gemini"]
  Worker -->|"Upload Shorts · Deduct Credits RPC"| Supa
  Web <-->|"Checkout & Signed Webhooks"| Pay["Dodo Payments (USD)<br/>Razorpay (INR / UPI)"]
```

---

## 🛠️ Tech Stack

| Layer | Technology |
|---|---|
| **Frontend & API** | Next.js 16 (App Router, Cache Components, `proxy.ts`), React 19, TypeScript, Tailwind CSS v4, Lucide Icons |
| **Video Worker** | Python 3.11, FastAPI, Uvicorn, Docker, FFmpeg, OpenCV, `yt-dlp`, `httpx` |
| **AI Pipeline** | Deepgram Nova-3 (STT) + Google Gemini Flash (structured highlight selection) |
| **Database, Auth & Storage** | Supabase (Postgres + RLS + RPCs, Email/Magic Link/Google OAuth, Storage `clips` & `uploads` buckets) |
| **Payments** | Dodo Payments (Global USD, Standard Webhooks) + Razorpay Subscriptions (India INR / UPI AutoPay, HMAC-SHA256) |
| **Hosting & CI** | Vercel Services (multi-service deployment) + GitHub Actions CI |

---

## 💎 Plans & Pricing

| Plan | Monthly Minutes | Global (USD) | India (INR · UPI AutoPay) | Watermark |
|---|---:|---:|---:|---|
| **Free** | 30 min *(one-time)* | $0 | ₹0 | Subtle `clippling` watermark |
| **Creator** | 180 min / mo | $19 / mo | ₹999 / mo | None |
| **Pro** ⭐ | 600 min / mo | $39 / mo | ₹2,499 / mo | None |
| **Agency** | 1,500 min / mo | $79 / mo | ₹4,999 / mo | None |

---

## 📂 Repository Structure

<details>
<summary>Click to expand full directory tree</summary>

```text
clippling/
├── vercel.json                      # Vercel Services config (public `web` + private `worker` container + WORKER_URL binding)
├── .github/workflows/ci.yml         # CI: web tests, next typegen, tsc, eslint, webpack build + worker unittest
├── supabase/migrations/
│   ├── 0000_baseline_schema.sql     # Baseline tables (`profiles`, `jobs`, `clips`, `credit_ledger`), RLS enablement & `clips` bucket
│   ├── 0001_web_mvp.sql             # Signup profile trigger, updated_at trigger, RLS policies, indexes, `uploads` bucket
│   ├── 0002_credits_rpc.sql         # Atomic & idempotent `deduct_job_credits` RPC (service_role only)
│   ├── 0003_billing_rpc.sql         # Atomic & idempotent `grant_subscription_credits` RPC (service_role only)
│   ├── 0004_table_grants.sql        # Data API table grants for `authenticated` & `service_role`
│   └── 0005_credit_reservations_and_partial_jobs.sql # Credit reservation/release/reconcile RPCs & partial-job columns
├── web/                             # Next.js 16 App Router
│   ├── src/
│   │   ├── proxy.ts                 # Session refresh & protected route redirects
│   │   ├── lib/                     # Supabase clients, RLS data layer, jobs, billing & webhook verifiers
│   │   └── app/
│   │       ├── page.tsx             # Landing page, interactive demo card & USD/INR pricing
│   │       ├── login/               # Magic link, Password & Google OAuth
│   │       ├── auth/                # `/auth/callback` & `/auth/signout`
│   │       ├── dashboard/           # Job form, style presets, live polling, Shorts gallery, Upgrade & Credit History modals
│   │       ├── terms/ & privacy/    # Legal pages
│   │       ├── robots.ts & sitemap.ts
│   │       └── api/                 # `/jobs`, `/uploads`, `/billing/checkout`, `/webhooks/dodo`, `/webhooks/razorpay`
│   └── tests/                       # 33 tests: unit, integration, security & regression (Node 24 native runner)
└── worker/                          # Python 3.11 + FastAPI + Docker
    ├── Dockerfile                   # Python 3.11-slim + Deno + ffmpeg + libgl1 + uvicorn
    ├── server.py                    # `/health`, `/jobs` (fail-closed auth, async & NDJSON streaming keep-alive)
    ├── pipeline/                    # `ingest`, `transcribe`, `highlight`, `cut`, `reframe`, `captions`, `storage`, `db`
    └── tests/                       # 31 tests: pipeline unit, real-FFmpeg cut alignment, server & FastAPI ASGI HTTP API
```

</details>

---

## ⚙️ Configuration & Environment Variables

### 1. Supabase Migrations (Reproducible From a Fresh Project)
Run the 6 idempotent SQL files in [supabase/migrations/](supabase/migrations/) in numerical order (`0000` → `0005`) in the Supabase SQL Editor (or via `supabase db push`):

1. `0000_baseline_schema.sql` — Creates `profiles`, `jobs`, `clips`, `credit_ledger`, enables RLS, and creates the public `clips` bucket.
2. `0001_web_mvp.sql` — Adds auth signup trigger, `updated_at` trigger, RLS read policies, indexes, and the private `uploads` bucket.
3. `0002_credits_rpc.sql` — Adds legacy `deduct_job_credits` RPC.
4. `0003_billing_rpc.sql` — Adds `grant_subscription_credits` RPC.
5. `0004_table_grants.sql` — Grants `SELECT` to `authenticated` and CRUD to `service_role`.
6. `0005_credit_reservations_and_partial_jobs.sql` — Adds job progress/reservation columns, balance/status constraints, and atomic `create_job_with_reservation`, `reserve_job_credits`, `release_job_reservation`, and `reconcile_job_credits` RPCs.

Then add `http://localhost:3000/auth/callback` and `https://<your-domain>/**` under **Authentication → URL Configuration**.

### 2. Environment Variables

<details>
<summary>Click to view all environment variables (Web, Worker, YouTube & Billing)</summary>

| Variable | Service | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Web | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Web | Supabase publishable (`sb_publishable_...`) or anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Web & Worker | Supabase secret (`sb_secret_...`) or service-role key |
| `SUPABASE_URL` | Worker | Supabase project URL |
| `SUPABASE_BUCKET` | Worker | Public Shorts bucket (default: `clips`) |
| `WORKER_URL` | Web *(local only)* | Local worker URL (`http://localhost:8000`). **Do not set on Vercel** — auto-injected via Services binding |
| `WORKER_SECRET` | Web & Worker | Shared Bearer token between `web` and `worker` |
| `DEEPGRAM_API_KEY` | Worker | Deepgram Nova-3 API key |
| `GEMINI_API_KEY` | Worker | Google Gemini API key |
| `YOUTUBE_COOKIES_B64` | Worker *(optional)* | Base64-encoded Netscape `cookies.txt` for cloud YouTube downloads |
| `DODO_PAYMENTS_API_KEY` | Web *(optional)* | Dodo Payments API key (USD) |
| `DODO_WEBHOOK_SECRET` | Web *(optional)* | Dodo Standard Webhooks signing secret (`whsec_...`) |
| `DODO_PRODUCT_CREATOR` / `_PRO` / `_AGENCY` | Web *(optional)* | Dodo Subscription product IDs (`pdt_...`) |
| `DODO_PAYMENTS_ENVIRONMENT` | Web *(optional)* | `test` or `live` |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Web *(optional)* | Razorpay API keys (INR / UPI AutoPay) |
| `RAZORPAY_WEBHOOK_SECRET` | Web *(optional)* | Razorpay webhook HMAC secret |
| `RAZORPAY_PLAN_CREATOR` / `_PRO` / `_AGENCY` | Web *(optional)* | Razorpay Subscription plan IDs (`plan_...`) |

</details>

---

## 💻 Local Development

**Prerequisites:** Node.js 24+, Python 3.11+, and `ffmpeg` on `PATH`.

```bash
# Terminal 1 — Python Video Worker (port 8000)
cd worker
python -m venv .venv
# Windows: .\.venv\Scripts\activate  |  macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
python -m uvicorn server:app --host 0.0.0.0 --port 8000 --reload
```

```bash
# Terminal 2 — Next.js Web App (port 3000)
cd web
npm install
npm run dev
```

Or run both services together with injected bindings from the repo root:
```bash
vercel dev
```

---

## 🧪 Testing & Quality Gates

All **64 automated tests** (zero external test framework dependencies) run locally and on every push via [.github/workflows/ci.yml](.github/workflows/ci.yml):

```bash
# Web: 33 unit, integration, security & regression tests + typecheck + lint + build
cd web
npm test
npx next typegen && npx tsc --noEmit
npx eslint src tests
npx next build --webpack

# Worker: 31 pipeline, FFmpeg cut-timing, server & FastAPI ASGI HTTP tests
cd worker
python -m unittest discover -s tests -v
```

---

## 🚀 Deploy on Vercel Services

[vercel.json](vercel.json) deploys `web` (Next.js, public) and `worker` (Docker container with FFmpeg + OpenCV, private) together as one atomic project with automatic `WORKER_URL` binding:

```bash
vercel login
vercel link
vercel deploy --prod
```

*(Optional)* Enable authenticated YouTube downloads in production:
```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("path\to\cookies.txt")) | vercel env add YOUTUBE_COOKIES_B64 production --force --sensitive
vercel deploy --prod --yes
```

---

<div align="center">
Built with Next.js, FastAPI, Supabase, Deepgram, Gemini & FFmpeg.
</div>
