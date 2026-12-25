-- =====================================================================
--  FinTrack Pro — ÉTAPE 10 : Système de paiement multi-prestataires
--  (Fapshi Live / Cameroun + architecture Jèko préparée / Côte d'Ivoire)
--  Projet Supabase : cimzdqtwtdzbjqnddtlj
--  100 % additif et rejouable — aucun DROP TABLE, aucune donnée supprimée.
--  À exécuter APRÈS :
--    1. fintrack-supabase.sql
--    2. supabase/operations-sync.sql (recommandé)
--    3. fintrack-admin.sql
--    4. fintrack-admin-step3.sql
--    5. fintrack-admin-step4.sql
--    6. fintrack-admin-step567.sql
--    7. fintrack-admin-step8.sql
--    8. fintrack-partner-step9.sql
--    9. fintrack-payments-step10.sql  (ce fichier)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Garde de compatibilité : table fintrack_payment_events
--    (au cas où supabase/operations-sync.sql n'aurait pas encore été exécuté)
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_payment_events (
  event_id     text primary key,
  provider     text not null,
  user_id      uuid references auth.users(id) on delete set null,
  plan         text not null check (plan in ('monthly', 'quarterly', 'semiannual', 'annual')),
  amount_xaf   integer not null check (amount_xaf > 0),
  raw_payload  jsonb not null default '{}'::jsonb,
  processed_at timestamptz not null default now()
);

alter table public.fintrack_payment_events enable row level security;
revoke all on public.fintrack_payment_events from anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Registre multi-prestataires (AUCUN secret / API key stocké ici !)
--    Les clés secrètes restent exclusivement dans Supabase Edge Secrets.
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_payment_providers (
  code             text primary key check (code ~ '^[a-z0-9_]{2,32}$'),
  display_name     text not null,
  countries        text[] not null default '{}'::text[],
  currency         text not null default 'XAF' check (currency in ('XAF', 'XOF')),
  is_enabled       boolean not null default false,
  is_default       boolean not null default false,
  integration_mode text not null default 'api' check (integration_mode in ('api', 'link')),
  config           jsonb not null default '{}'::jsonb,
  updated_by       uuid references auth.users(id) on delete set null,
  updated_at       timestamptz not null default now()
);

alter table public.fintrack_payment_providers enable row level security;
revoke all on public.fintrack_payment_providers from anon;
revoke insert, update, delete, truncate on public.fintrack_payment_providers from authenticated;
grant select on public.fintrack_payment_providers to authenticated;

drop policy if exists ft_pay_providers_select_mgr on public.fintrack_payment_providers;
create policy ft_pay_providers_select_mgr on public.fintrack_payment_providers
  for select to authenticated
  using (public.fintrack_is_manager() and public.fintrack_admin_aal2_ok());

-- Initialisation idempotente (ne remplace JAMAIS vos modifications ultérieures)
insert into public.fintrack_payment_providers
  (code, display_name, countries, currency, is_enabled, is_default, integration_mode, config)
values
  (
    'fapshi',
    'Fapshi',
    array['CM']::text[],
    'XAF',
    true,
    true,
    'api',
    jsonb_build_object(
      'notes', 'Passerelle active pour le Cameroun (API Live officielle docs.fapshi.com).'
    )
  ),
  (
    'jeko',
    'Jèko',
    array['CI']::text[],
    'XOF',
    false,
    false,
    'api',
    jsonb_build_object(
      'payment_links', jsonb_build_object(
        'monthly', '',
        'quarterly', '',
        'semiannual', '',
        'annual', ''
      ),
      'notes', 'Désactivé tant que la documentation API officielle et/ou les liens vérifiés ne sont pas configurés.'
    )
  )
on conflict (code) do nothing;

-- ---------------------------------------------------------------------
-- 3. Table des transactions de paiement en ligne (source d'état fiable)
-- ---------------------------------------------------------------------
create table if not exists public.fintrack_payment_transactions (
  id                 uuid primary key default gen_random_uuid(),
  external_id        text not null unique,
  user_id            uuid not null references auth.users(id) on delete cascade,
  provider           text not null references public.fintrack_payment_providers(code),
  provider_trans_id  text,
  plan               text not null check (plan in ('monthly', 'quarterly', 'semiannual', 'annual')),
  days_added         integer not null check (days_added > 0),
  amount             integer not null check (amount > 0),
  currency           text not null default 'XAF' check (currency in ('XAF', 'XOF')),
  country_code       text,
  integration_mode   text not null default 'api' check (integration_mode in ('api', 'link')),
  status             text not null default 'initiated' check (status in ('initiated', 'pending', 'successful', 'failed', 'expired', 'cancelled')),
  checkout_url       text,
  provider_medium    text,
  financial_trans_id text,
  provider_revenue   integer,
  sale_id            uuid references public.fintrack_sales(id) on delete set null,
  receipt_number     text,
  error_message      text,
  last_checked_at    timestamptz,
  paid_at            timestamptz,
  raw_payload        jsonb not null default '{}'::jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create unique index if not exists uq_ft_pay_tx_provider_trans
  on public.fintrack_payment_transactions (provider, provider_trans_id)
  where provider_trans_id is not null;

create index if not exists idx_ft_pay_tx_user
  on public.fintrack_payment_transactions (user_id, created_at desc);

create index if not exists idx_ft_pay_tx_status
  on public.fintrack_payment_transactions (status, created_at desc);

alter table public.fintrack_payment_transactions enable row level security;
revoke all on public.fintrack_payment_transactions from anon;
revoke insert, update, delete, truncate on public.fintrack_payment_transactions from authenticated;
grant select on public.fintrack_payment_transactions to authenticated;

drop policy if exists ft_pay_tx_select_own_or_mgr on public.fintrack_payment_transactions;
create policy ft_pay_tx_select_own_or_mgr on public.fintrack_payment_transactions
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or (public.fintrack_is_manager() and public.fintrack_admin_aal2_ok())
  );

-- ---------------------------------------------------------------------
-- 4. RPC interne (service_role uniquement) : mise à jour de statut
--    Ne peut JAMAIS activer un abonnement.
-- ---------------------------------------------------------------------
create or replace function public.fintrack_update_payment_transaction_status(
  p_external_id        text,
  p_status             text,
  p_provider_trans_id  text default null,
  p_provider_medium    text default null,
  p_financial_trans_id text default null,
  p_provider_revenue   integer default null,
  p_error_message      text default null,
  p_raw_payload        jsonb default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tx public.fintrack_payment_transactions%rowtype;
begin
  if p_status not in ('initiated', 'pending', 'failed', 'expired', 'cancelled') then
    raise exception 'INVALID_NON_FINAL_STATUS' using errcode = '22023';
  end if;

  select * into v_tx
  from public.fintrack_payment_transactions
  where external_id = trim(coalesce(p_external_id, ''))
  for update;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  -- Ne jamais rétrograder une transaction déjà confirmée
  if v_tx.status = 'successful' then
    return jsonb_build_object(
      'status', 'successful',
      'external_id', v_tx.external_id,
      'receipt_number', v_tx.receipt_number
    );
  end if;

  update public.fintrack_payment_transactions
     set status             = p_status,
         provider_trans_id  = coalesce(nullif(trim(p_provider_trans_id), ''), provider_trans_id),
         provider_medium    = coalesce(nullif(trim(p_provider_medium), ''), provider_medium),
         financial_trans_id = coalesce(nullif(trim(p_financial_trans_id), ''), financial_trans_id),
         provider_revenue   = coalesce(p_provider_revenue, provider_revenue),
         error_message      = case when p_error_message is not null then left(p_error_message, 300) else error_message end,
         raw_payload        = coalesce(p_raw_payload, raw_payload),
         last_checked_at    = now(),
         updated_at         = now()
   where id = v_tx.id;

  return jsonb_build_object(
    'status', p_status,
    'external_id', v_tx.external_id
  );
end;
$$;

revoke all on function public.fintrack_update_payment_transaction_status(text, text, text, text, text, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.fintrack_update_payment_transaction_status(text, text, text, text, text, integer, text, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 5. RPC interne (service_role uniquement) : finalisation ATOMIQUE & IDEMPOTENTE
--    Active/prolonge l'abonnement + crée vente + reçu FT-YYYYMM-XXXX
--    + commissions G1/G2/G3 + événement d'idempotence + audit log.
-- ---------------------------------------------------------------------
create or replace function public.fintrack_finalize_payment_transaction(
  p_external_id        text,
  p_provider           text,
  p_provider_trans_id  text,
  p_amount             integer,
  p_currency           text,
  p_provider_medium    text default null,
  p_financial_trans_id text default null,
  p_provider_revenue   integer default null,
  p_paid_at            timestamptz default now(),
  p_raw_payload        jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now         timestamptz := now();
  v_paid_at     timestamptz := coalesce(p_paid_at, now());
  v_tx          public.fintrack_payment_transactions%rowtype;
  v_cur         public.fintrack_subscriptions%rowtype;
  v_start       timestamptz;
  v_end         timestamptz;
  v_event_id    text;
  v_method      text;
  v_medium_lc   text;
  v_renewal     boolean := false;
  v_sale_id     uuid;
  v_receipt     text;
  v_comm        jsonb;
  v_pay_ref     text;
begin
  select * into v_tx
  from public.fintrack_payment_transactions
  where external_id = trim(coalesce(p_external_id, ''))
  for update;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if v_tx.provider <> lower(trim(coalesce(p_provider, ''))) then
    raise exception 'PROVIDER_MISMATCH' using errcode = '22023';
  end if;

  if v_tx.status = 'successful' then
    return jsonb_build_object(
      'status', 'duplicate',
      'external_id', v_tx.external_id,
      'sale_id', v_tx.sale_id,
      'receipt_number', v_tx.receipt_number
    );
  end if;

  if p_amount is null or p_amount <> v_tx.amount then
    raise exception 'AMOUNT_MISMATCH' using errcode = '22023';
  end if;

  if upper(trim(coalesce(p_currency, ''))) <> upper(v_tx.currency) then
    raise exception 'CURRENCY_MISMATCH' using errcode = '22023';
  end if;

  -- Si un transId a été enregistré à l'initiation, il doit correspondre exactement
  if v_tx.provider_trans_id is not null
     and p_provider_trans_id is not null
     and trim(p_provider_trans_id) <> ''
     and v_tx.provider_trans_id <> trim(p_provider_trans_id) then
    raise exception 'TRANS_ID_MISMATCH' using errcode = '22023';
  end if;

  v_event_id := v_tx.provider || ':' || coalesce(nullif(trim(p_provider_trans_id), ''), v_tx.provider_trans_id, v_tx.external_id);

  -- Idempotence 1 : journal des événements de paiement
  insert into public.fintrack_payment_events (event_id, provider, user_id, plan, amount_xaf, raw_payload)
  values (v_event_id, v_tx.provider, v_tx.user_id, v_tx.plan, v_tx.amount, coalesce(p_raw_payload, '{}'::jsonb))
  on conflict (event_id) do nothing;

  if not found then
    return jsonb_build_object(
      'status', 'duplicate',
      'event_id', v_event_id,
      'external_id', v_tx.external_id
    );
  end if;

  -- Idempotence 2 : table des ventes
  if exists (select 1 from public.fintrack_sales where event_id = v_event_id) then
    return jsonb_build_object(
      'status', 'duplicate',
      'event_id', v_event_id,
      'external_id', v_tx.external_id
    );
  end if;

  -- Active ou prolonge l'abonnement existant
  select * into v_cur
  from public.fintrack_subscriptions
  where user_id = v_tx.user_id
  for update;

  v_renewal := exists (select 1 from public.fintrack_sales where user_id = v_tx.user_id and status = 'valid');

  if v_cur.user_id is not null and v_cur.expires_at is not null and v_cur.expires_at > v_now then
    v_start := coalesce(v_cur.started_at, v_now);
    v_end   := v_cur.expires_at + make_interval(days => v_tx.days_added);
  else
    v_start := v_now;
    v_end   := v_now + make_interval(days => v_tx.days_added);
  end if;

  insert into public.fintrack_subscriptions
    (user_id, plan, status, started_at, expires_at, trial_used, updated_at)
  values
    (v_tx.user_id, v_tx.plan, 'active', v_start, v_end, coalesce(v_cur.trial_used, false), v_now)
  on conflict (user_id) do update
    set plan       = excluded.plan,
        status     = 'active',
        started_at = excluded.started_at,
        expires_at = excluded.expires_at,
        trial_used = public.fintrack_subscriptions.trial_used or excluded.trial_used,
        updated_at = excluded.updated_at;

  -- Normalisation compatible avec la contrainte CHECK existante de fintrack_sales
  v_medium_lc := lower(coalesce(p_provider_medium, ''));
  if v_medium_lc ~ '(card|carte|visa|mastercard|bank|banque|virement)' then
    v_method := 'bank';
  elsif v_medium_lc ~ '(cash|espece|espèces)' then
    v_method := 'cash';
  elsif v_medium_lc ~ '(mobile|momo|mtn|orange|wave|moov|djamo)' or v_tx.provider = 'fapshi' then
    v_method := 'mobile_money';
  else
    v_method := 'other';
  end if;

  v_pay_ref := nullif(trim(coalesce(p_financial_trans_id, p_provider_trans_id, v_tx.provider_trans_id, v_tx.external_id)), '');
  v_receipt := 'FT-' || to_char(v_paid_at, 'YYYYMM') || '-' || lpad(nextval('public.fintrack_receipt_seq')::text, 4, '0');

  insert into public.fintrack_sales
    (event_id, user_id, plan, days_added, amount_xaf, payment_method, payment_ref, paid_at, country_code, is_renewal, status, receipt_number, created_by)
  values
    (v_event_id, v_tx.user_id, v_tx.plan, v_tx.days_added, v_tx.amount, v_method, v_pay_ref, v_paid_at, v_tx.country_code, v_renewal, 'valid', v_receipt, null)
  returning id into v_sale_id;

  -- Génère automatiquement les commissions G1 / G2 / G3 (fenêtre 12 mois, délai 14 j)
  v_comm := public.fintrack_create_commissions_for_sale(v_sale_id);

  -- Marque la transaction comme confirmée
  update public.fintrack_payment_transactions
     set status             = 'successful',
         provider_trans_id  = coalesce(nullif(trim(p_provider_trans_id), ''), provider_trans_id),
         provider_medium    = coalesce(nullif(trim(p_provider_medium), ''), provider_medium),
         financial_trans_id = coalesce(nullif(trim(p_financial_trans_id), ''), financial_trans_id),
         provider_revenue   = coalesce(p_provider_revenue, provider_revenue),
         sale_id            = v_sale_id,
         receipt_number     = v_receipt,
         paid_at            = v_paid_at,
         error_message      = null,
         raw_payload        = coalesce(p_raw_payload, raw_payload),
         last_checked_at    = v_now,
         updated_at         = v_now
   where id = v_tx.id;

  -- Journal d'audit centralisé
  perform public.fintrack_log_audit(
    'online_payment_confirmed',
    'sale',
    v_sale_id::text,
    v_tx.user_id,
    'Paiement ' || upper(v_tx.provider) || ' confirmé : ' || v_tx.plan || ' (+' || v_tx.days_added || ' j, ' || v_tx.amount || ' ' || v_tx.currency || ')',
    jsonb_build_object(
      'provider', v_tx.provider,
      'external_id', v_tx.external_id,
      'provider_trans_id', coalesce(p_provider_trans_id, v_tx.provider_trans_id),
      'financial_trans_id', p_financial_trans_id,
      'receipt_number', v_receipt,
      'amount', v_tx.amount,
      'currency', v_tx.currency,
      'commissions', v_comm
    )
  );

  return jsonb_build_object(
    'status', 'granted',
    'external_id', v_tx.external_id,
    'sale_id', v_sale_id,
    'receipt_number', v_receipt,
    'plan', v_tx.plan,
    'days_added', v_tx.days_added,
    'started_at', v_start,
    'expires_at', v_end,
    'commissions', v_comm
  );
end;
$$;

revoke all on function public.fintrack_finalize_payment_transaction(text, text, text, integer, text, text, text, integer, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.fintrack_finalize_payment_transaction(text, text, text, integer, text, text, text, integer, timestamptz, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 6. RPC côté chauffeur (ZERO MFA) : indique la passerelle active pour son pays
--    Ne renvoie AUCUN secret ni URL d'API privée.
-- ---------------------------------------------------------------------
create or replace function public.fintrack_get_available_payment_provider(p_country_code text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_cc    text;
  v_prov  public.fintrack_payment_providers%rowtype;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  v_cc := upper(trim(coalesce(p_country_code, '')));
  if v_cc = '' then
    select upper(trim(coalesce(u.raw_user_meta_data ->> 'country_code', '')))
      into v_cc
      from auth.users u
     where u.id = v_uid;
  end if;

  -- 1. Correspondance exacte par pays (prestataire actif uniquement)
  if v_cc <> '' then
    select * into v_prov
    from public.fintrack_payment_providers p
    where p.is_enabled = true
      and v_cc = any(p.countries)
    order by p.is_default desc, p.code asc
    limit 1;
  end if;

  -- 2. Repli vers le prestataire par défaut actif (ex. Fapshi pour anciens comptes sans country_code)
  if not found then
    select * into v_prov
    from public.fintrack_payment_providers p
    where p.is_enabled = true
      and p.is_default = true
    order by p.code asc
    limit 1;
  end if;

  if not found then
    return jsonb_build_object(
      'available', false,
      'country_code', nullif(v_cc, '')
    );
  end if;

  return jsonb_build_object(
    'available', true,
    'code', v_prov.code,
    'display_name', v_prov.display_name,
    'currency', v_prov.currency,
    'integration_mode', v_prov.integration_mode,
    'country_code', nullif(v_cc, ''),
    'countries', v_prov.countries
  );
end;
$$;

revoke all on function public.fintrack_get_available_payment_provider(text) from public, anon;
grant execute on function public.fintrack_get_available_payment_provider(text) to authenticated;

-- ---------------------------------------------------------------------
-- 7. RPC Admin (protégées par manager/owner + MFA 2FA aal2 !)
-- ---------------------------------------------------------------------
create or replace function public.fintrack_admin_list_payment_providers()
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
      'code', p.code,
      'display_name', p.display_name,
      'countries', p.countries,
      'currency', p.currency,
      'is_enabled', p.is_enabled,
      'is_default', p.is_default,
      'integration_mode', p.integration_mode,
      'config', p.config,
      'updated_at', p.updated_at
    ) order by p.is_default desc, p.code asc)
    from public.fintrack_payment_providers p
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.fintrack_admin_list_payment_providers() from public, anon;
grant execute on function public.fintrack_admin_list_payment_providers() to authenticated;

create or replace function public.fintrack_admin_update_payment_provider(
  p_code             text,
  p_is_enabled       boolean default null,
  p_is_default       boolean default null,
  p_integration_mode text default null,
  p_config           jsonb default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text := lower(trim(coalesce(p_code, '')));
  v_cur  public.fintrack_payment_providers%rowtype;
  v_mode text;
  v_cfg  jsonb;
  v_k    text;
  v_url  text;
begin
  if not public.fintrack_is_owner() or not public.fintrack_admin_aal2_ok() then
    raise exception 'OWNER_AAL2_REQUIRED' using errcode = '42501';
  end if;

  select * into v_cur from public.fintrack_payment_providers where code = v_code for update;
  if not found then
    raise exception 'PROVIDER_NOT_FOUND' using errcode = '22023';
  end if;

  v_mode := coalesce(nullif(lower(trim(p_integration_mode)), ''), v_cur.integration_mode);
  if v_mode not in ('api', 'link') then
    raise exception 'INVALID_INTEGRATION_MODE' using errcode = '22023';
  end if;

  v_cfg := coalesce(p_config, v_cur.config);

  -- Sécurité : tout lien de paiement configuré doit impérativement être en HTTPS
  if v_cfg ? 'payment_links' and jsonb_typeof(v_cfg -> 'payment_links') = 'object' then
    for v_k, v_url in select key, value from jsonb_each_text(v_cfg -> 'payment_links') loop
      if trim(coalesce(v_url, '')) <> '' and not (trim(v_url) ~* '^https://') then
        raise exception 'INVALID_PAYMENT_LINK_HTTPS_REQUIRED' using errcode = '22023';
      end if;
    end loop;
  end if;

  if coalesce(p_is_default, false) = true then
    update public.fintrack_payment_providers set is_default = false where code <> v_code;
  end if;

  update public.fintrack_payment_providers
     set is_enabled       = coalesce(p_is_enabled, is_enabled),
         is_default       = coalesce(p_is_default, is_default),
         integration_mode = v_mode,
         config           = v_cfg,
         updated_by       = auth.uid(),
         updated_at       = now()
   where code = v_code;

  perform public.fintrack_log_audit(
    'payment_provider_updated',
    'payment_provider',
    v_code,
    null,
    'Mise à jour passerelle ' || v_code || ' (mode=' || v_mode || ', actif=' || coalesce(p_is_enabled, v_cur.is_enabled)::text || ')',
    jsonb_build_object('integration_mode', v_mode, 'is_enabled', coalesce(p_is_enabled, v_cur.is_enabled), 'is_default', coalesce(p_is_default, v_cur.is_default))
  );

  return jsonb_build_object('ok', true, 'code', v_code, 'integration_mode', v_mode);
end;
$$;

revoke all on function public.fintrack_admin_update_payment_provider(text, boolean, boolean, text, jsonb) from public, anon;
grant execute on function public.fintrack_admin_update_payment_provider(text, boolean, boolean, text, jsonb) to authenticated;

create or replace function public.fintrack_admin_list_payment_transactions(p_limit integer default 100)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_lim integer := greatest(1, least(coalesce(p_limit, 100), 300));
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'ADMIN_AAL2_REQUIRED' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', t.id,
      'external_id', t.external_id,
      'user_id', t.user_id,
      'user_email', coalesce(u.email, ''),
      'user_name', coalesce(nullif(u.raw_user_meta_data ->> 'full_name', ''), nullif(split_part(coalesce(u.email, ''), '@', 1), ''), 'Chauffeur'),
      'provider', t.provider,
      'provider_trans_id', t.provider_trans_id,
      'plan', t.plan,
      'days_added', t.days_added,
      'amount', t.amount,
      'currency', t.currency,
      'country_code', t.country_code,
      'integration_mode', t.integration_mode,
      'status', t.status,
      'provider_medium', t.provider_medium,
      'financial_trans_id', t.financial_trans_id,
      'receipt_number', t.receipt_number,
      'error_message', t.error_message,
      'last_checked_at', t.last_checked_at,
      'paid_at', t.paid_at,
      'created_at', t.created_at
    ) order by t.created_at desc)
    from (
      select * from public.fintrack_payment_transactions
      order by created_at desc
      limit v_lim
    ) t
    left join auth.users u on u.id = t.user_id
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.fintrack_admin_list_payment_transactions(integer) from public, anon;
grant execute on function public.fintrack_admin_list_payment_transactions(integer) to authenticated;
