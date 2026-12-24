-- =============================================================================
-- FinTrack — Migration optionnelle : synchronisation par opération (journal)
-- & table d'idempotence des paiements webhook.
-- Exécuter APRÈS fintrack-supabase.sql dans Supabase SQL Editor.
-- =============================================================================

-- 1. Journal d'opérations (remplace progressivement la synchro en bloc)
create table if not exists public.fintrack_operations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  client_op_id text not null,              -- clé d'idempotence générée côté client
  entity_type text not null,               -- 'entry' | 'note' | 'debt' | 'fixed' | 'reminder' | 'vehicle' | 'km' | 'setting'
  op_type text not null check (op_type in ('upsert', 'delete')),
  entity_id text not null,
  payload jsonb not null default '{}'::jsonb,
  client_created_at timestamptz not null default now(),
  server_created_at timestamptz not null default now(),
  unique (user_id, client_op_id)
);

create index if not exists fintrack_operations_user_seq_idx
  on public.fintrack_operations (user_id, server_created_at asc);

alter table public.fintrack_operations enable row level security;

-- Lecture : uniquement ses propres opérations
drop policy if exists "ft_ops_select_own" on public.fintrack_operations;
create policy "ft_ops_select_own"
  on public.fintrack_operations for select
  to authenticated
  using (auth.uid() = user_id);

-- Écriture : uniquement son propre compte ET essai/abonnement actif (réutilise fintrack_can_write())
drop policy if exists "ft_ops_insert_entitled" on public.fintrack_operations;
create policy "ft_ops_insert_entitled"
  on public.fintrack_operations for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and public.fintrack_can_write()
  );

-- Journal append-only : interdire modification et suppression directes
drop policy if exists "ft_ops_no_update" on public.fintrack_operations;
create policy "ft_ops_no_update"
  on public.fintrack_operations as restrictive for update
  to authenticated
  using (false);

drop policy if exists "ft_ops_no_delete" on public.fintrack_operations;
create policy "ft_ops_no_delete"
  on public.fintrack_operations as restrictive for delete
  to authenticated
  using (false);

-- 2. Table d'idempotence des paiements webhook (empêche les doubles activations)
create table if not exists public.fintrack_payment_events (
  event_id text primary key,
  provider text not null,
  user_id uuid references auth.users(id) on delete set null,
  plan text not null check (plan in ('monthly', 'quarterly', 'semiannual', 'annual')),
  amount_xaf integer not null check (amount_xaf > 0),
  raw_payload jsonb not null default '{}'::jsonb,
  processed_at timestamptz not null default now()
);

alter table public.fintrack_payment_events enable row level security;
-- Aucune politique client : accessible uniquement par service_role (Edge Function webhook).

-- 3. RPC sécurisée : activer/prolonger un abonnement payé (service_role uniquement)
create or replace function public.fintrack_grant_paid_plan(
  p_user_id uuid,
  p_plan text,
  p_days integer,
  p_event_id text,
  p_provider text,
  p_amount_xaf integer,
  p_raw jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_cur public.fintrack_subscriptions%rowtype;
  v_start timestamptz;
  v_end timestamptz;
begin
  if p_plan not in ('monthly', 'quarterly', 'semiannual', 'annual') or p_days <= 0 then
    raise exception 'invalid_plan';
  end if;

  -- Idempotence stricte par event_id
  insert into public.fintrack_payment_events (event_id, provider, user_id, plan, amount_xaf, raw_payload)
  values (p_event_id, p_provider, p_user_id, p_plan, p_amount_xaf, coalesce(p_raw, '{}'::jsonb))
  on conflict (event_id) do nothing;

  if not found then
    return jsonb_build_object('status', 'duplicate', 'event_id', p_event_id);
  end if;

  select * into v_cur
  from public.fintrack_subscriptions
  where user_id = p_user_id
  for update;

  if found and v_cur.expires_at is not null and v_cur.expires_at > v_now then
    v_start := coalesce(v_cur.started_at, v_now);
    v_end := v_cur.expires_at + make_interval(days => p_days);
  else
    v_start := v_now;
    v_end := v_now + make_interval(days => p_days);
  end if;

  insert into public.fintrack_subscriptions (user_id, plan, status, started_at, expires_at, trial_used, updated_at)
  values (p_user_id, p_plan, 'active', v_start, v_end, coalesce(v_cur.trial_used, false), v_now)
  on conflict (user_id) do update
    set plan = excluded.plan,
        status = 'active',
        started_at = excluded.started_at,
        expires_at = excluded.expires_at,
        trial_used = public.fintrack_subscriptions.trial_used or excluded.trial_used,
        updated_at = excluded.updated_at;

  return jsonb_build_object(
    'status', 'granted',
    'user_id', p_user_id,
    'plan', p_plan,
    'started_at', v_start,
    'expires_at', v_end
  );
end;
$$;

revoke all on function public.fintrack_grant_paid_plan(uuid, text, integer, text, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.fintrack_grant_paid_plan(uuid, text, integer, text, text, integer, jsonb) to service_role;
