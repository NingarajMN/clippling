-- Clippling: Step 1 (web MVP) supporting SQL. Idempotent: safe to re-run in the Supabase SQL editor.

-- 1. Auto-create a profile (30 free minutes) for every new auth user.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Backfill profiles for users who signed up before the trigger existed.
insert into public.profiles (id, email)
select u.id, u.email from auth.users u
on conflict (id) do nothing;

-- 2. Keep jobs.updated_at fresh.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists jobs_touch_updated_at on public.jobs;
create trigger jobs_touch_updated_at
  before update on public.jobs
  for each row execute function public.touch_updated_at();

-- 3. Read-only RLS policies for signed-in users (writes go through the service role
--    in Next.js API routes and the worker, so no insert/update policies are granted).
drop policy if exists "profiles: read own" on public.profiles;
create policy "profiles: read own" on public.profiles
  for select to authenticated using (id = auth.uid());

drop policy if exists "jobs: read own" on public.jobs;
create policy "jobs: read own" on public.jobs
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "clips: read own" on public.clips;
create policy "clips: read own" on public.clips
  for select to authenticated using (
    exists (select 1 from public.jobs j where j.id = clips.job_id and j.user_id = auth.uid())
  );

drop policy if exists "credit_ledger: read own" on public.credit_ledger;
create policy "credit_ledger: read own" on public.credit_ledger
  for select to authenticated using (user_id = auth.uid());

-- 4. Helpful indexes for the dashboard queries.
create index if not exists jobs_user_created_idx on public.jobs (user_id, created_at desc);
create index if not exists jobs_user_status_idx on public.jobs (user_id, status);
create index if not exists clips_job_idx on public.clips (job_id);

-- 5. Private bucket for raw user uploads. The browser uploads via signed upload URLs
--    issued by /api/uploads, and the worker downloads via short-lived signed URLs,
--    so no storage RLS policies are required.
--    NOTE: Supabase Free caps uploads at 50 MB per file regardless of this limit.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'uploads', 'uploads', false, 524288000,
  array['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
