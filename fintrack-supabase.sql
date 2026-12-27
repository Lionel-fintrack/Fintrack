-- =====================================================================
--  FinTrack — Essai gratuit de 7 jours + protection des écritures (RLS)
--  Projet Supabase : cimzdqtwtdzbjqnddtlj
--  À exécuter dans : Supabase > SQL Editor
-- =====================================================================
--
--  ORDRE D'EXÉCUTION
--  -----------------
--  0. (Facultatif, lecture seule) Diagnostic : liste des politiques déjà présentes.
--  1. Tables (créées seulement si elles n'existent pas) + colonnes manquantes.
--  2. Activation de RLS + politiques "propriétaire" (créées seulement si aucune
--     politique permissive équivalente n'existe déjà). La lecture n'est JAMAIS retirée.
--  3. Fonction de contrôle fintrack_can_write() (heure du SERVEUR : now()).
--  4. Politiques RESTRICTIVES sur INSERT / UPDATE / DELETE de fintrack_data.
--     Une politique restrictive s'ajoute (AND) à toutes les politiques permissives
--     existantes : même une ancienne politique permissive d'écriture ne peut plus
--     contourner le contrôle d'abonnement.
--  5. Droits sur fintrack_subscriptions : lecture de sa propre ligne uniquement,
--     AUCUNE écriture directe côté client.
--  6. Fonctions RPC : fintrack_entitlement() (lecture des droits + heure serveur)
--     et fintrack_start_trial() (activation unique de l'essai).
--  7. Vérifications (requêtes de contrôle, à lancer à la main).
--
--  Le script est rejouable : le relancer ne casse rien et ne supprime aucune donnée.
--  Aucune clé service_role n'est utilisée ni nécessaire côté application.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 0. DIAGNOSTIC (lecture seule) — à lire avant l'étape 2 si le projet
--    contient déjà des tables.
-- ---------------------------------------------------------------------
select tablename, policyname, permissive, roles, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('fintrack_data', 'fintrack_subscriptions')
order by tablename, cmd, policyname;


-- ---------------------------------------------------------------------
-- 1. TABLES
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_data (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  payload    jsonb       not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.fintrack_subscriptions (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  plan       text,
  status     text        not null default 'none',
  started_at timestamptz,
  expires_at timestamptz,
  trial_used boolean     not null default false,
  updated_at timestamptz not null default now()
);

-- Si fintrack_subscriptions existait déjà avec moins de colonnes :
alter table public.fintrack_subscriptions add column if not exists plan       text;
alter table public.fintrack_subscriptions add column if not exists status     text        not null default 'none';
alter table public.fintrack_subscriptions add column if not exists started_at timestamptz;
alter table public.fintrack_subscriptions add column if not exists expires_at timestamptz;
alter table public.fintrack_subscriptions add column if not exists trial_used boolean     not null default false;
alter table public.fintrack_subscriptions add column if not exists updated_at timestamptz not null default now();


-- ---------------------------------------------------------------------
-- 2. RLS + politiques "propriétaire" (créées seulement si absentes)
--    La politique SELECT existante de fintrack_data est conservée telle quelle.
-- ---------------------------------------------------------------------
alter table public.fintrack_data          enable row level security;
alter table public.fintrack_subscriptions enable row level security;

do $$
begin
  -- Lecture de ses propres données (jamais supprimée, même après expiration)
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'fintrack_data'
      and permissive = 'PERMISSIVE' and cmd in ('SELECT', 'ALL')
  ) then
    create policy fintrack_data_select_own on public.fintrack_data
      for select to authenticated
      using (user_id = (select auth.uid()));
  end if;

  -- Écriture : portée "propriétaire" (le contrôle d'abonnement est ajouté à l'étape 4)
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'fintrack_data'
      and permissive = 'PERMISSIVE' and cmd in ('INSERT', 'ALL')
  ) then
    create policy fintrack_data_insert_own on public.fintrack_data
      for insert to authenticated
      with check (user_id = (select auth.uid()));
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'fintrack_data'
      and permissive = 'PERMISSIVE' and cmd in ('UPDATE', 'ALL')
  ) then
    create policy fintrack_data_update_own on public.fintrack_data
      for update to authenticated
      using      (user_id = (select auth.uid()))
      with check (user_id = (select auth.uid()));
  end if;

  -- Lecture de sa propre ligne d'abonnement
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'fintrack_subscriptions'
      and permissive = 'PERMISSIVE' and cmd in ('SELECT', 'ALL')
  ) then
    create policy fintrack_subscriptions_select_own on public.fintrack_subscriptions
      for select to authenticated
      using (user_id = (select auth.uid()));
  end if;
end
$$;


-- ---------------------------------------------------------------------
-- 3. CONTRÔLE DU DROIT D'ÉCRITURE (heure du serveur uniquement)
-- ---------------------------------------------------------------------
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
  );
$$;

revoke all     on function public.fintrack_can_write() from public, anon;
grant  execute on function public.fintrack_can_write() to authenticated;


-- ---------------------------------------------------------------------
-- 4. POLITIQUES RESTRICTIVES SUR fintrack_data (INSERT / UPDATE / DELETE)
--    Noms propres à ce script : rejouable sans toucher aux autres politiques.
-- ---------------------------------------------------------------------
drop policy if exists fintrack_data_write_needs_entitlement_insert on public.fintrack_data;
drop policy if exists fintrack_data_write_needs_entitlement_update on public.fintrack_data;
drop policy if exists fintrack_data_write_needs_entitlement_delete on public.fintrack_data;

create policy fintrack_data_write_needs_entitlement_insert on public.fintrack_data
  as restrictive for insert to authenticated
  with check ( public.fintrack_can_write() );

create policy fintrack_data_write_needs_entitlement_update on public.fintrack_data
  as restrictive for update to authenticated
  using      ( public.fintrack_can_write() )
  with check ( public.fintrack_can_write() );

create policy fintrack_data_write_needs_entitlement_delete on public.fintrack_data
  as restrictive for delete to authenticated
  using ( public.fintrack_can_write() );

-- Le rôle anonyme n'a aucune raison d'accéder à ces tables.
revoke all on public.fintrack_data          from anon;
revoke all on public.fintrack_subscriptions from anon;


-- ---------------------------------------------------------------------
-- 5. fintrack_subscriptions : AUCUNE écriture directe côté client
--    (les privilèges sont vérifiés avant les politiques : même une ancienne
--     politique d'écriture ne servirait plus à rien).
-- ---------------------------------------------------------------------
revoke insert, update, delete, truncate on public.fintrack_subscriptions from authenticated;
grant  select                            on public.fintrack_subscriptions to   authenticated;


-- ---------------------------------------------------------------------
-- 6a. RPC : fintrack_entitlement()  — état des droits + heure du serveur
--     state : 'none' (jamais d'essai/abonnement) | 'trial' | 'active' | 'expired'
-- ---------------------------------------------------------------------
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
  t   timestamptz := now();
  st  text;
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
    st := 'none';      -- ligne présente mais jamais activée (ex. ancienne ligne "pending")
  else
    st := 'expired';
  end if;

  return jsonb_build_object(
    'state',         st,
    'plan',          case when found then s.plan else null end,
    'status',        case when found then s.status else 'none' end,
    'started_at',    case when found then s.started_at else null end,
    'expires_at',    case when found then s.expires_at else null end,
    'expires_at_ms', case when found and s.expires_at is not null
                          then (extract(epoch from s.expires_at) * 1000)::bigint end,
    'trial_used',    case when found then s.trial_used else false end,
    'server_now',    t,
    'server_now_ms', (extract(epoch from t) * 1000)::bigint,
    'can_write',     st in ('trial', 'active')
  );
end;
$$;

revoke all     on function public.fintrack_entitlement() from public, anon;
grant  execute on function public.fintrack_entitlement() to authenticated;


-- ---------------------------------------------------------------------
-- 6b. RPC : fintrack_start_trial()  — activation UNIQUE de l'essai de 7 jours
--     Refuse : non authentifié / essai déjà utilisé / abonnement actif.
--     Codes d'erreur renvoyés (message) : not_authenticated,
--     trial_already_used, subscription_active.
-- ---------------------------------------------------------------------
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

  -- Verrou de ligne : deux clics simultanés ne peuvent pas créer deux essais.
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

revoke all     on function public.fintrack_start_trial() from public, anon;
grant  execute on function public.fintrack_start_trial() to authenticated;


-- ---------------------------------------------------------------------
-- 7. VÉRIFICATIONS MANUELLES (à lancer une par une, connecté en tant
--    qu'utilisateur de test via l'application, pas dans l'éditeur SQL)
-- ---------------------------------------------------------------------
-- a) Politiques en place :
--    select tablename, policyname, permissive, cmd from pg_policies
--     where schemaname='public' and tablename like 'fintrack_%' order by 1,4,2;
--    Attendu pour fintrack_data : vos politiques existantes + 3 politiques
--    RESTRICTIVE "fintrack_data_write_needs_entitlement_*".
--
-- b) Droits des fonctions :
--    select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon_ok,
--           has_function_privilege('authenticated', p.oid, 'execute') as auth_ok
--      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--     where n.nspname='public' and p.proname like 'fintrack_%';
--    Attendu : anon_ok = false, auth_ok = true.
--
-- c) Dans l'application, avant activation de l'essai : une synchronisation doit
--    être refusée par le serveur (aucune ligne créée dans fintrack_data).


-- ---------------------------------------------------------------------
-- ANNEXE (administrateur uniquement — Table Editor ou SQL Editor, JAMAIS depuis
-- l'application) : accorder manuellement un abonnement payé, en attendant
-- l'intégration d'un prestataire de paiement.
-- Durées : mensuel 30 j, trimestriel 90 j, semestriel 180 j, annuel 365 j.
-- ---------------------------------------------------------------------
-- insert into public.fintrack_subscriptions
--        (user_id, plan, status, started_at, expires_at, trial_used, updated_at)
-- values ('<UUID-de-l-utilisateur>', 'monthly', 'active', now(), now() + interval '30 days', false, now())
-- on conflict (user_id) do update
--    set plan = excluded.plan, status = 'active', started_at = excluded.started_at,
--        expires_at = excluded.expires_at, updated_at = now();
-- (trial_used n'est pas modifié : décidez vous-même si un abonné peut encore
--  bénéficier de l'essai ; mettez true pour l'interdire.)
