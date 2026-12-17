// تحقق من المدخلات في المتصفح (قبل الإرسال). القيود نفسها مفروضة أيضًا في قاعدة البيانات.
import { ApiError } from './errors.js';

const bad = (m) => { throw new ApiError(m, 'validation', 400); };
const noAngle = (s) => !/[<>]/.test(s);

export function email(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) || s.length > 120) bad('بريد إلكتروني غير صالح');
  return s;
}
export function password(v) {
  const s = String(v ?? '');
  if (s.length < 8) bad('كلمة المرور 8 أحرف على الأقل');
  if (s.length > 100) bad('كلمة المرور طويلة جدًا');
  if (!/[A-Za-z\u0600-\u06FF]/.test(s) || !/\d/.test(s)) bad('كلمة المرور يجب أن تحتوي حروفًا وأرقامًا');
  return s;
}
export function displayName(v) {
  const s = String(v ?? '').trim();
  if (s.length < 2) bad('الاسم حرفان على الأقل');
  if (s.length > 30) bad('الاسم 30 حرفًا كحد أقصى');
  if (!noAngle(s)) bad('الاسم يحتوي رموزًا غير مسموحة');
  return s;
}
export function bio(v) {
  const s = String(v ?? '').trim();
  if (s.length > 200) bad('النبذة 200 حرف كحد أقصى');
  if (!noAngle(s)) bad('رموز غير مسموحة');
  return s;
}
export function inviteCode(v) {
  const c = String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length !== 8) throw new ApiError('كود الدعوة غير صحيح', 'invalid_code', 404);
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}
const TEMPLATES = ['romance', 'sunset', 'galaxy', 'garden', 'gold', 'ocean'];
const FONTS = ['classic', 'modern', 'hand'];
const ORNAMENTS = ['hearts', 'stars', 'petals', 'none'];
export function card(d = {}) {
  if (!TEMPLATES.includes(d.template)) bad('قالب البطاقة غير معروف');
  const message = String(d.message ?? '').trim();
  if (!message) bad('اكتب رسالة البطاقة');
  if (message.length > 240) bad('رسالة البطاقة 240 حرفًا كحد أقصى');
  const st = d.style || {};
  return {
    template: d.template, message,
    style: {
      font: FONTS.includes(st.font) ? st.font : 'classic',
      color: /^#[0-9a-fA-F]{6}$/.test(st.color) ? st.color : '#ffffff',
      ornament: ORNAMENTS.includes(st.ornament) ? st.ornament : 'hearts',
    },
  };
}
export function settingsPatch(d = {}) {
  const out = {};
  if (d.theme !== undefined) { if (!['midnight', 'galaxy', 'rose', 'ocean', 'emerald', 'pearl'].includes(d.theme)) bad('ثيم غير معروف'); out.theme = d.theme; }
  if (d.perf_mode !== undefined) { if (!['auto', 'ultra', 'balanced', 'lite'].includes(d.perf_mode)) bad('وضع أداء غير معروف'); out.perf_mode = d.perf_mode; }
  if (d.language !== undefined) { if (!['ar', 'en'].includes(d.language)) bad('لغة غير مدعومة'); out.language = d.language; }
  if (d.sound !== undefined) { if (d.sound !== 0 && d.sound !== 1) bad('قيمة الصوت غير صالحة'); out.sound = d.sound; }
  if (d.privacy !== undefined) {
    const p = d.privacy || {};
    out.privacy = { show_bio: p.show_bio !== false, show_stats: p.show_stats !== false, show_achievements: p.show_achievements !== false };
  }
  return out;
}
