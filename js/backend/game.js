// مدير الألعاب داخل المتصفح. من يبدأ اللعبة يصبح «المضيف»: عنده الحالة الحاكمة ويشغّل منطق اللعبة (js/engine)،
// والطرف الآخر يرسل نواياه (actions) عبر Supabase Realtime ويستقبل الحالة. الغرفة تُحفظ في قاعدة البيانات لاستئنافها.
import { GameError, publicState } from '../engine/util.js';
import { registry } from '../engine/registry.js';
import { uuid } from './media.js';

export function createGameNet({ me, meName = () => '', isOwner = () => false, partnerId, playersOrder, sendG, emit, rpc, sessionId, now = Date.now, rng = Math.random }) {
  let room = null;            // الغرفة التي أستضيفها
  let restored = null;        // وعد استعادة الغرفة المحفوظة
  let destroyed = false;
  const pending = new Map();  // طلبات بانتظار رد المضيف
  const mctx = () => ({ rng, now });

  const modOf = (key) => { const m = registry[key]; if (!m) throw new GameError('لعبة غير معروفة'); return m; };
  const isPaused = (r) => r.status === 'playing' && (r.pausedByHost || r.joined.size < r.players.length);

  function payload(r, uid) {
    const mod = modOf(r.key);
    return {
      roomId: r.id, key: r.key, status: r.status, players: r.players, joined: [...r.joined], paused: isPaused(r),
      pausedByHost: !!r.pausedByHost, settings: r.settings || {}, serverTime: now(),
      view: r.state ? (mod.view ? mod.view(r.state, uid) : publicState(r.state)) : null, result: r.result || null,
    };
  }
  const deliver = (uid, t, d) => { if (uid === me()) emit(t, d); else sendG({ t, to: uid, d }); };
  const broadcast = (r) => { for (const uid of r.players) deliver(uid, 'state', payload(r, uid)); };
  const stopTimer = (r) => { if (r.timer) { clearInterval(r.timer); r.timer = null; } };

  async function saveRow(r) {
    const state = r.state ?? null;
    if (state && JSON.stringify(state).length > 900000) throw new GameError('حالة اللعبة أكبر من الحد المسموح');
    await rpc('save_room', {
      p_id: r.id, p_session: sessionId(), p_key: r.key, p_status: r.status, p_players: r.players,
      p_state: state, p_created: r.createdAt, p_settings: r.settings || {}, p_paused: !!r.pausedByHost,
    });
  }

  function scheduleSave(r, immediate = false) {
    const mod = modOf(r.key);
    if (mod.persist === false && r.status !== 'waiting') return;
    if (r.saveTimer && !immediate) return;
    clearTimeout(r.saveTimer);
    r.saveTimer = setTimeout(async () => {
      r.saveTimer = null;
      if (destroyed || room !== r) return;
      try {
        await saveRow(r);
      } catch (e) { console.warn('[ألعاب] تعذّر حفظ الغرفة', e?.message); }
    }, immediate ? 0 : 1500);
  }

  async function persistResult(r) {
    if (r.recorded || r.recording || !r.result || r.status !== 'over') return;
    const mod = modOf(r.key);
    const res = mod.result(r.state);
    r.recording = true;
    try {
      await rpc('record_game', {
        p_session: sessionId(), p_room: r.id, p_game: r.key, p_players: r.players,
        p_winner: res.winner || null, p_scores: res.scores || {},
        p_duration: Math.max(0, Math.round(now() - (r.startedAt || now()))),
      });
      r.recorded = true;
    } catch (e) {
      console.warn('[ألعاب] تعذّر حفظ النتيجة، ستتم إعادة المحاولة', e?.message);
      if (!destroyed && room === r) setTimeout(() => persistResult(r), 3000);
    } finally {
      r.recording = false;
    }
  }

  async function finish(r) {
    if (r.status === 'over') return;
    stopTimer(r);
    r.status = 'over';
    const res = modOf(r.key).result(r.state);
    r.result = { winnerId: res.winner || null, scores: res.scores || {} };
    broadcast(r);
    scheduleSave(r, true);
    await persistResult(r);
  }

  function startTimer(r) {
    const mod = modOf(r.key);
    stopTimer(r);
    if (!mod.tick) return;
    r.timer = setInterval(() => {
      if (r.status !== 'playing' || isPaused(r) || room !== r) return;
      let changed = false;
      try { changed = mod.tick(r.state, mctx()); } catch (e) { console.error('[ألعاب] خطأ tick', e); }
      if (r.state.over) { finish(r); return; }
      if (changed) { broadcast(r); scheduleSave(r); }
    }, mod.tickMs || 500);
  }

  function initState(r) {
    const mod = modOf(r.key);
    r.state = mod.init({ players: r.players, settings: r.settings || {}, questions: r.questionBank || [], ...mctx() });
    r.state.players = r.players;
    r.status = 'playing'; r.result = null; r.recorded = false; r.startedAt = now(); r.pausedAt = null;
    startTimer(r);
  }
  function recalcPause(r, wasPaused) {
    const paused = isPaused(r);
    if (!wasPaused && paused) r.pausedAt = now();
    if (wasPaused && !paused && r.state) {
      modOf(r.key).onResume?.(r.state, now() - (r.pausedAt || now()), mctx());
      r.pausedAt = null;
    }
  }
  const dropRoom = () => { if (room) { stopTimer(room); clearTimeout(room.saveTimer); room = null; } };

  // استعادة غرفة كنت مضيفها بعد إعادة تحميل الصفحة
  function restore() {
    restored ||= (async () => {
      try {
        const row = await rpc('open_room', { p_session: sessionId() });
        if (!row || destroyed || room || row.host_id !== me() || !registry[row.game_key]) return;
        room = {
          id: row.id, key: row.game_key, players: row.players, status: row.status, joined: new Set(),
          state: row.state, settings: row.settings || {}, pausedByHost: !!row.paused_by_host,
          createdAt: row.created_at, result: null, recorded: false, startedAt: now(), pausedAt: now(),
        };
        if (room.status === 'playing' && room.state) startTimer(room);
        if (room.status === 'over' && room.state) {
          const result = modOf(room.key).result(room.state);
          room.result = { winnerId: result.winner || null, scores: result.scores || {} };
          persistResult(room);
        }
      } catch (e) { console.warn('[ألعاب] تعذّرت استعادة الغرفة', e?.message); }
    })();
    return restored;
  }

  // ---------- عمليات المضيف ----------
  const host = {
    async start(key, settings = {}) {
      if (!isOwner()) throw new GameError('المضيف فقط يستطيع اختيار اللعبة');
      const mod = modOf(key);
      const partner = partnerId();
      if (!partner) throw new GameError('بانتظار انضمام الطرف الآخر');
      await restore();
      if (room && room.status !== 'over') throw new GameError('هناك لعبة جارية؛ أنهِها أولًا');
      const row = await rpc('open_room', { p_session: sessionId() });
      if (row && row.status !== 'over' && row.id !== room?.id) throw new GameError('هناك لعبة جارية؛ أنهِها أولًا');
      dropRoom();
      const players = playersOrder();
      if (players.length !== 2 || new Set(players).size !== 2 || !players.includes(me())) throw new GameError('أعضاء الجلسة غير صالحين');
      const questionBank = ['quiz', 'trueFalse', 'whoKnows', 'completeSentence', 'guessWord', 'drawGuess'].includes(key)
        ? await rpc('get_game_questions', { p_game: key, p_difficulty: settings?.difficulty || null })
        : [];
      room = {
        id: uuid(), key, players, settings: settings && typeof settings === 'object' ? settings : {},
        questionBank: Array.isArray(questionBank) ? questionBank : [],
        status: 'waiting', joined: new Set(), state: null, createdAt: new Date().toISOString(), result: null, recorded: false,
      };
      try { await saveRow(room); } catch (error) { dropRoom(); throw error; }
      broadcast(room);
      deliver(partner, 'invite', { id: room.id, key, name: mod.name, from: meName() });
      return payload(room, me());
    },
    join(uid) {
      if (!room || !room.players.includes(uid)) return null;
      const was = isPaused(room);
      room.joined.add(uid);
      if (room.status === 'waiting' && room.joined.size === room.players.length) { initState(room); scheduleSave(room, true); } else recalcPause(room, was);
      broadcast(room);
      return payload(room, uid);
    },
    snapshot: (uid) => (room && room.players.includes(uid) ? payload(room, uid) : null),
    action(uid, a) {
      if (!room || !room.players.includes(uid)) throw new GameError('لا توجد لعبة جارية');
      if (room.status !== 'playing') throw new GameError('اللعبة غير نشطة');
      if (isPaused(room)) throw new GameError('بانتظار عودة الطرف الآخر');
      if (!a || typeof a !== 'object' || typeof a.type !== 'string') throw new GameError('أمر غير صالح');
      const res = modOf(room.key).action(room.state, uid, a, mctx()) || {};
      if (room.state.over) { finish(room); return; }
      if (res.event) for (const p of room.players) if (p !== uid) deliver(p, 'event', { key: room.key, ...res.event });
      if (!res.silent) broadcast(room);
      scheduleSave(room);
    },
    async leave(uid) {
      if (!room || !room.players.includes(uid)) return;
      if (!isOwner() || uid !== me()) {
        const was = isPaused(room);
        room.joined.delete(uid);
        recalcPause(room, was);
        broadcast(room);
        deliver(uid, 'closed', { by: uid, left: true });
        deliver(me(), 'left', { by: uid });
        return;
      }
      const current = room;
      const players = current.players;
      stopTimer(current);
      clearTimeout(current.saveTimer);
      current.saveTimer = null;
      try { await rpc('close_room', { p_session: sessionId(), p_room: current.id }); }
      catch (error) {
        if (room === current && current.status === 'playing') startTimer(current);
        throw error;
      }
      if (room === current) dropRoom();
      for (const p of players) deliver(p, 'closed', { by: uid });
    },
    async decline(uid) {
      if (!room || uid === me() || !room.players.includes(uid) || room.status !== 'waiting') throw new GameError('لا توجد دعوة معلقة');
      const current = room;
      await rpc('close_room', { p_session: sessionId(), p_room: current.id });
      if (room === current) dropRoom();
      deliver(me(), 'declined', { by: uid });
      for (const p of current.players) deliver(p, 'closed', { by: uid, declined: true });
    },
    rematch(uid) {
      if (!isOwner() || uid !== me()) throw new GameError('المضيف فقط يستطيع إعادة تشغيل اللعبة');
      if (!room || !room.players.includes(uid) || room.status !== 'over') throw new GameError('لا يمكن إعادة اللعب الآن');
      if (room.joined.size < 2) throw new GameError('بانتظار عودة الطرف الآخر');
      room.id = uuid(); room.createdAt = new Date().toISOString(); room.recorded = false; room.result = null;
      room.players = [room.players[1], room.players[0]];
      initState(room);
      broadcast(room);
      scheduleSave(room, true);
    },
    pause(uid) {
      if (!isOwner() || uid !== me()) throw new GameError('المضيف فقط يستطيع إيقاف اللعبة مؤقتًا');
      if (!room || room.status !== 'playing' || room.pausedByHost) throw new GameError('لا يمكن إيقاف اللعبة الآن');
      const wasPaused = isPaused(room);
      room.pausedByHost = true;
      recalcPause(room, wasPaused);
      broadcast(room); scheduleSave(room, true);
    },
    resume(uid) {
      if (!isOwner() || uid !== me()) throw new GameError('المضيف فقط يستطيع استئناف اللعبة');
      if (!room || room.status !== 'playing' || !room.pausedByHost) throw new GameError('اللعبة ليست متوقفة مؤقتًا');
      const wasPaused = isPaused(room);
      room.pausedByHost = false;
      recalcPause(room, wasPaused);
      broadcast(room); scheduleSave(room, true);
    },
    presence(uid, online) {
      if (!room || !room.players.includes(uid)) return;
      const was = isPaused(room);
      if (!online) room.joined.delete(uid);
      recalcPause(room, was);
      if (isPaused(room) !== was) broadcast(room);
    },
  };

  // لقطة من قاعدة البيانات عندما لا يكون المضيف متصلًا (يظهر للاعب أن اللعبة متوقفة)
  function fromRow(row, uid) {
    if (!row || !registry[row.game_key]) return null;
    const r = { id: row.id, key: row.game_key, players: row.players, status: row.status, joined: new Set(uid ? [uid] : []), state: row.state, result: null };
    if (r.status === 'over' && r.state) { const x = modOf(r.key).result(r.state); r.result = { winnerId: x.winner || null, scores: x.scores || {} }; }
    const p = payload(r, uid);
    if (r.status === 'playing') p.paused = true;
    return p;
  }

  function ask(ev, p, timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
      const id = uuid();
      const t = setTimeout(() => { pending.delete(id); reject(Object.assign(new Error('timeout'), { timeout: true })); }, timeoutMs);
      pending.set(id, { resolve, reject, t });
      sendG({ t: 'req', from: me(), id, ev, p });
    });
  }
  const fire = (ev, p) => sendG({ t: 'req', from: me(), ev, p });

  // ---------- الواجهة التي تستخدمها الصفحات (نفس أحداث Socket.IO القديمة) ----------
  async function handle(ev, p = {}) {
    const uid = me();
    switch (ev) {
      case 'game:start': return { room: await host.start(String(p.key), p.settings) };
      case 'game:join':
      case 'game:snapshot': {
        await restore();
        if (room) return { room: ev === 'game:join' ? host.join(uid) : host.snapshot(uid) };
        const row = await rpc('open_room', { p_session: sessionId() });
        if (!row) return { room: null };
        if (row.host_id === uid) return { room: fromRow(row, uid) };
        try { return await ask(ev, {}); } catch (e) { if (e.timeout) return { room: fromRow(row, ev === 'game:join' ? uid : null) }; throw e; }
      }
      case 'game:action':
        if (room) { host.action(uid, p); return { ok: true }; }
        return ask(ev, p, 6000);
      case 'game:away':
        if (room) { host.presence(uid, false); return {}; }
        fire(ev, p); return {};
      case 'game:leave':
        if (room) { await host.leave(uid); return {}; }
        try { await ask(ev, {}, 2500); } catch (e) {
          if (!e.timeout) throw e;
          fire('game:away', {});
          emit('closed', { by: uid, left: true });
        }
        return {};
      case 'game:decline':
        if (room) { await host.decline(uid); return { ok: true }; }
        await ask(ev, {}, 4000);
        return { ok: true };
      case 'game:rematch':
        if (room) { host.rematch(uid); return {}; }
        await ask(ev, {}, 4000);
        return {};
      case 'game:pause':
        if (room) { host.pause(uid); return {}; }
        await ask(ev, {}, 4000); return {};
      case 'game:resume':
        if (room) { host.resume(uid); return {}; }
        await ask(ev, {}, 4000); return {};
      default: throw new GameError('أمر غير معروف');
    }
  }

  // رسائل Broadcast الواردة من الطرف الآخر
  async function onMessage(msg) {
    if (!msg || (msg.to && msg.to !== me())) return;
    switch (msg.t) {
      case 'req': {
        const { id, from, ev, p } = msg;
        const reply = (o) => { if (id) sendG({ t: 'res', to: from, id, d: o }); };
        if (!room) { if (ev === 'game:join' || ev === 'game:snapshot') reply({ ok: true, room: null }); return; }
        try {
          if (!room.players.includes(from)) throw new GameError('لا توجد لعبة جارية');
          if (ev === 'game:join') reply({ ok: true, room: host.join(from) });
          else if (ev === 'game:snapshot') reply({ ok: true, room: host.snapshot(from) });
          else if (ev === 'game:action') host.action(from, p || {});
          else if (ev === 'game:away') host.presence(from, false);
          else if (ev === 'game:leave') { await host.leave(from); reply({ ok: true }); }
          else if (ev === 'game:decline') { await host.decline(from); reply({ ok: true }); }
          else if (ev === 'game:rematch') { host.rematch(from); reply({ ok: true }); }
          else if (ev === 'game:pause') { host.pause(from); reply({ ok: true }); }
          else if (ev === 'game:resume') { host.resume(from); reply({ ok: true }); }
          if (ev === 'game:action' || ev === 'game:away') reply({ ok: true });
        } catch (e) {
          const message = e.expose ? e.message : 'حدث خطأ غير متوقع';
          if (!e.expose) console.error('[ألعاب]', e);
          reply({ ok: false, error: message });
          if (e.code === 'game_error') deliver(from, 'err', { message });
        }
        return;
      }
      case 'res': {
        const w = pending.get(msg.id);
        if (!w) return;
        clearTimeout(w.t); pending.delete(msg.id);
        if (msg.d?.ok) w.resolve(msg.d); else w.reject(new Error(msg.d?.error || 'تعذّر تنفيذ الطلب'));
        return;
      }
      case 'state': emit('state', msg.d); return;
      case 'event': emit('event', msg.d); return;
      case 'err': emit('error', msg.d); return;
      case 'invite': emit('invite', msg.d); return;
      case 'declined': emit('declined', msg.d); return;
      case 'left': emit('left', msg.d); return;
      case 'closed': dropRoom(); emit('closed', msg.d); return;
      default:
    }
  }

  return {
    handle, onMessage, restore,
    presence: (uid, online) => host.presence(uid, online),
    // عند إخفاء تبويب المضيف تتباطأ المؤقتات، فنوقف اللعبة مؤقتًا حتى يعود
    setSelfAway: () => host.presence(me(), false),
    hosting: () => !!room,
    destroy() {
      destroyed = true;
      dropRoom();
      for (const w of pending.values()) { clearTimeout(w.t); w.reject(new Error('closed')); }
      pending.clear();
    },
  };
}
