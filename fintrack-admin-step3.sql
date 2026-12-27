-- =====================================================================
--  FinTrack Pro — Étape 3 : RPCs du Tableau de bord Admin, Chauffeurs,
--                           CRM, Ventes/Reçus & Journal d'audit
--  100 % ADDITIF et REJOUABLE — À exécuter APRÈS fintrack-admin.sql
-- =====================================================================

-- 1. Tableau de bord + liste chauffeurs (respecte consent_admin_view !)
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
      coalesce(f.country_code, nullif(d.payload->'settings'->>'country', ''), '') as country,
      coalesce(d.payload->'settings'->>'city', '') as city,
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

-- 2. Mise à jour CRM + nom/téléphone/pays/raison de départ
create or replace function public.fintrack_admin_update_driver_crm(
  p_user_id          uuid,
  p_crm_status       text default null,
  p_crm_reason       text default null,
  p_next_followup    date default null,
  p_crm_notes        text default null,
  p_full_name        text default null,
  p_phone            text default null,
  p_country_code     text default null,
  p_churn_reason     text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  if p_crm_status is not null and p_crm_status not in ('new', 'contacted', 'followup', 'interested', 'refused', 'converted') then
    raise exception 'INVALID_CRM_STATUS' using errcode = '22023';
  end if;

  insert into public.fintrack_user_flags (user_id, crm_status, crm_reason, crm_next_followup_at, crm_notes, override_full_name, override_phone, country_code, churn_reason, updated_at)
  values (
    p_user_id,
    coalesce(p_crm_status, 'new'),
    nullif(trim(coalesce(p_crm_reason, '')), ''),
    p_next_followup,
    nullif(trim(coalesce(p_crm_notes, '')), ''),
    nullif(trim(coalesce(p_full_name, '')), ''),
    nullif(trim(coalesce(p_phone, '')), ''),
    nullif(upper(trim(coalesce(p_country_code, ''))), ''),
    nullif(trim(coalesce(p_churn_reason, '')), ''),
    now()
  )
  on conflict (user_id) do update
    set crm_status           = coalesce(p_crm_status, public.fintrack_user_flags.crm_status),
        crm_reason           = case when p_crm_reason is not null then nullif(trim(p_crm_reason), '') else public.fintrack_user_flags.crm_reason end,
        crm_next_followup_at = case when p_next_followup is not null then p_next_followup else public.fintrack_user_flags.crm_next_followup_at end,
        crm_notes            = case when p_crm_notes is not null then nullif(trim(p_crm_notes), '') else public.fintrack_user_flags.crm_notes end,
        override_full_name   = case when p_full_name is not null then nullif(trim(p_full_name), '') else public.fintrack_user_flags.override_full_name end,
        override_phone       = case when p_phone is not null then nullif(trim(p_phone), '') else public.fintrack_user_flags.override_phone end,
        country_code         = case when p_country_code is not null then nullif(upper(trim(p_country_code)), '') else public.fintrack_user_flags.country_code end,
        churn_reason         = case when p_churn_reason is not null then nullif(trim(p_churn_reason), '') else public.fintrack_user_flags.churn_reason end,
        updated_at           = now();

  perform public.fintrack_log_audit('driver_crm_update', 'user', p_user_id::text, p_user_id, 'Mise à jour fiche / suivi commercial', jsonb_build_object('crm_status', p_crm_status));
  return jsonb_build_object('ok', true, 'user_id', p_user_id);
end;
$$;

-- 3. Liste des ventes et reçus (owner / admin)
create or replace function public.fintrack_admin_list_sales(p_limit integer default 200)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.id,
      'receipt_number', s.receipt_number,
      'event_id', s.event_id,
      'user_id', s.user_id,
      'user_email', coalesce(u.email, s.anonymized_user_ref, 'Compte supprimé'),
      'user_name', coalesce(nullif(f.override_full_name, ''), u.raw_user_meta_data->>'full_name', s.anonymized_user_ref, 'Chauffeur'),
      'user_phone', coalesce(nullif(f.override_phone, ''), u.raw_user_meta_data->>'phone', ''),
      'plan', s.plan,
      'days_added', s.days_added,
      'amount_xaf', s.amount_xaf,
      'payment_method', s.payment_method,
      'payment_ref', s.payment_ref,
      'paid_at', s.paid_at,
      'country_code', s.country_code,
      'is_renewal', s.is_renewal,
      'status', s.status,
      'cancel_reason', s.cancel_reason
    ) order by s.paid_at desc)
    from (select * from public.fintrack_sales order by paid_at desc limit greatest(1, least(p_limit, 500))) s
    left join auth.users u on u.id = s.user_id
    left join public.fintrack_user_flags f on f.user_id = s.user_id
  ), '[]'::jsonb);
end;
$$;

-- 4. Journal d'audit (owner voit tout, admin voit ses actions)
create or replace function public.fintrack_admin_list_audit(p_limit integer default 120)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', l.id,
      'actor_email', coalesce(u.email, 'Système'),
      'actor_role', l.actor_role,
      'action', l.action,
      'target_type', l.target_type,
      'target_id', l.target_id,
      'reason', l.reason,
      'meta', l.meta,
      'created_at', l.created_at
    ) order by l.created_at desc)
    from (
      select * from public.fintrack_admin_audit_log
      where public.fintrack_is_owner() or actor_id = auth.uid()
      order by created_at desc
      limit greatest(1, least(p_limit, 300))
    ) l
    left join auth.users u on u.id = l.actor_id
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.fintrack_admin_dashboard_v2() from public, anon;
revoke all on function public.fintrack_admin_update_driver_crm(uuid, text, text, date, text, text, text, text, text) from public, anon;
revoke all on function public.fintrack_admin_list_sales(integer) from public, anon;
revoke all on function public.fintrack_admin_list_audit(integer) from public, anon;

grant execute on function public.fintrack_admin_dashboard_v2() to authenticated;
grant execute on function public.fintrack_admin_update_driver_crm(uuid, text, text, date, text, text, text, text, text) to authenticated;
grant execute on function public.fintrack_admin_list_sales(integer) to authenticated;
grant execute on function public.fintrack_admin_list_audit(integer) to authenticated;
