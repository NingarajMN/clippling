-- Clippling: Grant Data API table privileges to authenticated (read-only via RLS)
-- and service_role (full CRUD for server-side Next.js API routes & Python worker).

grant usage on schema public to authenticated, service_role;

grant select
  on public.profiles, public.jobs, public.clips, public.credit_ledger
  to authenticated;

grant select, insert, update, delete
  on public.profiles, public.jobs, public.clips, public.credit_ledger
  to service_role;
