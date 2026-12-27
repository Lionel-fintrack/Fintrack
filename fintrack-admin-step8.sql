-- =====================================================================
--  FinTrack Pro — Étape 8 : Suivi nominatif des filleuls par partenaire
--                           & Historique des reçus côté chauffeur
--  100 % ADDITIF et REJOUABLE — À exécuter APRÈS fintrack-admin-step567.sql
-- =====================================================================

-- 1. Liste nominative de TOUS les filleuls d'un partenaire (essais, gratuits, actifs, expirés)
--    Réservée aux rôles owner / admin avec double authentification (AAL2)
create or replace function public.fintrack_admin_list_partner_referrals(p_partner_id uuid)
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
  if p_partner_id is null then
    raise exception 'PARTNER_ID_REQUIRED' using errcode = '22023';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', r.user_id,
      'full_name', coalesce(nullif(f.override_full_name, ''), u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', 'Chauffeur'),
      'email', coalesce(u.email, ''),
      'phone', coalesce(nullif(f.override_phone, ''), u.raw_user_meta_data->>'phone', ''),
      'referral_code', coalesce(r.referral_code, ''),
      'generation', coalesce(r.partner_generation, 1),
      'effective_status', case
        when s.status = 'active' and (s.expires_at is null or s.expires_at > v_now) then 'active'
        when s.status = 'trial' and s.expires_at is not null and s.expires_at > v_now then 'trial'
        when s.status in ('active', 'trial') and s.expires_at is not null and s.expires_at <= v_now then 'expired'
        else 'none'
      end,
      'sub_expires_at', s.expires_at,
      'joined_at', r.created_at,
      'first_paid_at', r.first_paid_at,
      'sales_count', (select count(*)::integer from public.fintrack_sales sl where sl.user_id = r.user_id and sl.status = 'valid'),
      'total_paid_xaf', (select coalesce(sum(sl.amount_xaf), 0) from public.fintrack_sales sl where sl.user_id = r.user_id and sl.status = 'valid'),
      'commissions_xaf', (select coalesce(sum(c.commission_xaf), 0) from public.fintrack_commissions c where c.beneficiary_type = 'partner' and c.beneficiary_partner_id = p_partner_id and c.referred_user_id = r.user_id and c.status <> 'cancelled')
    ) order by coalesce(r.partner_generation, 1) asc, r.created_at desc)
    from public.fintrack_referrals r
    left join auth.users u on u.id = r.user_id
    left join public.fintrack_user_flags f on f.user_id = r.user_id
    left join public.fintrack_subscriptions s on s.user_id = r.user_id
    where r.root_partner_id = p_partner_id
  ), '[]'::jsonb);
end;
$$;

-- 2. Historique des reçus d'abonnement du chauffeur connecté (strictement ses propres lignes)
--    Accessible même lorsque l'abonnement est expiré.
create or replace function public.fintrack_user_list_my_receipts()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.id,
      'receipt_number', s.receipt_number,
      'plan', s.plan,
      'days_added', s.days_added,
      'amount_xaf', s.amount_xaf,
      'payment_method', s.payment_method,
      'payment_ref', s.payment_ref,
      'paid_at', s.paid_at,
      'is_renewal', s.is_renewal,
      'status', s.status,
      'cancel_reason', s.cancel_reason
    ) order by s.paid_at desc)
    from public.fintrack_sales s
    where s.user_id = v_uid
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.fintrack_admin_list_partner_referrals(uuid) from public, anon;
revoke all on function public.fintrack_user_list_my_receipts() from public, anon;

grant execute on function public.fintrack_admin_list_partner_referrals(uuid) to authenticated;
grant execute on function public.fintrack_user_list_my_receipts() to authenticated;
