-- =============================================================================
-- FinTrack AI — Migration additive (quotas serveur sécurisés)
-- Projet Supabase : cimzdqtwtdzbjqnddtlj
-- Exécuter APRÈS fintrack-supabase.sql dans Supabase > SQL Editor.
-- Ne modifie ni fintrack_data ni fintrack_subscriptions.
--
-- Règles de quotas validées :
--   - Essai gratuit (7 jours stricts) : 10 requêtes AU TOTAL sur toute la période d'essai.
--   - Abonnement payant ('active')    : 10 requêtes PAR JOUR (UTC).
--   - Compte expiré / sans droits     : 0 requête (mode consultation FinTrack intact).
-- =============================================================================

create table if not exists public.fintrack_ai_usage (
  user_id       uuid        not null references auth.users (id) on delete cascade,
  usage_date    date        not null default current_date,
  request_count integer     not null default 0 check (request_count >= 0),
  trial_count   integer     not null default 0 check (trial_count >= 0),
  updated_at    timestamptz not null default now(),
  primary key (user_id, usage_date)
);

-- Compatibilité si la table existait déjà sans trial_count
alter table public.fintrack_ai_usage
  add column if not exists trial_count integer not null default 0 check (trial_count >= 0);

create index if not exists fintrack_ai_usage_user_idx
  on public.fintrack_ai_usage (user_id, usage_date desc);

alter table public.fintrack_ai_usage enable row level security;

-- Lecture : uniquement sa propre consommation (jamais celle d'un autre compte)
drop policy if exists "ft_ai_usage_select_own" on public.fintrack_ai_usage;
create policy "ft_ai_usage_select_own"
  on public.fintrack_ai_usage for select
  to authenticated
  using (user_id = (select auth.uid()));

-- Aucune écriture directe côté client : les compteurs sont modifiés uniquement via RPC atomique.
revoke all on public.fintrack_ai_usage from anon;
revoke insert, update, delete, truncate on public.fintrack_ai_usage from authenticated;
grant  select                           on public.fintrack_ai_usage to   authenticated;

-- -----------------------------------------------------------------------------
-- RPC lecture seule : connaître le quota restant sans consommer de requête
-- -----------------------------------------------------------------------------
create or replace function public.fintrack_ai_quota_status(
  p_trial_total_limit integer default 10,
  p_paid_daily_limit  integer default 10
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid        uuid := auth.uid();
  s          public.fintrack_subscriptions%rowtype;
  t          timestamptz := now();
  v_today    date := (t at time zone 'utc')::date;
  v_used     integer := 0;
  v_limit    integer := 0;
  v_state    text := 'none';
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into s from public.fintrack_subscriptions where user_id = uid;

  if not found then
    v_state := 'none';
  elsif s.status = 'trial' and s.expires_at is not null and s.expires_at > t then
    v_state := 'trial';
    v_limit := greatest(0, p_trial_total_limit);
    select coalesce(sum(u.trial_count), 0)::integer into v_used
      from public.fintrack_ai_usage u
     where u.user_id = uid;
  elsif s.status = 'active' and s.expires_at is not null and s.expires_at > t then
    v_state := 'active';
    v_limit := greatest(0, p_paid_daily_limit);
    select coalesce(u.request_count, 0)::integer into v_used
      from public.fintrack_ai_usage u
     where u.user_id = uid and u.usage_date = v_today;
  else
    v_state := 'expired';
  end if;

  return jsonb_build_object(
    'state',     v_state,
    'scope',     case when v_state = 'trial' then 'trial_total' when v_state = 'active' then 'daily' else 'none' end,
    'used',      v_used,
    'limit',     v_limit,
    'remaining', greatest(0, v_limit - v_used),
    'allowed',   (v_state in ('trial', 'active') and v_used < v_limit)
  );
end;
$$;

revoke all     on function public.fintrack_ai_quota_status(integer, integer) from public, anon;
grant  execute on function public.fintrack_ai_quota_status(integer, integer) to authenticated;

-- -----------------------------------------------------------------------------
-- RPC atomique : vérifier l'abonnement ET consommer 1 requête IA (anti-concurrence)
-- -----------------------------------------------------------------------------
create or replace function public.fintrack_ai_consume_quota(
  p_trial_total_limit integer default 10,
  p_paid_daily_limit  integer default 10
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid        uuid := auth.uid();
  s          public.fintrack_subscriptions%rowtype;
  t          timestamptz := now();
  v_today    date := (t at time zone 'utc')::date;
  v_used     integer := 0;
  v_limit    integer := 0;
  v_state    text := 'none';
  v_is_trial boolean := false;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  -- Verrou transactionnel par utilisateur : empêche de dépasser le quota avec des clics simultanés.
  perform pg_advisory_xact_lock(hashtext('fintrack_ai:' || uid::text));

  select * into s from public.fintrack_subscriptions where user_id = uid;

  if not found then
    return jsonb_build_object(
      'allowed', false, 'reason', 'no_entitlement',
      'state', 'none', 'scope', 'none', 'used', 0, 'limit', 0, 'remaining', 0
    );
  end if;

  if s.status = 'trial' and s.expires_at is not null and s.expires_at > t then
    v_state := 'trial';
    v_is_trial := true;
    v_limit := greatest(0, p_trial_total_limit);
    select coalesce(sum(u.trial_count), 0)::integer into v_used
      from public.fintrack_ai_usage u
     where u.user_id = uid;

    if v_used >= v_limit then
      return jsonb_build_object(
        'allowed', false, 'reason', 'trial_quota_reached',
        'state', v_state, 'scope', 'trial_total', 'used', v_used, 'limit', v_limit, 'remaining', 0
      );
    end if;
  elsif s.status = 'active' and s.expires_at is not null and s.expires_at > t then
    v_state := 'active';
    v_limit := greatest(0, p_paid_daily_limit);
    select coalesce(u.request_count, 0)::integer into v_used
      from public.fintrack_ai_usage u
     where u.user_id = uid and u.usage_date = v_today;

    if v_used >= v_limit then
      return jsonb_build_object(
        'allowed', false, 'reason', 'daily_quota_reached',
        'state', v_state, 'scope', 'daily', 'used', v_used, 'limit', v_limit, 'remaining', 0
      );
    end if;
  else
    return jsonb_build_object(
      'allowed', false, 'reason', 'no_entitlement',
      'state', 'expired', 'scope', 'none', 'used', 0, 'limit', 0, 'remaining', 0
    );
  end if;

  insert into public.fintrack_ai_usage (user_id, usage_date, request_count, trial_count, updated_at)
  values (uid, v_today, case when v_is_trial then 0 else 1 end, case when v_is_trial then 1 else 0 end, t)
  on conflict (user_id, usage_date) do update
    set request_count = public.fintrack_ai_usage.request_count + case when v_is_trial then 0 else 1 end,
        trial_count   = public.fintrack_ai_usage.trial_count   + case when v_is_trial then 1 else 0 end,
        updated_at    = t;

  v_used := v_used + 1;

  return jsonb_build_object(
    'allowed',   true,
    'state',     v_state,
    'scope',     case when v_is_trial then 'trial_total' else 'daily' end,
    'used',      v_used,
    'limit',     v_limit,
    'remaining', greatest(0, v_limit - v_used)
  );
end;
$$;

revoke all     on function public.fintrack_ai_consume_quota(integer, integer) from public, anon;
grant  execute on function public.fintrack_ai_consume_quota(integer, integer) to authenticated;
