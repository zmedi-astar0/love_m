// مدير الألعاب داخل المتصفح. من يبدأ اللعبة يصبح «المضيف»: عنده الحالة الحاكمة ويشغّل منطق اللعبة (js/engine)،
// والطرف الآخر يرسل نواياه (actions) عبر Supabase Realtime ويستقبل الحالة. الغرفة تُحفظ في قاعدة البيانات لاستئنافها.
import { GameError, publicState } from '../engine/util.js';
import { registry } from '../engine/registry.js';
import { uuid } from './media.js';

export function createGameNet({ me, meName = () => '', partnerId, playersOrder, sendG, emit, rpc, sessionId, now = Date.now, rng = Math.random }) {
  let room = null;            // الغرفة التي أستضيفها
  let restored = null;        // وعد استعادة الغرفة المحفوظة
  let destroyed = false;
  const pending = new Map();  // طلبات بانتظار رد المضيف
  const mctx = () => ({ rng, now });

  const modOf = (key) => { const m = registry[key]; if (!m) throw new GameError('لعبة غير معروفة'); return m; };
  const isPaused = (r) => r.status === 'playing' && r.joined.size < r.players.length;

  function payload(r, uid) {
    const mod = modOf(r.key);
    return {
      roomId: r.id, key: r.key, status: r.status, players: r.players, joined: [...r.joined], paused: isPaused(r), serverTime: now(),
      view: r.state ? (mod.view ? mod.view(r.state, uid) : publicState(r.state)) : null, result: r.result || null,
    };
  }
  const deliver = (uid, t, d) => { if (uid === me()) emit(t, d); else sendG({ t, to: uid, d }); };
  const broadcast = (r) => { for (const uid of r.players) deliver(uid, 'state', payload(r, uid)); };
  const stopTimer = (r) => { if (r.timer) { clearInterval(r.timer); r.timer = null; } };

  function scheduleSave(r, immediate = false) {
    const mod = modOf(r.key);
    if (mod.persist === false && r.status !== 'waiting') return;
    if (r.saveTimer && !immediate) return;
    clearTimeout(r.saveTimer);
    r.saveTimer = setTimeout(async () => {
      r.saveTimer = null;
      if (destroyed || room !== r) return;
      try {
        const state = r.state ?? null;
        if (state && JSON.stringify(state).length > 900000) return; // حد أمان لحجم الطلب
        await rpc('save_room', { p_id: r.id, p_session: sessionId(), p_key: r.key, p_status: r.status, p_players: r.players, p_state: state, p_created: r.createdAt });
      } catch (e) { console.warn('[ألعاب] تعذّر حفظ الغرفة', e?.message); }
    }, immediate ? 0 : 1500);
  }

  async function finish(r) {
    const mod = modOf(r.key);
    stopTimer(r);
    r.status = 'over';
    const res = mod.result(r.state);
    r.result = { winnerId: res.winner || null, scores: res.scores || {} };
    if (!r.recorded) {
      r.recorded = true;
      try { await rpc('record_game', { p_session: sessionId(), p_game: r.key, p_players: r.players, p_winner: r.result.winnerId, p_scores: r.result.scores, p_duration: Math.max(0, Math.round(now() - (r.startedAt || now()))) }); }
      catch (e) { console.warn('[ألعاب] تعذّر حفظ النتيجة', e?.message); }
    }
    broadcast(r);
    scheduleSave(r, true);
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
    r.state = mod.init({ players: r.players, ...mctx() });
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
        if (!row || destroyed || room || row.host_id !== me() || row.status === 'over' || !registry[row.game_key]) return;
        room = { id: row.id, key: row.game_key, players: row.players, status: row.status, joined: new Set(), state: row.state, createdAt: row.created_at, result: null, recorded: false, startedAt: now(), pausedAt: now() };
        if (room.status === 'playing' && room.state) startTimer(room);
      } catch (e) { console.warn('[ألعاب] تعذّرت استعادة الغرفة', e?.message); }
    })();
    return restored;
  }

  // ---------- عمليات المضيف ----------
  const host = {
    async start(key) {
      const mod = modOf(key);
      const partner = partnerId();
      if (!partner) throw new GameError('بانتظار انضمام الطرف الآخر');
      await restore();
      if (room && room.status !== 'over') throw new GameError('هناك لعبة جارية؛ أنهِها أولًا');
      const row = await rpc('open_room', { p_session: sessionId() });
      if (row && row.status !== 'over' && row.id !== room?.id) throw new GameError('هناك لعبة جارية؛ أنهِها أولًا');
      dropRoom();
      await rpc('close_room', { p_session: sessionId() });
      room = { id: uuid(), key, players: playersOrder(), status: 'waiting', joined: new Set(), state: null, createdAt: new Date().toISOString(), result: null, recorded: false };
      broadcast(room);
      scheduleSave(room, true);
      deliver(partner, 'invite', { key, name: mod.name, from: meName() });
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
      const players = room.players;
      dropRoom();
      try { await rpc('close_room', { p_session: sessionId() }); } catch { /* ليس حرجًا */ }
      for (const p of players) deliver(p, 'closed', { by: uid });
    },
    rematch(uid) {
      if (!room || !room.players.includes(uid) || room.status !== 'over') throw new GameError('لا يمكن إعادة اللعب الآن');
      if (room.joined.size < 2) throw new GameError('بانتظار عودة الطرف الآخر');
      room.players = [room.players[1], room.players[0]];
      initState(room);
      broadcast(room);
      scheduleSave(room, true);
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
      case 'game:start': return { room: await host.start(String(p.key)) };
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
        if (room) { host.action(uid, p); return {}; }
        fire(ev, p); return {};
      case 'game:away':
        if (room) { host.presence(uid, false); return {}; }
        fire(ev, p); return {};
      case 'game:leave':
        if (room) { await host.leave(uid); return {}; }
        try { await ask(ev, {}, 2500); } catch (e) {
          if (!e.timeout) throw e;
          await rpc('close_room', { p_session: sessionId() }); // المضيف غير متصل: نغلق الغرفة مباشرة
          sendG({ t: 'closed', to: partnerId(), d: { by: uid } });
          emit('closed', { by: uid });
        }
        return {};
      case 'game:rematch':
        if (room) { host.rematch(uid); return {}; }
        await ask(ev, {}, 4000);
        return {};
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
          else if (ev === 'game:rematch') { host.rematch(from); reply({ ok: true }); }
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
