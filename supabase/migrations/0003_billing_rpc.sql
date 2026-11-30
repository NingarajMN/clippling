-- Clippling: Step 2B — Atomic, idempotent subscription credit grant RPC.
-- Uses credit_ledger.webhook_event_id (UNIQUE) so duplicate Dodo/Razorpay webhooks
-- can never double-credit a user. Callable ONLY by service_role.

create or replace function public.grant_subscription_credits(
  p_user_id uuid,
  p_plan_tier text,
  p_minutes integer,
  p_webhook_event_id text,
  p_customer_id text default null,
  p_reason text default 'subscription_renewal'
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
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
  values (p_user_id, p_minutes, coalesce(p_reason, 'subscription_renewal'), p_webhook_event_id)
  on conflict (webhook_event_id) do nothing
  returning id into v_inserted;

  if v_inserted is not null then
    update public.profiles
    set plan_tier = p_plan_tier,
        credits_remaining = credits_remaining + p_minutes,
        payment_customer_id = coalesce(p_customer_id, payment_customer_id)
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

revoke execute on function public.grant_subscription_credits(uuid, text, integer, text, text, text)
  from public, anon, authenticated;
grant execute on function public.grant_subscription_credits(uuid, text, integer, text, text, text)
  to service_role;
