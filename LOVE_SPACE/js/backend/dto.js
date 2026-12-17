// تحويل صفوف قاعدة البيانات إلى الكائنات التي تتوقعها الواجهة.
import { sb } from './supa.js';
import { signedUrl, signedUrlsMap } from './media.js';

let catalog = null;
export async function giftCatalog() {
  if (!catalog) {
    const { data, error } = await sb.from('gifts').select('*').order('sort');
    if (error) throw error;
    catalog = data || [];
  }
  return catalog;
}
const KINDS = ['frame', 'badge', 'background', 'effect'];

export async function equippedView(equipped = {}) {
  const byId = new Map((await giftCatalog()).map((g) => [g.id, g]));
  const out = {};
  for (const k of KINDS) {
    const g = equipped?.[k] && byId.get(equipped[k]);
    if (g) out[k] = { id: g.id, art: g.art, name: g.name, effect: g.effect };
  }
  return out;
}

export async function profileDto(pj, extra = {}) {
  if (!pj) return null;
  const [avatarUrl, coverUrl, equipped] = await Promise.all([signedUrl(pj.avatarPath), signedUrl(pj.coverPath), equippedView(pj.equipped)]);
  const { avatarPath, coverPath, equipped: _e, ...rest } = pj;
  return { ...rest, avatarUrl, coverUrl, equipped, ...extra };
}

export async function sessionDto(sj, { email } = {}) {
  if (!sj) return null;
  const [me, partner] = await Promise.all([profileDto(sj.me, { email }), sj.partner ? profileDto(sj.partner, { online: false }) : null]);
  return { ...sj, me, partner };
}

export async function messageDtos(rows) {
  const urls = await signedUrlsMap(rows.filter((m) => m.att_path && !m.deleted_at).map((m) => m.att_path));
  return rows.map((m) => messageDto(m, urls));
}
export function messageDto(m, urls) {
  const deleted = !!m.deleted_at;
  return {
    id: m.id, sessionId: m.session_id, senderId: m.sender_id, kind: m.kind,
    body: deleted ? '' : m.body, replyTo: m.reply_to, createdAt: m.created_at, readAt: m.read_at, deleted,
    attachment: m.att_path && !deleted ? { url: urls?.get(m.att_path) || null, mime: m.att_mime } : null,
  };
}
export async function messageDtoOne(m) {
  const url = m.att_path && !m.deleted_at ? await signedUrl(m.att_path) : null;
  return messageDto(m, new Map(m.att_path ? [[m.att_path, url]] : []));
}

export const cardDto = (c) => ({ id: c.id, senderId: c.sender_id, receiverId: c.receiver_id, template: c.template, message: c.message, style: c.style, createdAt: c.created_at, openedAt: c.opened_at });
export const notificationDto = (n) => ({ id: n.id, type: n.type, title: n.title, body: n.body, data: n.data, createdAt: n.created_at, read: !!n.read_at });
export const settingsDto = (s) => ({ theme: s.theme, perf_mode: s.perf_mode, language: s.language, sound: s.sound, privacy: s.privacy, equipped: s.equipped });

// منع تكرار عرض الرسالة نفسها (وصلت من استجابة الإرسال ومن Realtime)
const seen = new Set();
export function firstTime(id) {
  if (seen.has(id)) return false;
  seen.add(id);
  if (seen.size > 800) seen.delete(seen.values().next().value);
  return true;
}
