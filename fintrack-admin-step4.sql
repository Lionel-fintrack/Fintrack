-- =====================================================================
-- FinTrack Pro — Étape 4 : Dépenses, Charges fixes proratisées au jour
-- réel, Justificatifs privés (admin-receipts), Bénéfice net & Point mort
-- =====================================================================
--  - 100 % ADDITIF et REJOUABLE (aucun DROP TABLE, aucune perte de données).
--  - À exécuter dans Supabase → SQL Editor APRÈS fintrack-admin.sql
--    et fintrack-admin-step3.sql.
--  - Réutilise les tables existantes :
--      fintrack_admin_expenses, fintrack_admin_fixed_costs,
--      fintrack_sales, fintrack_commissions, fintrack_admin_settings,
--      et le bucket privé storage.buckets ('admin-receipts').
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. HELPERS DE PRORATISATION AU JOUR CALENDAIRE RÉEL
-- ---------------------------------------------------------------------
create or replace function public.fintrack_days_in_month(p_d date)
returns integer
language sql
immutable
set search_path = ''
as $$
  select extract(day from (date_trunc('month', p_d)::date + interval '1 month' - interval '1 day'))::integer;
$$;

create or replace function public.fintrack_days_in_quarter(p_d date)
returns integer
language sql
immutable
set search_path = ''
as $$
  select ((date_trunc('quarter', p_d)::date + interval '3 months')::date - date_trunc('quarter', p_d)::date)::integer;
$$;

create or replace function public.fintrack_days_in_year(p_d date)
returns integer
language sql
immutable
set search_path = ''
as $$
  select ((date_trunc('year', p_d)::date + interval '1 year')::date - date_trunc('year', p_d)::date)::integer;
$$;

create or replace function public.fintrack_fixed_cost_daily_xaf(
  p_amount      integer,
  p_periodicity text,
  p_d           date
) returns numeric
language sql
immutable
set search_path = ''
as $$
  select case p_periodicity
    when 'monthly'   then p_amount::numeric / greatest(1, public.fintrack_days_in_month(p_d))
    when 'quarterly' then p_amount::numeric / greatest(1, public.fintrack_days_in_quarter(p_d))
    when 'annual'    then p_amount::numeric / greatest(1, public.fintrack_days_in_year(p_d))
    else 0::numeric
  end;
$$;

revoke all on function public.fintrack_days_in_month(date) from public, anon;
revoke all on function public.fintrack_days_in_quarter(date) from public, anon;
revoke all on function public.fintrack_days_in_year(date) from public, anon;
revoke all on function public.fintrack_fixed_cost_daily_xaf(integer, text, date) from public, anon;
grant execute on function public.fintrack_days_in_month(date) to authenticated;
grant execute on function public.fintrack_days_in_quarter(date) to authenticated;
grant execute on function public.fintrack_days_in_year(date) to authenticated;
grant execute on function public.fintrack_fixed_cost_daily_xaf(integer, text, date) to authenticated;


-- ---------------------------------------------------------------------
-- 2. SYNTHÈSE FINANCIÈRE (Jour / Semaine / Mois / Année)
--    Calcule : CA encaissé, dépenses variables, charges fixes proratisées
--    au jour réel, commissions liées aux ventes de la période, coût IA
--    estimé, bénéfice net, marge %, point mort et série graphique.
-- ---------------------------------------------------------------------
create or replace function public.fintrack_admin_finance_summary(
  p_period   text default 'month',
  p_ref_date date default current_date
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_period       text := case when p_period in ('day', 'week', 'month', 'year') then p_period else 'month' end;
  v_ref          date := coalesce(p_ref_date, current_date);
  v_start        date;
  v_end          date;
  v_rev          bigint := 0;
  v_sales_cnt    integer := 0;
  v_var_exp      bigint := 0;
  v_fixed_pro    numeric := 0;
  v_comm_total   bigint := 0;
  v_comm_pend    bigint := 0;
  v_comm_due     bigint := 0;
  v_comm_paid    bigint := 0;
  v_ai_cost_u    numeric := 0;
  v_ai_reqs      bigint := 0;
  v_ai_cost      numeric := 0;
  v_target_rev   integer := 0;
  v_target_subs  integer := 0;
  v_total_costs  numeric := 0;
  v_net_profit   numeric := 0;
  v_margin_pct   numeric := 0;
  v_avg_sale     numeric := 2500;
  v_missing      numeric := 0;
  v_ai_date_col  text;
  v_has_ai       boolean := (to_regclass('public.fintrack_ai_usage') is not null);
  v_exp_by_cat   jsonb;
  v_expenses     jsonb;
  v_fixed_rows   jsonb;
  v_series       jsonb;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;

  if v_period = 'day' then
    v_start := v_ref;
    v_end   := v_ref;
  elsif v_period = 'week' then
    -- Semaine ISO : lundi → dimanche
    v_start := date_trunc('week', v_ref::timestamp)::date;
    v_end   := v_start + 6;
  elsif v_period = 'year' then
    v_start := date_trunc('year', v_ref::timestamp)::date;
    v_end   := (date_trunc('year', v_ref::timestamp)::date + interval '1 year' - interval '1 day')::date;
  else
    v_start := date_trunc('month', v_ref::timestamp)::date;
    v_end   := (date_trunc('month', v_ref::timestamp)::date + interval '1 month' - interval '1 day')::date;
  end if;

  -- Paramètres globaux (coût IA unitaire & objectifs)
  select
    coalesce(ai_cost_per_request_xaf, 0),
    coalesce(monthly_target_revenue_xaf, 0),
    coalesce(monthly_target_subscribers, 0)
  into v_ai_cost_u, v_target_rev, v_target_subs
  from public.fintrack_admin_settings
  where id = 1;

  -- Requêtes FinTrack AI sur la période (détection sûre de la colonne date)
  if v_has_ai then
    select c.column_name into v_ai_date_col
    from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = 'fintrack_ai_usage'
      and c.column_name in ('usage_date', 'day', 'usage_day', 'date', 'created_at', 'updated_at')
    order by array_position(array['usage_date','day','usage_day','date','created_at','updated_at']::text[], c.column_name)
    limit 1;

    if v_ai_date_col is not null then
      begin
        execute format(
          'select coalesce(sum(request_count), 0) from public.fintrack_ai_usage where (%I)::date between $1 and $2',
          v_ai_date_col
        ) into v_ai_reqs using v_start, v_end;
      exception when others then
        v_ai_reqs := 0;
      end;
    end if;
  end if;
  v_ai_cost := round(coalesce(v_ai_reqs, 0) * coalesce(v_ai_cost_u, 0), 0);

  -- Ventes valides de la période
  select
    coalesce(sum(s.amount_xaf), 0),
    count(*)::integer
  into v_rev, v_sales_cnt
  from public.fintrack_sales s
  where s.status = 'valid'
    and s.paid_at::date between v_start and v_end;

  if v_sales_cnt > 0 and v_rev > 0 then
    v_avg_sale := greatest(1, round(v_rev::numeric / v_sales_cnt, 0));
  else
    v_avg_sale := 2500;
  end if;

  -- Commissions non annulées rattachées aux ventes valides de la période
  select
    coalesce(sum(c.commission_xaf), 0),
    coalesce(sum(c.commission_xaf) filter (where c.status = 'pending'), 0),
    coalesce(sum(c.commission_xaf) filter (where c.status = 'due'), 0),
    coalesce(sum(c.commission_xaf) filter (where c.status = 'paid'), 0)
  into v_comm_total, v_comm_pend, v_comm_due, v_comm_paid
  from public.fintrack_commissions c
  join public.fintrack_sales s on s.id = c.sale_id
  where s.status = 'valid'
    and c.status in ('pending', 'due', 'paid')
    and s.paid_at::date between v_start and v_end;

  -- Dépenses variables non supprimées de la période
  select coalesce(sum(e.amount_xaf), 0)
  into v_var_exp
  from public.fintrack_admin_expenses e
  where e.is_deleted = false
    and e.expense_date between v_start and v_end;

  select coalesce(jsonb_object_agg(cat, total_amt), '{}'::jsonb)
  into v_exp_by_cat
  from (
    select e.category as cat, coalesce(sum(e.amount_xaf), 0) as total_amt
    from public.fintrack_admin_expenses e
    where e.is_deleted = false
      and e.expense_date between v_start and v_end
    group by e.category
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id,
    'expense_date', e.expense_date,
    'category', e.category,
    'amount_xaf', e.amount_xaf,
    'note', coalesce(e.note, ''),
    'receipt_path', e.receipt_path,
    'created_at', e.created_at
  ) order by e.expense_date desc, e.created_at desc), '[]'::jsonb)
  into v_expenses
  from public.fintrack_admin_expenses e
  where e.is_deleted = false
    and e.expense_date between v_start and v_end;

  -- Charges fixes proratisées au jour calendaire réel
  with days as (
    select generate_series(v_start, v_end, interval '1 day')::date as d
  ),
  fc_calc as (
    select
      fc.id,
      fc.label,
      fc.amount_xaf,
      fc.periodicity,
      fc.start_date,
      fc.end_date,
      coalesce(fc.notes, '') as notes,
      fc.is_active,
      fc.updated_at,
      coalesce((
        select count(*)::integer
        from days
        where fc.is_active = true
          and days.d between fc.start_date and coalesce(fc.end_date, '9999-12-31'::date)
      ), 0) as active_days,
      coalesce((
        select round(sum(public.fintrack_fixed_cost_daily_xaf(fc.amount_xaf, fc.periodicity, days.d)), 0)
        from days
        where fc.is_active = true
          and days.d between fc.start_date and coalesce(fc.end_date, '9999-12-31'::date)
      ), 0) as prorated_xaf,
      round(public.fintrack_fixed_cost_daily_xaf(fc.amount_xaf, fc.periodicity, v_ref), 2) as daily_rate_ref_xaf
    from public.fintrack_admin_fixed_costs fc
  )
  select
    coalesce(sum(prorated_xaf), 0),
    coalesce(jsonb_agg(jsonb_build_object(
      'id', id,
      'label', label,
      'amount_xaf', amount_xaf,
      'periodicity', periodicity,
      'start_date', start_date,
      'end_date', end_date,
      'notes', notes,
      'is_active', is_active,
      'active_days', active_days,
      'prorated_xaf', prorated_xaf,
      'daily_rate_ref_xaf', daily_rate_ref_xaf,
      'updated_at', updated_at
    ) order by is_active desc, label asc), '[]'::jsonb)
  into v_fixed_pro, v_fixed_rows
  from fc_calc;

  v_total_costs := round(v_var_exp + v_fixed_pro + v_comm_total + v_ai_cost, 0);
  v_net_profit  := round(v_rev - v_total_costs, 0);
  v_margin_pct  := case when v_rev > 0 then round((v_net_profit / v_rev) * 100, 1) else 0 end;
  v_missing     := greatest(0, v_total_costs - v_rev);

  -- Série graphique (barres Encaissements vs Coûts totaux)
  if v_period = 'year' then
    with months as (
      select generate_series(1, 12) as m_num
    ),
    m_bounds as (
      select
        m_num,
        make_date(extract(year from v_start)::integer, m_num, 1) as ms,
        (make_date(extract(year from v_start)::integer, m_num, 1) + interval '1 month' - interval '1 day')::date as me
      from months
    ),
    m_data as (
      select
        b.m_num,
        to_char(b.ms, 'YYYY-MM') as key,
        b.m_num::text as label,
        coalesce((select sum(s.amount_xaf) from public.fintrack_sales s where s.status = 'valid' and s.paid_at::date between b.ms and b.me), 0) as rev,
        coalesce((select sum(e.amount_xaf) from public.fintrack_admin_expenses e where e.is_deleted = false and e.expense_date between b.ms and b.me), 0)
        + coalesce((
            select sum(c.commission_xaf)
            from public.fintrack_commissions c
            join public.fintrack_sales s on s.id = c.sale_id
            where s.status = 'valid' and c.status in ('pending','due','paid') and s.paid_at::date between b.ms and b.me
          ), 0)
        + coalesce((
            select round(sum(public.fintrack_fixed_cost_daily_xaf(fc.amount_xaf, fc.periodicity, d.d)), 0)
            from generate_series(b.ms, b.me, interval '1 day') as d(d)
            join public.fintrack_admin_fixed_costs fc
              on fc.is_active = true and d.d::date between fc.start_date and coalesce(fc.end_date, '9999-12-31'::date)
          ), 0) as cost
      from m_bounds b
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'key', key, 'label', label, 'revenue_xaf', rev, 'cost_xaf', cost, 'net_xaf', rev - cost
    ) order by m_num), '[]'::jsonb)
    into v_series
    from m_data;
  else
    with series_days as (
      select generate_series(
        case when v_period = 'day' then v_ref - 6 else v_start end,
        v_end,
        interval '1 day'
      )::date as d
    ),
    d_data as (
      select
        sd.d,
        to_char(sd.d, 'YYYY-MM-DD') as key,
        extract(day from sd.d)::integer::text as label,
        coalesce((select sum(s.amount_xaf) from public.fintrack_sales s where s.status = 'valid' and s.paid_at::date = sd.d), 0) as rev,
        coalesce((select sum(e.amount_xaf) from public.fintrack_admin_expenses e where e.is_deleted = false and e.expense_date = sd.d), 0)
        + coalesce((
            select sum(c.commission_xaf)
            from public.fintrack_commissions c
            join public.fintrack_sales s on s.id = c.sale_id
            where s.status = 'valid' and c.status in ('pending','due','paid') and s.paid_at::date = sd.d
          ), 0)
        + coalesce((
            select round(sum(public.fintrack_fixed_cost_daily_xaf(fc.amount_xaf, fc.periodicity, sd.d)), 0)
            from public.fintrack_admin_fixed_costs fc
            where fc.is_active = true and sd.d between fc.start_date and coalesce(fc.end_date, '9999-12-31'::date)
          ), 0) as cost
      from series_days sd
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'key', key, 'label', label, 'revenue_xaf', rev, 'cost_xaf', cost, 'net_xaf', rev - cost
    ) order by d), '[]'::jsonb)
    into v_series
    from d_data;
  end if;

  return jsonb_build_object(
    'period', v_period,
    'ref_date', v_ref,
    'start_date', v_start,
    'end_date', v_end,
    'days_count', (v_end - v_start + 1),
    'revenue_xaf', v_rev,
    'sales_count', v_sales_cnt,
    'variable_expenses_xaf', v_var_exp,
    'expenses_by_category', v_exp_by_cat,
    'fixed_costs_prorated_xaf', v_fixed_pro,
    'commissions_xaf', v_comm_total,
    'commissions_pending_xaf', v_comm_pend,
    'commissions_due_xaf', v_comm_due,
    'commissions_paid_xaf', v_comm_paid,
    'ai_requests', v_ai_reqs,
    'ai_cost_per_request_xaf', v_ai_cost_u,
    'ai_estimated_cost_xaf', v_ai_cost,
    'total_costs_xaf', v_total_costs,
    'net_profit_xaf', v_net_profit,
    'margin_pct', v_margin_pct,
    'break_even', jsonb_build_object(
      'costs_to_cover_xaf', v_total_costs,
      'missing_xaf', v_missing,
      'surplus_xaf', greatest(0, v_rev - v_total_costs),
      'reached', (v_rev >= v_total_costs),
      'progress_pct', case when v_total_costs > 0 then least(100, round((v_rev / v_total_costs) * 100, 1)) else 100 end,
      'avg_sale_xaf', v_avg_sale,
      'subs_needed_total', case when v_total_costs > 0 then ceil(v_total_costs / v_avg_sale)::integer else 0 end,
      'subs_needed_more', case when v_missing > 0 then ceil(v_missing / v_avg_sale)::integer else 0 end
    ),
    'monthly_target_revenue_xaf', v_target_rev,
    'monthly_target_subscribers', v_target_subs,
    'expenses', v_expenses,
    'fixed_costs', v_fixed_rows,
    'series', v_series
  );
end;
$$;

revoke all on function public.fintrack_admin_finance_summary(text, date) from public, anon;
grant execute on function public.fintrack_admin_finance_summary(text, date) to authenticated;


-- ---------------------------------------------------------------------
-- 3. CRUD AUDITÉ : DÉPENSES VARIABLES
-- ---------------------------------------------------------------------
create or replace function public.fintrack_admin_save_expense(
  p_id           uuid    default null,
  p_expense_date date    default current_date,
  p_category     text    default 'other',
  p_amount_xaf   integer default 0,
  p_note         text    default '',
  p_receipt_path text    default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.fintrack_admin_expenses%rowtype;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if p_category not in ('ads', 'travel', 'mobile_money_fees', 'hosting', 'ai', 'other') then
    raise exception 'INVALID_EXPENSE_CATEGORY' using errcode = '22023';
  end if;
  if coalesce(p_amount_xaf, -1) < 0 then
    raise exception 'INVALID_AMOUNT' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.fintrack_admin_expenses (
      expense_date, category, amount_xaf, note, receipt_path, created_by, updated_by
    ) values (
      coalesce(p_expense_date, current_date),
      p_category,
      p_amount_xaf,
      nullif(trim(coalesce(p_note, '')), ''),
      nullif(trim(coalesce(p_receipt_path, '')), ''),
      auth.uid(),
      auth.uid()
    ) returning * into v_row;

    perform public.fintrack_log_audit(
      'expense_create', 'expense', v_row.id::text, null,
      'Ajout dépense ' || p_category || ' (' || p_amount_xaf || ' FCFA)',
      to_jsonb(v_row)
    );
  else
    update public.fintrack_admin_expenses
       set expense_date = coalesce(p_expense_date, expense_date),
           category     = p_category,
           amount_xaf   = p_amount_xaf,
           note         = nullif(trim(coalesce(p_note, '')), ''),
           receipt_path = case when p_receipt_path is not null then nullif(trim(p_receipt_path), '') else receipt_path end,
           updated_by   = auth.uid(),
           updated_at   = now()
     where id = p_id
     returning * into v_row;

    if not found then
      raise exception 'EXPENSE_NOT_FOUND' using errcode = 'P0002';
    end if;

    perform public.fintrack_log_audit(
      'expense_update', 'expense', v_row.id::text, null,
      'Modification dépense ' || p_category || ' (' || p_amount_xaf || ' FCFA)',
      to_jsonb(v_row)
    );
  end if;

  return to_jsonb(v_row);
end;
$$;

create or replace function public.fintrack_admin_delete_expense(
  p_id     uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.fintrack_admin_expenses%rowtype;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if trim(coalesce(p_reason, '')) = '' then
    raise exception 'REASON_REQUIRED' using errcode = '22023';
  end if;

  update public.fintrack_admin_expenses
     set is_deleted     = true,
         deleted_reason = trim(p_reason),
         updated_by     = auth.uid(),
         updated_at     = now()
   where id = p_id
   returning * into v_row;

  if not found then
    raise exception 'EXPENSE_NOT_FOUND' using errcode = 'P0002';
  end if;

  perform public.fintrack_log_audit(
    'expense_delete', 'expense', v_row.id::text, null,
    trim(p_reason),
    to_jsonb(v_row)
  );
  return jsonb_build_object('ok', true, 'id', v_row.id);
end;
$$;

revoke all on function public.fintrack_admin_save_expense(uuid, date, text, integer, text, text) from public, anon;
revoke all on function public.fintrack_admin_delete_expense(uuid, text) from public, anon;
grant execute on function public.fintrack_admin_save_expense(uuid, date, text, integer, text, text) to authenticated;
grant execute on function public.fintrack_admin_delete_expense(uuid, text) to authenticated;


-- ---------------------------------------------------------------------
-- 4. CRUD AUDITÉ : CHARGES FIXES PRORATISÉES
-- ---------------------------------------------------------------------
create or replace function public.fintrack_admin_save_fixed_cost(
  p_id          uuid    default null,
  p_label       text    default '',
  p_amount_xaf  integer default 0,
  p_periodicity text    default 'monthly',
  p_start_date  date    default current_date,
  p_end_date    date    default null,
  p_notes       text    default '',
  p_is_active   boolean default true
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.fintrack_admin_fixed_costs%rowtype;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;
  if trim(coalesce(p_label, '')) = '' then
    raise exception 'LABEL_REQUIRED' using errcode = '22023';
  end if;
  if p_periodicity not in ('monthly', 'quarterly', 'annual') then
    raise exception 'INVALID_PERIODICITY' using errcode = '22023';
  end if;
  if coalesce(p_amount_xaf, -1) < 0 then
    raise exception 'INVALID_AMOUNT' using errcode = '22023';
  end if;
  if p_end_date is not null and p_end_date < p_start_date then
    raise exception 'INVALID_DATE_RANGE' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.fintrack_admin_fixed_costs (
      label, amount_xaf, periodicity, start_date, end_date, notes, is_active, created_by, updated_by
    ) values (
      trim(p_label),
      p_amount_xaf,
      p_periodicity,
      p_start_date,
      p_end_date,
      nullif(trim(coalesce(p_notes, '')), ''),
      coalesce(p_is_active, true),
      auth.uid(),
      auth.uid()
    ) returning * into v_row;

    perform public.fintrack_log_audit(
      'fixed_cost_create', 'fixed_cost', v_row.id::text, null,
      'Ajout charge fixe ' || v_row.label,
      to_jsonb(v_row)
    );
  else
    update public.fintrack_admin_fixed_costs
       set label       = trim(p_label),
           amount_xaf  = p_amount_xaf,
           periodicity = p_periodicity,
           start_date  = p_start_date,
           end_date    = p_end_date,
           notes       = nullif(trim(coalesce(p_notes, '')), ''),
           is_active   = coalesce(p_is_active, is_active),
           updated_by  = auth.uid(),
           updated_at  = now()
     where id = p_id
     returning * into v_row;

    if not found then
      raise exception 'FIXED_COST_NOT_FOUND' using errcode = 'P0002';
    end if;

    perform public.fintrack_log_audit(
      'fixed_cost_update', 'fixed_cost', v_row.id::text, null,
      'Modification charge fixe ' || v_row.label,
      to_jsonb(v_row)
    );
  end if;

  return to_jsonb(v_row);
end;
$$;

create or replace function public.fintrack_admin_toggle_fixed_cost(
  p_id        uuid,
  p_is_active boolean,
  p_reason    text default ''
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.fintrack_admin_fixed_costs%rowtype;
begin
  if not public.fintrack_is_manager() or not public.fintrack_admin_aal2_ok() then
    raise exception 'MANAGER_AAL2_REQUIRED' using errcode = '42501';
  end if;

  update public.fintrack_admin_fixed_costs
     set is_active  = coalesce(p_is_active, false),
         updated_by = auth.uid(),
         updated_at = now()
   where id = p_id
   returning * into v_row;

  if not found then
    raise exception 'FIXED_COST_NOT_FOUND' using errcode = 'P0002';
  end if;

  perform public.fintrack_log_audit(
    'fixed_cost_toggle', 'fixed_cost', v_row.id::text, null,
    coalesce(nullif(trim(p_reason), ''), case when v_row.is_active then 'Réactivation' else 'Mise en pause' end),
    jsonb_build_object('is_active', v_row.is_active, 'label', v_row.label)
  );
  return to_jsonb(v_row);
end;
$$;

revoke all on function public.fintrack_admin_save_fixed_cost(uuid, text, integer, text, date, date, text, boolean) from public, anon;
revoke all on function public.fintrack_admin_toggle_fixed_cost(uuid, boolean, text) from public, anon;
grant execute on function public.fintrack_admin_save_fixed_cost(uuid, text, integer, text, date, date, text, boolean) to authenticated;
grant execute on function public.fintrack_admin_toggle_fixed_cost(uuid, boolean, text) to authenticated;
