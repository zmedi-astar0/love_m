// الزمن الحقيقي عبر Supabase Realtime (يحل محل Socket.IO): الشات، الإشعارات، الحضور، الهدايا، البطاقات، الألعاب.
import { sb, siteBase } from './supa.js';
import { S, bus } from '../state.js';
import { rpc, authUser } from './routes.js';
import { createGameNet } from './game.js';
import { sessionDto, messageDtoOne, cardDto, notificationDto, giftCatalog, firstTime } from './dto.js';
import { removeFiles } from './media.js';
import { toApiError } from './errors.js';

let userCh = null; let sessCh = null; let sessId = null; let game = null;
let online = new Set(); let subscribed = false; let timers = []; let started = false; let lastErrToast = 0;
let purgeTimer = null; let offs = [];

const err = (m) => Object.assign(new Error(m), {});
const myId = () => S.user?.id;
const partnerOfSession = () => S.session?.partner?.id || null;
const clearTimers = () => { timers.forEach(clearTimeout); timers = []; };

// ---------- الجلسة ----------
export async function refreshSession() {
  const { data } = await sb.auth.getSession();
  if (!data?.session) return null;
  const sj = await rpc('current_session');
  const session = await sessionDto(sj, { email: data.session.user.email });
  if (session?.partner) session.partner.online = online.has(session.partner.id);
  S.session = session;
  bus.emit('session', session);
  return session;
}

function scheduleExpiry() {
  clearTimers();
  const s = S.session;
  if (!s) return;
  const at = Date.parse(s.status === 'active' ? s.expiresAt : s.inviteExpiresAt);
  if (!at) return;
  // عند انتهاء الوقت نسأل الخادم (الذي يغلق الجلسة) ثم نحدّث الحالة؛ ونعيد التحقق دوريًا كاحتياط لانقطاع Realtime
  timers.push(setTimeout(async () => { try { await refreshOrEnd(); } catch { /* ستعاد المحاولة */ } }, Math.max(1000, at - Date.now() + 1500)));
  const poll = setInterval(() => { refreshOrEnd().catch(() => {}); }, 45000);
  timers.push(poll);
}
async function refreshOrEnd() {
  const prev = S.session;
  if (!prev) return;
  const { data } = await sb.auth.getSession();
  if (!data?.session) return;
  const sj = await rpc('current_session');
  if (!sj || sj.id !== prev.id) { onSessionEnded(prev.status === 'pending' ? 'invite_expired' : 'expired'); return; }
  if (sj.status !== prev.status) await refreshSession();
}

function onSessionEnded(reason) {
  const was = S.session;
  if (!was) return;
  S.session = null;
  detachSession();
  bus.emit('session', null);
  bus.emit('session:ended', reason);
  schedulePurge(35000);
}
async function purge() {
  try {
    const paths = await rpc('purge_my_sessions', { p_grace: 30 });
    if (paths?.length) await removeFiles(paths);
  } catch { /* يعاد لاحقًا */ }
}
function schedulePurge(ms) { clearTimeout(purgeTimer); purgeTimer = setTimeout(purge, ms); }

function detachSession() {
  clearTimers();
  game?.destroy(); game = null;
  if (sessCh) { sb.removeChannel(sessCh); sessCh = null; }
  sessId = null; online = new Set();
}

// ---------- قنوات الجلسة (شات + حضور + ألعاب) ----------
function syncSessionChannel() {
  const s = S.session;
  if (!s) { if (sessCh) detachSession(); return; }
  if (sessId === s.id) { scheduleExpiry(); return; }
  detachSession();
  sessId = s.id;
  const sid = s.id; const uid = myId();
  const sendG = (msg) => sessCh?.send({ type: 'broadcast', event: 'g', payload: { ...msg, from: msg.from || uid } });
  game = createGameNet({
    me: myId, meName: () => S.user?.displayName || '', isOwner: () => !!S.session?.isOwner,
    partnerId: partnerOfSession, sessionId: () => sid, rpc, sendG,
    playersOrder: () => (S.session?.isOwner ? [uid, partnerOfSession()] : [partnerOfSession(), uid]),
    emit: (t, d) => {
      if (t === 'state') bus.emit('game:state', d);
      else if (t === 'event') bus.emit('game:event', d);
      else if (t === 'closed') bus.emit('game:closed', d);
      else if (t === 'declined') bus.emit('game:declined', d);
      else if (t === 'left') bus.emit('game:left', d);
      else if (t === 'error') { bus.emit('game:error', d); const n = Date.now(); if (n - lastErrToast > 1500) { lastErrToast = n; import('../lib/dom.js').then((m) => m.toast(d.message, 'bad')); } }
      else if (t === 'invite') bus.emit('game:invite', d);
    },
  });
  const ch = sb.channel(`s:${sid}`, { config: { presence: { key: uid }, broadcast: { self: false } } });
  sessCh = ch;
  ch.on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter: `session_id=eq.${sid}` }, onMessageChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'love_cards', filter: `session_id=eq.${sid}` }, onCardChange)
    .on('presence', { event: 'sync' }, () => onPresenceSync(ch))
    .on('broadcast', { event: 'typing' }, ({ payload }) => { if (payload?.userId !== uid) bus.emit('chat:typing', payload); })
    .on('broadcast', { event: 'g' }, ({ payload }) => game?.onMessage(payload))
    .subscribe(async (status) => {
      if (ch !== sessCh) return;
      if (status === 'SUBSCRIBED') {
        subscribed = true; S.online = true;
        try { await ch.track({ at: Date.now() }); } catch { /* يعاد عند إعادة الاتصال */ }
        game?.restore();
        bus.emit('socket:connect');
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        if (subscribed) { subscribed = false; S.online = false; bus.emit('socket:disconnect'); }
      }
    });
  scheduleExpiry();
}

function onPresenceSync(ch) {
  const state = ch.presenceState();
  const next = new Set(Object.keys(state).filter((k) => state[k]?.length));
  const pid = partnerOfSession();
  const was = online.has(pid); const now = next.has(pid);
  online = next;
  if (S.session?.partner) S.session.partner.online = now;
  if (pid && was !== now) { game?.presence(pid, now); bus.emit('presence', now); }
  else if (S.session?.partner && !was && !now) bus.emit('presence', false);
}

async function onMessageChange(p) {
  const row = p.new;
  if (!row) return;
  const uid = myId();
  if (p.eventType === 'INSERT') {
    if (!firstTime(row.id)) return;
    bus.emit('chat:message', await messageDtoOne(row));
  } else if (p.eventType === 'UPDATE') {
    if (row.deleted_at) bus.emit('chat:deleted', { id: row.id });
    else if (row.read_at && row.sender_id === uid) bus.emit('chat:read', { ids: [row.id], by: partnerOfSession() });
  }
}
async function onCardChange(p) {
  const row = p.new;
  if (!row) return;
  if (p.eventType === 'INSERT' && row.receiver_id === myId()) bus.emit('card:received', cardDto(row));
  else if (p.eventType === 'UPDATE' && row.opened_at && row.sender_id === myId()) bus.emit('card:opened', { id: row.id });
}

// ---------- قناة المستخدم (إشعارات + هدايا + حالة الجلسات) ----------
async function onNotification(p) {
  const n = notificationDto(p.new);
  S.unread++; bus.emit('unread'); bus.emit('notify', n);
  const fx = await import('../fx.js'); const dom = await import('../lib/dom.js');
  if (n.type === 'achievement') { dom.toast(`إنجاز: ${n.data?.title || n.title}`, 'good'); fx.playEffect('stars', 24); }
  else if (n.type !== 'game') dom.toast(n.title);
  fx.beep(660);
}
async function onGift(p) {
  const row = p.new;
  const cat = await giftCatalog();
  const g = cat.find((x) => x.id === row.gift_id);
  if (!g) return;
  const mine = S.user?.equipped?.effect?.effect;
  const payload = { id: row.id, gift: { id: g.id, name: g.name, kind: g.kind, art: g.art }, effect: mine || g.effect || 'hearts', from: S.session?.partner?.displayName || '' };
  (await import('../fx.js')).giftPop(payload);
  bus.emit('gift', payload);
}
async function onSessionRow(p) {
  const n = p.new;
  if (!n) return;
  if (n.status === 'active' && (!S.session || S.session.id === n.id) && S.session?.status !== 'active') {
    await refreshSession();
    if (S.session?.status === 'active') {
      (await import('../lib/dom.js')).toast('انضم الطرف الآخر. الجلسة بدأت', 'good');
      bus.emit('session:started');
    }
  } else if ((n.status === 'ended' || n.status === 'expired') && S.session?.id === n.id) onSessionEnded(n.end_reason);
}

export function connectSocket() {
  if (started) return;
  started = true;
  const uid = myId();
  userCh = sb.channel(`u:${uid}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${uid}` }, onNotification)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'user_gifts', filter: `receiver_id=eq.${uid}` }, onGift)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'sessions' }, onSessionRow)
    .subscribe();
  offs = [bus.on('session', () => syncSessionChannel()), bus.on('backend:ended', ({ reason }) => onSessionEnded(reason))];
  document.addEventListener('visibilitychange', onVisibility);
  addEventListener('online', () => { refreshOrEnd().catch(() => {}); });
  syncSessionChannel();
  purge();
}
function onVisibility() {
  if (!game?.hosting()) return;
  if (document.visibilityState === 'hidden') game.setSelfAway();
  else if (location.hash.startsWith('#/space/play')) game.handle('game:join').catch(() => {});
}
export function disconnectSocket() {
  started = false;
  offs.forEach((o) => o()); offs = [];
  document.removeEventListener('visibilitychange', onVisibility);
  detachSession();
  if (userCh) { sb.removeChannel(userCh); userCh = null; }
  clearTimeout(purgeTimer);
  S.online = false;
}

// ---------- الأحداث التي ترسلها الواجهة (بديل emitAck في Socket.IO) ----------
const chatBucket = (() => { let t = 8; let last = Date.now(); return () => { const n = Date.now(); t = Math.min(8, t + ((n - last) / 1000) * 2); last = n; if (t < 1) return false; t -= 1; return true; }; })();

export async function emitAck(event, payload = {}) {
  try {
    const s = S.session;
    if (!s) throw err('لا توجد جلسة نشطة');
    if (!navigator.onLine) throw err('الاتصال مقطوع، جارٍ إعادة المحاولة...');
    switch (event) {
      case 'chat:send': {
        if (!chatBucket()) throw err('تمهّل قليلًا');
        const row = await rpc('send_message', { p_session: s.id, p_kind: payload.kind, p_body: payload.body ?? '', p_reply: payload.replyTo || null });
        const dto = await messageDtoOne(row);
        if (firstTime(dto.id)) bus.emit('chat:message', dto);
        return { ok: true, message: dto };
      }
      case 'chat:typing': sessCh?.send({ type: 'broadcast', event: 'typing', payload: { userId: myId(), on: !!payload.on } }); return { ok: true };
      case 'chat:read': return { ok: true, ids: await rpc('mark_read', { p_session: s.id }) };
      case 'chat:delete': {
        const path = await rpc('delete_message', { p_id: String(payload.id) });
        if (path) removeFiles([path]);
        bus.emit('chat:deleted', { id: String(payload.id) });
        return { ok: true };
      }
      case 'game:start': {
        const r = await game.handle(event, payload);
        rpc('notify_partner', { p_session: s.id, p_type: 'game', p_title: 'دعوة للعب', p_body: `${S.user.displayName} يدعوك للعب ${(await import('./routes.js')).gameCatalog().find((g) => g.key === payload.key)?.name || ''}`, p_data: { key: payload.key } }).catch(() => {});
        return { ok: true, ...r };
      }
      default:
        if (event.startsWith('game:')) return { ok: true, ...(await game.handle(event, payload)) };
        throw err('أمر غير معروف');
    }
  } catch (e) { throw (e?.expose || e?.code === 'game_error' || e?.timeout || (e instanceof Error && !e.code)) ? e : new Error(toApiError(e).message); }
}
