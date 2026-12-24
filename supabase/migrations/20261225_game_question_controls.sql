-- Additive, replay-safe migration for two-player game controls, question banks,
-- solo scores and private game-room state. Does not remove or rewrite user data.
create extension if not exists pgcrypto;

alter table public.love_cards add column if not exists client_request_id uuid;
create unique index if not exists idx_cards_request on public.love_cards(sender_id, client_request_id) where client_request_id is not null;
alter table public.user_gifts add column if not exists client_request_id uuid;
create unique index if not exists idx_user_gifts_request on public.user_gifts(sender_id, client_request_id) where client_request_id is not null;

alter table public.game_rooms add column if not exists host_id uuid references public.profiles(id) on delete set null;
alter table public.game_rooms add column if not exists settings jsonb not null default '{}';
alter table public.game_rooms add column if not exists paused_by_host boolean not null default false;
update public.game_rooms r
set host_id = s.owner_id
from public.sessions s
where r.session_id = s.id and r.host_id is null;
create index if not exists idx_rooms_session on public.game_rooms(session_id);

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
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'game_questions_valid_options' and conrelid = 'public.game_questions'::regclass) then
    alter table public.game_questions add constraint game_questions_valid_options check (case
      when game_key = 'quiz' then jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 6
        and correct_index is not null and correct_index between 0 and jsonb_array_length(options) - 1
      when game_key = 'trueFalse' then jsonb_typeof(options) = 'array' and jsonb_array_length(options) = 2
        and correct_index is not null and correct_index between 0 and 1
      when game_key = 'whoKnows' then jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 6
        and correct_index is null
      when game_key in ('completeSentence','guessWord','drawGuess') then options = '[]'::jsonb and correct_index is null
      else false
    end);
  end if;
end $$;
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
alter table public.solo_game_results add column if not exists client_request_id uuid;
create unique index if not exists idx_solo_results_request on public.solo_game_results(user_id, client_request_id) where client_request_id is not null;
create index if not exists idx_solo_results_user on public.solo_game_results(user_id, created_at desc);

alter table public.game_questions enable row level security;
alter table public.solo_game_results enable row level security;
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
revoke all on public.game_rooms from anon, authenticated;
revoke all on public.game_questions, public.solo_game_results from anon, authenticated;
grant select on public.game_questions, public.solo_game_results to authenticated;
grant insert, update, delete on public.game_questions to authenticated;

drop function if exists public.save_room(uuid, uuid, text, text, jsonb, jsonb, timestamptz);
drop function if exists public.close_room(uuid);
create or replace function public.save_room(
  p_id uuid, p_session uuid, p_key text, p_status text, p_players jsonb, p_state jsonb,
  p_created timestamptz, p_settings jsonb default '{}', p_paused boolean default false
) returns void language plpgsql security definer set search_path = public as $$
declare s public.sessions%rowtype; other_room uuid; partner uuid; affected integer;
begin
  select * into s from public.sessions where id = p_session for update;
  if not found then raise exception 'session_not_found'; end if;
  if not public.is_session_member(p_session) then raise exception 'forbidden'; end if;
  if s.status <> 'active' or s.expires_at <= now() then raise exception 'session_inactive'; end if;
  if s.owner_id <> auth.uid() then raise exception 'host_only'; end if;
  if p_key not in ('collabDraw','drawGuess','drawChallenge','quiz','whoKnows','guessWord','memory','trueFalse','completeSentence','rps','tictactoe','numberChallenge','typing','carRace','snake','hockey','obstacleRace') then raise exception 'bad_game'; end if;
  partner := public._partner_of(p_session);
  if p_status not in ('waiting','playing','over') or jsonb_typeof(p_players) <> 'array'
    or jsonb_array_length(p_players) <> 2 or partner is null
    or not (p_players @> jsonb_build_array(s.owner_id::text) and p_players @> jsonb_build_array(partner::text)) then
    raise exception 'bad_room';
  end if;
  select id into other_room from public.game_rooms
  where session_id = p_session and status in ('waiting','playing') and id <> p_id limit 1 for update;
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
  return jsonb_build_object('id',r.id,'session_id',r.session_id,'host_id',r.host_id,'game_key',r.game_key,
    'status',r.status,'players',r.players,'state',null,'settings','{}'::jsonb,
    'paused_by_host',r.paused_by_host,'created_at',r.created_at,'updated_at',r.updated_at);
end $$;

drop function if exists public.record_game(uuid, text, uuid[], uuid, jsonb, integer);
create or replace function public.record_game(
  p_session uuid, p_game text, p_players uuid[], p_winner uuid, p_scores jsonb, p_duration integer, p_room uuid default null
) returns void language plpgsql security definer set search_path = public as $$
declare uid uuid; played integer; wins integer; s public.sessions%rowtype; affected integer;
begin
  s := public._require_open(p_session);
  if s.owner_id <> auth.uid() then raise exception 'host_only'; end if;
  if p_game not in ('collabDraw','drawGuess','drawChallenge','quiz','whoKnows','guessWord','memory','trueFalse','completeSentence','rps','tictactoe','numberChallenge','typing','carRace','snake','hockey','obstacleRace') then raise exception 'bad_game'; end if;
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
  on conflict (user_id, client_request_id) where client_request_id is not null do nothing returning id into result_id;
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
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'game_key',game_key,'category',category,'difficulty',difficulty,
    'prompt',prompt,'options',options,'correct_index',correct_index) order by created_at desc), '[]'::jsonb)
  into result from public.game_questions
  where owner_id = auth.uid() and game_key = p_game and (p_difficulty is null or difficulty = p_difficulty);
  return result;
end $$;

create or replace function public._stats_json(p_user uuid) returns jsonb
language sql stable security definer set search_path = public as $$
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

drop function if exists public.send_card(uuid, text, text, jsonb);
create or replace function public.send_card(p_session uuid, p_template text, p_message text, p_style jsonb default '{}', p_request uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.sessions%rowtype; partner uuid; c public.love_cards%rowtype; me_name text;
  msg text := btrim(coalesce(p_message, '')); request_id uuid := coalesce(p_request, gen_random_uuid());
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
  insert into public.love_cards (session_id,sender_id,receiver_id,client_request_id,template,message,style)
  values (p_session,auth.uid(),partner,request_id,p_template,msg,coalesce(p_style,'{}'))
  on conflict (sender_id,client_request_id) where client_request_id is not null do nothing returning * into c;
  if c.id is null then
    select * into c from public.love_cards where sender_id = auth.uid() and client_request_id = request_id;
    if c.session_id <> p_session then raise exception 'request_reused'; end if;
    return to_jsonb(c);
  end if;
  insert into public.messages (session_id,sender_id,kind,body) values (p_session,auth.uid(),'card',c.id::text);
  select display_name into me_name from public.profiles where id = auth.uid();
  insert into public.notifications (user_id,type,title,body,data)
  values (partner,'card','بطاقة حب جديدة',coalesce(me_name,'') || ' أرسل لك بطاقة',jsonb_build_object('cardId',c.id));
  perform public._award(auth.uid(),'first_card');
  return to_jsonb(c);
end $$;

drop function if exists public.send_gift(uuid, text);
create or replace function public.send_gift(p_session uuid, p_gift text, p_request uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.sessions%rowtype; partner uuid; g public.gifts%rowtype; ug public.user_gifts%rowtype;
  me_name text; fx text; eq text; request_id uuid := coalesce(p_request, gen_random_uuid());
begin
  s := public._require_open(p_session);
  select * into ug from public.user_gifts where sender_id = auth.uid() and client_request_id = request_id;
  if found then
    if ug.session_id <> p_session then raise exception 'request_reused'; end if;
    select * into g from public.gifts where id = ug.gift_id;
    select display_name into me_name from public.profiles where id = auth.uid();
    return jsonb_build_object('id',ug.id,'gift',jsonb_build_object('id',g.id,'name',g.name,'kind',g.kind,'art',g.art),'effect',coalesce(g.effect,'hearts'),'from',me_name);
  end if;
  select * into g from public.gifts where id = p_gift;
  if not found then raise exception 'gift_not_found'; end if;
  partner := public._partner_of(p_session);
  if partner is null then raise exception 'no_partner'; end if;
  insert into public.user_gifts (gift_id,sender_id,receiver_id,session_id,client_request_id)
  values (g.id,auth.uid(),partner,p_session,request_id)
  on conflict (sender_id,client_request_id) where client_request_id is not null do nothing returning * into ug;
  if ug.id is null then
    select * into ug from public.user_gifts where sender_id = auth.uid() and client_request_id = request_id;
    if ug.session_id <> p_session then raise exception 'request_reused'; end if;
    select display_name into me_name from public.profiles where id = auth.uid();
    return jsonb_build_object('id',ug.id,'gift',jsonb_build_object('id',g.id,'name',g.name,'kind',g.kind,'art',g.art),'effect',coalesce(g.effect,'hearts'),'from',me_name);
  end if;
  select display_name into me_name from public.profiles where id = auth.uid();
  select equipped->>'effect' into eq from public.user_settings where user_id = partner;
  if eq is not null then select effect into fx from public.gifts where id = eq; end if;
  insert into public.notifications (user_id,type,title,body,data)
  values (partner,'gift','وصلتك هدية',coalesce(me_name,'') || ' أهداك ' || g.name,jsonb_build_object('giftId',g.id));
  perform public._award(auth.uid(),'first_gift');
  return jsonb_build_object('id',ug.id,'gift',jsonb_build_object('id',g.id,'name',g.name,'kind',g.kind,'art',g.art),'effect',coalesce(fx,g.effect,'hearts'),'from',me_name);
end $$;

revoke all on function public.save_room(uuid,uuid,text,text,jsonb,jsonb,timestamptz,jsonb,boolean) from public, anon;
revoke all on function public.close_room(uuid,uuid) from public, anon;
revoke all on function public.open_room(uuid) from public, anon;
revoke all on function public.record_game(uuid,text,uuid[],uuid,jsonb,integer,uuid) from public, anon;
revoke all on function public.record_solo_game(text,integer,integer,jsonb,integer,uuid) from public, anon;
revoke all on function public.get_game_questions(text,text) from public, anon;
revoke all on function public.send_card(uuid,text,text,jsonb,uuid) from public, anon;
revoke all on function public.send_gift(uuid,text,uuid) from public, anon;
grant execute on function public.save_room(uuid,uuid,text,text,jsonb,jsonb,timestamptz,jsonb,boolean) to authenticated;
grant execute on function public.close_room(uuid,uuid) to authenticated;
grant execute on function public.open_room(uuid) to authenticated;
grant execute on function public.record_game(uuid,text,uuid[],uuid,jsonb,integer,uuid) to authenticated;
grant execute on function public.record_solo_game(text,integer,integer,jsonb,integer,uuid) to authenticated;
grant execute on function public.get_game_questions(text,text) to authenticated;
grant execute on function public.send_card(uuid,text,text,jsonb,uuid) to authenticated;
grant execute on function public.send_gift(uuid,text,uuid) to authenticated;
