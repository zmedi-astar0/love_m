-- اختبار سلوكي لدوال Supabase ضد PostgreSQL محلي (يحاكي مستخدمَين وطرفًا ثالثًا)
\set ON_ERROR_STOP on
create schema if not exists t; grant usage on schema t to authenticated;
create or replace function t.as_user(u uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', u::text, false); execute 'reset role'; execute 'set role authenticated'; end $$;
grant execute on function t.as_user(uuid) to authenticated;
create or replace function t.su() returns void language plpgsql as $$ begin execute 'reset role'; end $$;
create temp table ids (name text primary key, id uuid);
grant all on ids to public;
insert into auth.users (email, raw_user_meta_data) values ('a@x.com', '{"display_name":"أحمد"}'), ('b@x.com', '{"display_name":"سارة"}'), ('c@x.com', '{}');
insert into ids select split_part(email,'@',1), id from auth.users;

do $$
declare a uuid; b uuid; c uuid; s jsonb; sid uuid; r jsonb; m jsonb; n int; ok boolean; paths text[]; code text; boot jsonb; e text;
begin
  select id into a from ids where name='a'; select id into b from ids where name='b'; select id into c from ids where name='c';
  -- 1) الملفات الشخصية تنشأ بالمحفز
  assert (select count(*) from public.profiles) = 3, 'profiles trigger';
  assert (select display_name from public.profiles where id = c) = 'مستخدم', 'short email prefix falls back to default name';

  -- 2) bootstrap + إنشاء جلسة
  perform t.as_user(a);
  boot := public.bootstrap();
  assert boot->'user'->>'displayName' = 'أحمد', 'bootstrap name';
  assert boot->'session' = 'null'::jsonb or boot->'session' is null, 'no session yet';
  s := public.create_session(30);
  assert s->>'status' = 'pending' and s->>'code' ~ '^[A-Z2-9]{4}-[A-Z2-9]{4}$', 'code format ' || (s->>'code');
  assert (s->>'isOwner')::boolean, 'owner';
  begin perform public.create_session(30); assert false, 'should be busy'; exception when others then assert sqlerrm = 'busy', 'busy: ' || sqlerrm; end;
  sid := (s->>'id')::uuid; code := s->>'code';

  -- 3) لا أحد غير العضو يرى الجلسة، ولا يرسل
  perform t.as_user(c);
  assert (select count(*) from public.sessions) = 0, 'c sees no sessions';
  begin perform public.send_message(sid, 'text', 'hi'); assert false; exception when others then assert sqlerrm = 'forbidden', 'forbidden: ' || sqlerrm; end;
  r := public.join_session('XXXX-XXXX'); assert r->>'status' = 'invalid', 'invalid code';

  -- 4) الانضمام: صاحب الكود لا ينضم لنفسه، ب ينضم، ج لا ينضم (ممتلئة)
  perform t.as_user(a);
  r := public.join_session(code); assert r->>'status' = 'own', 'own';
  perform t.as_user(b);
  r := public.join_session(lower(replace(code,'-',''))); assert r->>'status' = 'ok', 'join ok (normalised): ' || r::text;
  perform t.as_user(c);
  r := public.join_session(code); assert r->>'status' = 'full', 'full';
  perform t.as_user(b);
  r := public.join_session(code); assert r->>'status' = 'already', 'already';
  s := public.current_session();
  assert s->>'status' = 'active' and s->'partner'->>'displayName' = 'أحمد' and s->>'code' is null, 'guest view hides code';
  perform t.su();
  assert (select count(*) from public.notifications where user_id = a and type='session') = 1, 'owner notified';
  assert (select count(*) from public.user_achievements where achievement_id = 'first_session') = 2, 'ach both';

  -- 5) الشات
  perform t.as_user(a);
  m := public.send_message(sid, 'text', '  مرحبا  ');
  assert m->>'body' = 'مرحبا', 'trim';
  begin perform public.send_message(sid, 'sticker', 'evil'); assert false; exception when others then assert sqlerrm = 'bad_sticker'; end;
  begin perform public.send_message(sid, 'text', '   '); assert false; exception when others then assert sqlerrm = 'bad_message'; end;
  m := public.send_attachment(sid, 'image', 's/' || sid || '/pic.jpg', 'image/jpeg', 1234);
  assert m->>'att_path' like 's/%/pic.jpg', 'attachment';
  m := public.send_attachment(sid, 'audio', 's/' || sid || '/song.mp3', 'audio/mpeg', 1234, null, 'our song.mp3');
  assert m->>'body' = 'our song.mp3', 'audio attachment keeps its display name';
  begin perform public.send_attachment(sid, 'image', 's/' || gen_random_uuid() || '/pic.jpg', 'image/jpeg', 1); assert false; exception when others then assert sqlerrm = 'bad_file'; end;
  perform t.as_user(b);
  assert (select count(*) from public.messages) = 3, 'b reads 3';
  assert array_length(public.mark_read(sid), 1) = 3, 'mark read';
  assert array_length(public.mark_read(sid), 1) is null, 'mark read again empty';
  perform t.as_user(c);
  assert (select count(*) from public.messages) = 0, 'c reads none (RLS)';
  perform t.as_user(b);
  begin perform public.delete_message((select id from public.messages limit 1)); assert false; exception when others then assert sqlerrm = 'forbidden_own_only', sqlerrm; end;
  perform t.as_user(a);
  assert public.delete_message((select id from public.messages where kind='image')) = 's/' || sid || '/pic.jpg', 'delete returns path';

  -- 6) بطاقات وهدايا
  r := public.send_card(sid, 'romance', 'أحبك', '{"font":"classic"}');
  perform t.as_user(b);
  assert (select count(*) from public.love_cards) = 1, 'b sees card';
  r := public.open_card((select id from public.love_cards limit 1)); assert r->>'opened_at' is not null, 'opened';
  perform t.as_user(a);
  begin perform public.open_card((select id from public.love_cards limit 1)); assert false; exception when others then assert sqlerrm = 'forbidden_card'; end;
  r := public.send_gift(sid, 'rose_red'); assert r->>'effect' = 'petals', 'gift effect';
  perform t.as_user(b);
  assert (select count(*) from public.user_gifts) = 1, 'b has gift';
  begin perform public.equip_gift('rose_red', 'frame'); assert false; exception when others then assert sqlerrm = 'bad_gift', sqlerrm; end;
end $$;

do $$
declare a uuid; b uuid; c uuid; sid uuid; r jsonb; n int; paths text[]; eq jsonb; pj jsonb; e text; code text;
begin
  select id into a from ids where name='a'; select id into b from ids where name='b'; select id into c from ids where name='c';
  select id into sid from public.sessions limit 1;
  perform t.as_user(a);
  sid := (public.current_session()->>'id')::uuid;
  -- هدية إطار: ب يستلمها ثم يجهزها
  perform public.send_gift(sid, 'frame_gold');
  perform t.as_user(b);
  eq := public.equip_gift('frame_gold', 'frame'); assert eq->>'frame' = 'frame_gold', 'equip';
  begin perform public.equip_gift('frame_neon', 'frame'); assert false; exception when others then assert sqlerrm = 'not_owned', sqlerrm; end;
  perform t.as_user(a);
  pj := public.current_session()->'partner';
  assert pj->'equipped'->>'frame' = 'frame_gold', 'partner equipped visible';
  -- الخصوصية: ب يخفي النبذة والإحصائيات
  perform t.as_user(b);
  update public.profiles set bio = 'نبذة سرية' where id = b;
  update public.user_settings set privacy = '{"show_bio":false,"show_stats":false,"show_achievements":false}' where user_id = b;
  perform t.as_user(a);
  pj := public.current_session()->'partner';
  assert pj->>'bio' = '' and pj->'stats' is null and pj->'achievements' is null, 'privacy respected: ' || pj::text;
  perform t.as_user(b);
  assert public.current_session()->'me'->>'bio' = 'نبذة سرية', 'self sees own bio';
  -- RLS: لا أحد يعدّل ملف غيره، ولا يكتب مباشرة في الجداول الحساسة
  perform t.as_user(a);
  update public.profiles set display_name = 'hacked' where id = b; get diagnostics n = row_count; assert n = 0, 'cannot edit others';
  begin insert into public.messages (session_id, sender_id, kind, body) values (sid, a, 'text', 'x'); assert false; exception when insufficient_privilege then null; end;
  begin update public.profiles set id = gen_random_uuid() where id = a; assert false; exception when insufficient_privilege then null; end;
  begin perform public._sweep(); assert false; exception when insufficient_privilege then null; end;
  assert (select count(*) from public.profiles) = 1, 'profiles select is own only';
  -- نتائج الألعاب + الإنجازات
  perform public.record_game(sid, 'rps', array[a, b], a, jsonb_build_object(a::text, 3, b::text, 1), 5000);
  assert (select count(*) from public.game_results) = 1, 'result saved';
  assert exists (select 1 from public.user_achievements where user_id = a and achievement_id = 'first_win'), 'first_win';
  begin perform public.record_game(sid, 'rps', array[a, c], a, '{}', 1); assert false; exception when others then assert sqlerrm = 'bad_players', sqlerrm; end;
  for i in 1..4 loop perform public.record_game(sid, 'rps', array[a, b], a, '{}', 1); end loop;
  assert exists (select 1 from public.user_achievements where user_id = a and achievement_id = 'win_5'), 'win_5';
  perform public.record_game(sid, 'whoKnows', array[a, b], null, jsonb_build_object(a::text, 6, b::text, 2), 1);
  assert exists (select 1 from public.user_achievements where user_id = a and achievement_id = 'mind_reader'), 'mind_reader';
  assert not exists (select 1 from public.user_achievements where user_id = b and achievement_id = 'mind_reader'), 'only scorer';
  assert (public.profile_full()->'stats'->>'played')::int = 6, 'stats';
  -- غرفة لعبة
  perform public.save_room(gen_random_uuid(), sid, 'rps', 'playing', to_jsonb(array[a, b]), '{"x":1}', now());
  perform t.as_user(b);
  assert public.open_room(sid)->>'game_key' = 'rps', 'b reads room';
  perform t.as_user(c);
  begin perform public.open_room(sid); assert false; exception when others then assert sqlerrm = 'forbidden', sqlerrm; end;
  assert (select count(*) from public.game_rooms) = 0, 'c cannot read rooms';
  -- إنهاء الجلسة
  perform t.as_user(c);
  begin perform public.end_session(sid); assert false; exception when others then assert sqlerrm = 'forbidden', sqlerrm; end;
  perform t.as_user(b);
  assert public.end_session(sid), 'ended';
  begin perform public.end_session(sid); assert false; exception when others then assert sqlerrm = 'already_ended', sqlerrm; end;
  begin perform public.send_message(sid, 'text', 'late'); assert false; exception when others then assert sqlerrm = 'session_inactive', sqlerrm; end;
  assert public.current_session() is null or public.current_session() = 'null'::jsonb, 'no current session';
  -- التنظيف: لا يحذف قبل المهلة، ويحذف بعدها ويعيد مسارات الملفات
  paths := public.purge_my_sessions(3600); assert coalesce(array_length(paths,1),0) = 0, 'grace respected';
  assert (select count(*) from public.messages) > 0, 'still there in grace';
  paths := public.purge_my_sessions(0);
  assert (select count(*) from public.messages) = 0 and (select count(*) from public.love_cards) = 0, 'purged';
  assert (select count(*) from public.game_results) = 6, 'results survive purge';
  assert (select count(*) from public.user_gifts where receiver_id = b) = 2, 'gifts survive';
  -- يمكن بدء جلسة جديدة بعد الانتهاء
  perform public.create_session(15);
  -- انتهاء مدة الدعوة تلقائيًا
  perform t.su();
  update public.sessions set invite_expires_at = now() - interval '1 minute' where status = 'pending';
  perform t.as_user(b);
  assert public.current_session() is null or public.current_session() = 'null'::jsonb, 'invite expired by sweep';
  assert exists (select 1 from public.sessions where end_reason = 'invite_expired'), 'invite_expired reason';
  -- انتهاء مدة جلسة نشطة تلقائيًا
  r := public.create_session(15); sid := (r->>'id')::uuid;
  perform t.su(); code := (select s.code from public.sessions s where s.id = sid);
  perform t.as_user(a); r := public.join_session(code);
  assert r->>'status' = 'ok', 'a joins b session';
  perform t.su();
  update public.sessions set expires_at = now() - interval '1 second' where id = sid;
  perform t.as_user(a);
  assert public.current_session() is null or public.current_session() = 'null'::jsonb, 'active expired by sweep';
  assert exists (select 1 from public.sessions where id = sid and status = 'ended' and end_reason = 'expired'), 'expired reason';
  raise notice 'ALL SQL FLOW TESTS PASSED';
end $$;
