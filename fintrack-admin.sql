-- =====================================================================
--  FinTrack Pro — Administration, Parrainage (Option A), Messagerie,
--                 Dépenses/Bénéfice, Consentements & Sécurité (RLS)
--  Projet Supabase : cimzdqtwtdzbjqnddtlj
--  Propriétaire initial (owner) : Lionel NGIDJO (lionelngidjo@gmail.com)
-- =====================================================================
--
--  CARACTÉRISTIQUES :
--  - 100 % ADDITIF et REJOUABLE (aucun DROP TABLE, aucune perte de données).
--  - Compatible avec les tables déjà présentes :
--      fintrack_data, fintrack_subscriptions, fintrack_operations,
--      fintrack_payment_events, fintrack_ai_usage, fintrack_push_subscriptions.
--  - Conserve intactes les données existantes et la clé locale KEY = "vtc_proto_v1".
--  - Aucune clé service_role côté client. Les suppressions définitives de compte
--    passent par l'Edge Function : supabase/functions/fintrack-admin-actions.
--  - Les blocages (suspendu / banni) sont appliqués côté serveur dans
--    public.fintrack_can_write() et bloquent toute écriture même via la console.
--
--  MISE EN PLACE (dans Supabase > SQL Editor) :
--  1. Exécuter tout ce fichier.
--  2. Exécuter UNE SEULE FOIS la commande de promotion du owner située en bas
--     du fichier (pour lionelngidjo@gmail.com).
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 1. RÔLES ADMINISTRATEURS & DOUBLE AUTHENTIFICATION (2FA TOTP / aal2)
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_admins (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  email         text,
  role          text        not null default 'admin',
  is_active     boolean     not null default true,
  added_by      uuid        references auth.users (id) on delete set null,
  revoked_by    uuid        references auth.users (id) on delete set null,
  revoked_at    timestamptz,
  revoke_reason text,
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

alter table public.fintrack_admins add column if not exists email         text;
alter table public.fintrack_admins add column if not exists role          text        not null default 'admin';
alter table public.fintrack_admins add column if not exists is_active     boolean     not null default true;
alter table public.fintrack_admins add column if not exists added_by      uuid        references auth.users (id) on delete set null;
alter table public.fintrack_admins add column if not exists revoked_by    uuid        references auth.users (id) on delete set null;
alter table public.fintrack_admins add column if not exists revoked_at    timestamptz;
alter table public.fintrack_admins add column if not exists revoke_reason text;
alter table public.fintrack_admins add column if not exists notes         text;
alter table public.fintrack_admins add column if not exists created_at    timestamptz not null default now();
alter table public.fintrack_admins add column if not exists updated_at    timestamptz not null default now();

-- Harmonise un éventuel ancien rôle 'super_admin' vers 'owner' sans perte
update public.fintrack_admins set role = 'owner' where role = 'super_admin';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'fintrack_admins_role_check'
      and conrelid = 'public.fintrack_admins'::regclass
  ) then
    alter table public.fintrack_admins
      add constraint fintrack_admins_role_check
      check (role in ('owner', 'admin', 'support'));
  end if;
end $$;

alter table public.fintrack_admins enable row level security;
revoke all on public.fintrack_admins from anon;
revoke insert, update, delete, truncate on public.fintrack_admins from authenticated;
grant select on public.fintrack_admins to authenticated;

create or replace function public.fintrack_admin_role(p_user_id uuid default auth.uid())
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select a.role
  from public.fintrack_admins a
  where a.user_id = p_user_id
    and a.is_active = true
  limit 1;
$$;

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
      and a.role in ('owner', 'admin', 'support')
  );
$$;

create or replace function public.fintrack_is_owner()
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
      and a.role = 'owner'
  );
$$;

create or replace function public.fintrack_is_manager()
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
      and a.role in ('owner', 'admin')
  );
$$;

-- Vérifie si l'utilisateur courant a déjà activé un facteur 2FA (Google Authenticator)
create or replace function public.fintrack_has_mfa_enrolled(p_user_id uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.mfa_factors f
    where f.user_id = p_user_id
      and f.status = 'verified'
  );
$$;

-- Retourne true si la session courante est validée en aal2 (2FA)
create or replace function public.fintrack_is_aal2()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((auth.jwt() ->> 'aal'), 'aal1') = 'aal2';
$$;

-- Règle anti-blocage : si un admin a déjà configuré Google Authenticator,
-- le serveur exige obligatoirement une session aal2.
create or replace function public.fintrack_admin_aal2_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.fintrack_is_admin()
     and (not public.fintrack_has_mfa_enrolled(auth.uid()) or public.fintrack_is_aal2());
$$;

revoke all on function public.fintrack_admin_role(uuid)       from public, anon;
revoke all on function public.fintrack_is_admin()             from public, anon;
revoke all on function public.fintrack_is_owner()             from public, anon;
revoke all on function public.fintrack_is_manager()           from public, anon;
revoke all on function public.fintrack_has_mfa_enrolled(uuid) from public, anon;
revoke all on function public.fintrack_is_aal2()              from public, anon;
revoke all on function public.fintrack_admin_aal2_ok()        from public, anon;

grant execute on function public.fintrack_admin_role(uuid)       to authenticated;
grant execute on function public.fintrack_is_admin()             to authenticated;
grant execute on function public.fintrack_is_owner()             to authenticated;
grant execute on function public.fintrack_is_manager()           to authenticated;
grant execute on function public.fintrack_has_mfa_enrolled(uuid) to authenticated;
grant execute on function public.fintrack_is_aal2()              to authenticated;
grant execute on function public.fintrack_admin_aal2_ok()        to authenticated;

drop policy if exists fintrack_admins_select_own on public.fintrack_admins;
drop policy if exists fintrack_admins_select_policy on public.fintrack_admins;
create policy fintrack_admins_select_policy on public.fintrack_admins
  for select to authenticated
  using (user_id = (select auth.uid()) or public.fintrack_is_owner());


-- ---------------------------------------------------------------------
-- 2. JOURNAL D'AUDIT IMMUABLE (toute action et consultation admin)
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_admin_audit_log (
  id             uuid primary key default gen_random_uuid(),
  actor_id       uuid        references auth.users (id) on delete set null,
  actor_role     text,
  action         text        not null,
  target_type    text,
  target_id      text,
  target_user_id uuid        references auth.users (id) on delete set null,
  reason         text,
  meta           jsonb       not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);

create index if not exists idx_ft_audit_created_at on public.fintrack_admin_audit_log (created_at desc);
create index if not exists idx_ft_audit_target_user on public.fintrack_admin_audit_log (target_user_id, created_at desc);

alter table public.fintrack_admin_audit_log enable row level security;
revoke all on public.fintrack_admin_audit_log from anon;
revoke insert, update, delete, truncate on public.fintrack_admin_audit_log from authenticated;
grant select on public.fintrack_admin_audit_log to authenticated;

drop policy if exists ft_audit_select_owner_or_self on public.fintrack_admin_audit_log;
create policy ft_audit_select_owner_or_self on public.fintrack_admin_audit_log
  for select to authenticated
  using (
    public.fintrack_is_owner()
    or (public.fintrack_is_manager() and actor_id = (select auth.uid()))
  );

drop policy if exists ft_audit_no_update on public.fintrack_admin_audit_log;
create policy ft_audit_no_update on public.fintrack_admin_audit_log
  as restrictive for update to authenticated using (false);

drop policy if exists ft_audit_no_delete on public.fintrack_admin_audit_log;
create policy ft_audit_no_delete on public.fintrack_admin_audit_log
  as restrictive for delete to authenticated using (false);

create or replace function public.fintrack_log_audit(
  p_action         text,
  p_target_type    text default null,
  p_target_id      text default null,
  p_target_user_id uuid default null,
  p_reason         text default null,
  p_meta           jsonb default '{}'::jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  insert into public.fintrack_admin_audit_log
    (actor_id, actor_role, action, target_type, target_id, target_user_id, reason, meta)
  values (
    v_uid,
    case when v_uid is not null then public.fintrack_admin_role(v_uid) else 'system' end,
    p_action,
    p_target_type,
    p_target_id,
    p_target_user_id,
    p_reason,
    coalesce(p_meta, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.fintrack_log_audit(text, text, text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.fintrack_log_audit(text, text, text, uuid, text, jsonb) to service_role;


-- ---------------------------------------------------------------------
-- 3. PARAMÈTRES GLOBAUX ADMIN (taux modifiables pour ventes futures, IA)
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_admin_settings (
  id                         integer primary key default 1 check (id = 1),
  partner_rate_g1            numeric(5,4) not null default 0.2000 check (partner_rate_g1 >= 0 and partner_rate_g1 <= 0.60),
  partner_rate_g2            numeric(5,4) not null default 0.0500 check (partner_rate_g2 >= 0 and partner_rate_g2 <= 0.30),
  partner_rate_g3            numeric(5,4) not null default 0.0300 check (partner_rate_g3 >= 0 and partner_rate_g3 <= 0.20),
  user_direct_rate           numeric(5,4) not null default 0.2000 check (user_direct_rate >= 0 and user_direct_rate <= 0.60),
  commission_hold_days       integer      not null default 14 check (commission_hold_days >= 0 and commission_hold_days <= 90),
  commission_window_months   integer      not null default 12 check (commission_window_months >= 1 and commission_window_months <= 60),
  ai_cost_per_request_xaf    numeric(10,2) not null default 0 check (ai_cost_per_request_xaf >= 0),
  monthly_target_revenue_xaf integer      not null default 0 check (monthly_target_revenue_xaf >= 0),
  monthly_target_subscribers integer      not null default 0 check (monthly_target_subscribers >= 0),
  updated_by                 uuid         references auth.users (id) on delete set null,
  updated_at                 timestamptz  not null default now()
);

insert into public.fintrack_admin_settings (id) values (1) on conflict (id) do nothing;

alter table public.fintrack_admin_settings enable row level security;
revoke all on public.fintrack_admin_settings from anon;
revoke insert, update, delete, truncate on public.fintrack_admin_settings from authenticated;
grant select on public.fintrack_admin_settings to authenticated;

drop policy if exists ft_settings_select_admin on public.fintrack_admin_settings;
create policy ft_settings_select_admin on public.fintrack_admin_settings
  for select to authenticated
  using (public.fintrack_is_admin());

create or replace function public.fintrack_admin_update_settings(
  p_partner_rate_g1            numeric default null,
  p_partner_rate_g2            numeric default null,
  p_partner_rate_g3            numeric default null,
  p_user_direct_rate           numeric default null,
  p_commission_hold_days       integer default null,
  p_commission_window_months   integer default null,
  p_ai_cost_per_request_xaf    numeric default null,
  p_monthly_target_revenue_xaf integer default null,
  p_monthly_target_subscribers integer default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.fintrack_admin_settings%rowtype;
begin
  if not public.fintrack_is_owner() or not public.fintrack_admin_aal2_ok() then
    raise exception 'OWNER_AAL2_REQUIRED' using errcode = '42501';
  end if;

  update public.fintrack_admin_settings
     set partner_rate_g1            = coalesce(p_partner_rate_g1, partner_rate_g1),
         partner_rate_g2            = coalesce(p_partner_rate_g2, partner_rate_g2),
         partner_rate_g3            = coalesce(p_partner_rate_g3, partner_rate_g3),
         user_direct_rate           = coalesce(p_user_direct_rate, user_direct_rate),
         commission_hold_days       = coalesce(p_commission_hold_days, commission_hold_days),
         commission_window_months   = coalesce(p_commission_window_months, commission_window_months),
         ai_cost_per_request_xaf    = coalesce(p_ai_cost_per_request_xaf, ai_cost_per_request_xaf),
         monthly_target_revenue_xaf = coalesce(p_monthly_target_revenue_xaf, monthly_target_revenue_xaf),
         monthly_target_subscribers = coalesce(p_monthly_target_subscribers, monthly_target_subscribers),
         updated_by                 = auth.uid(),
         updated_at                 = now()
   where id = 1
   returning * into v_row;

  perform public.fintrack_log_audit('settings_update', 'settings', '1', null, 'Mise à jour des paramètres globaux', to_jsonb(v_row));
  return to_jsonb(v_row);
end;
$$;

revoke all on function public.fintrack_admin_update_settings(numeric, numeric, numeric, numeric, integer, integer, numeric, integer, integer) from public, anon;
grant execute on function public.fintrack_admin_update_settings(numeric, numeric, numeric, numeric, integer, integer, numeric, integer, integer) to authenticated;


-- ---------------------------------------------------------------------
-- 4. STATUT COMPTE (suspendre/bannir), CRM & COMPTEUR RÉACTIVATIONS
--    + MISE À JOUR ADDITIVE DE fintrack_can_write() / fintrack_entitlement()
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_user_flags (
  user_id                   uuid primary key references auth.users (id) on delete cascade,
  account_status            text        not null default 'active' check (account_status in ('active', 'suspended', 'banned')),
  status_reason             text,
  status_updated_at         timestamptz,
  status_updated_by         uuid        references auth.users (id) on delete set null,
  trial_reactivations_count integer     not null default 0 check (trial_reactivations_count >= 0),
  last_trial_reactivated_at timestamptz,
  crm_status                text        not null default 'new' check (crm_status in ('new', 'contacted', 'followup', 'interested', 'refused', 'converted')),
  crm_reason                text,
  crm_next_followup_at      date,
  crm_notes                 text,
  override_full_name        text,
  override_phone            text,
  country_code              text,
  churn_reason              text,
  updated_at                timestamptz not null default now()
);

alter table public.fintrack_user_flags enable row level security;
revoke all on public.fintrack_user_flags from anon;
revoke insert, update, delete, truncate on public.fintrack_user_flags from authenticated;
grant select on public.fintrack_user_flags to authenticated;

drop policy if exists ft_user_flags_select on public.fintrack_user_flags;
create policy ft_user_flags_select on public.fintrack_user_flags
  for select to authenticated
  using (user_id = (select auth.uid()) or public.fintrack_is_admin());

-- Remplacement additif : même signature, ajoute le blocage serveur si suspendu/banni.
create or replace function public.fintrack_can_write()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.fintrack_subscriptions s
    where s.user_id = (select auth.uid())
      and s.status in ('trial', 'active')
      and s.expires_at is not null
      and s.expires_at > now()
  )
  and not exists (
    select 1
    from public.fintrack_user_flags f
    where f.user_id = (select auth.uid())
      and f.account_status in ('suspended', 'banned')
  );
$$;

revoke all on function public.fintrack_can_write() from public, anon;
grant execute on function public.fintrack_can_write() to authenticated;

-- Conserve toutes les clés existantes de fintrack_entitlement() + ajoute le statut de blocage.
create or replace function public.fintrack_entitlement()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  s   public.fintrack_subscriptions%rowtype;
  f   public.fintrack_user_flags%rowtype;
  t   timestamptz := now();
  st  text;
  acc text := 'active';
  rsn text := null;
  blk boolean := false;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into s from public.fintrack_subscriptions where user_id = uid;
  if not found then
    st := 'none';
  elsif s.status in ('trial', 'active') and s.expires_at is not null and s.expires_at > t then
    st := s.status;
  elsif s.expires_at is null and not s.trial_used then
    st := 'none';
  else
    st := 'expired';
  end if;

  select * into f from public.fintrack_user_flags where user_id = uid;
  if found and f.account_status in ('suspended', 'banned') then
    acc := f.account_status;
    rsn := f.status_reason;
    blk := true;
  end if;

  return jsonb_build_object(
    'state',          st,
    'plan',           case when s.user_id is not null then s.plan else null end,
    'status',         case when s.user_id is not null then s.status else 'none' end,
    'started_at',     case when s.user_id is not null then s.started_at else null end,
    'expires_at',     case when s.user_id is not null then s.expires_at else null end,
    'expires_at_ms',  case when s.user_id is not null and s.expires_at is not null
                           then (extract(epoch from s.expires_at) * 1000)::bigint end,
    'trial_used',     case when s.user_id is not null then s.trial_used else false end,
    'account_status', acc,
    'status_reason',  rsn,
    'is_blocked',     blk,
    'server_now',     t,
    'server_now_ms',  (extract(epoch from t) * 1000)::bigint,
    'can_write',      (st in ('trial', 'active') and not blk)
  );
end;
$$;

revoke all on function public.fintrack_entitlement() from public, anon;
grant execute on function public.fintrack_entitlement() to authenticated;

-- Refuse l'essai si le compte est suspendu/banni
create or replace function public.fintrack_start_trial()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  s   public.fintrack_subscriptions%rowtype;
  t   timestamptz := now();
  n   integer;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  if exists (
    select 1 from public.fintrack_user_flags
    where user_id = uid and account_status in ('suspended', 'banned')
  ) then
    raise exception 'account_blocked' using errcode = '42501';
  end if;

  select * into s from public.fintrack_subscriptions where user_id = uid for update;

  if found then
    if s.status = 'active' and s.expires_at is not null and s.expires_at > t then
      raise exception 'subscription_active' using errcode = 'P0001';
    end if;
    if s.trial_used or s.plan = 'trial' then
      raise exception 'trial_already_used' using errcode = 'P0001';
    end if;

    update public.fintrack_subscriptions
       set plan = 'trial', status = 'trial',
           started_at = t, expires_at = t + interval '7 days',
           trial_used = true, updated_at = t
     where user_id = uid;
  else
    insert into public.fintrack_subscriptions
           (user_id, plan, status, started_at, expires_at, trial_used, updated_at)
    values (uid, 'trial', 'trial', t, t + interval '7 days', true, t)
    on conflict (user_id) do nothing;

    get diagnostics n = row_count;
    if n = 0 then
      raise exception 'trial_already_used' using errcode = 'P0001';
    end if;
  end if;

  return public.fintrack_entitlement();
end;
$$;

revoke all on function public.fintrack_start_trial() from public, anon;
grant execute on function public.fintrack_start_trial() to authenticated;


-- ---------------------------------------------------------------------
-- 5. CONSENTEMENTS DE CONFIDENTIALITÉ (séparés, horodatés, retirables)
--    - consent_admin_view      : consultation payload en lecture seule
--    - consent_referral_status : affichage du statut (pas recettes/contacts)
--    - consent_support_contact : case dédiée "Nous écrire" (coordonnées seules)
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_privacy_consents (
  user_id         uuid        not null references auth.users (id) on delete cascade,
  consent_type    text        not null check (consent_type in ('consent_admin_view', 'consent_referral_status', 'consent_support_contact')),
  granted         boolean     not null default false,
  consent_version text        not null default 'v1.0',
  channel         text        not null default 'app',
  granted_at      timestamptz,
  revoked_at      timestamptz,
  updated_at      timestamptz not null default now(),
  primary key (user_id, consent_type)
);

create table if not exists public.fintrack_privacy_consent_events (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid        not null references auth.users (id) on delete cascade,
  consent_type    text        not null,
  granted         boolean     not null,
  consent_version text        not null default 'v1.0',
  channel         text        not null default 'app',
  created_at      timestamptz not null default now()
);

alter table public.fintrack_privacy_consents       enable row level security;
alter table public.fintrack_privacy_consent_events enable row level security;

revoke all on public.fintrack_privacy_consents       from anon;
revoke all on public.fintrack_privacy_consent_events from anon;
revoke insert, update, delete, truncate on public.fintrack_privacy_consents       from authenticated;
revoke insert, update, delete, truncate on public.fintrack_privacy_consent_events from authenticated;
grant select on public.fintrack_privacy_consents       to authenticated;
grant select on public.fintrack_privacy_consent_events to authenticated;

drop policy if exists ft_consents_select on public.fintrack_privacy_consents;
create policy ft_consents_select on public.fintrack_privacy_consents
  for select to authenticated
  using (user_id = (select auth.uid()) or public.fintrack_is_admin());

drop policy if exists ft_consent_events_select on public.fintrack_privacy_consent_events;
create policy ft_consent_events_select on public.fintrack_privacy_consent_events
  for select to authenticated
  using (user_id = (select auth.uid()) or public.fintrack_is_owner());

create or replace function public.fintrack_get_my_consents()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_object_agg(
      c.consent_type,
      jsonb_build_object(
        'granted', c.granted,
        'consent_version', c.consent_version,
        'granted_at', c.granted_at,
        'revoked_at', c.revoked_at,
        'updated_at', c.updated_at
      )
    ),
    '{}'::jsonb
  )
  from public.fintrack_privacy_consents c
  where c.user_id = auth.uid();
$$;

create or replace function public.fintrack_set_consent(
  p_consent_type text,
  p_granted      boolean,
  p_version      text default 'v1.0',
  p_channel      text default 'app'
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if p_consent_type not in ('consent_admin_view', 'consent_referral_status', 'consent_support_contact') then
    raise exception 'invalid_consent_type' using errcode = '22023';
  end if;

  insert into public.fintrack_privacy_consents
    (user_id, consent_type, granted, consent_version, channel, granted_at, revoked_at, updated_at)
  values (
    v_uid, p_consent_type, p_granted, coalesce(nullif(p_version, ''), 'v1.0'),
    coalesce(nullif(p_channel, ''), 'app'),
    case when p_granted then v_now else null end,
    case when not p_granted then v_now else null end,
    v_now
  )
  on conflict (user_id, consent_type) do update
    set granted         = excluded.granted,
        consent_version = excluded.consent_version,
        channel         = excluded.channel,
        granted_at      = case when excluded.granted then v_now else public.fintrack_privacy_consents.granted_at end,
        revoked_at      = case when not excluded.granted then v_now else null end,
        updated_at      = v_now;

  insert into public.fintrack_privacy_consent_events
    (user_id, consent_type, granted, consent_version, channel, created_at)
  values (
    v_uid, p_consent_type, p_granted, coalesce(nullif(p_version, ''), 'v1.0'),
    coalesce(nullif(p_channel, ''), 'app'), v_now
  );

  return public.fintrack_get_my_consents();
end;
$$;

revoke all on function public.fintrack_get_my_consents() from public, anon;
revoke all on function public.fintrack_set_consent(text, boolean, text, text) from public, anon;
grant execute on function public.fintrack_get_my_consents() to authenticated;
grant execute on function public.fintrack_set_consent(text, boolean, text, text) to authenticated;


-- ---------------------------------------------------------------------
-- 6. PARTENAIRES, CODES OPTION A & PARRAINAGE (filiation serveur)
--    - Partenaire : P01, P02, P03... (générés par bouton admin)
--    - Sans parrain : D-4K9M
--    - Filleul G1 partenaire : P01-7K3M
--    - Filleul G2 partenaire : P01-2-9X4B
--    - Filleul G3 partenaire : P01-3-5T2Q
--    - Filleul G4+ : P01-4-8H6R (toujours 20 % direct, partenaire stoppé à G3)
-- ---------------------------------------------------------------------
create sequence if not exists public.fintrack_partner_code_seq start with 1 increment by 1;
create sequence if not exists public.fintrack_receipt_seq start with 1 increment by 1;

create table if not exists public.fintrack_partners (
  id           uuid primary key default gen_random_uuid(),
  code         text        not null unique,
  full_name    text        not null default '',
  phone        text,
  whatsapp     text,
  email        text,
  country_code text,
  status       text        not null default 'active' check (status in ('active', 'paused')),
  notes        text,
  user_id      uuid        references auth.users (id) on delete set null,
  created_by   uuid        references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

alter table public.fintrack_partners enable row level security;
revoke all on public.fintrack_partners from anon;
revoke insert, update, delete, truncate on public.fintrack_partners from authenticated;
grant select on public.fintrack_partners to authenticated;

drop policy if exists ft_partners_select_manager on public.fintrack_partners;
create policy ft_partners_select_manager on public.fintrack_partners
  for select to authenticated
  using (public.fintrack_is_manager());

create table if not exists public.fintrack_referrals (
  user_id                     uuid primary key references auth.users (id) on delete cascade,
  referral_code               text unique,
  direct_referrer_user_id     uuid references auth.users (id) on delete set null,
  direct_referrer_partner_id  uuid references public.fintrack_partners (id) on delete set null,
  root_partner_id             uuid references public.fintrack_partners (id) on delete set null,
  partner_generation          integer check (partner_generation is null or partner_generation >= 1),
  first_paid_at               timestamptz,
  commission_window_ends_at   timestamptz,
  locked_at                   timestamptz,
  created_at                  timestamptz not null default now(),
  check (direct_referrer_user_id is null or direct_referrer_user_id <> user_id)
);

create index if not exists idx_ft_referrals_direct_user    on public.fintrack_referrals (direct_referrer_user_id);
create index if not exists idx_ft_referrals_direct_partner on public.fintrack_referrals (direct_referrer_partner_id);
create index if not exists idx_ft_referrals_root_partner   on public.fintrack_referrals (root_partner_id);

alter table public.fintrack_referrals enable row level security;
revoke all on public.fintrack_referrals from anon;
revoke insert, update, delete, truncate on public.fintrack_referrals from authenticated;
grant select on public.fintrack_referrals to authenticated;

drop policy if exists ft_referrals_select on public.fintrack_referrals;
create policy ft_referrals_select on public.fintrack_referrals
  for select to authenticated
  using (user_id = (select auth.uid()) or public.fintrack_is_manager());

-- Verrou anti-modification de la filiation (jamais modifiable après verrouillage)
create or replace function public.fintrack_prevent_referral_tamper()
returns trigger
language plpgsql
as $$
begin
  if old.locked_at is not null then
    if new.direct_referrer_user_id is distinct from old.direct_referrer_user_id
       or new.direct_referrer_partner_id is distinct from old.direct_referrer_partner_id
       or new.root_partner_id is distinct from old.root_partner_id
       or new.partner_generation is distinct from old.partner_generation then
      raise exception 'REFERRER_LOCKED' using errcode = '42501';
    end if;
  end if;
  if new.direct_referrer_user_id is not null and new.direct_referrer_user_id = new.user_id then
    raise exception 'SELF_REFERRAL_FORBIDDEN' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_ft_referrals_no_tamper on public.fintrack_referrals;
create trigger trg_ft_referrals_no_tamper
  before update on public.fintrack_referrals
  for each row execute function public.fintrack_prevent_referral_tamper();

-- Générateur de suffixe lisible (sans 0/O/1/I pour éviter les erreurs sur WhatsApp)
-- Utilise gen_random_uuid() intégré à PostgreSQL (aucune dépendance de schéma).
create or replace function public.fintrack_rand_suffix(p_len integer default 4)
returns text
language plpgsql
volatile
as $$
declare
  v_chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_out   text := '';
  v_hex   text := replace(gen_random_uuid()::text, '-', '');
  v_val   integer;
  i       integer;
begin
  for i in 1..greatest(1, least(p_len, 12)) loop
    v_val := ('x' || substr(v_hex, ((i - 1) * 2) + 1, 2))::bit(8)::integer;
    v_out := v_out || substr(v_chars, (v_val % length(v_chars)) + 1, 1);
  end loop;
  return v_out;
end;
$$;

-- Rattachement optionnel d'un code parrain (anti-auto-parrainage & anti-boucle)
create or replace function public.fintrack_attach_referrer(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_code    text := upper(trim(coalesce(p_code, '')));
  v_cur     public.fintrack_referrals%rowtype;
  v_partner public.fintrack_partners%rowtype;
  v_ref     public.fintrack_referrals%rowtype;
  v_walk    uuid;
  v_hops    integer := 0;
  v_root_p  uuid := null;
  v_pgen    integer := null;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if v_code = '' then
    raise exception 'INVALID_REFERRAL_CODE' using errcode = '22023';
  end if;

  select * into v_cur from public.fintrack_referrals where user_id = v_uid for update;
  if found and v_cur.locked_at is not null then
    raise exception 'REFERRER_ALREADY_SET' using errcode = 'P0001';
  end if;

  -- Cas 1 : code partenaire direct (ex. P01)
  select * into v_partner
  from public.fintrack_partners
  where upper(code) = v_code and status = 'active'
  limit 1;

  if found then
    insert into public.fintrack_referrals
      (user_id, direct_referrer_user_id, direct_referrer_partner_id, root_partner_id, partner_generation, locked_at)
    values (v_uid, null, v_partner.id, v_partner.id, 1, now())
    on conflict (user_id) do update
      set direct_referrer_partner_id = excluded.direct_referrer_partner_id,
          root_partner_id            = excluded.root_partner_id,
          partner_generation         = excluded.partner_generation,
          locked_at                  = excluded.locked_at;

    return jsonb_build_object('ok', true, 'type', 'partner', 'partner_code', v_partner.code, 'generation', 1);
  end if;

  -- Cas 2 : code utilisateur (ex. P01-7K3M, P01-2-9X4B, D-4K9M)
  select * into v_ref
  from public.fintrack_referrals
  where upper(referral_code) = v_code
  limit 1;

  if not found then
    raise exception 'REFERRAL_CODE_NOT_FOUND' using errcode = '22023';
  end if;
  if v_ref.user_id = v_uid then
    raise exception 'SELF_REFERRAL_FORBIDDEN' using errcode = '22023';
  end if;

  -- Protection anti-boucle (marche arrière sur les parrains directs)
  v_walk := v_ref.direct_referrer_user_id;
  while v_walk is not null and v_hops < 50 loop
    if v_walk = v_uid then
      raise exception 'REFERRAL_CYCLE_FORBIDDEN' using errcode = '22023';
    end if;
    select direct_referrer_user_id into v_walk
    from public.fintrack_referrals where user_id = v_walk;
    v_hops := v_hops + 1;
  end loop;

  if v_ref.root_partner_id is not null then
    v_root_p := v_ref.root_partner_id;
    v_pgen   := coalesce(v_ref.partner_generation, 1) + 1;
  end if;

  insert into public.fintrack_referrals
    (user_id, direct_referrer_user_id, direct_referrer_partner_id, root_partner_id, partner_generation, locked_at)
  values (v_uid, v_ref.user_id, null, v_root_p, v_pgen, now())
  on conflict (user_id) do update
    set direct_referrer_user_id = excluded.direct_referrer_user_id,
        root_partner_id         = excluded.root_partner_id,
        partner_generation      = excluded.partner_generation,
        locked_at               = excluded.locked_at;

  return jsonb_build_object('ok', true, 'type', 'user', 'generation', v_pgen);
end;
$$;

-- Génération / récupération du code utilisateur selon l'Option A
create or replace function public.fintrack_get_or_create_my_referral_code()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_cur    public.fintrack_referrals%rowtype;
  v_prefix text := 'D';
  v_pcode  text;
  v_code   text;
  v_try    integer := 0;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into v_cur from public.fintrack_referrals where user_id = v_uid for update;
  if found and v_cur.referral_code is not null then
    return jsonb_build_object('referral_code', v_cur.referral_code, 'partner_generation', v_cur.partner_generation);
  end if;

  if not found then
    insert into public.fintrack_referrals (user_id) values (v_uid)
    on conflict (user_id) do nothing;
    select * into v_cur from public.fintrack_referrals where user_id = v_uid for update;
  end if;

  if v_cur.root_partner_id is not null then
    select code into v_pcode from public.fintrack_partners where id = v_cur.root_partner_id;
    if v_pcode is not null then
      if coalesce(v_cur.partner_generation, 1) = 1 then
        v_prefix := v_pcode;
      else
        v_prefix := v_pcode || '-' || v_cur.partner_generation::text;
      end if;
    end if;
  end if;

  loop
    v_try := v_try + 1;
    v_code := v_prefix || '-' || public.fintrack_rand_suffix(4);
    exit when not exists (
      select 1 from public.fintrack_referrals where referral_code = v_code
    ) and not exists (
      select 1 from public.fintrack_partners where code = v_code
    );
    if v_try > 30 then
      v_code := v_prefix || '-' || public.fintrack_rand_suffix(6);
      exit;
    end if;
  end loop;

  update public.fintrack_referrals set referral_code = v_code where user_id = v_uid;

  return jsonb_build_object('referral_code', v_code, 'partner_generation', v_cur.partner_generation);
end;
$$;

-- Bouton admin : génère un code partenaire aléatoire unique (P01 conservé intact)
create or replace function public.fintrack_admin_generate_partner(
  p_full_name    text default '',
  p_phone        text default null,
  p_whatsapp     text default null,
  p_email        text default null,
  p_country_code text default null,
  p_notes        text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
  v_try  integer := 0;
  v_row  public.fintrack_partners%rowtype;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  -- Génère un code aléatoire lisible (sans 0/O/1/I) et sans suite logique (P02, P03…).
  -- Le code existant P01 et tous ses filleuls restent totalement intacts.
  loop
    v_try := v_try + 1;
    v_code := public.fintrack_rand_suffix(case when v_try > 30 then 8 else 6 end);
    exit when
      v_code !~ '^P[0-9]'
      and v_code not like 'D-%'
      and not exists (select 1 from public.fintrack_partners where upper(code) = v_code)
      and not exists (select 1 from public.fintrack_referrals where upper(referral_code) = v_code);
    if v_try > 60 then
      raise exception 'PARTNER_CODE_GENERATION_FAILED' using errcode = 'P0001';
    end if;
  end loop;

  insert into public.fintrack_partners
    (code, full_name, phone, whatsapp, email, country_code, notes, status, created_by)
  values (
    v_code, coalesce(trim(p_full_name), ''), nullif(trim(coalesce(p_phone, '')), ''),
    nullif(trim(coalesce(p_whatsapp, '')), ''), nullif(trim(coalesce(p_email, '')), ''),
    nullif(upper(trim(coalesce(p_country_code, ''))), ''), p_notes, 'active', auth.uid()
  )
  returning * into v_row;

  perform public.fintrack_log_audit('partner_create', 'partner', v_row.id::text, null, 'Génération code partenaire aléatoire ' || v_code, jsonb_build_object('code', v_code, 'full_name', v_row.full_name));
  return to_jsonb(v_row);
end;
$$;

revoke all on function public.fintrack_attach_referrer(text) from public, anon;
revoke all on function public.fintrack_get_or_create_my_referral_code() from public, anon;
revoke all on function public.fintrack_admin_generate_partner(text, text, text, text, text, text) from public, anon;

grant execute on function public.fintrack_attach_referrer(text) to authenticated;
grant execute on function public.fintrack_get_or_create_my_referral_code() to authenticated;
grant execute on function public.fintrack_admin_generate_partner(text, text, text, text, text, text) to authenticated;


-- ---------------------------------------------------------------------
-- 7. VENTES, REÇUS, ANNULATIONS & COMMISSIONS (12 mois dès 1er paiement)
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_sales (
  id                  uuid primary key default gen_random_uuid(),
  event_id            text        not null unique,
  user_id             uuid        references auth.users (id) on delete set null,
  anonymized_user_ref text,
  plan                text        not null check (plan in ('monthly', 'quarterly', 'semiannual', 'annual')),
  days_added          integer     not null check (days_added > 0),
  amount_xaf          integer     not null check (amount_xaf >= 0),
  payment_method      text        not null default 'mobile_money' check (payment_method in ('cash', 'mobile_money', 'bank', 'other')),
  payment_ref         text,
  paid_at             timestamptz not null default now(),
  country_code        text,
  is_renewal          boolean     not null default false,
  status              text        not null default 'valid' check (status in ('valid', 'cancelled', 'refunded')),
  cancel_reason       text,
  cancelled_at        timestamptz,
  cancelled_by        uuid        references auth.users (id) on delete set null,
  receipt_number      text        unique,
  created_by          uuid        references auth.users (id) on delete set null,
  created_at          timestamptz not null default now()
);

create index if not exists idx_ft_sales_user    on public.fintrack_sales (user_id, paid_at desc);
create index if not exists idx_ft_sales_paid_at on public.fintrack_sales (paid_at desc);

alter table public.fintrack_sales enable row level security;
revoke all on public.fintrack_sales from anon;
revoke insert, update, delete, truncate on public.fintrack_sales from authenticated;
grant select on public.fintrack_sales to authenticated;

drop policy if exists ft_sales_select_manager on public.fintrack_sales;
create policy ft_sales_select_manager on public.fintrack_sales
  for select to authenticated
  using (public.fintrack_is_manager());

create table if not exists public.fintrack_commissions (
  id                     uuid primary key default gen_random_uuid(),
  sale_id                uuid         not null references public.fintrack_sales (id) on delete restrict,
  referred_user_id       uuid         references auth.users (id) on delete set null,
  beneficiary_type       text         not null check (beneficiary_type in ('partner', 'user')),
  beneficiary_partner_id     uuid         references public.fintrack_partners (id) on delete restrict,
  beneficiary_user_id        uuid         references auth.users (id) on delete set null,
  anonymized_beneficiary_ref text,
  generation                 integer      not null check (generation in (1, 2, 3)),
  rate_applied               numeric(5,4) not null check (rate_applied >= 0 and rate_applied <= 1),
  sale_amount_xaf            integer      not null check (sale_amount_xaf > 0),
  commission_xaf             integer      not null check (commission_xaf >= 0),
  status                     text         not null default 'pending' check (status in ('pending', 'due', 'paid', 'cancelled')),
  payable_at                 timestamptz  not null,
  paid_out_at                timestamptz,
  payout_method              text,
  payout_ref                 text,
  paid_by                    uuid         references auth.users (id) on delete set null,
  cancel_reason              text,
  created_at                 timestamptz  not null default now(),
  updated_at                 timestamptz  not null default now(),
  check (
    (beneficiary_type = 'partner' and beneficiary_partner_id is not null and beneficiary_user_id is null)
    or
    (beneficiary_type = 'user' and beneficiary_partner_id is null)
  )
);

-- Anti-doublon strict par vente & bénéficiaire
create unique index if not exists uq_ft_comm_sale_partner
  on public.fintrack_commissions (sale_id, beneficiary_partner_id, generation)
  where beneficiary_type = 'partner';

create unique index if not exists uq_ft_comm_sale_user
  on public.fintrack_commissions (sale_id, beneficiary_user_id, generation)
  where beneficiary_type = 'user';

create index if not exists idx_ft_comm_partner on public.fintrack_commissions (beneficiary_partner_id, status);
create index if not exists idx_ft_comm_user    on public.fintrack_commissions (beneficiary_user_id, status);

alter table public.fintrack_commissions enable row level security;
revoke all on public.fintrack_commissions from anon;
revoke insert, update, delete, truncate on public.fintrack_commissions from authenticated;
grant select on public.fintrack_commissions to authenticated;

drop policy if exists ft_commissions_select on public.fintrack_commissions;
create policy ft_commissions_select on public.fintrack_commissions
  for select to authenticated
  using (
    beneficiary_user_id = (select auth.uid())
    or public.fintrack_is_manager()
  );

-- Calcul serveur des commissions : 12 mois à partir du PREMIER paiement réel !
create or replace function public.fintrack_create_commissions_for_sale(p_sale_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sale     public.fintrack_sales%rowtype;
  v_cfg      public.fintrack_admin_settings%rowtype;
  v_ref      public.fintrack_referrals%rowtype;
  v_win_end  timestamptz;
  v_payable  timestamptz;
  v_created  integer := 0;
  v_amt      integer;
begin
  select * into v_sale from public.fintrack_sales where id = p_sale_id;
  if not found or v_sale.status <> 'valid' or v_sale.amount_xaf <= 0 or v_sale.user_id is null then
    return jsonb_build_object('created', 0, 'reason', 'not_eligible');
  end if;

  select * into v_cfg from public.fintrack_admin_settings where id = 1;
  select * into v_ref from public.fintrack_referrals where user_id = v_sale.user_id for update;
  if not found then
    return jsonb_build_object('created', 0, 'reason', 'no_referrer');
  end if;

  -- Démarre l'horloge des 12 mois au PREMIER paiement réel uniquement !
  if v_ref.first_paid_at is null then
    v_win_end := v_sale.paid_at + make_interval(months => coalesce(v_cfg.commission_window_months, 12));
    update public.fintrack_referrals
       set first_paid_at = v_sale.paid_at,
           commission_window_ends_at = v_win_end
     where user_id = v_sale.user_id;
  else
    v_win_end := coalesce(
      v_ref.commission_window_ends_at,
      v_ref.first_paid_at + make_interval(months => coalesce(v_cfg.commission_window_months, 12))
    );
  end if;

  if v_sale.paid_at > v_win_end then
    return jsonb_build_object('created', 0, 'reason', 'outside_12m_window');
  end if;

  v_payable := v_sale.paid_at + make_interval(days => coalesce(v_cfg.commission_hold_days, 14));

  -- 1) G1 : parrain direct = PARTENAIRE (ex. P01 -> Awa : 20 %)
  if v_ref.direct_referrer_partner_id is not null then
    v_amt := round(v_sale.amount_xaf * v_cfg.partner_rate_g1)::integer;
    if v_amt > 0 then
      insert into public.fintrack_commissions
        (sale_id, referred_user_id, beneficiary_type, beneficiary_partner_id, generation, rate_applied, sale_amount_xaf, commission_xaf, status, payable_at)
      values
        (v_sale.id, v_sale.user_id, 'partner', v_ref.direct_referrer_partner_id, 1, v_cfg.partner_rate_g1, v_sale.amount_xaf, v_amt, 'pending', v_payable)
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
    end if;
    return jsonb_build_object('created', v_created);
  end if;

  -- 2) G1 : parrain direct = UTILISATEUR (ex. Awa -> Koffi : 20 %)
  if v_ref.direct_referrer_user_id is not null then
    v_amt := round(v_sale.amount_xaf * v_cfg.user_direct_rate)::integer;
    if v_amt > 0 then
      insert into public.fintrack_commissions
        (sale_id, referred_user_id, beneficiary_type, beneficiary_user_id, generation, rate_applied, sale_amount_xaf, commission_xaf, status, payable_at)
      values
        (v_sale.id, v_sale.user_id, 'user', v_ref.direct_referrer_user_id, 1, v_cfg.user_direct_rate, v_sale.amount_xaf, v_amt, 'pending', v_payable)
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
    end if;
  end if;

  -- 3) G2 / G3 : PARTENAIRE racine en amont (ex. P01 -> Awa -> Koffi : 5 % | P01 -> A -> B -> Moussa : 3 %)
  if v_ref.root_partner_id is not null and v_ref.partner_generation = 2 then
    v_amt := round(v_sale.amount_xaf * v_cfg.partner_rate_g2)::integer;
    if v_amt > 0 then
      insert into public.fintrack_commissions
        (sale_id, referred_user_id, beneficiary_type, beneficiary_partner_id, generation, rate_applied, sale_amount_xaf, commission_xaf, status, payable_at)
      values
        (v_sale.id, v_sale.user_id, 'partner', v_ref.root_partner_id, 2, v_cfg.partner_rate_g2, v_sale.amount_xaf, v_amt, 'pending', v_payable)
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
    end if;
  elsif v_ref.root_partner_id is not null and v_ref.partner_generation = 3 then
    v_amt := round(v_sale.amount_xaf * v_cfg.partner_rate_g3)::integer;
    if v_amt > 0 then
      insert into public.fintrack_commissions
        (sale_id, referred_user_id, beneficiary_type, beneficiary_partner_id, generation, rate_applied, sale_amount_xaf, commission_xaf, status, payable_at)
      values
        (v_sale.id, v_sale.user_id, 'partner', v_ref.root_partner_id, 3, v_cfg.partner_rate_g3, v_sale.amount_xaf, v_amt, 'pending', v_payable)
      on conflict do nothing;
      if found then v_created := v_created + 1; end if;
    end if;
  end if;

  return jsonb_build_object('created', v_created);
end;
$$;

revoke all on function public.fintrack_create_commissions_for_sale(uuid) from public, anon, authenticated;
grant execute on function public.fintrack_create_commissions_for_sale(uuid) to service_role;

-- Activation payante admin (anti-doublon, prolongation, vente, reçu & commissions)
create or replace function public.fintrack_admin_activate_subscription(
  p_user_id        uuid,
  p_plan           text,
  p_event_id       text,
  p_payment_method text default 'mobile_money',
  p_payment_ref    text default null,
  p_paid_at        timestamptz default now(),
  p_country_code   text default null,
  p_amount_xaf     integer default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now      timestamptz := now();
  v_days     integer;
  v_std_amt  integer;
  v_amt      integer;
  v_cur      public.fintrack_subscriptions%rowtype;
  v_start    timestamptz;
  v_end      timestamptz;
  v_renewal  boolean := false;
  v_sale_id  uuid;
  v_receipt  text;
  v_comm     jsonb;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  if p_plan = 'monthly' then v_days := 30; v_std_amt := 2500;
  elsif p_plan = 'quarterly' then v_days := 90; v_std_amt := 6500;
  elsif p_plan = 'semiannual' then v_days := 180; v_std_amt := 12000;
  elsif p_plan = 'annual' then v_days := 365; v_std_amt := 22000;
  else raise exception 'INVALID_PLAN' using errcode = '22023';
  end if;

  v_amt := coalesce(p_amount_xaf, v_std_amt);
  if v_amt < 0 then raise exception 'INVALID_AMOUNT' using errcode = '22023'; end if;
  if p_event_id is null or trim(p_event_id) = '' then
    raise exception 'EVENT_ID_REQUIRED' using errcode = '22023';
  end if;

  -- Idempotence stricte : un même event_id ne crée JAMAIS deux ventes ni doubles jours
  if exists (select 1 from public.fintrack_sales where event_id = trim(p_event_id)) then
    return jsonb_build_object('status', 'duplicate', 'event_id', trim(p_event_id));
  end if;

  select * into v_cur from public.fintrack_subscriptions where user_id = p_user_id for update;
  v_renewal := exists (select 1 from public.fintrack_sales where user_id = p_user_id and status = 'valid');

  if v_cur.user_id is not null and v_cur.expires_at is not null and v_cur.expires_at > v_now then
    v_start := coalesce(v_cur.started_at, v_now);
    v_end   := v_cur.expires_at + make_interval(days => v_days);
  else
    v_start := v_now;
    v_end   := v_now + make_interval(days => v_days);
  end if;

  insert into public.fintrack_subscriptions (user_id, plan, status, started_at, expires_at, trial_used, updated_at)
  values (p_user_id, p_plan, 'active', v_start, v_end, coalesce(v_cur.trial_used, false), v_now)
  on conflict (user_id) do update
    set plan       = excluded.plan,
        status     = 'active',
        started_at = excluded.started_at,
        expires_at = excluded.expires_at,
        trial_used = public.fintrack_subscriptions.trial_used or excluded.trial_used,
        updated_at = excluded.updated_at;

  v_receipt := 'FT-' || to_char(coalesce(p_paid_at, v_now), 'YYYYMM') || '-' || lpad(nextval('public.fintrack_receipt_seq')::text, 4, '0');

  insert into public.fintrack_sales
    (event_id, user_id, plan, days_added, amount_xaf, payment_method, payment_ref, paid_at, country_code, is_renewal, status, receipt_number, created_by)
  values (
    trim(p_event_id), p_user_id, p_plan, v_days, v_amt,
    case when p_payment_method in ('cash', 'mobile_money', 'bank', 'other') then p_payment_method else 'mobile_money' end,
    nullif(trim(coalesce(p_payment_ref, '')), ''),
    coalesce(p_paid_at, v_now),
    nullif(upper(trim(coalesce(p_country_code, ''))), ''),
    v_renewal, 'valid', v_receipt, auth.uid()
  )
  returning id into v_sale_id;

  -- Génère les commissions serveur (en attente 14 j)
  v_comm := public.fintrack_create_commissions_for_sale(v_sale_id);

  perform public.fintrack_log_audit(
    'subscription_activate', 'sale', v_sale_id::text, p_user_id,
    'Activation ' || p_plan || ' (+' || v_days || ' j, ' || v_amt || ' FCFA)',
    jsonb_build_object('plan', p_plan, 'days', v_days, 'amount_xaf', v_amt, 'receipt', v_receipt, 'commissions', v_comm)
  );

  return jsonb_build_object(
    'status', 'granted',
    'sale_id', v_sale_id,
    'receipt_number', v_receipt,
    'plan', p_plan,
    'days_added', v_days,
    'amount_xaf', v_amt,
    'expires_at', v_end,
    'commissions', v_comm
  );
end;
$$;

-- Réactivation d'essai admin uniquement : +7 jours exacts, 0 FCFA, sans limite
create or replace function public.fintrack_admin_reactivate_trial(
  p_user_id uuid,
  p_reason  text default 'Réactivation essai par administrateur'
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now   timestamptz := now();
  v_cur   public.fintrack_subscriptions%rowtype;
  v_end   timestamptz;
  v_count integer;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  select * into v_cur from public.fintrack_subscriptions where user_id = p_user_id for update;
  if v_cur.user_id is not null and v_cur.expires_at is not null and v_cur.expires_at > v_now then
    v_end := v_cur.expires_at + interval '7 days';
  else
    v_end := v_now + interval '7 days';
  end if;

  insert into public.fintrack_subscriptions (user_id, plan, status, started_at, expires_at, trial_used, updated_at)
  values (p_user_id, 'trial', 'trial', v_now, v_end, true, v_now)
  on conflict (user_id) do update
    set plan       = case when public.fintrack_subscriptions.status = 'active' and public.fintrack_subscriptions.expires_at > v_now
                          then public.fintrack_subscriptions.plan else 'trial' end,
        status     = case when public.fintrack_subscriptions.status = 'active' and public.fintrack_subscriptions.expires_at > v_now
                          then 'active' else 'trial' end,
        expires_at = v_end,
        trial_used = true,
        updated_at = v_now;

  insert into public.fintrack_user_flags (user_id, trial_reactivations_count, last_trial_reactivated_at, updated_at)
  values (p_user_id, 1, v_now, v_now)
  on conflict (user_id) do update
    set trial_reactivations_count = public.fintrack_user_flags.trial_reactivations_count + 1,
        last_trial_reactivated_at = v_now,
        updated_at                = v_now
  returning trial_reactivations_count into v_count;

  perform public.fintrack_log_audit('trial_reactivate', 'user', p_user_id::text, p_user_id, p_reason, jsonb_build_object('days', 7, 'amount_xaf', 0, 'count', v_count, 'expires_at', v_end));

  return jsonb_build_object('ok', true, 'days_added', 7, 'amount_xaf', 0, 'expires_at', v_end, 'reactivations_count', v_count);
end;
$$;

-- Annulation / remboursement tracé d'une vente (annule automatiquement ses commissions)
create or replace function public.fintrack_admin_cancel_sale(
  p_sale_id uuid,
  p_status  text default 'refunded',
  p_reason  text default ''
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sale public.fintrack_sales%rowtype;
  v_n    integer := 0;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if p_status not in ('cancelled', 'refunded') then
    raise exception 'INVALID_STATUS' using errcode = '22023';
  end if;

  update public.fintrack_sales
     set status = p_status,
         cancel_reason = coalesce(nullif(trim(p_reason), ''), 'Annulation admin'),
         cancelled_at = now(),
         cancelled_by = auth.uid()
   where id = p_sale_id and status = 'valid'
   returning * into v_sale;

  if not found then
    raise exception 'SALE_NOT_FOUND_OR_ALREADY_CANCELLED' using errcode = 'P0001';
  end if;

  update public.fintrack_commissions
     set status = 'cancelled',
         cancel_reason = coalesce(nullif(trim(p_reason), ''), 'Vente annulée / remboursée'),
         updated_at = now()
   where sale_id = p_sale_id and status <> 'cancelled';
  get diagnostics v_n = row_count;

  perform public.fintrack_log_audit('sale_' || p_status, 'sale', p_sale_id::text, v_sale.user_id, p_reason, jsonb_build_object('commissions_cancelled', v_n));
  return jsonb_build_object('ok', true, 'sale_id', p_sale_id, 'status', p_status, 'commissions_cancelled', v_n);
end;
$$;

-- Synthèse côté utilisateur ("Parrainage" : code, solde, nb filleuls — JAMAIS recettes/contacts)
create or replace function public.fintrack_get_my_referral_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_now     timestamptz := now();
  v_my_code text;
  v_res     jsonb;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select referral_code into v_my_code from public.fintrack_referrals where user_id = v_uid;

  with direct_refs as (
    select
      r.user_id,
      r.created_at as joined_at,
      coalesce(s.status, 'none') as sub_status,
      s.expires_at,
      coalesce(c.granted, false) as consent_status,
      case
        when s.status = 'active' and (s.expires_at is null or s.expires_at > v_now) then 'active'
        when s.status = 'trial' and s.expires_at is not null and s.expires_at > v_now then 'trial'
        when s.status in ('active', 'trial') and s.expires_at is not null and s.expires_at <= v_now then 'expired'
        else 'none'
      end as effective_status,
      coalesce(
        nullif(f.override_full_name, ''),
        nullif(u.raw_user_meta_data->>'full_name', ''),
        nullif(u.raw_user_meta_data->>'name', ''),
        'Chauffeur'
      ) as raw_name
    from public.fintrack_referrals r
    left join auth.users u on u.id = r.user_id
    left join public.fintrack_subscriptions s on s.user_id = r.user_id
    left join public.fintrack_user_flags f on f.user_id = r.user_id
    left join public.fintrack_privacy_consents c on c.user_id = r.user_id and c.consent_type = 'consent_referral_status'
    where r.direct_referrer_user_id = v_uid
  ),
  my_comms as (
    select
      status,
      commission_xaf,
      payable_at,
      paid_out_at,
      created_at,
      case
        when status = 'pending' and payable_at <= v_now then 'due'
        else status
      end as effective_comm_status
    from public.fintrack_commissions
    where beneficiary_type = 'user' and beneficiary_user_id = v_uid
  )
  select jsonb_build_object(
    'referral_code', v_my_code,
    'total_referrals', (select count(*) from direct_refs),
    'active_referrals', (select count(*) from direct_refs where effective_status = 'active'),
    'trial_referrals', (select count(*) from direct_refs where effective_status = 'trial'),
    'expired_referrals', (select count(*) from direct_refs where effective_status = 'expired'),
    'pending_xaf', (select coalesce(sum(commission_xaf), 0) from my_comms where effective_comm_status = 'pending'),
    'due_xaf', (select coalesce(sum(commission_xaf), 0) from my_comms where effective_comm_status = 'due'),
    'paid_xaf', (select coalesce(sum(commission_xaf), 0) from my_comms where effective_comm_status = 'paid'),
    'referrals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'display_name', split_part(trim(raw_name), ' ', 1),
        'joined_at', joined_at,
        'status', case when consent_status then effective_status else 'private' end
      ) order by joined_at desc)
      from direct_refs
    ), '[]'::jsonb),
    'monthly_earnings', coalesce((
      select jsonb_agg(jsonb_build_object('month', m, 'amount_xaf', amt) order by m asc)
      from (
        select to_char(date_trunc('month', created_at), 'YYYY-MM') as m,
               coalesce(sum(commission_xaf), 0) as amt
        from my_comms
        where effective_comm_status <> 'cancelled'
          and created_at >= date_trunc('month', v_now) - interval '11 months'
        group by 1
      ) t
    ), '[]'::jsonb),
    'payouts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'amount_xaf', commission_xaf,
        'paid_out_at', paid_out_at,
        'created_at', created_at
      ) order by paid_out_at desc nulls last)
      from my_comms where status = 'paid'
    ), '[]'::jsonb)
  ) into v_res;

  return v_res;
end;
$$;

revoke all on function public.fintrack_admin_activate_subscription(uuid, text, text, text, text, timestamptz, text, integer) from public, anon;
revoke all on function public.fintrack_admin_reactivate_trial(uuid, text) from public, anon;
revoke all on function public.fintrack_admin_cancel_sale(uuid, text, text) from public, anon;
revoke all on function public.fintrack_get_my_referral_summary() from public, anon;

grant execute on function public.fintrack_admin_activate_subscription(uuid, text, text, text, text, timestamptz, text, integer) to authenticated;
grant execute on function public.fintrack_admin_reactivate_trial(uuid, text) to authenticated;
grant execute on function public.fintrack_admin_cancel_sale(uuid, text, text) to authenticated;
grant execute on function public.fintrack_get_my_referral_summary() to authenticated;


-- ---------------------------------------------------------------------
-- 8. GESTION D'ÉQUIPE ADMIN (owner uniquement + protection dernier owner)
-- ---------------------------------------------------------------------
create or replace function public.fintrack_admin_list_team()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_owner() then
    raise exception 'OWNER_ACCESS_REQUIRED' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', a.user_id,
      'email', coalesce(u.email, a.email, ''),
      'full_name', coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', ''),
      'role', a.role,
      'is_active', a.is_active,
      'mfa_enrolled', public.fintrack_has_mfa_enrolled(a.user_id),
      'revoked_at', a.revoked_at,
      'revoke_reason', a.revoke_reason,
      'created_at', a.created_at
    ) order by a.is_active desc, a.created_at asc)
    from public.fintrack_admins a
    left join auth.users u on u.id = a.user_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fintrack_admin_add_member(
  p_email text,
  p_role  text default 'admin',
  p_notes text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user record;
begin
  if not public.fintrack_is_owner() or not public.fintrack_admin_aal2_ok() then
    raise exception 'OWNER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if p_role not in ('owner', 'admin', 'support') then
    raise exception 'INVALID_ROLE' using errcode = '22023';
  end if;

  select id, email into v_user
  from auth.users
  where lower(email) = lower(trim(coalesce(p_email, '')))
  limit 1;

  if not found then
    raise exception 'USER_EMAIL_NOT_FOUND' using errcode = 'P0001';
  end if;

  insert into public.fintrack_admins (user_id, email, role, is_active, added_by, revoked_by, revoked_at, revoke_reason, notes, updated_at)
  values (v_user.id, v_user.email, p_role, true, auth.uid(), null, null, null, p_notes, now())
  on conflict (user_id) do update
    set email         = excluded.email,
        role          = excluded.role,
        is_active     = true,
        revoked_by    = null,
        revoked_at    = null,
        revoke_reason = null,
        notes         = coalesce(excluded.notes, public.fintrack_admins.notes),
        updated_at    = now();

  perform public.fintrack_log_audit('admin_member_add', 'admin', v_user.id::text, v_user.id, 'Ajout/mise à jour rôle ' || p_role, jsonb_build_object('email', v_user.email, 'role', p_role));
  return jsonb_build_object('ok', true, 'user_id', v_user.id, 'email', v_user.email, 'role', p_role);
end;
$$;

create or replace function public.fintrack_admin_revoke_member(
  p_user_id uuid,
  p_reason  text default ''
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target       public.fintrack_admins%rowtype;
  v_active_owners integer;
begin
  if not public.fintrack_is_owner() or not public.fintrack_admin_aal2_ok() then
    raise exception 'OWNER_AAL2_REQUIRED' using errcode = '42501';
  end if;

  select * into v_target from public.fintrack_admins where user_id = p_user_id for update;
  if not found or not v_target.is_active then
    raise exception 'ADMIN_NOT_FOUND' using errcode = 'P0001';
  end if;

  if v_target.role = 'owner' then
    select count(*) into v_active_owners
    from public.fintrack_admins
    where role = 'owner' and is_active = true;
    if v_active_owners <= 1 then
      raise exception 'CANNOT_REVOKE_LAST_OWNER' using errcode = 'P0001';
    end if;
  end if;

  update public.fintrack_admins
     set is_active     = false,
         revoked_by    = auth.uid(),
         revoked_at    = now(),
         revoke_reason = coalesce(nullif(trim(p_reason), ''), 'Accès retiré par le propriétaire'),
         updated_at    = now()
   where user_id = p_user_id;

  perform public.fintrack_log_audit('admin_member_revoke', 'admin', p_user_id::text, p_user_id, p_reason, jsonb_build_object('email', v_target.email, 'former_role', v_target.role));
  return jsonb_build_object('ok', true, 'user_id', p_user_id);
end;
$$;

-- Suspension / bannissement / levée (appliqué immédiatement par fintrack_can_write())
create or replace function public.fintrack_admin_set_account_status(
  p_user_id uuid,
  p_status  text,
  p_reason  text default ''
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if p_status not in ('active', 'suspended', 'banned') then
    raise exception 'INVALID_ACCOUNT_STATUS' using errcode = '22023';
  end if;
  if exists (select 1 from public.fintrack_admins where user_id = p_user_id and role = 'owner' and is_active = true) then
    raise exception 'CANNOT_BLOCK_OWNER' using errcode = '42501';
  end if;

  insert into public.fintrack_user_flags (user_id, account_status, status_reason, status_updated_at, status_updated_by, updated_at)
  values (p_user_id, p_status, nullif(trim(coalesce(p_reason, '')), ''), now(), auth.uid(), now())
  on conflict (user_id) do update
    set account_status    = excluded.account_status,
        status_reason     = excluded.status_reason,
        status_updated_at = excluded.status_updated_at,
        status_updated_by = excluded.status_updated_by,
        updated_at        = excluded.updated_at;

  perform public.fintrack_log_audit('account_status_' || p_status, 'user', p_user_id::text, p_user_id, p_reason, jsonb_build_object('status', p_status));
  return jsonb_build_object('ok', true, 'user_id', p_user_id, 'account_status', p_status);
end;
$$;

revoke all on function public.fintrack_admin_list_team() from public, anon;
revoke all on function public.fintrack_admin_add_member(text, text, text) from public, anon;
revoke all on function public.fintrack_admin_revoke_member(uuid, text) from public, anon;
revoke all on function public.fintrack_admin_set_account_status(uuid, text, text) from public, anon;

grant execute on function public.fintrack_admin_list_team() to authenticated;
grant execute on function public.fintrack_admin_add_member(text, text, text) to authenticated;
grant execute on function public.fintrack_admin_revoke_member(uuid, text) to authenticated;
grant execute on function public.fintrack_admin_set_account_status(uuid, text, text) to authenticated;


-- ---------------------------------------------------------------------
-- 9. DÉPENSES VARIABLES & CHARGES FIXES ADMIN (séparées des chauffeurs)
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_admin_fixed_costs (
  id          uuid primary key default gen_random_uuid(),
  label       text        not null,
  amount_xaf  integer     not null check (amount_xaf >= 0),
  periodicity text        not null check (periodicity in ('monthly', 'quarterly', 'annual')),
  start_date  date        not null,
  end_date    date,
  notes       text,
  is_active   boolean     not null default true,
  created_by  uuid        references auth.users (id) on delete set null,
  updated_by  uuid        references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (end_date is null or end_date >= start_date)
);

create table if not exists public.fintrack_admin_expenses (
  id             uuid primary key default gen_random_uuid(),
  expense_date   date        not null default current_date,
  category       text        not null check (category in ('ads', 'travel', 'mobile_money_fees', 'hosting', 'ai', 'other')),
  amount_xaf     integer     not null check (amount_xaf >= 0),
  note           text,
  receipt_path   text,
  is_deleted     boolean     not null default false,
  deleted_reason text,
  created_by     uuid        references auth.users (id) on delete set null,
  updated_by     uuid        references auth.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

alter table public.fintrack_admin_fixed_costs enable row level security;
alter table public.fintrack_admin_expenses    enable row level security;

revoke all on public.fintrack_admin_fixed_costs from anon;
revoke all on public.fintrack_admin_expenses    from anon;
grant select, insert, update on public.fintrack_admin_fixed_costs to authenticated;
grant select, insert, update on public.fintrack_admin_expenses    to authenticated;

drop policy if exists ft_fixed_costs_manager on public.fintrack_admin_fixed_costs;
create policy ft_fixed_costs_manager on public.fintrack_admin_fixed_costs
  for all to authenticated
  using (public.fintrack_is_manager() and public.fintrack_admin_aal2_ok())
  with check (public.fintrack_is_manager() and public.fintrack_admin_aal2_ok());

drop policy if exists ft_expenses_manager on public.fintrack_admin_expenses;
create policy ft_expenses_manager on public.fintrack_admin_expenses
  for all to authenticated
  using (public.fintrack_is_manager() and public.fintrack_admin_aal2_ok())
  with check (public.fintrack_is_manager() and public.fintrack_admin_aal2_ok());

-- Bucket Supabase Storage privé (plan gratuit 1 Go) pour les photos de reçus
insert into storage.buckets (id, name, public)
values ('admin-receipts', 'admin-receipts', false)
on conflict (id) do nothing;

drop policy if exists ft_receipts_admin_all on storage.objects;
create policy ft_receipts_admin_all on storage.objects
  for all to authenticated
  using (bucket_id = 'admin-receipts' and public.fintrack_is_manager() and public.fintrack_admin_aal2_ok())
  with check (bucket_id = 'admin-receipts' and public.fintrack_is_manager() and public.fintrack_admin_aal2_ok());


-- ---------------------------------------------------------------------
-- 10. MESSAGERIE, MODÈLES, ANNONCES, AVIS & SANTÉ TECHNIQUE
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_message_templates (
  key     text primary key,
  title_fr text not null,
  body_fr  text not null,
  title_en text not null,
  body_en  text not null
);

insert into public.fintrack_message_templates (key, title_fr, body_fr, title_en, body_en) values
  ('welcome',
   'Bienvenue sur FinTrack Pro',
   'Bonjour ! Bienvenue sur FinTrack Pro. N’hésitez pas à nous écrire ici si vous avez la moindre question pour démarrer.',
   'Welcome to FinTrack Pro',
   'Hello! Welcome to FinTrack Pro. Feel free to write to us here if you need any help getting started.'),
  ('trial_ending',
   'Votre essai se termine bientôt',
   'Bonjour ! Votre essai gratuit de 7 jours arrive bientôt à expiration. Écrivez-nous pour activer la formule adaptée à votre activité.',
   'Your free trial is ending soon',
   'Hello! Your 7-day free trial is ending soon. Message us to activate the plan that fits your work.'),
  ('renewal',
   'Renouvellement FinTrack Pro',
   'Bonjour ! Votre abonnement FinTrack Pro arrive à échéance. Contactez-nous ici ou sur WhatsApp pour prolonger sans interruption.',
   'FinTrack Pro renewal',
   'Hello! Your FinTrack Pro subscription is expiring soon. Message us here or on WhatsApp to renew seamlessly.'),
  ('thanks',
   'Merci pour votre confiance',
   'Merci pour votre abonnement FinTrack Pro ! Toute l’équipe vous souhaite d’excellentes courses.',
   'Thank you for your trust',
   'Thank you for subscribing to FinTrack Pro! We wish you great rides ahead.')
on conflict (key) do nothing;

alter table public.fintrack_message_templates enable row level security;
revoke all on public.fintrack_message_templates from anon;
grant select on public.fintrack_message_templates to authenticated;
drop policy if exists ft_msg_tpl_select_admin on public.fintrack_message_templates;
create policy ft_msg_tpl_select_admin on public.fintrack_message_templates
  for select to authenticated using (public.fintrack_is_admin());

create table if not exists public.fintrack_messages (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid        not null references auth.users (id) on delete cascade,
  sender_type      text        not null check (sender_type in ('user', 'admin')),
  sender_id        uuid        references auth.users (id) on delete set null,
  body             text        not null check (length(trim(body)) > 0 and length(body) <= 4000),
  template_key     text,
  batch_id         uuid,
  is_read_by_user  boolean     not null default false,
  is_read_by_admin boolean     not null default false,
  created_at       timestamptz not null default now()
);

create index if not exists idx_ft_messages_user on public.fintrack_messages (user_id, created_at asc);

alter table public.fintrack_messages enable row level security;
revoke all on public.fintrack_messages from anon;
grant select, insert, update on public.fintrack_messages to authenticated;

-- Un utilisateur expiré peut TOUJOURS lire et écrire à l'assistance !
drop policy if exists ft_messages_select on public.fintrack_messages;
create policy ft_messages_select on public.fintrack_messages
  for select to authenticated
  using (user_id = (select auth.uid()) or public.fintrack_is_admin());

drop policy if exists ft_messages_insert_user on public.fintrack_messages;
create policy ft_messages_insert_user on public.fintrack_messages
  for insert to authenticated
  with check (
    (user_id = (select auth.uid()) and sender_type = 'user' and sender_id = (select auth.uid()))
    or
    (public.fintrack_is_admin() and sender_type = 'admin' and sender_id = (select auth.uid()))
  );

drop policy if exists ft_messages_update_read on public.fintrack_messages;
create policy ft_messages_update_read on public.fintrack_messages
  for update to authenticated
  using (user_id = (select auth.uid()) or public.fintrack_is_admin())
  with check (user_id = (select auth.uid()) or public.fintrack_is_admin());

create table if not exists public.fintrack_announcements (
  id         uuid primary key default gen_random_uuid(),
  title_fr   text        not null,
  body_fr    text        not null,
  title_en   text,
  body_en    text,
  kind       text        not null default 'info' check (kind in ('info', 'update', 'maintenance')),
  audience   text        not null default 'all' check (audience in ('all', 'trial', 'active', 'expired')),
  starts_at  timestamptz not null default now(),
  ends_at    timestamptz,
  is_active  boolean     not null default true,
  created_by uuid        references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.fintrack_announcements enable row level security;
revoke all on public.fintrack_announcements from anon;
grant select on public.fintrack_announcements to authenticated;
grant insert, update, delete on public.fintrack_announcements to authenticated;

drop policy if exists ft_ann_select on public.fintrack_announcements;
create policy ft_ann_select on public.fintrack_announcements
  for select to authenticated
  using (
    public.fintrack_is_admin()
    or (is_active = true and starts_at <= now() and (ends_at is null or ends_at >= now()))
  );

drop policy if exists ft_ann_write_manager on public.fintrack_announcements;
create policy ft_ann_write_manager on public.fintrack_announcements
  for all to authenticated
  using (public.fintrack_is_manager() and public.fintrack_admin_aal2_ok())
  with check (public.fintrack_is_manager() and public.fintrack_admin_aal2_ok());

create table if not exists public.fintrack_feedback (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid        references auth.users (id) on delete set null,
  rating      integer     check (rating is null or (rating >= 1 and rating <= 5)),
  message     text        not null check (length(trim(message)) > 0 and length(message) <= 2000),
  app_version text,
  status      text        not null default 'new' check (status in ('new', 'reviewed', 'resolved')),
  created_at  timestamptz not null default now()
);

alter table public.fintrack_feedback enable row level security;
revoke all on public.fintrack_feedback from anon;
grant select, insert, update on public.fintrack_feedback to authenticated;

drop policy if exists ft_feedback_insert_own on public.fintrack_feedback;
create policy ft_feedback_insert_own on public.fintrack_feedback
  for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists ft_feedback_select on public.fintrack_feedback;
create policy ft_feedback_select on public.fintrack_feedback
  for select to authenticated
  using (user_id = (select auth.uid()) or public.fintrack_is_admin());

drop policy if exists ft_feedback_update_admin on public.fintrack_feedback;
create policy ft_feedback_update_admin on public.fintrack_feedback
  for update to authenticated
  using (public.fintrack_is_admin())
  with check (public.fintrack_is_admin());

create table if not exists public.fintrack_client_errors (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid        references auth.users (id) on delete set null,
  app_version   text,
  platform      text,
  error_message text        not null check (length(error_message) <= 1000),
  context       text,
  created_at    timestamptz not null default now()
);

alter table public.fintrack_client_errors enable row level security;
revoke all on public.fintrack_client_errors from anon;
grant insert, select on public.fintrack_client_errors to authenticated;

drop policy if exists ft_errors_insert_own on public.fintrack_client_errors;
create policy ft_errors_insert_own on public.fintrack_client_errors
  for insert to authenticated
  with check (user_id = (select auth.uid()) or user_id is null);

drop policy if exists ft_errors_select_admin on public.fintrack_client_errors;
create policy ft_errors_select_admin on public.fintrack_client_errors
  for select to authenticated
  using (public.fintrack_is_admin());


-- ---------------------------------------------------------------------
-- 11. LECTURE SÉCURISÉE D'UN PAYLOAD CHAUFFEUR (consentement + journal)
-- ---------------------------------------------------------------------
create or replace function public.fintrack_admin_view_driver_payload(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_consent boolean := false;
  v_payload jsonb;
  v_updated timestamptz;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  select granted into v_consent
  from public.fintrack_privacy_consents
  where user_id = p_user_id and consent_type = 'consent_admin_view';

  if not coalesce(v_consent, false) then
    return jsonb_build_object('allowed', false, 'reason', 'consent_not_granted');
  end if;

  select payload, updated_at into v_payload, v_updated
  from public.fintrack_data
  where user_id = p_user_id;

  -- Retire par précaution tout éventuel champ sensible local (code PIN / mot de passe)
  if v_payload is not null then
    v_payload := v_payload - 'pin' - 'pinHash' - 'password' - 'passHash' - 'secPin';
  end if;

  perform public.fintrack_log_audit('driver_payload_view', 'user', p_user_id::text, p_user_id, 'Consultation lecture seule du payload');

  return jsonb_build_object(
    'allowed', true,
    'updated_at', v_updated,
    'payload', coalesce(v_payload, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.fintrack_admin_view_driver_payload(uuid) from public, anon;
grant execute on function public.fintrack_admin_view_driver_payload(uuid) to authenticated;


-- ---------------------------------------------------------------------
-- 12. PROMOTION UNIQUE DU PROPRIÉTAIRE (owner)
--     À décommenter et exécuter UNE SEULE FOIS dans Supabase > SQL Editor
-- ---------------------------------------------------------------------
-- insert into public.fintrack_admins (user_id, email, role, is_active, notes)
-- select id, email, 'owner', true, 'Propriétaire initial — Lionel NGIDJO'
-- from auth.users
-- where lower(email) = lower('lionelngidjo@gmail.com')
-- on conflict (user_id) do update
--   set role = 'owner', is_active = true, email = excluded.email, updated_at = now();
