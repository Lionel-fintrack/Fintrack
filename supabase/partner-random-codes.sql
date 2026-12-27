-- Migration FinTrack Pro : codes partenaires aléatoires (P01 conservé intact)
-- À exécuter UNE seule fois dans Supabase > SQL Editor.
-- Ne modifie AUCUN partenaire existant (P01 et ses filleuls restent inchangés).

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

  perform public.fintrack_log_audit(
    'partner_create',
    'partner',
    v_row.id::text,
    null,
    'Génération code partenaire aléatoire ' || v_code,
    jsonb_build_object('code', v_code, 'full_name', v_row.full_name)
  );
  return to_jsonb(v_row);
end;
$$;

revoke all on function public.fintrack_admin_generate_partner(text, text, text, text, text, text) from public, anon;
grant execute on function public.fintrack_admin_generate_partner(text, text, text, text, text, text) to authenticated;
