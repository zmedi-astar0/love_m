// طبقة API داخل المتصفح: تحاكي مسارات /api/... التي كان يقدمها الخادم، لكنها تتصل بـ Supabase مباشرة.
// بذلك تبقى صفحات الواجهة كما هي، ويعمل المشروع كله على استضافة ساكنة (GitHub Pages).
import { sb, siteBase } from './supa.js';
import { ApiError, toApiError } from './errors.js';
import * as V from './validate.js';
import { signedUrl, signedUrlsMap, sniffBlob, compressImage, putFile, removeFiles, uuid } from './media.js';
import { giftCatalog, profileDto, sessionDto, messageDtos, messageDtoOne, cardDto, notificationDto, settingsDto, firstTime } from './dto.js';
import { registry } from '../engine/registry.js';
import { S, bus } from '../state.js';

export const STICKERS = ['st_heart', 'st_kiss', 'st_star', 'st_laugh', 'st_hug', 'st_wow', 'st_sad', 'st_fire', 'st_flower', 'st_moon', 'st_cake', 'st_coffee'];
export const LIMITS = { imageMB: 5, audioMB: 4, avatarMB: 3, drawingMB: 3 };
const MB = 1024 * 1024;

export async function rpc(name, args = {}) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw error;
  return data;
}
export async function authUser() {
  const { data } = await sb.auth.getSession();
  if (!data?.session) throw new ApiError('يجب تسجيل الدخول أولًا', 'unauthorized', 401);
  return data.session.user;
}
export const gameCatalog = () => Object.values(registry).map((m) => ({ key: m.key, name: m.name, category: m.category, description: m.description, icon: m.icon, realtime: !!m.realtime }));

// ---------- مجمّعات ----------
async function bootstrap() {
  const user = await authUser();
  const b = await rpc('bootstrap');
  return { user: await profileDto(b.user, { email: user.email }), settings: settingsDto(b.settings), session: await sessionDto(b.session, { email: user.email }), unread: b.unread };
}
async function full() {
  const user = await authUser();
  const f = await rpc('profile_full');
  return { user: await profileDto(f.user, { email: user.email }), settings: settingsDto(f.settings), stats: f.stats, achievements: f.achievements, inventory: f.inventory, history: f.history };
}
async function sessionOf(sid) { return sessionDto(await rpc('session_view', { p_session: sid }), { email: (await authUser()).email }); }
async function activeSessionOnly(sid) { return S.session?.id === sid ? S.session.status === 'active' : true; }

// ---------- جدول المسارات ----------
const table = [];
const R = (method, pattern, fn) => table.push({ method, re: new RegExp(`^${pattern.replace(/:\w+/g, '([^/]+)')}$`), names: [...pattern.matchAll(/:(\w+)/g)].map((m) => m[1]), fn });

export async function handle(method, url, body) {
  const path = url.split('?')[0];
  try {
    for (const r of table) {
      if (r.method !== method) continue;
      const m = r.re.exec(path);
      if (!m) continue;
      const params = {};
      r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
      return await r.fn({ params, body: body || {} });
    }
    throw new ApiError('المسار غير موجود', 'not_found', 404);
  } catch (e) { throw toApiError(e); }
}

R('GET', '/api/config', async () => ({ mode: 'supabase', durations: [15, 30, 60, 120, 240], stickers: STICKERS, inviteTtlMin: 120, limits: LIMITS, games: gameCatalog() }));

// ---- الهوية ----
R('POST', '/api/auth/register', async ({ body }) => {
  const d = { email: V.email(body.email), password: V.password(body.password), displayName: V.displayName(body.displayName) };
  const { data, error } = await sb.auth.signUp({ email: d.email, password: d.password, options: { data: { display_name: d.displayName }, emailRedirectTo: siteBase() } });
  if (error) throw error;
  // عندما يكون البريد مسجّلًا ومفعّل تأكيد البريد، يعيد Supabase مستخدمًا وهميًا بلا identities
  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) throw new ApiError('هذا البريد مسجّل بالفعل', 'email_taken');
  if (!data.session) return { needsConfirm: true, email: d.email };
  return bootstrap();
});
R('POST', '/api/auth/login', async ({ body }) => {
  const email = V.email(body.email);
  if (!body.password) throw new ApiError('أدخل كلمة المرور', 'validation');
  const { error } = await sb.auth.signInWithPassword({ email, password: String(body.password) });
  if (error) throw error;
  return bootstrap();
});
R('POST', '/api/auth/logout', async () => { await sb.auth.signOut(); return { ok: true }; });
R('POST', '/api/auth/forgot', async ({ body }) => {
  const email = V.email(body.email);
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: `${siteBase()}recovery.html` });
  if (error && !/not found/i.test(error.message)) throw error;
  return { ok: true };
});
R('GET', '/api/auth/me', async () => bootstrap());

// ---- الملف الشخصي والإعدادات ----
R('GET', '/api/profile', async () => full());
R('PATCH', '/api/profile', async ({ body }) => {
  const user = await authUser();
  const patch = {};
  if (body.displayName !== undefined) patch.display_name = V.displayName(body.displayName);
  if (body.bio !== undefined) patch.bio = V.bio(body.bio);
  if (Object.keys(patch).length) {
    const { error } = await sb.from('profiles').update(patch).eq('id', user.id);
    if (error) throw error;
  }
  return full();
});
R('PATCH', '/api/settings', async ({ body }) => {
  const user = await authUser();
  const patch = V.settingsPatch(body);
  if (Object.keys(patch).length) {
    const { error } = await sb.from('user_settings').update(patch).eq('user_id', user.id);
    if (error) throw error;
  }
  return full();
});
R('GET', '/api/settings/floating-buttons', async () => {
  const user = await authUser();
  const { data, error } = await sb.from('floating_button_preferences')
    .select('button_key,position_x,position_y').eq('user_id', user.id);
  if (error) throw error;
  return { positions: Object.fromEntries((data || []).map((row) => [row.button_key, { x: row.position_x, y: row.position_y }])) };
});
R('POST', '/api/settings/floating-buttons/reset', async () => {
  const user = await authUser();
  const { error } = await sb.from('floating_button_preferences').delete().eq('user_id', user.id);
  if (error) throw error;
  return { ok: true };
});
R('POST', '/api/settings/floating-buttons/:button', async ({ params, body }) => {
  const user = await authUser();
  if (!['chat', 'music'].includes(params.button)) throw new ApiError('زر غير صالح', 'validation');
  if (typeof body.x !== 'number' || typeof body.y !== 'number'
      || !Number.isFinite(body.x) || !Number.isFinite(body.y)
      || body.x < 0 || body.x > 1 || body.y < 0 || body.y > 1) {
    throw new ApiError('موضع الزر غير صالح', 'validation');
  }
  const { error } = await sb.from('floating_button_preferences').upsert({
    user_id: user.id, button_key: params.button, position_x: body.x, position_y: body.y,
  }, { onConflict: 'user_id,button_key' });
  if (error) throw error;
  return { ok: true };
});

async function setProfileImage(field, prefix, file, opts) {
  const user = await authUser();
  if (!(file instanceof Blob)) throw new ApiError('اختر صورة أولًا', 'bad_file');
  if (file.size > 25 * MB) throw new ApiError('الصورة كبيرة جدًا (الحد الأقصى 25 ميجابايت)', 'too_large');
  const head = await sniffBlob(file);
  if (!head || head.kind !== 'image') throw new ApiError('يُسمح بصور JPG أو PNG أو GIF أو WEBP فقط', 'bad_file');
  const blob = await compressImage(file, opts);
  if (blob.size > LIMITS.avatarMB * MB) throw new ApiError('حجم الصورة أكبر من المسموح', 'too_large');
  const path = `u/${user.id}/${prefix}-${uuid()}.jpg`;
  await putFile(path, blob, 'image/jpeg');
  const { data: old } = await sb.from('profiles').select(field).eq('id', user.id).maybeSingle();
  const { error } = await sb.from('profiles').update({ [field]: path }).eq('id', user.id);
  if (error) { await removeFiles([path]); throw error; }
  if (old?.[field]) await removeFiles([old[field]]);
  return full();
}
async function clearProfileImage(field) {
  const user = await authUser();
  const { data: old } = await sb.from('profiles').select(field).eq('id', user.id).maybeSingle();
  const { error } = await sb.from('profiles').update({ [field]: null }).eq('id', user.id);
  if (error) throw error;
  if (old?.[field]) await removeFiles([old[field]]);
  return full();
}
R('POST', '/api/profile/avatar', ({ body }) => setProfileImage('avatar_path', 'avatar', body.file, { max: 512, quality: 0.88, square: true }));
R('POST', '/api/profile/cover', ({ body }) => setProfileImage('cover_path', 'cover', body.file, { max: 1600, quality: 0.82 }));
R('POST', '/api/profile/avatar/remove', () => clearProfileImage('avatar_path'));
R('POST', '/api/profile/cover/remove', () => clearProfileImage('cover_path'));

// ---- مكتبة أسئلة المستخدم ----
const QUESTION_GAMES = ['quiz', 'trueFalse', 'whoKnows', 'completeSentence', 'guessWord', 'drawGuess'];
function questionInput(body = {}) {
  const gameKey = String(body.gameKey || '');
  const prompt = String(body.prompt || '').trim();
  const category = String(body.category || 'عام').trim();
  const difficulty = String(body.difficulty || 'medium');
  const options = Array.isArray(body.options) ? body.options.map((x) => String(x).trim()) : [];
  const correctIndex = body.correctIndex === null || body.correctIndex === '' ? null : Number(body.correctIndex);
  if (!QUESTION_GAMES.includes(gameKey)) throw new ApiError('نوع اللعبة غير صالح', 'validation');
  if (prompt.length < 2 || prompt.length > 180 || /[<>]/.test(prompt)) throw new ApiError('نص السؤال من حرفين إلى 180 حرفًا', 'validation');
  if (!category || category.length > 40 || /[<>]/.test(category)) throw new ApiError('التصنيف غير صالح', 'validation');
  if (!['easy', 'medium', 'hard'].includes(difficulty)) throw new ApiError('مستوى الصعوبة غير صالح', 'validation');
  if (['quiz', 'trueFalse', 'whoKnows'].includes(gameKey) && (options.length < 2 || options.length > 6 || options.some((x) => !x || x.length > 100 || /[<>]/.test(x)))) {
    throw new ApiError('أدخل من خيارين إلى ستة خيارات صالحة', 'validation');
  }
  if (gameKey === 'trueFalse' && options.length !== 2) throw new ApiError('صح أم خطأ تحتاج إلى خيارين فقط', 'validation');
  if (['completeSentence', 'guessWord', 'drawGuess'].includes(gameKey) && options.length) throw new ApiError('هذه اللعبة لا تحتاج خيارات', 'validation');
  if (['quiz', 'trueFalse'].includes(gameKey) && (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length)) {
    throw new ApiError('حدد الإجابة الصحيحة', 'validation');
  }
  if (gameKey === 'whoKnows' && correctIndex !== null) throw new ApiError('لعبة من يعرف الآخر لا تستخدم إجابة صحيحة', 'validation');
  return { game_key: gameKey, prompt, category, difficulty, options, correct_index: correctIndex, shared: body.shared !== false };
}
R('GET', '/api/questions', async () => {
  const user = await authUser();
  const { data, error } = await sb.from('game_questions').select('*').eq('owner_id', user.id).order('created_at', { ascending: false });
  if (error) throw error;
  return { questions: data || [] };
});
R('POST', '/api/questions', async ({ body }) => {
  const user = await authUser();
  const { data, error } = await sb.from('game_questions').insert({ owner_id: user.id, ...questionInput(body) }).select().single();
  if (error) throw error;
  return { question: data };
});
R('PATCH', '/api/questions/:id', async ({ params, body }) => {
  const user = await authUser();
  const { data, error } = await sb.from('game_questions').update(questionInput(body)).eq('id', params.id).eq('owner_id', user.id).select().maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError('السؤال غير موجود أو لا تملكه', 'not_found', 404);
  return { question: data };
});
R('POST', '/api/questions/:id/delete', async ({ params }) => {
  const user = await authUser();
  const { data, error } = await sb.from('game_questions').delete().eq('id', params.id).eq('owner_id', user.id).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError('السؤال غير موجود أو لا تملكه', 'not_found', 404);
  return { ok: true };
});
R('POST', '/api/solo-results', async ({ body }) => {
  const gameKey = String(body.gameKey || '');
  const score = Number(body.score);
  const maxScore = Number(body.maxScore);
  const resultId = await rpc('record_solo_game', {
    p_game: gameKey, p_score: score, p_max: maxScore, p_details: body.details || {},
    p_duration: Math.max(0, Math.round(Number(body.durationMs) || 0)), p_request: String(body.requestId || uuid()),
  });
  return { id: resultId };
});

// ---- الجلسات ----
R('POST', '/api/sessions', async ({ body }) => {
  const s = await rpc('create_session', { p_duration: Number(body.durationMin) });
  return { session: await sessionDto(s, { email: (await authUser()).email }) };
});
R('POST', '/api/sessions/join', async ({ body }) => {
  const code = V.inviteCode(body.code);
  const r = await rpc('join_session', { p_code: code });
  switch (r.status) {
    case 'invalid': throw new ApiError('كود الدعوة غير صحيح', 'invalid_code', 404);
    case 'expired': throw new ApiError('انتهت صلاحية هذا الكود', 'expired_code');
    case 'full': throw new ApiError('هذا الكود مستخدم بالفعل ولا يمكن الانضمام به', 'code_unavailable', 403);
    case 'own': throw new ApiError('هذا كود جلستك؛ أرسله للطرف الآخر ليدخل', 'own_code');
    case 'busy': throw new ApiError('أنت في جلسة أخرى نشطة. أنهِها أولًا', 'busy', 409);
    default: break;
  }
  return { session: await sessionOf(r.sessionId) };
});
R('GET', '/api/sessions/current', async () => {
  const s = await rpc('current_session');
  return { session: await sessionDto(s, { email: (await authUser()).email }) };
});
R('POST', '/api/sessions/:id/end', async ({ params }) => {
  await rpc('end_session', { p_session: params.id });
  bus.emit('backend:ended', { sessionId: params.id, reason: 'ended_by_user' });
  return { ok: true };
});

// ---- الشات (القراءة والرفع؛ الإرسال والحضور في realtime.js) ----
R('GET', '/api/sessions/:id/messages', async ({ params }) => {
  if (!(await activeSessionOnly(params.id))) return { messages: [] };
  const { data, error } = await sb.from('messages').select('*').eq('session_id', params.id).order('created_at', { ascending: false }).limit(300);
  if (error) throw error;
  const rows = (data || []).reverse();
  rows.forEach((m) => firstTime(m.id));
  return { messages: await messageDtos(rows) };
});
R('GET', '/api/sessions/:id/music', async ({ params }) => {
  if (!(await activeSessionOnly(params.id))) return { messages: [] };
  const { data, error } = await sb.from('messages').select('*').eq('session_id', params.id).eq('kind', 'audio').is('deleted_at', null).order('created_at', { ascending: false }).limit(100);
  if (error) throw error;
  return { messages: await messageDtos(data || []) };
});
R('POST', '/api/sessions/:id/upload', async ({ params, body }) => {
  const file = body.file;
  if (!(file instanceof Blob)) throw new ApiError('اختر ملفًا أولًا', 'bad_file');
  const head = await sniffBlob(file);
  if (!head) throw new ApiError('نوع الملف غير مدعوم (صور أو تسجيلات صوتية فقط)', 'bad_file');
  let blob = file; let { mime, ext } = head;
  if (head.kind === 'image' && head.mime !== 'image/gif') { blob = await compressImage(file, { max: 1600, quality: 0.82 }); mime = 'image/jpeg'; ext = 'jpg'; }
  const limit = (head.kind === 'image' ? LIMITS.imageMB : LIMITS.audioMB) * MB;
  if (blob.size > limit) throw new ApiError('حجم الملف أكبر من المسموح', 'too_large');
  const path = `s/${params.id}/${uuid()}.${ext}`;
  await putFile(path, blob, mime, head.kind === 'audio' ? body.onProgress : undefined);
  const fileName = head.kind === 'audio'
    ? String(body.fileName || '').replace(/[\\/\u0000-\u001f]/g, '').trim().slice(0, 120)
    : '';
  const replyTo = typeof body.replyTo === 'string' && /^[0-9a-f-]{36}$/.test(body.replyTo) ? body.replyTo : null;
  let row;
  try { row = await rpc('send_attachment', { p_session: params.id, p_kind: head.kind, p_path: path, p_mime: mime, p_size: blob.size, p_reply: replyTo, p_body: fileName }); } catch (e) { await removeFiles([path]); throw e; }
  const dto = await messageDtoOne(row);
  if (firstTime(dto.id)) bus.emit('chat:message', dto);
  return { message: dto };
});

// ---- حفظ الرسومات ----
R('POST', '/api/sessions/:id/drawings', async ({ params, body }) => {
  const file = body.file;
  const head = file instanceof Blob ? await sniffBlob(file) : null;
  if (!head || head.kind !== 'image') throw new ApiError('صورة غير صالحة', 'bad_file');
  let blob = file; let { mime, ext } = head;
  if (blob.size > LIMITS.drawingMB * MB) { blob = await compressImage(file, { max: 1400, quality: 0.8 }); mime = 'image/jpeg'; ext = 'jpg'; }
  const path = `s/${params.id}/draw-${uuid()}.${ext}`;
  await putFile(path, blob, mime);
  let row;
  try { row = await rpc('add_drawing', { p_session: params.id, p_game: String(body.game || ''), p_path: path }); } catch (e) { await removeFiles([path]); throw e; }
  return { drawing: { id: row.id, url: await signedUrl(path) } };
});
R('GET', '/api/sessions/:id/drawings', async ({ params }) => {
  if (!(await activeSessionOnly(params.id))) return { drawings: [] };
  const { data, error } = await sb.from('drawings').select('*').eq('session_id', params.id).order('created_at', { ascending: false });
  if (error) throw error;
  const urls = await signedUrlsMap((data || []).map((d) => d.path));
  return { drawings: (data || []).map((d) => ({ id: d.id, url: urls.get(d.path) || null, userId: d.user_id, createdAt: d.created_at })).filter((d) => d.url) };
});

// ---- بطاقات الحب ----
R('POST', '/api/sessions/:id/cards', async ({ params, body }) => {
  const d = V.card(body);
  const requestId = typeof body.requestId === 'string' && /^[0-9a-f-]{36}$/i.test(body.requestId) ? body.requestId : uuid();
  const row = await rpc('send_card', { p_session: params.id, p_template: d.template, p_message: d.message, p_style: d.style, p_request: requestId });
  return { card: cardDto(row) };
});
R('GET', '/api/sessions/:id/cards', async ({ params }) => {
  if (!(await activeSessionOnly(params.id))) return { cards: [] };
  const { data, error } = await sb.from('love_cards').select('*').eq('session_id', params.id).order('created_at', { ascending: false }).limit(100);
  if (error) throw error;
  return { cards: (data || []).map(cardDto) };
});
R('POST', '/api/sessions/:id/cards/:cid/open', async ({ params }) => ({ card: cardDto(await rpc('open_card', { p_id: params.cid })) }));

// ---- الهدايا (مجانية) ----
R('GET', '/api/gifts', async () => {
  const user = await authUser();
  const [catalog, inv, st] = await Promise.all([
    giftCatalog(),
    sb.from('user_gifts').select('*').eq('receiver_id', user.id).order('created_at', { ascending: false }).limit(200),
    sb.from('user_settings').select('equipped').eq('user_id', user.id).maybeSingle(),
  ]);
  if (inv.error) throw inv.error;
  return {
    catalog: catalog.map((g) => ({ id: g.id, name: g.name, kind: g.kind, description: g.description, art: g.art, effect: g.effect })),
    inventory: (inv.data || []).map((g) => ({ id: g.id, giftId: g.gift_id, senderId: g.sender_id, createdAt: g.created_at })),
    equipped: st.data?.equipped || {},
  };
});
R('POST', '/api/sessions/:id/gifts', async ({ params, body }) => {
  if (!body.giftId) throw new ApiError('اختر هدية', 'validation');
  const requestId = typeof body.requestId === 'string' && /^[0-9a-f-]{36}$/i.test(body.requestId) ? body.requestId : uuid();
  return { ok: true, gift: await rpc('send_gift', { p_session: params.id, p_gift: String(body.giftId), p_request: requestId }) };
});
R('POST', '/api/gifts/equip', async ({ body }) => ({ equipped: await rpc('equip_gift', { p_gift: body.giftId ?? null, p_kind: String(body.kind) }) }));

// ---- الألعاب (القراءة) ----
R('GET', '/api/games', async () => ({ games: gameCatalog() }));
R('GET', '/api/games/results', async () => {
  const user = await authUser();
  const { data, error } = await sb.from('game_results').select('*').order('created_at', { ascending: false }).limit(500);
  if (error) throw error;
  const rows = data || [];
  const stats = { played: rows.length, wins: 0, losses: 0, draws: 0, byGame: {} };
  for (const r of rows) {
    const g = (stats.byGame[r.game_key] ||= { played: 0, wins: 0 });
    g.played++;
    if (!r.winner_id) stats.draws++; else if (r.winner_id === user.id) { stats.wins++; g.wins++; } else stats.losses++;
  }
  return { results: rows.slice(0, 30).map((x) => ({ id: x.id, game: x.game_key, won: x.winner_id === user.id, draw: !x.winner_id, scores: x.scores, players: [x.player_a, x.player_b], createdAt: x.created_at })), stats };
});

// ---- الإشعارات ----
R('GET', '/api/notifications', async () => {
  const { data, error } = await sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(60);
  if (error) throw error;
  return { notifications: (data || []).map(notificationDto) };
});
R('POST', '/api/notifications/read', async () => {
  const user = await authUser();
  const { error } = await sb.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', user.id).is('read_at', null);
  if (error) throw error;
  return { ok: true };
});
