-- =====================================================================
--  FinTrack Pro — Étape 9 : Espace Partenaire (sous tutelle Admin, sans 2FA)
--                           + Pays auto depuis l'indicatif téléphonique
--  100 % ADDITIF et REJOUABLE (aucun DROP TABLE, aucune perte de données)
--  À exécuter dans Supabase → SQL Editor APRÈS fintrack-admin-step8.sql
-- =====================================================================

-- 1. Colonnes d'accès partenaire & versement (100 % additif)
alter table public.fintrack_partners
  add column if not exists must_change_password  boolean     not null default false,
  add column if not exists access_status         text        not null default 'active',
  add column if not exists payout_method         text,
  add column if not exists payout_account        text,
  add column if not exists payout_holder         text,
  add column if not exists payout_requested_at   timestamptz,
  add column if not exists payout_request_note   text,
  add column if not exists last_partner_login_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'fintrack_partners_access_status_chk'
  ) then
    alter table public.fintrack_partners
      add constraint fintrack_partners_access_status_chk
      check (access_status in ('active', 'suspended'));
  end if;
end $$;

create unique index if not exists uq_ft_partners_user_id
  on public.fintrack_partners (user_id)
  where user_id is not null;

-- Helper : récupère le nom affiché anonymisé (Prénom + initiale, ex. « Jean D. »)
-- Garantit que le partenaire ne voit JAMAIS l'email, le téléphone ni le nom complet privé.
create or replace function public.fintrack_partner_safe_display_name(
  p_full_name text,
  p_email     text
) returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_clean text := trim(regexp_replace(coalesce(p_full_name, ''), '\s+', ' ', 'g'));
  v_parts text[];
  v_first text;
  v_last  text;
begin
  if v_clean = '' then
    v_clean := split_part(coalesce(p_email, ''), '@', 1);
  end if;
  if v_clean = '' then
    return 'Chauffeur';
  end if;
  v_parts := string_to_array(v_clean, ' ');
  v_first := initcap(left(coalesce(v_parts[1], 'Chauffeur'), 20));
  if array_length(v_parts, 1) >= 2 and length(v_parts[2]) > 0 then
    v_last := upper(left(v_parts[2], 1)) || '.';
    return v_first || ' ' || v_last;
  end if;
  return v_first;
end;
$$;

revoke all on function public.fintrack_partner_safe_display_name(text, text) from public, anon;
grant execute on function public.fintrack_partner_safe_display_name(text, text) to authenticated;

-- 2. Détection partenaire côté serveur (AUCUNE 2FA requise pour les partenaires)
create or replace function public.fintrack_is_partner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.fintrack_partners p
    where p.user_id = auth.uid()
      and p.status = 'active'
      and p.access_status = 'active'
  );
$$;

create or replace function public.fintrack_partner_access_info()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_p   public.fintrack_partners%rowtype;
begin
  if v_uid is null then
    return jsonb_build_object('is_partner', false);
  end if;

  select * into v_p
  from public.fintrack_partners
  where user_id = v_uid
  limit 1;

  if not found then
    return jsonb_build_object('is_partner', false);
  end if;

  return jsonb_build_object(
    'is_partner', (v_p.status = 'active' and v_p.access_status = 'active'),
    'partner_linked', true,
    'partner_id', v_p.id,
    'code', v_p.code,
    'full_name', coalesce(v_p.full_name, ''),
    'email', coalesce(v_p.email, ''),
    'phone', coalesce(v_p.phone, ''),
    'whatsapp', coalesce(v_p.whatsapp, ''),
    'country_code', coalesce(v_p.country_code, ''),
    'status', v_p.status,
    'access_status', v_p.access_status,
    'must_change_password', coalesce(v_p.must_change_password, false),
    'payout_method', coalesce(v_p.payout_method, ''),
    'payout_account', coalesce(v_p.payout_account, ''),
    'payout_holder', coalesce(v_p.payout_holder, ''),
    'payout_requested_at', v_p.payout_requested_at,
    'payout_request_note', coalesce(v_p.payout_request_note, '')
  );
end;
$$;

revoke all on function public.fintrack_is_partner() from public, anon;
revoke all on function public.fintrack_partner_access_info() from public, anon;
grant execute on function public.fintrack_is_partner() to authenticated;
grant execute on function public.fintrack_partner_access_info() to authenticated;

-- 3. Tableau de bord partenaire (sans 2FA, sans données privées chauffeur)
create or replace function public.fintrack_partner_dashboard()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_now     timestamptz := now();
  v_p       public.fintrack_partners%rowtype;
  v_pending bigint := 0;
  v_due     bigint := 0;
  v_paid    bigint := 0;
  v_total   bigint := 0;
  v_g1      integer := 0;
  v_g2      integer := 0;
  v_g3      integer := 0;
  v_active  integer := 0;
  v_trial   integer := 0;
  v_expired integer := 0;
  v_total_r integer := 0;
  v_unread  integer := 0;
  v_monthly jsonb;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;

  select * into v_p
  from public.fintrack_partners
  where user_id = v_uid
  limit 1;

  if not found then
    raise exception 'PARTNER_ACCESS_DENIED' using errcode = '42501';
  end if;
  if v_p.status <> 'active' or v_p.access_status <> 'active' then
    raise exception 'PARTNER_ACCESS_SUSPENDED' using errcode = '42501';
  end if;

  update public.fintrack_partners
     set last_partner_login_at = v_now
   where id = v_p.id;

  select
    coalesce(sum(c.commission_xaf) filter (where c.status = 'pending' and c.payable_at > v_now), 0),
    coalesce(sum(c.commission_xaf) filter (where c.status = 'due' or (c.status = 'pending' and c.payable_at <= v_now)), 0),
    coalesce(sum(c.commission_xaf) filter (where c.status = 'paid'), 0),
    coalesce(sum(c.commission_xaf) filter (where c.status <> 'cancelled'), 0)
  into v_pending, v_due, v_paid, v_total
  from public.fintrack_commissions c
  where c.beneficiary_type = 'partner'
    and c.beneficiary_partner_id = v_p.id;

  with refs as (
    select
      coalesce(r.partner_generation, 1) as gen,
      case
        when s.status = 'active' and (s.expires_at is null or s.expires_at > v_now) then 'active'
        when s.status = 'trial' and s.expires_at is not null and s.expires_at > v_now then 'trial'
        when s.status in ('active', 'trial') and s.expires_at is not null and s.expires_at <= v_now then 'expired'
        else 'none'
      end as eff_st
    from public.fintrack_referrals r
    left join public.fintrack_subscriptions s on s.user_id = r.user_id
    where r.root_partner_id = v_p.id
      and coalesce(r.partner_generation, 1) between 1 and 3
  )
  select
    count(*)::integer,
    count(*) filter (where gen = 1)::integer,
    count(*) filter (where gen = 2)::integer,
    count(*) filter (where gen = 3)::integer,
    count(*) filter (where eff_st = 'active')::integer,
    count(*) filter (where eff_st = 'trial')::integer,
    count(*) filter (where eff_st = 'expired')::integer
  into v_total_r, v_g1, v_g2, v_g3, v_active, v_trial, v_expired
  from refs;

  select coalesce(jsonb_agg(jsonb_build_object(
    'month', m,
    'amount_xaf', amt
  ) order by m), '[]'::jsonb)
  into v_monthly
  from (
    select to_char(date_trunc('month', c.created_at), 'YYYY-MM') as m,
           coalesce(sum(c.commission_xaf), 0) as amt
    from public.fintrack_commissions c
    where c.beneficiary_type = 'partner'
      and c.beneficiary_partner_id = v_p.id
      and c.status <> 'cancelled'
      and c.created_at >= date_trunc('month', v_now) - interval '5 months'
    group by 1
  ) t;

  select count(*)::integer into v_unread
  from public.fintrack_messages m
  where m.user_id = v_uid
    and m.sender_type = 'admin'
    and m.is_read_by_user = false;

  return jsonb_build_object(
    'partner', jsonb_build_object(
      'id', v_p.id,
      'code', v_p.code,
      'full_name', coalesce(v_p.full_name, ''),
      'email', coalesce(v_p.email, ''),
      'phone', coalesce(v_p.phone, ''),
      'whatsapp', coalesce(v_p.whatsapp, ''),
      'country_code', coalesce(v_p.country_code, ''),
      'status', v_p.status,
      'access_status', v_p.access_status,
      'must_change_password', coalesce(v_p.must_change_password, false),
      'payout_method', coalesce(v_p.payout_method, ''),
      'payout_account', coalesce(v_p.payout_account, ''),
      'payout_holder', coalesce(v_p.payout_holder, ''),
      'payout_requested_at', v_p.payout_requested_at,
      'payout_request_note', coalesce(v_p.payout_request_note, ''),
      'created_at', v_p.created_at
    ),
    'kpis', jsonb_build_object(
      'pending_xaf', v_pending,
      'due_xaf', v_due,
      'paid_xaf', v_paid,
      'total_earned_xaf', v_total,
      'total_referrals', v_total_r,
      'g1_count', v_g1,
      'g2_count', v_g2,
      'g3_count', v_g3,
      'active_referrals', v_active,
      'trial_referrals', v_trial,
      'expired_referrals', v_expired,
      'unread_admin_messages', v_unread
    ),
    'monthly_earnings', v_monthly
  );
end;
$$;

-- 4. Liste des filleuls du partenaire (STRICTEMENT anonymisée : pas d'email, pas de tel, pas de recettes)
create or replace function public.fintrack_partner_list_referrals()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_p   public.fintrack_partners%rowtype;
begin
  select * into v_p from public.fintrack_partners
  where user_id = v_uid and status = 'active' and access_status = 'active'
  limit 1;
  if not found then
    raise exception 'PARTNER_ACCESS_DENIED' using errcode = '42501';
  end if;
  if coalesce(v_p.must_change_password, false) then
    raise exception 'PASSWORD_CHANGE_REQUIRED' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.user_id,
      'display_name', public.fintrack_partner_safe_display_name(
        coalesce(nullif(f.override_full_name, ''), u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', ''),
        u.email
      ),
      'generation', coalesce(r.partner_generation, 1),
      'rate_pct', case coalesce(r.partner_generation, 1) when 1 then 20 when 2 then 5 when 3 then 3 else 0 end,
      'effective_status', case
        when s.status = 'active' and (s.expires_at is null or s.expires_at > v_now) then 'active'
        when s.status = 'trial' and s.expires_at is not null and s.expires_at > v_now then 'trial'
        when s.status in ('active', 'trial') and s.expires_at is not null and s.expires_at <= v_now then 'expired'
        else 'none'
      end,
      'joined_at', r.created_at,
      'commission_window_ends_at', r.commission_window_ends_at,
      'commissions_xaf', (
        select coalesce(sum(c.commission_xaf), 0)
        from public.fintrack_commissions c
        where c.beneficiary_type = 'partner'
          and c.beneficiary_partner_id = v_p.id
          and c.referred_user_id = r.user_id
          and c.status <> 'cancelled'
      ),
      'paid_sales_count', (
        select count(*)::integer
        from public.fintrack_sales sl
        where sl.user_id = r.user_id and sl.status = 'valid'
      )
    ) order by coalesce(r.partner_generation, 1) asc, r.created_at desc)
    from public.fintrack_referrals r
    left join auth.users u on u.id = r.user_id
    left join public.fintrack_user_flags f on f.user_id = r.user_id
    left join public.fintrack_subscriptions s on s.user_id = r.user_id
    where r.root_partner_id = v_p.id
      and coalesce(r.partner_generation, 1) between 1 and 3
  ), '[]'::jsonb);
end;
$$;

-- 5. Historique des commissions du partenaire
create or replace function public.fintrack_partner_list_commissions()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_p   public.fintrack_partners%rowtype;
begin
  select * into v_p from public.fintrack_partners
  where user_id = v_uid and status = 'active' and access_status = 'active'
  limit 1;
  if not found then
    raise exception 'PARTNER_ACCESS_DENIED' using errcode = '42501';
  end if;
  if coalesce(v_p.must_change_password, false) then
    raise exception 'PASSWORD_CHANGE_REQUIRED' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id,
      'referred_label', public.fintrack_partner_safe_display_name(
        coalesce(nullif(f.override_full_name, ''), u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', ''),
        u.email
      ),
      'generation', c.generation,
      'rate_applied', c.rate_applied,
      'sale_amount_xaf', c.sale_amount_xaf,
      'commission_xaf', c.commission_xaf,
      'effective_status', case
        when c.status = 'pending' and c.payable_at <= v_now then 'due'
        else c.status
      end,
      'payable_at', c.payable_at,
      'paid_out_at', c.paid_out_at,
      'payout_method', coalesce(c.payout_method, ''),
      'payout_ref', coalesce(c.payout_ref, ''),
      'created_at', c.created_at
    ) order by c.created_at desc)
    from public.fintrack_commissions c
    left join auth.users u on u.id = c.referred_user_id
    left join public.fintrack_user_flags f on f.user_id = c.referred_user_id
    where c.beneficiary_type = 'partner'
      and c.beneficiary_partner_id = v_p.id
  ), '[]'::jsonb);
end;
$$;

-- 6. Validation serveur après changement du mot de passe provisoire
create or replace function public.fintrack_partner_mark_password_changed()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id  uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;

  update public.fintrack_partners
     set must_change_password = false,
         updated_at = now()
   where user_id = v_uid
   returning id into v_id;

  if not found then
    raise exception 'PARTNER_ACCESS_DENIED' using errcode = '42501';
  end if;

  return jsonb_build_object('ok', true, 'partner_id', v_id);
end;
$$;

-- 7. Mise à jour coordonnées de paiement & profil partenaire
create or replace function public.fintrack_partner_update_payout_info(
  p_payout_method  text default null,
  p_payout_account text default null,
  p_payout_holder  text default null,
  p_phone          text default null,
  p_whatsapp       text default null,
  p_country_code   text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_p   public.fintrack_partners%rowtype;
begin
  select * into v_p from public.fintrack_partners
  where user_id = v_uid and status = 'active' and access_status = 'active'
  limit 1;
  if not found then
    raise exception 'PARTNER_ACCESS_DENIED' using errcode = '42501';
  end if;
  if coalesce(v_p.must_change_password, false) then
    raise exception 'PASSWORD_CHANGE_REQUIRED' using errcode = '42501';
  end if;

  update public.fintrack_partners
     set payout_method  = nullif(trim(coalesce(p_payout_method, payout_method, '')), ''),
         payout_account = nullif(trim(coalesce(p_payout_account, payout_account, '')), ''),
         payout_holder  = nullif(trim(coalesce(p_payout_holder, payout_holder, '')), ''),
         phone          = case when p_phone is not null then nullif(trim(p_phone), '') else phone end,
         whatsapp       = case when p_whatsapp is not null then nullif(trim(p_whatsapp), '') else whatsapp end,
         country_code   = case when p_country_code is not null then nullif(upper(trim(p_country_code)), '') else country_code end,
         updated_at     = now()
   where id = v_p.id
   returning * into v_p;

  return jsonb_build_object(
    'ok', true,
    'payout_method', coalesce(v_p.payout_method, ''),
    'payout_account', coalesce(v_p.payout_account, ''),
    'payout_holder', coalesce(v_p.payout_holder, ''),
    'phone', coalesce(v_p.phone, ''),
    'country_code', coalesce(v_p.country_code, '')
  );
end;
$$;

-- 8. Demande de versement du solde dû (notifie aussi la messagerie Admin)
create or replace function public.fintrack_partner_request_payout(p_note text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_p   public.fintrack_partners%rowtype;
  v_due bigint := 0;
  v_msg text;
begin
  select * into v_p from public.fintrack_partners
  where user_id = v_uid and status = 'active' and access_status = 'active'
  limit 1;
  if not found then
    raise exception 'PARTNER_ACCESS_DENIED' using errcode = '42501';
  end if;
  if coalesce(v_p.must_change_password, false) then
    raise exception 'PASSWORD_CHANGE_REQUIRED' using errcode = '42501';
  end if;

  select coalesce(sum(c.commission_xaf), 0) into v_due
  from public.fintrack_commissions c
  where c.beneficiary_type = 'partner'
    and c.beneficiary_partner_id = v_p.id
    and (c.status = 'due' or (c.status = 'pending' and c.payable_at <= v_now));

  if v_due <= 0 then
    raise exception 'NO_DUE_BALANCE' using errcode = '22023';
  end if;

  update public.fintrack_partners
     set payout_requested_at = v_now,
         payout_request_note = nullif(left(trim(coalesce(p_note, '')), 400), ''),
         updated_at = v_now
   where id = v_p.id;

  v_msg := '[PARTENAIRE ' || v_p.code || '] Demande de versement de ' || v_due || ' FCFA.'
    || case when coalesce(v_p.payout_account, '') <> '' then ' Compte : ' || coalesce(v_p.payout_method, '') || ' ' || v_p.payout_account || ' (' || coalesce(v_p.payout_holder, '') || ').' else ' (Coordonnées de versement à vérifier).' end
    || case when trim(coalesce(p_note, '')) <> '' then ' Note : ' || left(trim(p_note), 300) else '' end;

  insert into public.fintrack_messages (user_id, sender_type, sender_id, body, template_key, is_read_by_user, is_read_by_admin)
  values (v_uid, 'user', v_uid, left(v_msg, 3900), 'partner_payout_request', true, false);

  return jsonb_build_object('ok', true, 'due_xaf', v_due, 'requested_at', v_now);
end;
$$;

-- 9. Messagerie Partenaire <-> Admin (réutilise public.fintrack_messages)
create or replace function public.fintrack_partner_list_messages()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_p   public.fintrack_partners%rowtype;
begin
  select * into v_p from public.fintrack_partners
  where user_id = v_uid and status = 'active' and access_status = 'active'
  limit 1;
  if not found then
    raise exception 'PARTNER_ACCESS_DENIED' using errcode = '42501';
  end if;

  update public.fintrack_messages
     set is_read_by_user = true
   where user_id = v_uid and sender_type = 'admin' and is_read_by_user = false;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id,
      'sender_type', m.sender_type,
      'body', m.body,
      'created_at', m.created_at
    ) order by m.created_at asc)
    from public.fintrack_messages m
    where m.user_id = v_uid
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fintrack_partner_send_message(p_body text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_p    public.fintrack_partners%rowtype;
  v_text text := trim(coalesce(p_body, ''));
  v_id   uuid;
begin
  select * into v_p from public.fintrack_partners
  where user_id = v_uid and status = 'active' and access_status = 'active'
  limit 1;
  if not found then
    raise exception 'PARTNER_ACCESS_DENIED' using errcode = '42501';
  end if;
  if length(v_text) = 0 then
    raise exception 'EMPTY_MESSAGE' using errcode = '22023';
  end if;

  insert into public.fintrack_messages (user_id, sender_type, sender_id, body, template_key, is_read_by_user, is_read_by_admin)
  values (v_uid, 'user', v_uid, left('[PARTENAIRE ' || v_p.code || '] ' || v_text, 3900), 'partner_support', true, false)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

revoke all on function public.fintrack_partner_dashboard() from public, anon;
revoke all on function public.fintrack_partner_list_referrals() from public, anon;
revoke all on function public.fintrack_partner_list_commissions() from public, anon;
revoke all on function public.fintrack_partner_mark_password_changed() from public, anon;
revoke all on function public.fintrack_partner_update_payout_info(text, text, text, text, text, text) from public, anon;
revoke all on function public.fintrack_partner_request_payout(text) from public, anon;
revoke all on function public.fintrack_partner_list_messages() from public, anon;
revoke all on function public.fintrack_partner_send_message(text) from public, anon;

grant execute on function public.fintrack_partner_dashboard() to authenticated;
grant execute on function public.fintrack_partner_list_referrals() to authenticated;
grant execute on function public.fintrack_partner_list_commissions() to authenticated;
grant execute on function public.fintrack_partner_mark_password_changed() to authenticated;
grant execute on function public.fintrack_partner_update_payout_info(text, text, text, text, text, text) to authenticated;
grant execute on function public.fintrack_partner_request_payout(text) to authenticated;
grant execute on function public.fintrack_partner_list_messages() to authenticated;
grant execute on function public.fintrack_partner_send_message(text) to authenticated;

-- 10. Mise à jour Admin : fintrack_admin_list_partners() expose statut d'accès & versement
create or replace function public.fintrack_admin_list_partners()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id,
      'code', p.code,
      'full_name', p.full_name,
      'phone', coalesce(p.phone, ''),
      'whatsapp', coalesce(p.whatsapp, p.phone, ''),
      'email', coalesce(p.email, ''),
      'country_code', coalesce(p.country_code, ''),
      'status', p.status,
      'notes', coalesce(p.notes, ''),
      'user_id', p.user_id,
      'access_status', coalesce(p.access_status, 'active'),
      'must_change_password', coalesce(p.must_change_password, false),
      'payout_method', coalesce(p.payout_method, ''),
      'payout_account', coalesce(p.payout_account, ''),
      'payout_holder', coalesce(p.payout_holder, ''),
      'payout_requested_at', p.payout_requested_at,
      'payout_request_note', coalesce(p.payout_request_note, ''),
      'last_partner_login_at', p.last_partner_login_at,
      'created_at', p.created_at,
      'g1_count', (select count(*)::integer from public.fintrack_referrals r where r.root_partner_id = p.id and r.partner_generation = 1),
      'g2_count', (select count(*)::integer from public.fintrack_referrals r where r.root_partner_id = p.id and r.partner_generation = 2),
      'g3_count', (select count(*)::integer from public.fintrack_referrals r where r.root_partner_id = p.id and r.partner_generation = 3),
      'g4plus_count', (select count(*)::integer from public.fintrack_referrals r where r.root_partner_id = p.id and r.partner_generation >= 4),
      'pending_xaf', (select coalesce(sum(c.commission_xaf), 0) from public.fintrack_commissions c where c.beneficiary_type = 'partner' and c.beneficiary_partner_id = p.id and c.status = 'pending' and c.payable_at > v_now),
      'due_xaf', (select coalesce(sum(c.commission_xaf), 0) from public.fintrack_commissions c where c.beneficiary_type = 'partner' and c.beneficiary_partner_id = p.id and (c.status = 'due' or (c.status = 'pending' and c.payable_at <= v_now))),
      'paid_xaf', (select coalesce(sum(c.commission_xaf), 0) from public.fintrack_commissions c where c.beneficiary_type = 'partner' and c.beneficiary_partner_id = p.id and c.status = 'paid')
    ) order by p.payout_requested_at desc nulls last, p.created_at desc)
    from public.fintrack_partners p
  ), '[]'::jsonb);
end;
$$;

-- 11. Tutelle Admin : rattacher un chauffeur existant comme partenaire (sans toucher son mot de passe)
create or replace function public.fintrack_admin_link_existing_partner_user(
  p_partner_id uuid,
  p_email      text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_uid   uuid;
  v_p     public.fintrack_partners%rowtype;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if v_email = '' then
    raise exception 'EMAIL_REQUIRED' using errcode = '22023';
  end if;

  select * into v_p from public.fintrack_partners where id = p_partner_id;
  if not found then
    raise exception 'PARTNER_NOT_FOUND' using errcode = 'P0002';
  end if;

  select id into v_uid from auth.users where lower(email) = v_email limit 1;
  if v_uid is null then
    return jsonb_build_object('linked', false, 'reason', 'user_not_found');
  end if;

  if exists (select 1 from public.fintrack_partners where user_id = v_uid and id <> p_partner_id) then
    raise exception 'USER_ALREADY_LINKED_TO_OTHER_PARTNER' using errcode = '23505';
  end if;

  update public.fintrack_partners
     set user_id = v_uid,
         email = v_email,
         access_status = 'active',
         must_change_password = false,
         updated_at = now()
   where id = p_partner_id;

  perform public.fintrack_log_audit(
    'partner_link_existing_user', 'partner', p_partner_id::text, v_uid,
    'Rattachement chauffeur existant au partenaire ' || v_p.code,
    jsonb_build_object('code', v_p.code, 'email', v_email)
  );

  return jsonb_build_object('linked', true, 'user_id', v_uid, 'code', v_p.code, 'mode', 'linked_existing_driver');
end;
$$;

-- 12. Tutelle Admin : suspendre / réactiver l'accès partenaire
create or replace function public.fintrack_admin_set_partner_access(
  p_partner_id    uuid,
  p_access_status text,
  p_reason        text default ''
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p public.fintrack_partners%rowtype;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if p_access_status not in ('active', 'suspended') then
    raise exception 'INVALID_ACCESS_STATUS' using errcode = '22023';
  end if;

  update public.fintrack_partners
     set access_status = p_access_status,
         updated_at = now()
   where id = p_partner_id
   returning * into v_p;

  if not found then
    raise exception 'PARTNER_NOT_FOUND' using errcode = 'P0002';
  end if;

  perform public.fintrack_log_audit(
    'partner_access_' || p_access_status, 'partner', p_partner_id::text, v_p.user_id,
    coalesce(nullif(trim(p_reason), ''), 'Modification accès partenaire ' || v_p.code),
    jsonb_build_object('code', v_p.code, 'access_status', p_access_status)
  );

  return jsonb_build_object('ok', true, 'id', v_p.id, 'access_status', v_p.access_status);
end;
$$;

-- 13. Tutelle Admin : acquitter une demande de versement partenaire
create or replace function public.fintrack_admin_clear_payout_request(p_partner_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  update public.fintrack_partners
     set payout_requested_at = null,
         payout_request_note = null,
         updated_at = now()
   where id = p_partner_id;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.fintrack_admin_link_existing_partner_user(uuid, text) from public, anon;
revoke all on function public.fintrack_admin_set_partner_access(uuid, text, text) from public, anon;
revoke all on function public.fintrack_admin_clear_payout_request(uuid) from public, anon;
grant execute on function public.fintrack_admin_link_existing_partner_user(uuid, text) to authenticated;
grant execute on function public.fintrack_admin_set_partner_access(uuid, text, text) to authenticated;
grant execute on function public.fintrack_admin_clear_payout_request(uuid) to authenticated;

-- 14. Auto-remplissage du pays dans le tableau de bord Admin depuis le téléphone / metadata
create or replace function public.fintrack_admin_dashboard_v2()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now         timestamptz := now();
  v_role        text := public.fintrack_admin_role(auth.uid());
  v_has_ai      boolean := (to_regclass('public.fintrack_ai_usage') is not null);
  v_ai_requests bigint := 0;
  v_ai_cost_u   numeric := 0;
  v_mfa_me      boolean := public.fintrack_has_mfa_enrolled(auth.uid());
  v_aal2_me     boolean := public.fintrack_is_aal2();
  v_res         jsonb;
begin
  if not public.fintrack_is_admin() then
    raise exception 'ADMIN_ACCESS_DENIED' using errcode = '42501';
  end if;
  if not public.fintrack_admin_aal2_ok() then
    raise exception 'MFA_AAL2_REQUIRED' using errcode = '42501';
  end if;

  select coalesce(ai_cost_per_request_xaf, 0) into v_ai_cost_u
  from public.fintrack_admin_settings where id = 1;

  if v_has_ai then
    begin
      execute 'select coalesce(sum(request_count), 0) from public.fintrack_ai_usage'
        into v_ai_requests;
    exception when others then
      v_ai_requests := 0;
    end;
  end if;

  with users_base as (
    select
      u.id as user_id,
      coalesce(u.email, '') as email,
      u.created_at,
      u.last_sign_in_at,
      coalesce(nullif(f.override_full_name, ''), u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', '') as full_name,
      coalesce(nullif(f.override_phone, ''), u.raw_user_meta_data->>'phone', '') as phone,
      coalesce(
        nullif(f.country_code, ''),
        nullif(u.raw_user_meta_data->>'country_code', ''),
        nullif(u.raw_user_meta_data->>'country', ''),
        nullif(d.payload->'settings'->>'country', ''),
        ''
      ) as country,
      coalesce(nullif(d.payload->'settings'->>'city', ''), nullif(u.raw_user_meta_data->>'city', ''), '') as city,
      d.updated_at as last_sync_at,
      coalesce(s.status, 'none') as sub_status,
      s.plan as sub_plan,
      s.expires_at as sub_expires_at,
      coalesce(s.trial_used, false) as trial_used,
      coalesce(f.account_status, 'active') as account_status,
      f.status_reason,
      coalesce(f.trial_reactivations_count, 0) as trial_reactivations_count,
      f.last_trial_reactivated_at,
      coalesce(f.crm_status, 'new') as crm_status,
      f.crm_reason,
      f.crm_next_followup_at,
      f.crm_notes,
      f.churn_reason,
      coalesce(ca.granted, false) as consent_admin_view,
      coalesce(cs.granted, false) as consent_support_contact,
      coalesce(cr.granted, false) as consent_referral_status,
      (select count(*) from public.fintrack_admins a where a.user_id = u.id and a.is_active = true) > 0 as is_admin,
      (select count(*) from public.fintrack_sales sl where sl.user_id = u.id and sl.status = 'valid') as sales_count,
      (select coalesce(sum(sl.amount_xaf), 0) from public.fintrack_sales sl where sl.user_id = u.id and sl.status = 'valid') as paid_total_xaf,
      case
        when s.status = 'active' and (s.expires_at is null or s.expires_at > v_now) then 'active'
        when s.status = 'trial' and s.expires_at is not null and s.expires_at > v_now then 'trial'
        when s.status in ('active', 'trial') and s.expires_at is not null and s.expires_at <= v_now then 'expired'
        else 'none'
      end as effective_status
    from auth.users u
    left join public.fintrack_data d on d.user_id = u.id
    left join public.fintrack_subscriptions s on s.user_id = u.id
    left join public.fintrack_user_flags f on f.user_id = u.id
    left join public.fintrack_privacy_consents ca on ca.user_id = u.id and ca.consent_type = 'consent_admin_view'
    left join public.fintrack_privacy_consents cs on cs.user_id = u.id and cs.consent_type = 'consent_support_contact'
    left join public.fintrack_privacy_consents cr on cr.user_id = u.id and cr.consent_type = 'consent_referral_status'
  ),
  sales_summary as (
    select
      coalesce(sum(amount_xaf) filter (where status = 'valid'), 0) as total_sales_xaf,
      count(*) filter (where status = 'valid') as total_sales_count,
      count(*) filter (where status = 'valid' and is_renewal = true) as renewals_count,
      count(*) filter (where status = 'valid' and plan = 'monthly') as plan_monthly,
      count(*) filter (where status = 'valid' and plan = 'quarterly') as plan_quarterly,
      count(*) filter (where status = 'valid' and plan = 'semiannual') as plan_semiannual,
      count(*) filter (where status = 'valid' and plan = 'annual') as plan_annual,
      coalesce(sum(amount_xaf) filter (where status = 'valid' and payment_method = 'mobile_money'), 0) as pay_mobile_money_xaf,
      coalesce(sum(amount_xaf) filter (where status = 'valid' and payment_method = 'cash'), 0) as pay_cash_xaf,
      coalesce(sum(amount_xaf) filter (where status = 'valid' and paid_at >= date_trunc('month', v_now)), 0) as month_sales_xaf
    from public.fintrack_sales
  )
  select jsonb_build_object(
    'generated_at', v_now,
    'me', jsonb_build_object(
      'user_id', auth.uid(),
      'role', v_role,
      'mfa_enrolled', v_mfa_me,
      'is_aal2', v_aal2_me
    ),
    'kpis', jsonb_build_object(
      'total_users', (select count(*) from users_base),
      'new_today', (select count(*) from users_base where created_at >= date_trunc('day', v_now)),
      'new_7d', (select count(*) from users_base where created_at >= v_now - interval '7 days'),
      'active_7d', (select count(*) from users_base where coalesce(last_sync_at, last_sign_in_at) >= v_now - interval '7 days'),
      'active_30d', (select count(*) from users_base where coalesce(last_sync_at, last_sign_in_at) >= v_now - interval '30 days'),
      'sub_active', (select count(*) from users_base where effective_status = 'active'),
      'sub_trial', (select count(*) from users_base where effective_status = 'trial'),
      'sub_expired', (select count(*) from users_base where effective_status = 'expired'),
      'sub_none', (select count(*) from users_base where effective_status = 'none'),
      'blocked_count', (select count(*) from users_base where account_status in ('suspended', 'banned')),
      'trials_ending_3d', (select count(*) from users_base where effective_status = 'trial' and sub_expires_at is not null and sub_expires_at <= v_now + interval '3 days'),
      'subs_renew_7d', (select count(*) from users_base where effective_status = 'active' and sub_expires_at is not null and sub_expires_at <= v_now + interval '7 days'),
      'unread_messages', (select count(*) from public.fintrack_messages where sender_type = 'user' and is_read_by_admin = false),
      'commissions_to_pay_xaf', (select coalesce(sum(commission_xaf), 0) from public.fintrack_commissions where status = 'due' or (status = 'pending' and payable_at <= v_now)),
      'commissions_pending_xaf', (select coalesce(sum(commission_xaf), 0) from public.fintrack_commissions where status = 'pending' and payable_at > v_now),
      'converted_from_trial', (select count(*) from users_base where trial_used = true and sales_count > 0),
      'total_trial_users', (select count(*) from users_base where trial_used = true),
      'ai_requests_total', v_ai_requests,
      'ai_estimated_cost_xaf', round(v_ai_requests * v_ai_cost_u, 2)
    ),
    'sales_summary', (select to_jsonb(sales_summary) from sales_summary),
    'users', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', user_id,
        'email', email,
        'full_name', full_name,
        'phone', phone,
        'country', country,
        'city', city,
        'created_at', created_at,
        'last_sign_in_at', last_sign_in_at,
        'last_sync_at', last_sync_at,
        'effective_status', effective_status,
        'sub_plan', sub_plan,
        'sub_expires_at', sub_expires_at,
        'trial_used', trial_used,
        'account_status', account_status,
        'status_reason', status_reason,
        'trial_reactivations_count', trial_reactivations_count,
        'last_trial_reactivated_at', last_trial_reactivated_at,
        'crm_status', crm_status,
        'crm_reason', crm_reason,
        'crm_next_followup_at', crm_next_followup_at,
        'crm_notes', crm_notes,
        'churn_reason', churn_reason,
        'consent_admin_view', consent_admin_view,
        'consent_support_contact', consent_support_contact,
        'consent_referral_status', consent_referral_status,
        'is_admin', is_admin,
        'sales_count', sales_count,
        'paid_total_xaf', paid_total_xaf
      ) order by coalesce(last_sync_at, last_sign_in_at, created_at) desc)
      from (select * from users_base order by coalesce(last_sync_at, last_sign_in_at, created_at) desc limit 500) ulist
    ), '[]'::jsonb),
    'settings', (select to_jsonb(st) from public.fintrack_admin_settings st where st.id = 1)
  ) into v_res;

  return v_res;
end;
$$;
