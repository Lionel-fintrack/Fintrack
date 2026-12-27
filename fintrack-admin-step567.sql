-- =====================================================================
-- FinTrack Pro — Étapes 5, 6 & 7 : Messagerie, Partenaires/Parrainage
-- (Option A), Annonces, Avis, Santé technique & Paramètres globaux
-- =====================================================================
--  - 100 % ADDITIF et REJOUABLE (aucune suppression de table ni de donnée).
--  - À exécuter dans Supabase → SQL Editor APRÈS fintrack-admin.sql,
--    fintrack-admin-step3.sql et fintrack-admin-step4.sql.
-- =====================================================================


-- ---------------------------------------------------------------------
-- ÉTAPE 5 : MESSAGERIE, MODÈLES & ASSISTANCE (« Nous écrire »)
-- ---------------------------------------------------------------------
create or replace function public.fintrack_admin_list_templates()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(t) order by t.key asc)
    from public.fintrack_message_templates t
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fintrack_admin_list_message_threads()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  return coalesce((
    with last_msg as (
      select distinct on (m.user_id)
        m.user_id,
        m.body as last_body,
        m.sender_type as last_sender,
        m.created_at as last_at
      from public.fintrack_messages m
      order by m.user_id, m.created_at desc
    ),
    unread as (
      select m.user_id, count(*)::integer as unread_count
      from public.fintrack_messages m
      where m.sender_type = 'user' and m.is_read_by_admin = false
      group by m.user_id
    )
    select jsonb_agg(jsonb_build_object(
      'user_id', lm.user_id,
      'email', coalesce(u.email, ''),
      'full_name', coalesce(nullif(f.override_full_name, ''), nullif(u.raw_user_meta_data->>'full_name', ''), nullif(u.raw_user_meta_data->>'name', ''), split_part(coalesce(u.email, 'chauffeur'), '@', 1)),
      'phone', case when coalesce(cs.granted, false) then coalesce(nullif(f.override_phone, ''), nullif(u.raw_user_meta_data->>'phone', ''), '') else '' end,
      'consent_support_contact', coalesce(cs.granted, false),
      'last_body', lm.last_body,
      'last_sender', lm.last_sender,
      'last_at', lm.last_at,
      'unread_count', coalesce(ur.unread_count, 0)
    ) order by coalesce(ur.unread_count, 0) desc, lm.last_at desc)
    from last_msg lm
    left join unread ur on ur.user_id = lm.user_id
    left join auth.users u on u.id = lm.user_id
    left join public.fintrack_user_flags f on f.user_id = lm.user_id
    left join public.fintrack_privacy_consents cs on cs.user_id = lm.user_id and cs.consent_type = 'consent_support_contact'
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fintrack_admin_get_thread(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msgs jsonb;
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  update public.fintrack_messages
     set is_read_by_admin = true
   where user_id = p_user_id
     and sender_type = 'user'
     and is_read_by_admin = false;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'sender_type', m.sender_type,
    'body', m.body,
    'template_key', m.template_key,
    'is_read_by_user', m.is_read_by_user,
    'is_read_by_admin', m.is_read_by_admin,
    'created_at', m.created_at
  ) order by m.created_at asc), '[]'::jsonb)
  into v_msgs
  from public.fintrack_messages m
  where m.user_id = p_user_id;

  return v_msgs;
end;
$$;

create or replace function public.fintrack_admin_send_message(
  p_body         text,
  p_user_ids     uuid[] default null,
  p_audience     text   default 'selected',
  p_template_key text   default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_clean_body text := trim(coalesce(p_body, ''));
  v_batch      uuid := gen_random_uuid();
  v_now        timestamptz := now();
  v_count      integer := 0;
  v_targets    uuid[];
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if v_clean_body = '' or length(v_clean_body) > 4000 then
    raise exception 'INVALID_MESSAGE_BODY' using errcode = '22023';
  end if;

  if p_audience = 'selected' then
    v_targets := coalesce(p_user_ids, array[]::uuid[]);
  else
    -- Envoi groupé / broadcast réservé aux rôles owner et admin
    if not public.fintrack_is_manager() then
      raise exception 'MANAGER_REQUIRED_FOR_BROADCAST' using errcode = '42501';
    end if;
    with base as (
      select
        u.id as user_id,
        case
          when s.status = 'active' and (s.expires_at is null or s.expires_at > v_now) then 'active'
          when s.status = 'trial' and s.expires_at is not null and s.expires_at > v_now then 'trial'
          when s.status in ('active', 'trial') and s.expires_at is not null and s.expires_at <= v_now then 'expired'
          else 'none'
        end as eff_st,
        coalesce(f.crm_status, 'new') as crm_st
      from auth.users u
      left join public.fintrack_subscriptions s on s.user_id = u.id
      left join public.fintrack_user_flags f on f.user_id = u.id
    )
    select coalesce(array_agg(user_id), array[]::uuid[])
    into v_targets
    from base
    where p_audience = 'all'
       or (p_audience = 'trial' and eff_st = 'trial')
       or (p_audience = 'active' and eff_st = 'active')
       or (p_audience = 'expired' and eff_st = 'expired')
       or (p_audience = 'followup' and crm_st = 'followup');
  end if;

  if array_length(v_targets, 1) is null or array_length(v_targets, 1) = 0 then
    raise exception 'NO_RECIPIENTS' using errcode = '22023';
  end if;

  insert into public.fintrack_messages (user_id, sender_type, sender_id, body, template_key, batch_id, is_read_by_user, is_read_by_admin)
  select distinct uid, 'admin', auth.uid(), v_clean_body, nullif(trim(coalesce(p_template_key, '')), ''), v_batch, false, true
  from unnest(v_targets) as uid
  where exists (select 1 from auth.users u where u.id = uid);

  get diagnostics v_count = row_count;

  perform public.fintrack_log_audit(
    'message_send', 'message_batch', v_batch::text,
    case when v_count = 1 then v_targets[1] else null end,
    'Envoi message (' || p_audience || ') à ' || v_count || ' destinataire(s)',
    jsonb_build_object('count', v_count, 'audience', p_audience, 'template_key', p_template_key)
  );

  return jsonb_build_object('ok', true, 'batch_id', v_batch, 'sent_count', v_count);
end;
$$;

-- Côté chauffeur : accessible MÊME si l'abonnement est expiré !
create or replace function public.fintrack_user_list_messages()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_res jsonb;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  update public.fintrack_messages
     set is_read_by_user = true
   where user_id = v_uid
     and sender_type = 'admin'
     and is_read_by_user = false;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'sender_type', m.sender_type,
    'body', m.body,
    'created_at', m.created_at
  ) order by m.created_at asc), '[]'::jsonb)
  into v_res
  from public.fintrack_messages m
  where m.user_id = v_uid;

  return v_res;
end;
$$;

create or replace function public.fintrack_user_send_message(p_body text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_body text := trim(coalesce(p_body, ''));
  v_row  public.fintrack_messages%rowtype;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if v_body = '' or length(v_body) > 4000 then
    raise exception 'INVALID_MESSAGE_BODY' using errcode = '22023';
  end if;

  insert into public.fintrack_messages (user_id, sender_type, sender_id, body, is_read_by_user, is_read_by_admin)
  values (v_uid, 'user', v_uid, v_body, true, false)
  returning * into v_row;

  return jsonb_build_object('ok', true, 'id', v_row.id, 'created_at', v_row.created_at);
end;
$$;

revoke all on function public.fintrack_admin_list_templates() from public, anon;
revoke all on function public.fintrack_admin_list_message_threads() from public, anon;
revoke all on function public.fintrack_admin_get_thread(uuid) from public, anon;
revoke all on function public.fintrack_admin_send_message(text, uuid[], text, text) from public, anon;
revoke all on function public.fintrack_user_list_messages() from public, anon;
revoke all on function public.fintrack_user_send_message(text) from public, anon;

grant execute on function public.fintrack_admin_list_templates() to authenticated;
grant execute on function public.fintrack_admin_list_message_threads() to authenticated;
grant execute on function public.fintrack_admin_get_thread(uuid) to authenticated;
grant execute on function public.fintrack_admin_send_message(text, uuid[], text, text) to authenticated;
grant execute on function public.fintrack_user_list_messages() to authenticated;
grant execute on function public.fintrack_user_send_message(text) to authenticated;


-- ---------------------------------------------------------------------
-- ÉTAPE 6 : PARTENAIRES & COMMISSIONS (Option A : P01, P02…, G1/G2/G3)
-- ---------------------------------------------------------------------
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
      'created_at', p.created_at,
      'g1_count', (select count(*)::integer from public.fintrack_referrals r where r.root_partner_id = p.id and r.partner_generation = 1),
      'g2_count', (select count(*)::integer from public.fintrack_referrals r where r.root_partner_id = p.id and r.partner_generation = 2),
      'g3_count', (select count(*)::integer from public.fintrack_referrals r where r.root_partner_id = p.id and r.partner_generation = 3),
      'g4plus_count', (select count(*)::integer from public.fintrack_referrals r where r.root_partner_id = p.id and r.partner_generation >= 4),
      'pending_xaf', (select coalesce(sum(c.commission_xaf), 0) from public.fintrack_commissions c where c.beneficiary_type = 'partner' and c.beneficiary_partner_id = p.id and c.status = 'pending' and c.payable_at > v_now),
      'due_xaf', (select coalesce(sum(c.commission_xaf), 0) from public.fintrack_commissions c where c.beneficiary_type = 'partner' and c.beneficiary_partner_id = p.id and (c.status = 'due' or (c.status = 'pending' and c.payable_at <= v_now))),
      'paid_xaf', (select coalesce(sum(c.commission_xaf), 0) from public.fintrack_commissions c where c.beneficiary_type = 'partner' and c.beneficiary_partner_id = p.id and c.status = 'paid')
    ) order by p.created_at desc)
    from public.fintrack_partners p
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fintrack_admin_update_partner(
  p_id           uuid,
  p_full_name    text default '',
  p_phone        text default null,
  p_whatsapp     text default null,
  p_email        text default null,
  p_country_code text default null,
  p_notes        text default null,
  p_status       text default 'active'
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.fintrack_partners%rowtype;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if p_status not in ('active', 'paused') then
    raise exception 'INVALID_STATUS' using errcode = '22023';
  end if;

  update public.fintrack_partners
     set full_name    = coalesce(trim(p_full_name), full_name),
         phone        = nullif(trim(coalesce(p_phone, '')), ''),
         whatsapp     = nullif(trim(coalesce(p_whatsapp, '')), ''),
         email        = nullif(trim(coalesce(p_email, '')), ''),
         country_code = nullif(upper(trim(coalesce(p_country_code, ''))), ''),
         notes        = p_notes,
         status       = p_status,
         updated_at   = now()
   where id = p_id
   returning * into v_row;

  if not found then
    raise exception 'PARTNER_NOT_FOUND' using errcode = 'P0002';
  end if;

  perform public.fintrack_log_audit('partner_update', 'partner', v_row.id::text, null, 'Mise à jour partenaire ' || v_row.code, jsonb_build_object('status', v_row.status, 'code', v_row.code));
  return to_jsonb(v_row);
end;
$$;

create or replace function public.fintrack_admin_list_commissions(
  p_status     text    default 'all',
  p_partner_id uuid    default null,
  p_limit      integer default 200
) returns jsonb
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
    with base as (
      select
        c.id,
        c.sale_id,
        s.receipt_number,
        c.beneficiary_type,
        c.beneficiary_partner_id,
        c.beneficiary_user_id,
        case
          when c.beneficiary_type = 'partner' then coalesce(p.code || ' · ' || nullif(p.full_name, ''), p.code, 'Partenaire')
          when c.beneficiary_user_id is not null then coalesce(nullif(bu.raw_user_meta_data->>'full_name', ''), bu.email, 'Chauffeur')
          else coalesce(c.anonymized_beneficiary_ref, 'Compte supprimé')
        end as beneficiary_label,
        coalesce(ru.email, s.anonymized_user_ref, 'Compte supprimé') as referred_label,
        c.generation,
        c.rate_applied,
        c.sale_amount_xaf,
        c.commission_xaf,
        case when c.status = 'pending' and c.payable_at <= v_now then 'due' else c.status end as effective_status,
        c.payable_at,
        c.paid_out_at,
        c.payout_method,
        c.payout_ref,
        c.created_at
      from public.fintrack_commissions c
      left join public.fintrack_sales s on s.id = c.sale_id
      left join public.fintrack_partners p on p.id = c.beneficiary_partner_id
      left join auth.users bu on bu.id = c.beneficiary_user_id
      left join auth.users ru on ru.id = c.referred_user_id
      where (p_partner_id is null or c.beneficiary_partner_id = p_partner_id)
    )
    select jsonb_agg(to_jsonb(base) order by created_at desc)
    from (
      select * from base
      where p_status = 'all' or effective_status = p_status
      limit greatest(1, least(coalesce(p_limit, 200), 500))
    ) base
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fintrack_admin_mark_commission_paid(
  p_commission_ids uuid[],
  p_payout_method  text default 'mobile_money',
  p_payout_ref     text default ''
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now   timestamptz := now();
  v_count integer := 0;
  v_total bigint := 0;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if array_length(p_commission_ids, 1) is null or array_length(p_commission_ids, 1) = 0 then
    raise exception 'NO_COMMISSIONS_SELECTED' using errcode = '22023';
  end if;

  with updated as (
    update public.fintrack_commissions
       set status        = 'paid',
           paid_out_at   = v_now,
           payout_method = coalesce(nullif(trim(p_payout_method), ''), 'mobile_money'),
           payout_ref    = nullif(trim(coalesce(p_payout_ref, '')), ''),
           paid_by       = auth.uid(),
           updated_at    = v_now
     where id = any(p_commission_ids)
       and (status = 'due' or (status = 'pending' and payable_at <= v_now))
     returning commission_xaf
  )
  select count(*)::integer, coalesce(sum(commission_xaf), 0)
  into v_count, v_total
  from updated;

  if v_count = 0 then
    raise exception 'NO_DUE_COMMISSIONS_FOUND' using errcode = 'P0001';
  end if;

  perform public.fintrack_log_audit(
    'commission_payout', 'commission', null, null,
    'Paiement de ' || v_count || ' commission(s) — ' || v_total || ' FCFA',
    jsonb_build_object('count', v_count, 'total_xaf', v_total, 'method', p_payout_method, 'ref', p_payout_ref)
  );

  return jsonb_build_object('ok', true, 'paid_count', v_count, 'total_xaf', v_total);
end;
$$;

revoke all on function public.fintrack_admin_list_partners() from public, anon;
revoke all on function public.fintrack_admin_update_partner(uuid, text, text, text, text, text, text, text) from public, anon;
revoke all on function public.fintrack_admin_list_commissions(text, uuid, integer) from public, anon;
revoke all on function public.fintrack_admin_mark_commission_paid(uuid[], text, text) from public, anon;

grant execute on function public.fintrack_admin_list_partners() to authenticated;
grant execute on function public.fintrack_admin_update_partner(uuid, text, text, text, text, text, text, text) to authenticated;
grant execute on function public.fintrack_admin_list_commissions(text, uuid, integer) to authenticated;
grant execute on function public.fintrack_admin_mark_commission_paid(uuid[], text, text) to authenticated;


-- ---------------------------------------------------------------------
-- ÉTAPE 7 : ANNONCES, AVIS, ERREURS, SANTÉ & PARAMÈTRES GLOBAUX
-- ---------------------------------------------------------------------
create or replace function public.fintrack_admin_get_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;
  return (select to_jsonb(s) from public.fintrack_admin_settings s where s.id = 1);
end;
$$;

create or replace function public.fintrack_admin_list_announcements()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(a) order by a.is_active desc, a.created_at desc)
    from public.fintrack_announcements a
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fintrack_admin_save_announcement(
  p_id        uuid        default null,
  p_title_fr  text        default '',
  p_body_fr   text        default '',
  p_title_en  text        default null,
  p_body_en   text        default null,
  p_kind      text        default 'info',
  p_audience  text        default 'all',
  p_ends_at   timestamptz default null,
  p_is_active boolean     default true
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.fintrack_announcements%rowtype;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if trim(coalesce(p_title_fr, '')) = '' or trim(coalesce(p_body_fr, '')) = '' then
    raise exception 'TITLE_AND_BODY_REQUIRED' using errcode = '22023';
  end if;
  if p_kind not in ('info', 'update', 'maintenance') or p_audience not in ('all', 'trial', 'active', 'expired') then
    raise exception 'INVALID_ANNOUNCEMENT_PARAM' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.fintrack_announcements (title_fr, body_fr, title_en, body_en, kind, audience, ends_at, is_active, created_by)
    values (trim(p_title_fr), trim(p_body_fr), nullif(trim(coalesce(p_title_en, '')), ''), nullif(trim(coalesce(p_body_en, '')), ''), p_kind, p_audience, p_ends_at, coalesce(p_is_active, true), auth.uid())
    returning * into v_row;
    perform public.fintrack_log_audit('announcement_create', 'announcement', v_row.id::text, null, v_row.title_fr);
  else
    update public.fintrack_announcements
       set title_fr  = trim(p_title_fr),
           body_fr   = trim(p_body_fr),
           title_en  = nullif(trim(coalesce(p_title_en, '')), ''),
           body_en   = nullif(trim(coalesce(p_body_en, '')), ''),
           kind      = p_kind,
           audience  = p_audience,
           ends_at   = p_ends_at,
           is_active = coalesce(p_is_active, is_active)
     where id = p_id
     returning * into v_row;
    if not found then raise exception 'ANNOUNCEMENT_NOT_FOUND' using errcode = 'P0002'; end if;
    perform public.fintrack_log_audit('announcement_update', 'announcement', v_row.id::text, null, v_row.title_fr);
  end if;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.fintrack_admin_delete_announcement(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  delete from public.fintrack_announcements where id = p_id;
  perform public.fintrack_log_audit('announcement_delete', 'announcement', p_id::text, null, 'Suppression annonce');
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.fintrack_admin_list_feedback()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', fb.id,
      'user_id', fb.user_id,
      'email', coalesce(u.email, 'Anonyme'),
      'rating', fb.rating,
      'message', fb.message,
      'app_version', fb.app_version,
      'status', fb.status,
      'created_at', fb.created_at
    ) order by case fb.status when 'new' then 0 when 'reviewed' then 1 else 2 end, fb.created_at desc)
    from public.fintrack_feedback fb
    left join auth.users u on u.id = fb.user_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fintrack_admin_update_feedback_status(p_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if p_status not in ('new', 'reviewed', 'resolved') then
    raise exception 'INVALID_STATUS' using errcode = '22023';
  end if;
  update public.fintrack_feedback set status = p_status where id = p_id;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.fintrack_admin_list_client_errors(p_limit integer default 100)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', e.id,
      'user_email', coalesce(u.email, '—'),
      'app_version', coalesce(e.app_version, ''),
      'platform', coalesce(e.platform, ''),
      'error_message', e.error_message,
      'context', coalesce(e.context, ''),
      'created_at', e.created_at
    ) order by e.created_at desc)
    from (
      select * from public.fintrack_client_errors
      order by created_at desc
      limit greatest(1, least(coalesce(p_limit, 100), 300))
    ) e
    left join auth.users u on u.id = e.user_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fintrack_admin_health_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now         timestamptz := now();
  v_ai_reqs     bigint := 0;
  v_ai_cost_u   numeric := 0;
  v_receipts_n  integer := 0;
  v_receipts_b  bigint := 0;
begin
  if not public.fintrack_is_admin() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  select coalesce(ai_cost_per_request_xaf, 0) into v_ai_cost_u from public.fintrack_admin_settings where id = 1;

  if to_regclass('public.fintrack_ai_usage') is not null then
    begin
      execute 'select coalesce(sum(request_count), 0) from public.fintrack_ai_usage' into v_ai_reqs;
    exception when others then v_ai_reqs := 0;
    end;
  end if;

  begin
    select count(*)::integer, coalesce(sum((o.metadata->>'size')::bigint), 0)
    into v_receipts_n, v_receipts_b
    from storage.objects o
    where o.bucket_id = 'admin-receipts';
  exception when others then
    v_receipts_n := 0;
    v_receipts_b := 0;
  end;

  return jsonb_build_object(
    'generated_at', v_now,
    'total_users', (select count(*)::integer from auth.users),
    'total_sales', (select count(*)::integer from public.fintrack_sales where status = 'valid'),
    'total_expenses', (select count(*)::integer from public.fintrack_admin_expenses where is_deleted = false),
    'active_announcements', (select count(*)::integer from public.fintrack_announcements where is_active = true),
    'new_feedback', (select count(*)::integer from public.fintrack_feedback where status = 'new'),
    'errors_7d', (select count(*)::integer from public.fintrack_client_errors where created_at >= v_now - interval '7 days'),
    'ai_requests_total', v_ai_reqs,
    'ai_cost_per_request_xaf', v_ai_cost_u,
    'ai_estimated_cost_xaf', round(v_ai_reqs * v_ai_cost_u, 2),
    'receipts_count', v_receipts_n,
    'receipts_bytes', v_receipts_b
  );
end;
$$;

-- Côté chauffeur : annonces actives, envoi d'avis & rapport d'erreur
create or replace function public.fintrack_user_list_announcements()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_seg text := 'none';
begin
  if v_uid is null then return '[]'::jsonb; end if;

  select case
    when s.status = 'active' and (s.expires_at is null or s.expires_at > v_now) then 'active'
    when s.status = 'trial' and s.expires_at is not null and s.expires_at > v_now then 'trial'
    when s.status in ('active', 'trial') and s.expires_at is not null and s.expires_at <= v_now then 'expired'
    else 'none'
  end into v_seg
  from public.fintrack_subscriptions s where s.user_id = v_uid;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', a.id,
      'title_fr', a.title_fr,
      'body_fr', a.body_fr,
      'title_en', coalesce(a.title_en, a.title_fr),
      'body_en', coalesce(a.body_en, a.body_fr),
      'kind', a.kind,
      'created_at', a.created_at
    ) order by a.created_at desc)
    from public.fintrack_announcements a
    where a.is_active = true
      and a.starts_at <= v_now
      and (a.ends_at is null or a.ends_at >= v_now)
      and (a.audience = 'all' or a.audience = v_seg)
  ), '[]'::jsonb);
end;
$$;

create or replace function public.fintrack_user_submit_feedback(
  p_rating      integer,
  p_message     text,
  p_app_version text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_msg text := trim(coalesce(p_message, ''));
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if v_msg = '' or length(v_msg) > 2000 then raise exception 'INVALID_MESSAGE' using errcode = '22023'; end if;
  insert into public.fintrack_feedback (user_id, rating, message, app_version, status)
  values (v_uid, case when p_rating between 1 and 5 then p_rating else null end, v_msg, nullif(trim(coalesce(p_app_version, '')), ''), 'new');
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.fintrack_user_report_error(
  p_app_version   text,
  p_platform      text,
  p_error_message text,
  p_context       text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.fintrack_client_errors (user_id, app_version, platform, error_message, context)
  values (
    auth.uid(),
    left(coalesce(p_app_version, ''), 40),
    left(coalesce(p_platform, ''), 40),
    left(coalesce(p_error_message, 'unknown'), 1000),
    left(coalesce(p_context, ''), 500)
  );
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.fintrack_admin_get_settings() from public, anon;
revoke all on function public.fintrack_admin_list_announcements() from public, anon;
revoke all on function public.fintrack_admin_save_announcement(uuid, text, text, text, text, text, text, timestamptz, boolean) from public, anon;
revoke all on function public.fintrack_admin_delete_announcement(uuid) from public, anon;
revoke all on function public.fintrack_admin_list_feedback() from public, anon;
revoke all on function public.fintrack_admin_update_feedback_status(uuid, text) from public, anon;
revoke all on function public.fintrack_admin_list_client_errors(integer) from public, anon;
revoke all on function public.fintrack_admin_health_summary() from public, anon;
revoke all on function public.fintrack_user_list_announcements() from public, anon;
revoke all on function public.fintrack_user_submit_feedback(integer, text, text) from public, anon;
revoke all on function public.fintrack_user_report_error(text, text, text, text) from public, anon;

grant execute on function public.fintrack_admin_get_settings() to authenticated;
grant execute on function public.fintrack_admin_list_announcements() to authenticated;
grant execute on function public.fintrack_admin_save_announcement(uuid, text, text, text, text, text, text, timestamptz, boolean) to authenticated;
grant execute on function public.fintrack_admin_delete_announcement(uuid) to authenticated;
grant execute on function public.fintrack_admin_list_feedback() to authenticated;
grant execute on function public.fintrack_admin_update_feedback_status(uuid, text) to authenticated;
grant execute on function public.fintrack_admin_list_client_errors(integer) to authenticated;
grant execute on function public.fintrack_admin_health_summary() to authenticated;
grant execute on function public.fintrack_user_list_announcements() to authenticated;
grant execute on function public.fintrack_user_submit_feedback(integer, text, text) to authenticated;
grant execute on function public.fintrack_user_report_error(text, text, text, text) to authenticated;
