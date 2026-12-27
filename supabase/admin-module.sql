-- =====================================================================
--  FinTrack Pro — Module Administrateur sécurisé (RBAC côté serveur)
--  À exécuter dans : Supabase > SQL Editor
-- =====================================================================
--  Principe de sécurité :
--  - La table public.fintrack_admins ne peut JAMAIS être modifiée depuis le navigateur.
--  - Le sélecteur « Chauffeur / Administrateur » à la connexion n'accorde AUCUN droit :
--    seule la fonction RPC fintrack_admin_overview() vérifie côté serveur que
--    l'utilisateur authentifié (auth.uid()) figure bien dans fintrack_admins.
--  - Script rejouable sans supprimer ni modifier aucune donnée existante.
-- =====================================================================

create table if not exists public.fintrack_admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  email      text,
  role       text        not null default 'admin',
  is_active  boolean     not null default true,
  created_at timestamptz not null default now()
);

alter table public.fintrack_admins enable row level security;

drop policy if exists fintrack_admins_select_own on public.fintrack_admins;
create policy fintrack_admins_select_own on public.fintrack_admins
  for select to authenticated
  using (user_id = (select auth.uid()));

-- Aucune politique INSERT / UPDATE / DELETE : gestion uniquement via SQL Editor / serveur.

create or replace function public.fintrack_is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.fintrack_admins a
    where a.user_id = (select auth.uid())
      and a.is_active = true
  );
$$;

revoke all     on function public.fintrack_is_admin() from public, anon;
grant  execute on function public.fintrack_is_admin() to authenticated;

create or replace function public.fintrack_admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_has_push boolean := (to_regclass('public.fintrack_push_subscriptions') is not null);
  v_push_devices bigint := 0;
  v_result jsonb;
begin
  if not public.fintrack_is_admin() then
    raise exception 'ADMIN_ACCESS_DENIED' using errcode = '42501';
  end if;

  if v_has_push then
    execute 'select count(*) from public.fintrack_push_subscriptions where enabled = true'
      into v_push_devices;
  end if;

  with users_base as (
    select
      u.id as user_id,
      coalesce(u.email, '') as email,
      u.created_at,
      u.last_sign_in_at,
      coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', '') as full_name,
      coalesce(u.raw_user_meta_data->>'phone', '') as phone,
      d.updated_at as last_sync_at,
      d.payload,
      coalesce(s.status, 'none') as sub_status,
      s.plan as sub_plan,
      s.expires_at as sub_expires_at,
      coalesce(s.trial_used, false) as trial_used,
      (select count(*) from jsonb_array_elements(case when jsonb_typeof(d.payload->'entries') = 'array' then d.payload->'entries' else '[]'::jsonb end)) as entries_count,
      (select count(*) from jsonb_array_elements(case when jsonb_typeof(d.payload->'rm') = 'array' then d.payload->'rm' else '[]'::jsonb end)) as reminders_count,
      (select count(*) from jsonb_array_elements(case when jsonb_typeof(d.payload->'dt') = 'array' then d.payload->'dt' else '[]'::jsonb end)) as debts_count,
      (select count(*) from jsonb_array_elements(case when jsonb_typeof(d.payload->'vehicle') = 'array' then d.payload->'vehicle' else '[]'::jsonb end)) as vehicle_logs_count,
      coalesce((
        select sum(
          case
            when (e->>'t') in ('r', 'h', 'p', 'o') then greatest(0, coalesce(nullif(e->>'amt', '')::numeric, nullif(e->>'pc', '')::numeric, 0))
            when (e->>'t') = 'y' then greatest(0, coalesce(nullif(e->>'rev', '')::numeric, nullif(e->>'amt', '')::numeric, 0))
            else 0
          end
        )
        from jsonb_array_elements(case when jsonb_typeof(d.payload->'entries') = 'array' then d.payload->'entries' else '[]'::jsonb end) e
      ), 0) as total_revenue,
      coalesce((
        select sum(
          case
            when (e->>'t') = 'd' then greatest(0, coalesce(nullif(e->>'amt', '')::numeric, 0))
            else 0
          end
        )
        from jsonb_array_elements(case when jsonb_typeof(d.payload->'entries') = 'array' then d.payload->'entries' else '[]'::jsonb end) e
      ), 0) as total_expenses,
      coalesce(d.payload->'settings'->>'city', '') as city,
      coalesce(d.payload->'settings'->>'country', '') as country,
      coalesce(d.payload->'settings'->>'activity', d.payload->'settings'->>'mainActivity', '') as activity
    from auth.users u
    left join public.fintrack_data d on d.user_id = u.id
    left join public.fintrack_subscriptions s on s.user_id = u.id
  ),
  enriched as (
    select
      user_id,
      email,
      full_name,
      phone,
      city,
      country,
      activity,
      created_at,
      last_sign_in_at,
      last_sync_at,
      case
        when sub_status = 'active' and (sub_expires_at is null or sub_expires_at > v_now) then 'active'
        when sub_status = 'trial' and sub_expires_at is not null and sub_expires_at > v_now then 'trial'
        when sub_status in ('active', 'trial') and sub_expires_at is not null and sub_expires_at <= v_now then 'expired'
        else 'none'
      end as effective_status,
      sub_plan,
      sub_expires_at,
      trial_used,
      entries_count,
      reminders_count,
      debts_count,
      vehicle_logs_count,
      total_revenue,
      total_expenses,
      exists(select 1 from public.fintrack_admins a where a.user_id = users_base.user_id and a.is_active = true) as is_admin
    from users_base
  )
  select jsonb_build_object(
    'generated_at', v_now,
    'kpis', jsonb_build_object(
      'total_users', (select count(*) from enriched),
      'active_7d', (select count(*) from enriched where coalesce(last_sync_at, last_sign_in_at) >= v_now - interval '7 days'),
      'active_30d', (select count(*) from enriched where coalesce(last_sync_at, last_sign_in_at) >= v_now - interval '30 days'),
      'new_7d', (select count(*) from enriched where created_at >= v_now - interval '7 days'),
      'sub_active', (select count(*) from enriched where effective_status = 'active'),
      'sub_trial', (select count(*) from enriched where effective_status = 'trial'),
      'sub_expired', (select count(*) from enriched where effective_status = 'expired'),
      'sub_none', (select count(*) from enriched where effective_status = 'none'),
      'expiring_7d', (select count(*) from enriched where effective_status in ('active', 'trial') and sub_expires_at is not null and sub_expires_at <= v_now + interval '7 days'),
      'total_entries', (select coalesce(sum(entries_count), 0) from enriched),
      'total_reminders', (select coalesce(sum(reminders_count), 0) from enriched),
      'total_debts', (select coalesce(sum(debts_count), 0) from enriched),
      'total_vehicle_logs', (select coalesce(sum(vehicle_logs_count), 0) from enriched),
      'total_revenue', (select coalesce(sum(total_revenue), 0) from enriched),
      'total_expenses', (select coalesce(sum(total_expenses), 0) from enriched),
      'push_devices', v_push_devices
    ),
    'users', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', user_id,
        'email', email,
        'full_name', full_name,
        'phone', phone,
        'city', city,
        'country', country,
        'activity', activity,
        'created_at', created_at,
        'last_sign_in_at', last_sign_in_at,
        'last_sync_at', last_sync_at,
        'effective_status', effective_status,
        'sub_plan', sub_plan,
        'sub_expires_at', sub_expires_at,
        'trial_used', trial_used,
        'entries_count', entries_count,
        'reminders_count', reminders_count,
        'debts_count', debts_count,
        'vehicle_logs_count', vehicle_logs_count,
        'total_revenue', total_revenue,
        'total_expenses', total_expenses,
        'is_admin', is_admin
      ) order by coalesce(last_sync_at, last_sign_in_at, created_at) desc)
      from (select * from enriched order by coalesce(last_sync_at, last_sign_in_at, created_at) desc limit 250) t
    ), '[]'::jsonb),
    'recent_activity', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', user_id,
        'email', email,
        'full_name', full_name,
        'event_type', case when last_sync_at is not null and (last_sign_in_at is null or last_sync_at >= last_sign_in_at) then 'sync' else 'signup' end,
        'event_at', coalesce(last_sync_at, created_at),
        'entries_count', entries_count,
        'effective_status', effective_status
      ) order by coalesce(last_sync_at, created_at) desc)
      from (select * from enriched order by coalesce(last_sync_at, created_at) desc limit 30) r
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

revoke all     on function public.fintrack_admin_overview() from public, anon;
grant  execute on function public.fintrack_admin_overview() to authenticated;

-- ---------------------------------------------------------------------
-- NOTE : le script complet additif (rôles owner/admin/support, 2FA,
-- parrainage Option A, dépenses, messagerie, consentements) est dans
-- /fintrack-admin.sql à la racine du projet.
-- ---------------------------------------------------------------------
-- insert into public.fintrack_admins (user_id, email, role)
-- select id, email, 'owner'
-- from auth.users
-- where lower(email) = lower('lionelngidjo@gmail.com')
-- on conflict (user_id) do update set is_active = true, role = excluded.role;
