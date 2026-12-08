-- Clippling: Atomic credit reservations, idempotent refunds/reconciliation, and partial-job tracking.
-- Safe to re-run. All RPCs are callable ONLY by service_role (never anon/authenticated).

-- 1. Extend public.jobs with clip progress & credit-reservation tracking columns.
alter table public.jobs
  add column if not exists requested_clips integer not null default 5,
  add column if not exists completed_clips integer not null default 0,
  add column if not exists reserved_minutes integer not null default 0,
  add column if not exists credits_charged integer not null default 0,
  add column if not exists reservation_status text not null default 'none';

-- 2. Enforce non-negative balances and valid job/reservation states (idempotent constraint guards).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_credits_non_negative'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_credits_non_negative check (credits_remaining >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'jobs_status_valid'
      and conrelid = 'public.jobs'::regclass
  ) then
    alter table public.jobs
      add constraint jobs_status_valid check (status in ('queued', 'processing', 'done', 'partial', 'failed'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'jobs_reservation_status_valid'
      and conrelid = 'public.jobs'::regclass
  ) then
    alter table public.jobs
      add constraint jobs_reservation_status_valid check (reservation_status in ('none', 'reserved', 'settled', 'released'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'jobs_reserved_minutes_non_negative'
      and conrelid = 'public.jobs'::regclass
  ) then
    alter table public.jobs
      add constraint jobs_reserved_minutes_non_negative check (reserved_minutes >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'jobs_credits_charged_non_negative'
      and conrelid = 'public.jobs'::regclass
  ) then
    alter table public.jobs
      add constraint jobs_credits_charged_non_negative check (credits_charged >= 0);
  end if;
end;
$$;

-- 3. Atomically reap stale orphaned jobs (e.g. after an abrupt container SIGKILL) for a user,
--    releasing each orphaned reservation at most once via 'job:<id>:release'.
create or replace function public.reap_stale_job_reservations(
  p_user_id uuid,
  p_stale_after_minutes integer default 15
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_stale public.jobs%rowtype;
  v_cutoff timestamptz := now() - make_interval(mins => greatest(coalesce(p_stale_after_minutes, 15), 1));
  v_reaped integer := 0;
  v_total_refunded integer := 0;
  v_remaining integer;
  v_inserted uuid;
begin
  select * into v_profile
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'profile_not_found');
  end if;

  v_remaining := v_profile.credits_remaining;

  for v_stale in
    select *
    from public.jobs
    where user_id = p_user_id
      and status in ('queued', 'processing')
      and updated_at < v_cutoff
    for update
  loop
    if v_stale.reservation_status = 'reserved' and coalesce(v_stale.reserved_minutes, 0) > 0 then
      insert into public.credit_ledger (user_id, delta_minutes, reason, webhook_event_id)
      values (p_user_id, v_stale.reserved_minutes, 'job_refund', 'job:' || v_stale.id || ':release')
      on conflict (webhook_event_id) do nothing
      returning id into v_inserted;

      if v_inserted is not null then
        update public.profiles
        set credits_remaining = credits_remaining + v_stale.reserved_minutes
        where id = p_user_id
        returning credits_remaining into v_remaining;
        v_total_refunded := v_total_refunded + v_stale.reserved_minutes;
      end if;
    end if;

    update public.jobs
    set status = 'failed',
        reservation_status = case when reservation_status = 'reserved' then 'released' else reservation_status end,
        reserved_minutes = 0,
        credits_charged = 0,
        error_message = coalesce(error_message, 'Job timed out unexpectedly. Reserved minutes were refunded.')
    where id = v_stale.id;

    v_reaped := v_reaped + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'reaped_jobs', v_reaped,
    'refunded_minutes', v_total_refunded,
    'credits_remaining', v_remaining
  );
end;
$$;

-- 4. Atomically check active-job cap & credits, reserve estimated minutes, and insert the queued job.
--    Locks public.profiles FOR UPDATE so concurrent job submissions for the same user cannot overspend.
create or replace function public.create_job_with_reservation(
  p_user_id uuid,
  p_job_id text,
  p_source_type text,
  p_source_url text,
  p_title text default null,
  p_requested_clips integer default 5,
  p_reserved_minutes integer default 1,
  p_max_active_jobs integer default 3
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_active_jobs integer;
  v_requested integer := least(greatest(coalesce(p_requested_clips, 5), 1), 10);
  v_reserved integer := greatest(coalesce(p_reserved_minutes, 1), 1);
  v_max_active integer := greatest(coalesce(p_max_active_jobs, 3), 1);
  v_remaining integer;
  v_event_id text := 'job:' || p_job_id || ':reserve';
  v_inserted uuid;
begin
  -- Reap any stale (>15 min) orphaned jobs for this user under the profile row lock first.
  perform public.reap_stale_job_reservations(p_user_id, 15);

  select * into v_profile
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'profile_not_found');
  end if;

  select count(*)::integer into v_active_jobs
  from public.jobs
  where user_id = p_user_id
    and status in ('queued', 'processing');

  if v_active_jobs >= v_max_active then
    return jsonb_build_object(
      'ok', false,
      'error', 'too_many_active_jobs',
      'active_jobs', v_active_jobs,
      'credits_remaining', v_profile.credits_remaining
    );
  end if;

  if v_profile.credits_remaining < v_reserved then
    return jsonb_build_object(
      'ok', false,
      'error', 'insufficient_credits',
      'credits_remaining', v_profile.credits_remaining,
      'required_minutes', v_reserved
    );
  end if;

  insert into public.credit_ledger (user_id, delta_minutes, reason, webhook_event_id)
  values (p_user_id, -v_reserved, 'job_reservation', v_event_id)
  on conflict (webhook_event_id) do nothing
  returning id into v_inserted;

  if v_inserted is null then
    return jsonb_build_object(
      'ok', false,
      'error', 'duplicate_job',
      'credits_remaining', v_profile.credits_remaining
    );
  end if;

  update public.profiles
  set credits_remaining = credits_remaining - v_reserved
  where id = p_user_id
  returning credits_remaining into v_remaining;

  insert into public.jobs (
    id,
    user_id,
    source_type,
    source_url,
    title,
    status,
    requested_clips,
    completed_clips,
    reserved_minutes,
    credits_charged,
    reservation_status
  )
  values (
    p_job_id,
    p_user_id,
    coalesce(p_source_type, 'youtube'),
    p_source_url,
    p_title,
    'queued',
    v_requested,
    0,
    v_reserved,
    0,
    'reserved'
  );

  return jsonb_build_object(
    'ok', true,
    'job_id', p_job_id,
    'reserved_minutes', v_reserved,
    'credits_remaining', v_remaining
  );
end;
$$;

-- 4. Atomically adjust a job's reservation once exact source duration is known (before expensive work).
--    Rejects with insufficient_credits if the user lacks enough balance for the full source duration.
create or replace function public.reserve_job_credits(
  p_user_id uuid,
  p_job_id text,
  p_target_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_job public.jobs%rowtype;
  v_target integer := greatest(coalesce(p_target_minutes, 1), 1);
  v_current integer;
  v_delta integer;
  v_remaining integer;
begin
  -- Always lock profiles before jobs to prevent deadlocks across RPCs.
  select * into v_profile
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'profile_not_found');
  end if;

  select * into v_job
  from public.jobs
  where id = p_job_id
    and user_id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'job_not_found');
  end if;

  if v_job.reservation_status in ('settled', 'released') then
    return jsonb_build_object(
      'ok', false,
      'error', 'already_finalized',
      'credits_remaining', v_profile.credits_remaining
    );
  end if;

  v_current := case
    when v_job.reservation_status = 'reserved' then greatest(0, coalesce(v_job.reserved_minutes, 0))
    else 0
  end;
  v_delta := v_target - v_current;

  if v_delta = 0 then
    if v_job.reservation_status <> 'reserved' then
      update public.jobs
      set reserved_minutes = v_target, reservation_status = 'reserved'
      where id = p_job_id;
    end if;
    return jsonb_build_object(
      'ok', true,
      'reserved_minutes', v_target,
      'credits_remaining', v_profile.credits_remaining
    );
  end if;

  if v_delta > 0 then
    if v_profile.credits_remaining < v_delta then
      return jsonb_build_object(
        'ok', false,
        'error', 'insufficient_credits',
        'credits_remaining', v_profile.credits_remaining,
        'available_minutes', v_profile.credits_remaining + v_current,
        'required_minutes', v_target
      );
    end if;

    update public.profiles
    set credits_remaining = credits_remaining - v_delta
    where id = p_user_id
    returning credits_remaining into v_remaining;

    insert into public.credit_ledger (user_id, delta_minutes, reason, webhook_event_id)
    values (p_user_id, -v_delta, 'job_reservation_adjust', null);
  else
    update public.profiles
    set credits_remaining = credits_remaining + (-v_delta)
    where id = p_user_id
    returning credits_remaining into v_remaining;

    insert into public.credit_ledger (user_id, delta_minutes, reason, webhook_event_id)
    values (p_user_id, -v_delta, 'job_reservation_adjust', null);
  end if;

  update public.jobs
  set reserved_minutes = v_target,
      reservation_status = 'reserved'
  where id = p_job_id;

  return jsonb_build_object(
    'ok', true,
    'reserved_minutes', v_target,
    'credits_remaining', v_remaining
  );
end;
$$;

-- 5. Release/refund a failed job's reservation exactly once (idempotent).
create or replace function public.release_job_reservation(
  p_user_id uuid,
  p_job_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_job public.jobs%rowtype;
  v_refund integer;
  v_remaining integer;
  v_event_id text := 'job:' || p_job_id || ':release';
  v_inserted uuid;
begin
  select * into v_profile
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'profile_not_found');
  end if;

  select * into v_job
  from public.jobs
  where id = p_job_id
    and user_id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'job_not_found');
  end if;

  if v_job.reservation_status <> 'reserved' then
    return jsonb_build_object(
      'ok', true,
      'already_released', true,
      'refunded_minutes', 0,
      'credits_remaining', v_profile.credits_remaining
    );
  end if;

  v_refund := greatest(0, coalesce(v_job.reserved_minutes, 0));
  v_remaining := v_profile.credits_remaining;

  if v_refund > 0 then
    insert into public.credit_ledger (user_id, delta_minutes, reason, webhook_event_id)
    values (p_user_id, v_refund, 'job_refund', v_event_id)
    on conflict (webhook_event_id) do nothing
    returning id into v_inserted;

    if v_inserted is not null then
      update public.profiles
      set credits_remaining = credits_remaining + v_refund
      where id = p_user_id
      returning credits_remaining into v_remaining;
    else
      v_refund := 0;
    end if;
  end if;

  update public.jobs
  set reservation_status = 'released',
      reserved_minutes = 0,
      credits_charged = 0
  where id = p_job_id;

  return jsonb_build_object(
    'ok', true,
    'already_released', false,
    'refunded_minutes', v_refund,
    'credits_remaining', v_remaining
  );
end;
$$;

-- 6. Reconcile a job's reservation against final billable minutes on completion/partial completion.
--    Idempotent (runs once) and never allows credits_remaining to fall below zero.
create or replace function public.reconcile_job_credits(
  p_user_id uuid,
  p_job_id text,
  p_final_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_job public.jobs%rowtype;
  v_reserved integer;
  v_target integer := greatest(0, coalesce(p_final_minutes, 0));
  v_diff integer;
  v_extra integer;
  v_refund integer := 0;
  v_charged integer;
  v_remaining integer;
  v_event_id text := 'job:' || p_job_id || ':settle';
  v_inserted uuid;
begin
  select * into v_profile
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'profile_not_found');
  end if;

  select * into v_job
  from public.jobs
  where id = p_job_id
    and user_id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'job_not_found');
  end if;

  if v_job.reservation_status in ('settled', 'released') then
    return jsonb_build_object(
      'ok', true,
      'already_settled', true,
      'charged_minutes', v_job.credits_charged,
      'refunded_minutes', 0,
      'credits_remaining', v_profile.credits_remaining
    );
  end if;

  v_reserved := case
    when v_job.reservation_status = 'reserved' then greatest(0, coalesce(v_job.reserved_minutes, 0))
    else 0
  end;
  v_diff := v_target - v_reserved;
  v_remaining := v_profile.credits_remaining;
  v_charged := v_reserved;

  if v_diff > 0 then
    v_extra := least(v_profile.credits_remaining, v_diff);
    v_charged := v_reserved + v_extra;

    if v_extra > 0 then
      insert into public.credit_ledger (user_id, delta_minutes, reason, webhook_event_id)
      values (p_user_id, -v_extra, 'job_reconcile', v_event_id)
      on conflict (webhook_event_id) do nothing
      returning id into v_inserted;

      if v_inserted is not null then
        update public.profiles
        set credits_remaining = greatest(0, credits_remaining - v_extra)
        where id = p_user_id
        returning credits_remaining into v_remaining;
      end if;
    end if;
  elsif v_diff < 0 then
    v_refund := -v_diff;
    v_charged := v_target;

    insert into public.credit_ledger (user_id, delta_minutes, reason, webhook_event_id)
    values (p_user_id, v_refund, 'job_refund', v_event_id)
    on conflict (webhook_event_id) do nothing
    returning id into v_inserted;

    if v_inserted is not null then
      update public.profiles
      set credits_remaining = credits_remaining + v_refund
      where id = p_user_id
      returning credits_remaining into v_remaining;
    else
      v_refund := 0;
    end if;
  end if;

  update public.jobs
  set reservation_status = 'settled',
      credits_charged = v_charged
  where id = p_job_id;

  return jsonb_build_object(
    'ok', true,
    'already_settled', false,
    'charged_minutes', v_charged,
    'refunded_minutes', v_refund,
    'credits_remaining', v_remaining
  );
end;
$$;

revoke execute on function public.reap_stale_job_reservations(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.reap_stale_job_reservations(uuid, integer)
  to service_role;

revoke execute on function public.create_job_with_reservation(uuid, text, text, text, text, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.create_job_with_reservation(uuid, text, text, text, text, integer, integer, integer)
  to service_role;

revoke execute on function public.reserve_job_credits(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.reserve_job_credits(uuid, text, integer)
  to service_role;

revoke execute on function public.release_job_reservation(uuid, text)
  from public, anon, authenticated;
grant execute on function public.release_job_reservation(uuid, text)
  to service_role;

revoke execute on function public.reconcile_job_credits(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.reconcile_job_credits(uuid, text, integer)
  to service_role;
