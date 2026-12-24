-- =====================================================================
-- LOVE SPACE — مخطط Supabase (PostgreSQL) للنسخة الساكنة (GitHub Pages)
-- التنفيذ: Supabase Dashboard ← SQL Editor ← New query ← الصق الملف كاملًا ← Run
-- للاستخدام في مشروع جديد. للقواعد القائمة استخدم ملفات migrations بدل إعادة إنشاء المخطط.
--
-- المعمارية: لا يوجد خادم. المتصفح يتصل بـ Supabase مباشرة بمفتاح anon (العام بطبيعته).
-- الأمان كله هنا في قاعدة البيانات:
--   • RLS: كل مستخدم يقرأ بيانات جلساته فقط، ولا توجد سياسات كتابة مباشرة على الجداول الحساسة.
--   • كل الكتابة الحساسة (الجلسات، الرسائل، البطاقات، الهدايا، النتائج...) تمر عبر دوال RPC
--     من نوع SECURITY DEFINER تتحقق من العضوية وحالة الجلسة ومدتها.
-- =====================================================================
create extension if not exists pgcrypto;

-- ---------- استبدال تواقيع RPC قديمة فقط (لا تُحذف بيانات الجداول) ----------
drop function if exists public.join_session(text, uuid, timestamptz);
drop function if exists public.send_attachment(uuid, text, text, text, integer, uuid);
drop function if exists public.save_room(uuid, uuid, text, text, jsonb, jsonb, timestamptz);
drop function if exists public.record_game(uuid, text, uuid[], uuid, jsonb, integer);
drop function if exists public.send_card(uuid, text, text, jsonb);
drop function if exists public.send_gift(uuid, text);
drop function if exists public.close_room(uuid);

-- ---------- دوال مساعدة عامة ----------
create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- تحويل نص إلى uuid بدون رمي خطأ (تُستخدم في سياسات Storage)
create or replace function public.try_uuid(p text) returns uuid language plpgsql immutable as $$
begin return p::uuid; exception when others then return null; end $$;

-- ---------- الجداول ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 2 and 30 and display_name !~ '[<>]'),
  bio text not null default '' check (char_length(bio) <= 200 and bio !~ '[<>]'),
  avatar_path text, cover_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_seen_at timestamptz
);
-- لا نقرأ البريد من هذا الجدول ولا نعرضه للطرف الآخر؛ نترك أي عمود قديم حفاظًا على البيانات.

create table if not exists public.user_settings (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  theme text not null default 'midnight' check (theme in ('midnight','galaxy','rose','ocean','emerald','pearl')),
  perf_mode text not null default 'auto' check (perf_mode in ('auto','ultra','balanced','lite')),
  language text not null default 'ar' check (language in ('ar','en')),
  sound integer not null default 1 check (sound in (0,1)),
  privacy jsonb not null default '{"show_bio":true,"show_stats":true,"show_achievements":true}',
  equipped jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

create table if not exists public.floating_button_preferences (
  user_id uuid not null references public.profiles(id) on delete cascade,
  button_key text not null check (button_key in ('chat','music')),
  position_x double precision not null check (position_x between 0 and 1),
  position_y double precision not null check (position_y between 0 and 1),
  updated_at timestamptz not null default now(),
  primary key (user_id, button_key)
);

create table if not exists public.sessions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  owner_id uuid not null references public.profiles(id),
  duration_min integer not null check (duration_min between 5 and 720),
  status text not null check (status in ('pending','active','ended','expired')),
  invite_expires_at timestamptz not null,
  started_at timestamptz, expires_at timestamptz, ended_at timestamptz,
  end_reason text, purged_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_sessions_status on public.sessions(status);

create table if not exists public.session_members (
  session_id uuid not null references public.sessions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('owner','guest')),
  joined_at timestamptz not null default now(),
  primary key (session_id, user_id)
);
create index if not exists idx_members_user on public.session_members(user_id);

create or replace function public.enforce_two_members() returns trigger language plpgsql as $$
begin
  if (select count(*) from public.session_members where session_id = new.session_id) >= 2 then
    raise exception 'session is full';
  end if;
  return new;
end $$;
drop trigger if exists trg_two_members on public.session_members;
create trigger trg_two_members before insert on public.session_members for each row execute function public.enforce_two_members();

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('text','image','audio','sticker','card','system')),
  body text not null default '' check (char_length(body) <= 2000),
  reply_to uuid,
  att_path text, att_mime text, att_size integer,
  created_at timestamptz not null default now(), read_at timestamptz, deleted_at timestamptz
);
create index if not exists idx_messages_session on public.messages(session_id, created_at);

create table if not exists public.love_cards (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  receiver_id uuid not null references public.profiles(id) on delete cascade,
  client_request_id uuid,
  template text not null, message text not null check (char_length(message) <= 240),
  style jsonb not null default '{}', created_at timestamptz not null default now(), opened_at timestamptz
);
alter table public.love_cards add column if not exists client_request_id uuid;
create unique index if not exists idx_cards_request on public.love_cards(sender_id, client_request_id) where client_request_id is not null;
create index if not exists idx_cards_session on public.love_cards(session_id);

create table if not exists public.gifts (
  id text primary key, name text not null, kind text not null,
  description text not null default '', art text not null, effect text, sort integer not null default 0
);
create table if not exists public.user_gifts (
  id uuid primary key default gen_random_uuid(),
  gift_id text not null references public.gifts(id),
  sender_id uuid not null references public.profiles(id) on delete cascade,
  receiver_id uuid not null references public.profiles(id) on delete cascade,
  session_id uuid references public.sessions(id) on delete set null,
  client_request_id uuid,
  created_at timestamptz not null default now()
);
alter table public.user_gifts add column if not exists client_request_id uuid;
create unique index if not exists idx_user_gifts_request on public.user_gifts(sender_id, client_request_id) where client_request_id is not null;
create index if not exists idx_user_gifts_receiver on public.user_gifts(receiver_id);

create table if not exists public.game_rooms (
  id uuid primary key,
  session_id uuid not null references public.sessions(id) on delete cascade,
  host_id uuid references public.profiles(id) on delete set null,
  game_key text not null, status text not null, players jsonb not null, state jsonb,
  settings jsonb not null default '{}', paused_by_host boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table public.game_rooms add column if not exists host_id uuid references public.profiles(id) on delete set null;
alter table public.game_rooms add column if not exists settings jsonb not null default '{}';
alter table public.game_rooms add column if not exists paused_by_host boolean not null default false;
create index if not exists idx_rooms_session on public.game_rooms(session_id);

create table if not exists public.game_results (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references public.sessions(id) on delete set null,
  game_key text not null,
  player_a uuid not null references public.profiles(id) on delete cascade,
  player_b uuid not null references public.profiles(id) on delete cascade,
  winner_id uuid references public.profiles(id) on delete set null,
  room_id uuid references public.game_rooms(id) on delete set null,
  scores jsonb not null default '{}', duration_ms integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.game_results add column if not exists room_id uuid references public.game_rooms(id) on delete set null;
create unique index if not exists idx_results_room on public.game_results(room_id) where room_id is not null;
create index if not exists idx_results_a on public.game_results(player_a);
create index if not exists idx_results_b on public.game_results(player_b);

create table if not exists public.game_questions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  game_key text not null check (game_key in ('quiz','trueFalse','whoKnows','completeSentence','guessWord','drawGuess')),
  category text not null default 'عام' check (char_length(category) between 1 and 40),
  difficulty text not null default 'medium' check (difficulty in ('easy','medium','hard')),
  prompt text not null check (char_length(prompt) between 2 and 180),
  options jsonb not null default '[]',
  correct_index integer,
  shared boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (case
    when game_key = 'quiz' then jsonb_typeof(options) = 'array'
      and jsonb_array_length(options) between 2 and 6
      and correct_index is not null and correct_index between 0 and jsonb_array_length(options) - 1
    when game_key = 'trueFalse' then jsonb_typeof(options) = 'array'
      and jsonb_array_length(options) = 2
      and correct_index is not null and correct_index between 0 and 1
    when game_key = 'whoKnows' then jsonb_typeof(options) = 'array'
      and jsonb_array_length(options) between 2 and 6 and correct_index is null
    when game_key in ('completeSentence','guessWord','drawGuess') then options = '[]'::jsonb and correct_index is null
    else false
  end)
);
create index if not exists idx_game_questions_owner on public.game_questions(owner_id, game_key, difficulty, created_at desc);
drop trigger if exists game_questions_updated_at on public.game_questions;
create trigger game_questions_updated_at before update on public.game_questions for each row execute function public.set_updated_at();

create table if not exists public.solo_game_results (
  id uuid primary key default gen_random_uuid(),
  client_request_id uuid,
  user_id uuid not null references public.profiles(id) on delete cascade,
  game_key text not null check (game_key in ('memory','quiz','trueFalse','loveChoices','typing')),
  score integer not null check (score >= 0),
  max_score integer not null check (max_score >= score),
  details jsonb not null default '{}',
  duration_ms integer not null default 0 check (duration_ms >= 0),
  created_at timestamptz not null default now()
);
create unique index if not exists idx_solo_results_request on public.solo_game_results(user_id, client_request_id) where client_request_id is not null;
create index if not exists idx_solo_results_user on public.solo_game_results(user_id, created_at desc);

create table if not exists public.drawings (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  game_key text, path text not null, created_at timestamptz not null default now()
);

create table if not exists public.achievements (
  id text primary key, title text not null, description text not null, icon text not null, sort integer not null default 0
);
create table if not exists public.user_achievements (
  user_id uuid not null references public.profiles(id) on delete cascade,
  achievement_id text not null references public.achievements(id),
  earned_at timestamptz not null default now(),
  primary key (user_id, achievement_id)
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null, title text not null, body text not null default '', data jsonb not null default '{}',
  created_at timestamptz not null default now(), read_at timestamptz
);
create index if not exists idx_notif_user on public.notifications(user_id, created_at);

-- ---------- محفزات updated_at ----------
drop trigger if exists trg_profiles_updated on public.profiles;
create trigger trg_profiles_updated before update on public.profiles for each row execute function public.set_updated_at();
drop trigger if exists trg_settings_updated on public.user_settings;
create trigger trg_settings_updated before update on public.user_settings for each row execute function public.set_updated_at();
drop trigger if exists trg_rooms_updated on public.game_rooms;
create trigger trg_rooms_updated before update on public.game_rooms for each row execute function public.set_updated_at();

-- ---------- إنشاء الملف الشخصي تلقائيًا عند التسجيل ----------
-- يعمل حتى لو كان تأكيد البريد مفعّلًا (لا يعتمد على جلسة المتصفح)
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
declare nm text;
begin
  nm := left(btrim(coalesce(nullif(new.raw_user_meta_data->>'display_name', ''), split_part(coalesce(new.email, ''), '@', 1))), 30);
  nm := regexp_replace(nm, '[<>]', '', 'g');
  if char_length(nm) < 2 then nm := 'مستخدم'; end if;
  insert into public.profiles (id, display_name) values (new.id, nm) on conflict (id) do nothing;
  insert into public.user_settings (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- مستخدمون سجّلوا قبل تشغيل هذا الملف: ننشئ لهم ملفاتهم
insert into public.profiles (id, display_name)
select u.id, case when char_length(left(btrim(coalesce(nullif(regexp_replace(u.raw_user_meta_data->>'display_name', '[<>]', '', 'g'), ''), split_part(coalesce(u.email, ''), '@', 1))), 30)) >= 2
                  then left(btrim(coalesce(nullif(regexp_replace(u.raw_user_meta_data->>'display_name', '[<>]', '', 'g'), ''), split_part(coalesce(u.email, ''), '@', 1))), 30) else 'مستخدم' end
from auth.users u where not exists (select 1 from public.profiles p where p.id = u.id);
insert into public.user_settings (user_id) select p.id from public.profiles p where not exists (select 1 from public.user_settings s where s.user_id = p.id);

-- ---------- دوال الصلاحيات (تُستخدم في سياسات RLS) ----------
create or replace function public.is_session_member(p_session uuid, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.session_members where session_id = p_session and user_id = p_user)
$$;

create or replace function public.shares_active_session(p_other uuid, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.session_members a
    join public.session_members b on b.session_id = a.session_id
    join public.sessions s on s.id = a.session_id
    where a.user_id = p_user and b.user_id = p_other and s.status in ('pending','active'))
$$;

create or replace function public.session_is_open(p_session uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.sessions where id = p_session and status = 'active' and expires_at > now())
$$;

-- ---------- دوال داخلية (لا تُستدعى من المتصفح) ----------
-- إغلاق الجلسات التي انتهت مدتها أو انتهت صلاحية دعوتها
create or replace function public._sweep() returns void language plpgsql security definer set search_path = public as $$
begin
  with due as (
    update public.sessions s set
      status = case when s.status = 'pending' then 'expired' else 'ended' end,
      ended_at = now(),
      end_reason = case when s.status = 'pending' then 'invite_expired' else 'expired' end
    where (s.status = 'active' and s.expires_at <= now()) or (s.status = 'pending' and s.invite_expires_at <= now())
    returning s.id, s.end_reason
  )
  insert into public.notifications (user_id, type, title, body)
  select m.user_id, 'session', 'انتهت الجلسة', 'انتهت مدة الجلسة'
  from due join public.session_members m on m.session_id = due.id where due.end_reason = 'expired';
end $$;

create or replace function public._award(p_user uuid, p_key text) returns boolean language plpgsql security definer set search_path = public as $$
declare a public.achievements%rowtype; n integer;
begin
  select * into a from public.achievements where id = p_key;
  if not found then return false; end if;
  insert into public.user_achievements (user_id, achievement_id) values (p_user, p_key) on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then return false; end if;
  insert into public.notifications (user_id, type, title, body, data)
  values (p_user, 'achievement', 'إنجاز جديد: ' || a.title, a.description, jsonb_build_object('id', a.id, 'title', a.title, 'icon', a.icon));
  return true;
end $$;

create or replace function public._stats_json(p_user uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'played', (select count(*) from public.game_results where player_a = p_user or player_b = p_user)
      + (select count(*) from public.solo_game_results where user_id = p_user),
    'wins', (select count(*) from public.game_results where winner_id = p_user and (player_a = p_user or player_b = p_user)),
    'losses', (select count(*) from public.game_results where winner_id is not null and winner_id <> p_user and (player_a = p_user or player_b = p_user)),
    'draws', (select count(*) from public.game_results where winner_id is null and (player_a = p_user or player_b = p_user)),
    'byGame', coalesce((select jsonb_object_agg(g.game_key, jsonb_build_object('played', g.played, 'wins', g.wins))
      from (
        select x.game_key, count(*) as played, count(*) filter (where x.winner_id = p_user) as wins
        from (
          select game_key, winner_id from public.game_results where player_a = p_user or player_b = p_user
          union all
          select game_key, null::uuid as winner_id from public.solo_game_results where user_id = p_user
        ) x group by x.game_key
      ) g), '{}'::jsonb))
$$;

create or replace function public._earned_json(p_user uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'description', a.description, 'icon', a.icon, 'earnedAt', ua.earned_at) order by a.sort), '[]'::jsonb)
  from public.user_achievements ua join public.achievements a on a.id = ua.achievement_id where ua.user_id = p_user
$$;

-- عرض ملف شخصي مع احترام إعدادات الخصوصية لصاحبه
create or replace function public._profile_json(p_user uuid, p_self boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare pr public.profiles%rowtype; st public.user_settings%rowtype; priv jsonb; o jsonb;
begin
  select * into pr from public.profiles where id = p_user;
  if not found then return null; end if;
  select * into st from public.user_settings where user_id = p_user;
  priv := coalesce(st.privacy, '{}'::jsonb);
  o := jsonb_build_object('id', pr.id, 'displayName', pr.display_name, 'avatarPath', pr.avatar_path, 'coverPath', pr.cover_path,
    'bio', case when p_self or coalesce((priv->>'show_bio')::boolean, true) then pr.bio else '' end,
    'equipped', coalesce(st.equipped, '{}'::jsonb), 'createdAt', pr.created_at);
  if p_self or coalesce((priv->>'show_stats')::boolean, true) then o := o || jsonb_build_object('stats', public._stats_json(p_user)); end if;
  if p_self or coalesce((priv->>'show_achievements')::boolean, true) then o := o || jsonb_build_object('achievements', public._earned_json(p_user)); end if;
  return o;
end $$;

create or replace function public._session_json(p_session uuid, p_viewer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.sessions%rowtype; partner uuid; mine public.session_members%rowtype; pm public.session_members%rowtype;
begin
  select * into s from public.sessions where id = p_session;
  if not found then return null; end if;
  select * into mine from public.session_members where session_id = p_session and user_id = p_viewer;
  select * into pm from public.session_members where session_id = p_session and user_id <> p_viewer limit 1;
  return jsonb_build_object(
    'id', s.id, 'status', s.status, 'durationMin', s.duration_min,
    'code', case when s.owner_id = p_viewer and s.status = 'pending' then s.code else null end,
    'isOwner', s.owner_id = p_viewer, 'inviteExpiresAt', s.invite_expires_at,
    'startedAt', s.started_at, 'expiresAt', s.expires_at, 'endedAt', s.ended_at, 'endReason', s.end_reason,
    'me', public._profile_json(p_viewer, true) || jsonb_build_object('role', mine.role),
    'partner', case when pm.user_id is null then null else public._profile_json(pm.user_id, false) || jsonb_build_object('role', pm.role) end);
end $$;

-- جلسة مفتوحة للمستخدم ويحق له التفاعل معها (وإلا خطأ برمز مفهوم)
create or replace function public._require_open(p_session uuid) returns public.sessions
language plpgsql stable security definer set search_path = public as $$
declare s public.sessions%rowtype;
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;
  select * into s from public.sessions where id = p_session;
  if not found then raise exception 'session_not_found'; end if;
  if not exists (select 1 from public.session_members where session_id = p_session and user_id = auth.uid()) then raise exception 'forbidden'; end if;
  if s.status = 'pending' then raise exception 'session_pending'; end if;
  if s.status <> 'active' or s.expires_at <= now() then raise exception 'session_inactive'; end if;
  return s;
end $$;

create or replace function public._partner_of(p_session uuid) returns uuid language sql stable security definer set search_path = public as $$
  select user_id from public.session_members where session_id = p_session and user_id <> auth.uid() limit 1
$$;

-- ---------- دوال التطبيق (RPC) ----------
-- كل شيء عند الدخول: الملف الشخصي، الإعدادات، الجلسة الحالية، عدد الإشعارات غير المقروءة
create or replace function public.bootstrap() returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); sid uuid; st public.user_settings%rowtype;
begin
  if me is null then raise exception 'unauthorized'; end if;
  perform public._sweep();
  update public.profiles set last_seen_at = now() where id = me;
  select * into st from public.user_settings where user_id = me;
  select s.id into sid from public.sessions s join public.session_members m on m.session_id = s.id and m.user_id = me
    where s.status in ('pending','active') order by s.created_at desc limit 1;
  return jsonb_build_object(
    'user', public._profile_json(me, true),
    'settings', jsonb_build_object('theme', st.theme, 'perf_mode', st.perf_mode, 'language', st.language, 'sound', st.sound, 'privacy', st.privacy, 'equipped', st.equipped),
    'session', case when sid is null then null else public._session_json(sid, me) end,
    'unread', (select count(*) from public.notifications where user_id = me and read_at is null));
end $$;

create or replace function public.current_session() returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); sid uuid;
begin
  if me is null then raise exception 'unauthorized'; end if;
  perform public._sweep();
  select s.id into sid from public.sessions s join public.session_members m on m.session_id = s.id and m.user_id = me
    where s.status in ('pending','active') order by s.created_at desc limit 1;
  return case when sid is null then null else public._session_json(sid, me) end;
end $$;

create or replace function public.session_view(p_session uuid) returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;
  if not public.is_session_member(p_session) then raise exception 'forbidden'; end if;
  return public._session_json(p_session, auth.uid());
end $$;

create or replace function public.profile_full() returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); st public.user_settings%rowtype;
begin
  if me is null then raise exception 'unauthorized'; end if;
  select * into st from public.user_settings where user_id = me;
  return jsonb_build_object(
    'user', public._profile_json(me, true),
    'settings', jsonb_build_object('theme', st.theme, 'perf_mode', st.perf_mode, 'language', st.language, 'sound', st.sound, 'privacy', st.privacy, 'equipped', st.equipped),
    'stats', public._stats_json(me),
    'achievements', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'description', a.description, 'icon', a.icon, 'earnedAt', ua.earned_at) order by a.sort), '[]'::jsonb)
                     from public.achievements a left join public.user_achievements ua on ua.achievement_id = a.id and ua.user_id = me),
    'inventory', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'giftId', g.gift_id, 'senderId', g.sender_id, 'createdAt', g.created_at) order by g.created_at desc), '[]'::jsonb)
                  from (select * from public.user_gifts where receiver_id = me order by created_at desc limit 200) g),
    'history', (select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'durationMin', h.duration_min, 'startedAt', h.started_at, 'endedAt', h.ended_at, 'reason', h.end_reason) order by h.created_at desc), '[]'::jsonb)
                from (select s.* from public.sessions s join public.session_members m on m.session_id = s.id and m.user_id = me
                      where s.status in ('ended','expired') order by s.created_at desc limit 10) h));
end $$;

create or replace function public.create_session(p_duration integer) returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); alpha constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; raw bytea; c text; s public.sessions%rowtype; i integer; k integer;
begin
  if me is null then raise exception 'unauthorized'; end if;
  perform public._sweep();
  if p_duration not in (15, 30, 60, 120, 240) then raise exception 'bad_duration'; end if;
  if exists (select 1 from public.session_members m join public.sessions x on x.id = m.session_id where m.user_id = me and x.status in ('pending','active')) then
    raise exception 'busy';
  end if;
  for k in 1..8 loop
    raw := uuid_send(gen_random_uuid());
    c := '';
    foreach i in array array[0,1,2,3,4,5,9,10] loop c := c || substr(alpha, (get_byte(raw, i) % 31) + 1, 1); end loop;
    c := substr(c, 1, 4) || '-' || substr(c, 5);
    begin
      insert into public.sessions (code, owner_id, duration_min, status, invite_expires_at)
      values (c, me, p_duration, 'pending', now() + interval '120 minutes') returning * into s;
      exit;
    exception when unique_violation then s := null;
    end;
  end loop;
  if s.id is null then raise exception 'code_generation_failed'; end if;
  insert into public.session_members (session_id, user_id, role) values (s.id, me, 'owner');
  return public._session_json(s.id, me);
end $$;

create or replace function public.join_session(p_code text) returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); s public.sessions%rowtype; cnt integer; v_code text; guest_name text;
begin
  if me is null then raise exception 'unauthorized'; end if;
  perform public._sweep();
  v_code := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if char_length(v_code) <> 8 then return jsonb_build_object('status', 'invalid'); end if;
  v_code := substr(v_code, 1, 4) || '-' || substr(v_code, 5);
  select * into s from public.sessions where sessions.code = v_code for update;
  if not found then return jsonb_build_object('status', 'invalid'); end if;
  if s.status in ('ended', 'expired') then return jsonb_build_object('status', 'expired'); end if;
  if exists (select 1 from public.session_members where session_id = s.id and user_id = me) then
    return jsonb_build_object('status', case when s.owner_id = me then 'own' else 'already' end, 'sessionId', s.id);
  end if;
  select count(*) into cnt from public.session_members where session_id = s.id;
  if s.status <> 'pending' or cnt >= 2 then return jsonb_build_object('status', 'full'); end if;
  if exists (select 1 from public.session_members m join public.sessions x on x.id = m.session_id where m.user_id = me and x.status in ('pending','active')) then
    return jsonb_build_object('status', 'busy');
  end if;
  insert into public.session_members (session_id, user_id, role) values (s.id, me, 'guest');
  update public.sessions set status = 'active', started_at = now(), expires_at = now() + make_interval(mins => s.duration_min) where id = s.id;
  select display_name into guest_name from public.profiles where id = me;
  insert into public.notifications (user_id, type, title, body) values (s.owner_id, 'session', 'انضم الطرف الآخر', coalesce(guest_name, '') || ' دخل جلستكما الخاصة');
  perform public._award(s.owner_id, 'first_session');
  perform public._award(me, 'first_session');
  return jsonb_build_object('status', 'ok', 'sessionId', s.id);
end $$;

create or replace function public.end_session(p_session uuid) returns boolean language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); s public.sessions%rowtype;
begin
  if me is null then raise exception 'unauthorized'; end if;
  if not exists (select 1 from public.sessions where id = p_session) then raise exception 'session_not_found'; end if;
  if not public.is_session_member(p_session) then raise exception 'forbidden'; end if;
  update public.sessions set status = 'ended', ended_at = now(), end_reason = 'ended_by_user'
    where id = p_session and status in ('pending', 'active') returning * into s;
  if not found then raise exception 'already_ended'; end if;
  insert into public.notifications (user_id, type, title, body)
    select m.user_id, 'session', 'انتهت الجلسة', 'تم إنهاء الجلسة' from public.session_members m where m.session_id = p_session;
  delete from public.game_rooms where session_id = p_session;
  return true;
end $$;

-- يحذف البيانات المؤقتة للجلسات المنتهية الخاصة بالمستخدم (بعد مهلة قصيرة) ويعيد مسارات ملفاتها ليحذفها المتصفح من التخزين
create or replace function public.purge_my_sessions(p_grace integer default 30) returns text[] language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); r record; paths text[] := '{}';
begin
  if me is null then raise exception 'unauthorized'; end if;
  perform public._sweep();
  for r in
    select s.id from public.sessions s join public.session_members m on m.session_id = s.id and m.user_id = me
    where s.status in ('ended', 'expired') and s.purged_at is null and s.ended_at <= now() - make_interval(secs => greatest(p_grace, 0))
    for update of s skip locked
  loop
    paths := paths
      || coalesce((select array_agg(att_path) from public.messages where session_id = r.id and att_path is not null), '{}')
      || coalesce((select array_agg(path) from public.drawings where session_id = r.id), '{}')
      || coalesce((select array_agg(name) from storage.objects where bucket_id = 'love-space' and name like 's/' || r.id || '/g\_%'), '{}');
    delete from public.messages where session_id = r.id;
    delete from public.love_cards where session_id = r.id;
    delete from public.game_rooms where session_id = r.id;
    delete from public.drawings where session_id = r.id;
    update public.game_results set session_id = null where session_id = r.id;
    update public.user_gifts set session_id = null where session_id = r.id;
    update public.sessions set purged_at = now() where id = r.id;
  end loop;
  delete from public.notifications where user_id = me and read_at is not null and created_at < now() - interval '30 days';
  return paths;
end $$;

-- ---- الشات ----
create or replace function public.send_message(p_session uuid, p_kind text, p_body text, p_reply uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.sessions%rowtype; body text := coalesce(p_body, ''); m public.messages%rowtype;
begin
  s := public._require_open(p_session);
  if p_kind = 'text' then
    body := btrim(body);
    if body = '' or char_length(body) > 2000 then raise exception 'bad_message'; end if;
  elsif p_kind = 'sticker' then
    if body not in ('st_heart','st_kiss','st_star','st_laugh','st_hug','st_wow','st_sad','st_fire','st_flower','st_moon','st_cake','st_coffee') then raise exception 'bad_sticker'; end if;
  else raise exception 'bad_kind'; end if;
  if p_reply is not null and not exists (select 1 from public.messages where id = p_reply and session_id = p_session) then raise exception 'bad_reply'; end if;
  insert into public.messages (session_id, sender_id, kind, body, reply_to) values (p_session, auth.uid(), p_kind, body, p_reply) returning * into m;
  return to_jsonb(m);
end $$;

create or replace function public.send_attachment(p_session uuid, p_kind text, p_path text, p_mime text, p_size integer, p_reply uuid default null, p_body text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.sessions%rowtype; m public.messages%rowtype; body text := '';
begin
  s := public._require_open(p_session);
  if p_kind not in ('image', 'audio') then raise exception 'bad_kind'; end if;
  if p_path is null or left(p_path, 2 + 36 + 1) <> 's/' || p_session::text || '/' or p_path ~ '\.\.' then raise exception 'bad_file'; end if;
  if p_reply is not null and not exists (select 1 from public.messages where id = p_reply and session_id = p_session) then p_reply := null; end if;
  if p_kind = 'audio' then body := left(btrim(coalesce(p_body, '')), 120); end if;
  insert into public.messages (session_id, sender_id, kind, body, reply_to, att_path, att_mime, att_size)
  values (p_session, auth.uid(), p_kind, body, p_reply, p_path, left(coalesce(p_mime, ''), 60), greatest(coalesce(p_size, 0), 0)) returning * into m;
  return to_jsonb(m);
end $$;

create or replace function public.mark_read(p_session uuid) returns uuid[] language plpgsql security definer set search_path = public as $$
declare ids uuid[];
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;
  if not public.is_session_member(p_session) then raise exception 'forbidden'; end if;
  with u as (
    update public.messages set read_at = now()
    where session_id = p_session and read_at is null and sender_id <> auth.uid() and kind <> 'system' returning id)
  select coalesce(array_agg(id), '{}') into ids from u;
  return ids;
end $$;

-- حذف رسالة (لصاحبها فقط) ويعيد مسار مرفقها ليُحذف من التخزين
create or replace function public.delete_message(p_id uuid) returns text language plpgsql security definer set search_path = public as $$
declare m public.messages%rowtype; old_path text;
begin
  select * into m from public.messages where id = p_id;
  if not found then raise exception 'message_not_found'; end if;
  perform public._require_open(m.session_id);
  if m.sender_id <> auth.uid() then raise exception 'forbidden_own_only'; end if;
  old_path := m.att_path;
  update public.messages set deleted_at = now(), body = '', att_path = null, att_mime = null, att_size = null where id = p_id;
  return old_path;
end $$;

-- ---- البطاقات والهدايا والإشعارات ----
create or replace function public.send_card(p_session uuid, p_template text, p_message text, p_style jsonb default '{}', p_request uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.sessions%rowtype; partner uuid; c public.love_cards%rowtype; me_name text; msg text := btrim(coalesce(p_message, '')); request_id uuid := coalesce(p_request, gen_random_uuid());
begin
  s := public._require_open(p_session);
  select * into c from public.love_cards where sender_id = auth.uid() and client_request_id = request_id;
  if found then
    if c.session_id <> p_session then raise exception 'request_reused'; end if;
    return to_jsonb(c);
  end if;
  partner := public._partner_of(p_session);
  if partner is null then raise exception 'no_partner'; end if;
  if p_template not in ('romance','sunset','galaxy','garden','gold','ocean') then raise exception 'bad_template'; end if;
  if msg = '' or char_length(msg) > 240 then raise exception 'bad_message'; end if;
  insert into public.love_cards (session_id, sender_id, receiver_id, client_request_id, template, message, style)
  values (p_session, auth.uid(), partner, request_id, p_template, msg, coalesce(p_style, '{}'))
  on conflict (sender_id, client_request_id) where client_request_id is not null do nothing returning * into c;
  if c.id is null then
    select * into c from public.love_cards where sender_id = auth.uid() and client_request_id = request_id;
    if c.session_id <> p_session then raise exception 'request_reused'; end if;
    return to_jsonb(c);
  end if;
  insert into public.messages (session_id, sender_id, kind, body) values (p_session, auth.uid(), 'card', c.id::text);
  select display_name into me_name from public.profiles where id = auth.uid();
  insert into public.notifications (user_id, type, title, body, data) values (partner, 'card', 'بطاقة حب جديدة', coalesce(me_name, '') || ' أرسل لك بطاقة', jsonb_build_object('cardId', c.id));
  perform public._award(auth.uid(), 'first_card');
  return to_jsonb(c);
end $$;

create or replace function public.open_card(p_id uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.love_cards%rowtype;
begin
  select * into c from public.love_cards where id = p_id;
  if not found then raise exception 'card_not_found'; end if;
  perform public._require_open(c.session_id);
  if c.receiver_id <> auth.uid() then raise exception 'forbidden_card'; end if;
  update public.love_cards set opened_at = coalesce(opened_at, now()) where id = p_id returning * into c;
  return to_jsonb(c);
end $$;

create or replace function public.send_gift(p_session uuid, p_gift text, p_request uuid default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare s public.sessions%rowtype; partner uuid; g public.gifts%rowtype; ug public.user_gifts%rowtype; me_name text; fx text; eq text; request_id uuid := coalesce(p_request, gen_random_uuid());
begin
  s := public._require_open(p_session);
  select * into ug from public.user_gifts where sender_id = auth.uid() and client_request_id = request_id;
  if found then
    if ug.session_id <> p_session then raise exception 'request_reused'; end if;
    select * into g from public.gifts where id = ug.gift_id;
    select display_name into me_name from public.profiles where id = auth.uid();
    return jsonb_build_object('id', ug.id, 'gift', jsonb_build_object('id', g.id, 'name', g.name, 'kind', g.kind, 'art', g.art), 'effect', coalesce(g.effect, 'hearts'), 'from', me_name);
  end if;
  select * into g from public.gifts where id = p_gift;
  if not found then raise exception 'gift_not_found'; end if;
  partner := public._partner_of(p_session);
  if partner is null then raise exception 'no_partner'; end if;
  insert into public.user_gifts (gift_id, sender_id, receiver_id, session_id, client_request_id)
  values (g.id, auth.uid(), partner, p_session, request_id)
  on conflict (sender_id, client_request_id) where client_request_id is not null do nothing returning * into ug;
  if ug.id is null then
    select * into ug from public.user_gifts where sender_id = auth.uid() and client_request_id = request_id;
    if ug.session_id <> p_session then raise exception 'request_reused'; end if;
    select display_name into me_name from public.profiles where id = auth.uid();
    return jsonb_build_object('id', ug.id, 'gift', jsonb_build_object('id', g.id, 'name', g.name, 'kind', g.kind, 'art', g.art), 'effect', coalesce(g.effect, 'hearts'), 'from', me_name);
  end if;
  select display_name into me_name from public.profiles where id = auth.uid();
  select equipped->>'effect' into eq from public.user_settings where user_id = partner;
  if eq is not null then select effect into fx from public.gifts where id = eq; end if;
  insert into public.notifications (user_id, type, title, body, data) values (partner, 'gift', 'وصلتك هدية', coalesce(me_name, '') || ' أهداك ' || g.name, jsonb_build_object('giftId', g.id));
  perform public._award(auth.uid(), 'first_gift');
  return jsonb_build_object('id', ug.id, 'gift', jsonb_build_object('id', g.id, 'name', g.name, 'kind', g.kind, 'art', g.art), 'effect', coalesce(fx, g.effect, 'hearts'), 'from', me_name);
end $$;

create or replace function public.equip_gift(p_gift text, p_kind text) returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); g public.gifts%rowtype; eq jsonb;
begin
  if me is null then raise exception 'unauthorized'; end if;
  if p_kind not in ('frame', 'background', 'badge', 'effect') then raise exception 'bad_gift'; end if;
  select equipped into eq from public.user_settings where user_id = me;
  eq := coalesce(eq, '{}'::jsonb);
  if p_gift is null then
    eq := eq - p_kind;
  else
    select * into g from public.gifts where id = p_gift;
    if not found or g.kind <> p_kind then raise exception 'bad_gift'; end if;
    if not exists (select 1 from public.user_gifts where receiver_id = me and gift_id = p_gift) then raise exception 'not_owned'; end if;
    eq := eq || jsonb_build_object(p_kind, p_gift);
  end if;
  update public.user_settings set equipped = eq where user_id = me;
  return eq;
end $$;

create or replace function public.notify_partner(p_session uuid, p_type text, p_title text, p_body text default '', p_data jsonb default '{}') returns void
language plpgsql security definer set search_path = public as $$
declare partner uuid;
begin
  perform public._require_open(p_session);
  partner := public._partner_of(p_session);
  if partner is null then return; end if;
  insert into public.notifications (user_id, type, title, body, data) values (partner, left(p_type, 30), left(p_title, 120), left(coalesce(p_body, ''), 300), coalesce(p_data, '{}'));
end $$;

-- ---- الألعاب ----
-- حفظ حالة الغرفة (يستدعيها مضيف اللعبة) لاستئنافها لاحقًا
create or replace function public.save_room(
  p_id uuid, p_session uuid, p_key text, p_status text, p_players jsonb, p_state jsonb,
  p_created timestamptz, p_settings jsonb default '{}', p_paused boolean default false
) returns void
language plpgsql security definer set search_path = public as $$
declare s public.sessions%rowtype; other_room uuid; affected integer;
begin
  select * into s from public.sessions where id = p_session for update;
  if not found then raise exception 'session_not_found'; end if;
  if not public.is_session_member(p_session) then raise exception 'forbidden'; end if;
  if s.status <> 'active' or s.expires_at <= now() then raise exception 'session_inactive'; end if;
  if s.owner_id <> auth.uid() then raise exception 'host_only'; end if;
  if p_key not in ('collabDraw','drawGuess','drawChallenge','quiz','whoKnows','guessWord','memory','trueFalse','completeSentence','rps','tictactoe','numberChallenge','situation','typing','carRace','snake','hockey','obstacleRace') then raise exception 'bad_game'; end if;
  if p_status not in ('waiting','playing','over') or jsonb_typeof(p_players) <> 'array' or jsonb_array_length(p_players) <> 2 then raise exception 'bad_room'; end if;
  if not (p_players @> jsonb_build_array(s.owner_id::text) and p_players @> jsonb_build_array(public._partner_of(p_session)::text)) then raise exception 'bad_players'; end if;
  select id into other_room from public.game_rooms where session_id = p_session and status in ('waiting','playing') and id <> p_id limit 1 for update;
  if other_room is not null then raise exception 'game_already_running'; end if;
  insert into public.game_rooms (id, session_id, host_id, game_key, status, players, state, settings, paused_by_host, created_at)
  values (p_id, p_session, auth.uid(), p_key, p_status, p_players, p_state, coalesce(p_settings, '{}'), coalesce(p_paused, false), coalesce(p_created, now()))
  on conflict (id) do update set status = excluded.status, players = excluded.players, state = excluded.state,
    settings = excluded.settings, paused_by_host = excluded.paused_by_host, updated_at = now()
  where public.game_rooms.session_id = p_session and public.game_rooms.host_id = auth.uid() and public.game_rooms.status <> 'over';
  get diagnostics affected = row_count;
  if affected = 0 then raise exception 'room_closed_or_conflict'; end if;
end $$;

create or replace function public.close_room(p_session uuid, p_room uuid default null) returns void language plpgsql security definer set search_path = public as $$
declare s public.sessions%rowtype;
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;
  if not public.is_session_member(p_session) then raise exception 'forbidden'; end if;
  select * into s from public.sessions where id = p_session for update;
  if not found or s.owner_id <> auth.uid() then raise exception 'host_only'; end if;
  update public.game_rooms set status = 'over', paused_by_host = false, updated_at = now()
    where session_id = p_session and (p_room is null or id = p_room) and status in ('waiting','playing');
end $$;

create or replace function public.open_room(p_session uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.game_rooms%rowtype; owner_id uuid;
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;
  if not public.is_session_member(p_session) then raise exception 'forbidden'; end if;
  select * into r from public.game_rooms where session_id = p_session order by updated_at desc limit 1;
  if not found then return null; end if;
  select s.owner_id into owner_id from public.sessions s where s.id = p_session;
  if owner_id = auth.uid() then return to_jsonb(r); end if;
  return jsonb_build_object(
    'id', r.id, 'session_id', r.session_id, 'host_id', r.host_id, 'game_key', r.game_key,
    'status', r.status, 'players', r.players, 'state', null, 'settings', '{}'::jsonb,
    'paused_by_host', r.paused_by_host, 'created_at', r.created_at, 'updated_at', r.updated_at
  );
end $$;

-- تسجيل نتيجة مرة واحدة لكل غرفة حتى مع إعادة الطلب بعد انقطاع الاتصال.
create or replace function public.record_game(
  p_session uuid, p_game text, p_players uuid[], p_winner uuid, p_scores jsonb, p_duration integer, p_room uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid; played integer; wins integer; s public.sessions%rowtype; affected integer;
begin
  s := public._require_open(p_session);
  if s.owner_id <> auth.uid() then raise exception 'host_only'; end if;
  if p_game not in ('collabDraw','drawGuess','drawChallenge','quiz','whoKnows','guessWord','memory','trueFalse','completeSentence','rps','tictactoe','numberChallenge','situation','typing','carRace','snake','hockey','obstacleRace') then raise exception 'bad_game'; end if;
  if array_length(p_players, 1) is distinct from 2 or p_players[1] = p_players[2] then raise exception 'bad_players'; end if;
  foreach uid in array p_players loop
    if not public.is_session_member(p_session, uid) then raise exception 'bad_players'; end if;
  end loop;
  if p_winner is not null and not (p_winner = any (p_players)) then raise exception 'bad_players'; end if;
  if p_room is not null and not exists (
    select 1 from public.game_rooms where id = p_room and session_id = p_session and host_id = auth.uid() and game_key = p_game and status = 'over'
  ) then raise exception 'bad_room'; end if;
  insert into public.game_results (session_id, game_key, player_a, player_b, winner_id, room_id, scores, duration_ms)
  values (p_session, left(p_game, 40), p_players[1], p_players[2], p_winner, p_room, coalesce(p_scores, '{}'), greatest(coalesce(p_duration, 0), 0))
  on conflict (room_id) where room_id is not null do nothing;
  get diagnostics affected = row_count;
  if affected = 0 then return; end if;
  foreach uid in array p_players loop
    perform public._award(uid, 'first_game');
    select count(*), count(*) filter (where winner_id = uid) into played, wins from public.game_results where player_a = uid or player_b = uid;
    if played >= 10 then perform public._award(uid, 'games_10'); end if;
    if p_winner = uid then
      perform public._award(uid, 'first_win');
      if wins >= 5 then perform public._award(uid, 'win_5'); end if;
    end if;
    if p_game = 'whoKnows' and coalesce((p_scores ->> uid::text)::integer, 0) >= 6 then perform public._award(uid, 'mind_reader'); end if;
  end loop;
end $$;

create or replace function public.record_solo_game(p_game text, p_score integer, p_max integer, p_details jsonb default '{}', p_duration integer default 0, p_request uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare result_id uuid;
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;
  if p_game not in ('memory','quiz','trueFalse','loveChoices','typing') then raise exception 'bad_game'; end if;
  if p_score < 0 or p_max < p_score or p_max > 10000 then raise exception 'bad_score'; end if;
  insert into public.solo_game_results (user_id, client_request_id, game_key, score, max_score, details, duration_ms)
  values (auth.uid(), p_request, p_game, p_score, p_max, coalesce(p_details, '{}'), greatest(coalesce(p_duration, 0), 0))
  on conflict (user_id, client_request_id) where client_request_id is not null do nothing
  returning id into result_id;
  if result_id is null and p_request is not null then
    select id into result_id from public.solo_game_results where user_id = auth.uid() and client_request_id = p_request;
  end if;
  return result_id;
end $$;

create or replace function public.get_game_questions(p_game text, p_difficulty text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;
  if p_game not in ('quiz','trueFalse','whoKnows','completeSentence','guessWord','drawGuess') then raise exception 'bad_game'; end if;
  if p_difficulty is not null and p_difficulty not in ('easy','medium','hard') then raise exception 'bad_difficulty'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'game_key', game_key, 'category', category, 'difficulty', difficulty,
    'prompt', prompt, 'options', options, 'correct_index', correct_index
  ) order by created_at desc), '[]'::jsonb)
  into result from public.game_questions
  where owner_id = auth.uid() and game_key = p_game and (p_difficulty is null or difficulty = p_difficulty);
  return result;
end $$;

create or replace function public.add_drawing(p_session uuid, p_game text, p_path text) returns jsonb language plpgsql security definer set search_path = public as $$
declare d public.drawings%rowtype;
begin
  perform public._require_open(p_session);
  if p_path is null or left(p_path, 2 + 36 + 1) <> 's/' || p_session::text || '/' or p_path ~ '\.\.' then raise exception 'bad_file'; end if;
  insert into public.drawings (session_id, user_id, game_key, path) values (p_session, auth.uid(), nullif(left(coalesce(p_game, ''), 30), ''), p_path) returning * into d;
  perform public._award(auth.uid(), 'artist');
  return to_jsonb(d);
end $$;

-- ---------- الصلاحيات على الدوال ----------
-- افتراضيًا يمنح Postgres/Supabase صلاحية التنفيذ للجميع؛ نسحبها ثم نمنحها للمسجّلين فقط.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in (
             'bootstrap','current_session','session_view','profile_full','create_session','join_session','end_session','purge_my_sessions',
             'send_message','send_attachment','mark_read','delete_message','send_card','open_card','send_gift','equip_gift','notify_partner',
             'save_room','close_room','open_room','record_game','record_solo_game','get_game_questions','add_drawing',
             'is_session_member','shares_active_session','session_is_open','try_uuid',
             '_sweep','_award','_stats_json','_earned_json','_profile_json','_session_json','_require_open','_partner_of','handle_new_user','enforce_two_members','set_updated_at')
  loop
    execute format('revoke all on function %s from public, anon', f.sig);
  end loop;
end $$;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in (
             'bootstrap','current_session','session_view','profile_full','create_session','join_session','end_session','purge_my_sessions',
             'send_message','send_attachment','mark_read','delete_message','send_card','open_card','send_gift','equip_gift','notify_partner',
             'save_room','close_room','open_room','record_game','record_solo_game','get_game_questions','add_drawing','is_session_member','shares_active_session','session_is_open','try_uuid')
  loop
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;
-- الدوال الداخلية (تبدأ بـ _) تُستدعى فقط من داخل دوال SECURITY DEFINER أعلاه، ولا تُمنح لأي دور.
revoke all on function public._sweep() from authenticated;
revoke all on function public._award(uuid, text) from authenticated;
revoke all on function public._stats_json(uuid) from authenticated;
revoke all on function public._earned_json(uuid) from authenticated;
revoke all on function public._profile_json(uuid, boolean) from authenticated;
revoke all on function public._session_json(uuid, uuid) from authenticated;
revoke all on function public._require_open(uuid) from authenticated;
revoke all on function public._partner_of(uuid) from authenticated;

-- ---------- RLS ----------
alter table public.profiles enable row level security;
alter table public.user_settings enable row level security;
alter table public.sessions enable row level security;
alter table public.session_members enable row level security;
alter table public.messages enable row level security;
alter table public.love_cards enable row level security;
alter table public.gifts enable row level security;
alter table public.user_gifts enable row level security;
alter table public.game_rooms enable row level security;
alter table public.game_results enable row level security;
alter table public.drawings enable row level security;
alter table public.achievements enable row level security;
alter table public.user_achievements enable row level security;
alter table public.notifications enable row level security;
alter table public.floating_button_preferences enable row level security;
alter table public.game_questions enable row level security;
alter table public.solo_game_results enable row level security;

-- صلاحيات الجداول: قراءة فقط للمسجّلين، والكتابة المباشرة محصورة في ملفك وإعداداتك وإشعاراتك.
revoke all on all tables in schema public from anon, authenticated;
grant select on public.profiles, public.user_settings, public.sessions, public.session_members, public.messages, public.love_cards,
  public.gifts, public.user_gifts, public.game_results, public.drawings, public.achievements,
  public.user_achievements, public.notifications, public.floating_button_preferences, public.game_questions, public.solo_game_results to authenticated;
revoke all on public.game_rooms from anon, authenticated;
grant insert, update, delete on public.game_questions to authenticated;
grant insert, update, delete on public.floating_button_preferences to authenticated;
grant update (display_name, bio, avatar_path, cover_path, last_seen_at) on public.profiles to authenticated;
grant update (theme, perf_mode, language, sound, privacy) on public.user_settings to authenticated;
grant update (read_at) on public.notifications to authenticated;

drop policy if exists profiles_select_own on public.profiles;
drop policy if exists profiles_select on public.profiles;
create policy profiles_select_own on public.profiles for select to authenticated using (id = auth.uid());
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists settings_select_own on public.user_settings;
create policy settings_select_own on public.user_settings for select to authenticated using (user_id = auth.uid());
drop policy if exists settings_update_own on public.user_settings;
create policy settings_update_own on public.user_settings for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists floating_button_preferences_select_own on public.floating_button_preferences;
create policy floating_button_preferences_select_own on public.floating_button_preferences for select to authenticated using (user_id = auth.uid());
drop policy if exists floating_button_preferences_insert_own on public.floating_button_preferences;
create policy floating_button_preferences_insert_own on public.floating_button_preferences for insert to authenticated with check (user_id = auth.uid());
drop policy if exists floating_button_preferences_update_own on public.floating_button_preferences;
create policy floating_button_preferences_update_own on public.floating_button_preferences for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists floating_button_preferences_delete_own on public.floating_button_preferences;
create policy floating_button_preferences_delete_own on public.floating_button_preferences for delete to authenticated using (user_id = auth.uid());

drop policy if exists sessions_select_members on public.sessions;
create policy sessions_select_members on public.sessions for select to authenticated using (public.is_session_member(id));
drop policy if exists members_select on public.session_members;
create policy members_select on public.session_members for select to authenticated using (public.is_session_member(session_id));

drop policy if exists messages_select on public.messages;
create policy messages_select on public.messages for select to authenticated using (public.is_session_member(session_id));
drop policy if exists cards_select on public.love_cards;
create policy cards_select on public.love_cards for select to authenticated using (public.is_session_member(session_id));
drop policy if exists rooms_select on public.game_rooms;
create policy rooms_select on public.game_rooms for select to authenticated using (public.is_session_member(session_id));
drop policy if exists drawings_select on public.drawings;
create policy drawings_select on public.drawings for select to authenticated using (public.is_session_member(session_id));
drop policy if exists user_gifts_select on public.user_gifts;
create policy user_gifts_select on public.user_gifts for select to authenticated using (receiver_id = auth.uid() or sender_id = auth.uid());
drop policy if exists results_select on public.game_results;
create policy results_select on public.game_results for select to authenticated using (player_a = auth.uid() or player_b = auth.uid());
drop policy if exists questions_select_own on public.game_questions;
create policy questions_select_own on public.game_questions for select to authenticated using (owner_id = auth.uid());
drop policy if exists questions_insert_own on public.game_questions;
create policy questions_insert_own on public.game_questions for insert to authenticated with check (owner_id = auth.uid());
drop policy if exists questions_update_own on public.game_questions;
create policy questions_update_own on public.game_questions for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists questions_delete_own on public.game_questions;
create policy questions_delete_own on public.game_questions for delete to authenticated using (owner_id = auth.uid());
drop policy if exists solo_results_select_own on public.solo_game_results;
create policy solo_results_select_own on public.solo_game_results for select to authenticated using (user_id = auth.uid());
drop policy if exists user_ach_select on public.user_achievements;
create policy user_ach_select on public.user_achievements for select to authenticated using (user_id = auth.uid());
drop policy if exists notif_select on public.notifications;
create policy notif_select on public.notifications for select to authenticated using (user_id = auth.uid());
drop policy if exists notif_update on public.notifications;
create policy notif_update on public.notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists gifts_select on public.gifts;
create policy gifts_select on public.gifts for select to authenticated using (true);
drop policy if exists achievements_select on public.achievements;
create policy achievements_select on public.achievements for select to authenticated using (true);

-- ---------- Storage ----------
-- Bucket خاص. المسارات: s/<session_id>/<file> (ملفات الجلسة) و u/<user_id>/<file> (صورة الملف الشخصي والغلاف)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('love-space', 'love-space', false, 5242880,
        array['image/jpeg','image/png','image/gif','image/webp','audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav','audio/x-m4a','video/webm'])
on conflict (id) do update set public = false, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/gif','image/webp','audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav','audio/x-m4a','video/webm'];

drop policy if exists "ls_read" on storage.objects;
create policy "ls_read" on storage.objects for select to authenticated using (
  bucket_id = 'love-space' and (
    ((storage.foldername(name))[1] = 's' and public.is_session_member(public.try_uuid((storage.foldername(name))[2])))
    or ((storage.foldername(name))[1] = 'u' and (public.try_uuid((storage.foldername(name))[2]) = auth.uid()
         or public.shares_active_session(public.try_uuid((storage.foldername(name))[2]))))));
drop policy if exists "ls_insert" on storage.objects;
create policy "ls_insert" on storage.objects for insert to authenticated with check (
  bucket_id = 'love-space' and (
    ((storage.foldername(name))[1] = 'u' and public.try_uuid((storage.foldername(name))[2]) = auth.uid())
    or ((storage.foldername(name))[1] = 's' and public.is_session_member(public.try_uuid((storage.foldername(name))[2]))
         and public.session_is_open(public.try_uuid((storage.foldername(name))[2])))));
drop policy if exists "ls_delete" on storage.objects;
create policy "ls_delete" on storage.objects for delete to authenticated using (
  bucket_id = 'love-space' and (
    ((storage.foldername(name))[1] = 'u' and public.try_uuid((storage.foldername(name))[2]) = auth.uid())
    or ((storage.foldername(name))[1] = 's' and public.is_session_member(public.try_uuid((storage.foldername(name))[2])))));

-- ---------- Realtime ----------
-- الشات والإشعارات والبطاقات والهدايا وحالة الجلسة تصل لحظيًا عبر Supabase Realtime (محمية بسياسات select أعلاه)
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['messages','notifications','love_cards','user_gifts','sessions'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

-- ---------- بيانات أولية (الهدايا والإنجازات) ----------
insert into public.gifts (id,name,kind,description,art,effect,sort) values
  ('rose_red', 'وردة حمراء', 'flower', 'وردة تقول كل شيء', 'g_rose', 'petals', 1),
  ('bouquet', 'باقة ورد', 'flower', 'باقة من أجمل الزهور', 'g_bouquet', 'petals', 2),
  ('tulip', 'توليب وردي', 'flower', 'هدوء وحنان', 'g_tulip', 'petals', 3),
  ('box_gold', 'صندوق ذهبي', 'box', 'مفاجأة داخل صندوق', 'g_box', 'confetti', 4),
  ('box_heart', 'صندوق القلب', 'box', 'قلب صغير مغلّف', 'g_heartbox', 'hearts', 5),
  ('card_star', 'بطاقة نجمة', 'card', 'بطاقة تحمل أمنية', 'g_starcard', 'stars', 6),
  ('frame_gold', 'إطار ذهبي', 'frame', 'إطار فاخر لصورتك', 'g_frame_gold', null, 7),
  ('frame_neon', 'إطار نيون', 'frame', 'توهج نيون حول صورتك', 'g_frame_neon', null, 8),
  ('bg_stars', 'خلفية النجوم', 'background', 'خلفية شات ليلية', 'g_bg_stars', null, 9),
  ('bg_sunset', 'خلفية الغروب', 'background', 'خلفية شات دافئة', 'g_bg_sunset', null, 10),
  ('badge_heart', 'شارة القلب', 'badge', 'تظهر بجانب اسمك', 'g_badge_heart', null, 11),
  ('badge_crown', 'شارة التاج', 'badge', 'للملوك والملكات', 'g_badge_crown', null, 12),
  ('fx_hearts', 'مطر القلوب', 'effect', 'قلوب تتساقط عند الاستلام', 'g_fx_hearts', 'hearts', 13),
  ('fx_confetti', 'قصاصات الاحتفال', 'effect', 'احتفال ملوّن عند الاستلام', 'g_fx_confetti', 'confetti', 14)
on conflict (id) do update set name=excluded.name, kind=excluded.kind, description=excluded.description, art=excluded.art, effect=excluded.effect, sort=excluded.sort;

insert into public.achievements (id,title,description,icon,sort) values
  ('first_session', 'البداية', 'أول جلسة خاصة لك', 'heart', 1),
  ('first_game', 'لاعب جديد', 'أكملت أول لعبة', 'gamepad', 2),
  ('first_win', 'أول فوز', 'فزت في لعبة', 'trophy', 3),
  ('win_5', 'بطل', 'خمس انتصارات', 'crown', 4),
  ('games_10', 'مدمن ألعاب', 'أكملت عشر ألعاب', 'star', 5),
  ('first_gift', 'كريم', 'أرسلت أول هدية', 'gift', 6),
  ('first_card', 'رومانسي', 'أرسلت أول بطاقة حب', 'mail', 7),
  ('artist', 'فنان', 'حفظت رسمة مشتركة', 'brush', 8),
  ('mind_reader', 'قارئ أفكار', 'عرفت 6 إجابات صحيحة في "من يعرف الآخر"', 'sparkle', 9)
on conflict (id) do update set title=excluded.title, description=excluded.description, icon=excluded.icon, sort=excluded.sort;
