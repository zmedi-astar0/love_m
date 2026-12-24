-- Register the new situation game without changing the existing two-player room model.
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
  if p_key not in ('collabDraw','drawGuess','drawChallenge','quiz','whoKnows','guessWord','memory','trueFalse','completeSentence','rps','tictactoe','numberChallenge','situation','typing','carRace','snake','hockey','obstacleRace') then raise exception 'bad_game'; end if;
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

create or replace function public.record_game(
  p_session uuid, p_game text, p_players uuid[], p_winner uuid, p_scores jsonb, p_duration integer, p_room uuid default null
) returns void language plpgsql security definer set search_path = public as $$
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

-- Remove situation photos only when the owning session is purged.
create or replace function public.purge_my_sessions(p_grace integer default 30) returns text[]
language plpgsql security definer set search_path = public as $$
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
