// صفحة استعادة كلمة المرور: Supabase يضع جلسة مؤقتة من رابط البريد، ثم نغيّر كلمة المرور مباشرة.
import { sb, configured } from './backend/supa.js';
import { password as checkPassword } from './backend/validate.js';
import { toApiError } from './backend/errors.js';

const err = document.getElementById('e');
const form = document.getElementById('f');
let ready = false;
if (!configured || !sb) err.textContent = 'لم يُضبط Supabase في js/config.js';
else {
  sb.auth.onAuthStateChange((ev, session) => { if (session && (ev === 'PASSWORD_RECOVERY' || ev === 'SIGNED_IN')) ready = true; });
  setTimeout(async () => { const { data } = await sb.auth.getSession(); if (data?.session) ready = true; else if (!ready) err.textContent = 'رابط الاستعادة غير صالح أو منتهي. اطلب رابطًا جديدًا'; }, 1200);
}
form.addEventListener('submit', async (ev) => {
  ev.preventDefault(); err.textContent = '';
  try {
    if (!sb) return;
    if (!ready) { const { data } = await sb.auth.getSession(); if (!data?.session) throw new Error('رابط الاستعادة غير صالح أو منتهي'); }
    const pw = checkPassword(document.getElementById('p').value);
    const { error } = await sb.auth.updateUser({ password: pw });
    if (error) throw error;
    await sb.auth.signOut();
    location.href = './#/login';
  } catch (e) { err.textContent = e.message && !e.code ? e.message : toApiError(e).message; }
});
