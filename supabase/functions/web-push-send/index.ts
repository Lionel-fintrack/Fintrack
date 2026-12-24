-- FinTrack — Migration additive Web Push (notifications arrière-plan / application fermée)
-- Exécutez ce script dans l'éditeur SQL de votre projet Supabase (cimzdqtwtdzbjqnddtlj).
-- Aucune table existante n'est modifiée ou supprimée.

create table if not exists public.fintrack_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  enabled boolean not null default true,
  hide_details boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fintrack_push_subscriptions_user_endpoint_key unique (user_id, endpoint)
);

create index if not exists idx_fintrack_push_subs_user_enabled
  on public.fintrack_push_subscriptions (user_id, enabled);

alter table public.fintrack_push_subscriptions enable row level security;

drop policy if exists "push_subs_select_own" on public.fintrack_push_subscriptions;
create policy "push_subs_select_own"
  on public.fintrack_push_subscriptions
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "push_subs_insert_own" on public.fintrack_push_subscriptions;
create policy "push_subs_insert_own"
  on public.fintrack_push_subscriptions
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "push_subs_update_own" on public.fintrack_push_subscriptions;
create policy "push_subs_update_own"
  on public.fintrack_push_subscriptions
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "push_subs_delete_own" on public.fintrack_push_subscriptions;
create policy "push_subs_delete_own"
  on public.fintrack_push_subscriptions
  for delete
  to authenticated
  using (auth.uid() = user_id);

-- Journal idempotent d'envois Push (évite tout doublon côté serveur)
create table if not exists public.fintrack_push_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  event_id text not null,
  category text not null default 'ordinary',
  sent_at timestamptz not null default now(),
  primary key (user_id, event_id)
);

alter table public.fintrack_push_log enable row level security;

drop policy if exists "push_log_select_own" on public.fintrack_push_log;
create policy "push_log_select_own"
  on public.fintrack_push_log
  for select
  to authenticated
  using (auth.uid() = user_id);

-- Trigger de mise à jour automatique de updated_at
create or replace function public.fintrack_set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_fintrack_push_subs_updated_at on public.fintrack_push_subscriptions;
create trigger trg_fintrack_push_subs_updated_at
  before update on public.fintrack_push_subscriptions
  for each row execute function public.fintrack_set_updated_at();
