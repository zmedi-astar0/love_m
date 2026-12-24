-- Save each user's chat/music floating-button position in Supabase.
-- Safe to run repeatedly against an existing LOVE SPACE schema.
create table if not exists public.floating_button_preferences (
  user_id uuid not null references public.profiles(id) on delete cascade,
  button_key text not null check (button_key in ('chat','music')),
  position_x double precision not null check (position_x between 0 and 1),
  position_y double precision not null check (position_y between 0 and 1),
  updated_at timestamptz not null default now(),
  primary key (user_id, button_key)
);

alter table public.floating_button_preferences enable row level security;
revoke all on public.floating_button_preferences from anon, authenticated;
grant select, insert, update, delete on public.floating_button_preferences to authenticated;

drop policy if exists floating_button_preferences_select_own on public.floating_button_preferences;
create policy floating_button_preferences_select_own on public.floating_button_preferences for select to authenticated
  using (user_id = auth.uid());
drop policy if exists floating_button_preferences_insert_own on public.floating_button_preferences;
create policy floating_button_preferences_insert_own on public.floating_button_preferences for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists floating_button_preferences_update_own on public.floating_button_preferences;
create policy floating_button_preferences_update_own on public.floating_button_preferences for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists floating_button_preferences_delete_own on public.floating_button_preferences;
create policy floating_button_preferences_delete_own on public.floating_button_preferences for delete to authenticated
  using (user_id = auth.uid());
