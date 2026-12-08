-- Clippling: Baseline schema for a fresh Supabase project.
-- Run migrations in order (0000 -> 0005) in the Supabase SQL Editor or via `supabase db push`.
-- Idempotent: safe to re-run against an existing project.

create extension if not exists pgcrypto;

-- 1. User profiles (1:1 with auth.users). New accounts start with 30 free minutes.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  plan_tier text not null default 'free',
  credits_remaining integer not null default 30 constraint profiles_credits_non_negative check (credits_remaining >= 0),
  payment_customer_id text,
  created_at timestamptz not null default now()
);

-- 2. Clipping jobs submitted from the web dashboard.
create table if not exists public.jobs (
  id text primary key,
  user_id uuid references public.profiles(id) on delete cascade,
  source_type text not null default 'youtube',
  source_url text not null,
  title text,
  duration_sec double precision,
  status text not null default 'queued',
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Rendered 9:16 vertical clips belonging to a job.
create table if not exists public.clips (
  id uuid primary key default gen_random_uuid(),
  job_id text not null references public.jobs(id) on delete cascade,
  title text not null,
  virality_score integer,
  hook_reason text,
  start_sec double precision not null,
  end_sec double precision not null,
  duration_sec double precision not null,
  video_url text not null,
  words_json jsonb,
  created_at timestamptz not null default now()
);

-- 4. Immutable minute-credit audit ledger (unique webhook_event_id guarantees idempotency).
create table if not exists public.credit_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  delta_minutes integer not null,
  reason text not null,
  webhook_event_id text unique,
  created_at timestamptz not null default now()
);

-- 5. Enforce Row Level Security on every application table.
alter table public.profiles enable row level security;
alter table public.jobs enable row level security;
alter table public.clips enable row level security;
alter table public.credit_ledger enable row level security;

-- 6. Public Storage bucket for rendered Shorts (the private `uploads` bucket is created in 0001).
insert into storage.buckets (id, name, public)
values ('clips', 'clips', true)
on conflict (id) do update
  set public = excluded.public;
