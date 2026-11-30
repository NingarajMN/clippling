-- Clippling: Step 2A — Atomic, idempotent credit deduction RPC for the worker.
-- Safe to re-run. Callable ONLY by service_role (never anon/authenticated).

create or replace function public.deduct_job_credits(
  p_user_id uuid,
  p_job_id text,
  p_minutes integer
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event_id text := 'job:' || p_job_id;
  v_inserted uuid;
  v_remaining integer;
begin
  if p_minutes is null or p_minutes <= 0 then
    select credits_remaining into v_remaining
    from public.profiles
    where id = p_user_id;
    return coalesce(v_remaining, 0);
  end if;

  insert into public.credit_ledger (user_id, delta_minutes, reason, webhook_event_id)
  values (p_user_id, -p_minutes, 'job_usage', v_event_id)
  on conflict (webhook_event_id) do nothing
  returning id into v_inserted;

  if v_inserted is not null then
    update public.profiles
    set credits_remaining = greatest(0, credits_remaining - p_minutes)
    where id = p_user_id
    returning credits_remaining into v_remaining;
  else
    select credits_remaining into v_remaining
    from public.profiles
    where id = p_user_id;
  end if;

  return coalesce(v_remaining, 0);
end;
$$;

revoke execute on function public.deduct_job_credits(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.deduct_job_credits(uuid, text, integer) to service_role;
