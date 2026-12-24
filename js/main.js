// نقطة بدء الواجهة: الإعدادات، الجلسة، الثيم، الاتصال، ثم الراوتر
import { S } from './state.js';
import { api } from './api.js';
import { route, startRouter, go } from './router.js';
import { initThemeFromStorage, applyTheme, applyPerf } from './theme.js';
import { setLang } from './i18n.js';
import { connectSocket } from './socket.js';
import { toast, html } from './lib/dom.js';
import { configured, sb } from './backend/supa.js';
import './invites.js';

initThemeFromStorage();

export function applyUserSettings(settings) {
  S.settings = settings;
  applyPerf(settings.perf_mode);
  applyTheme(settings.theme);
  setLang(settings.language || 'ar');
}
export function setBootstrap(b) {
  S.user = b.user; S.session = b.session; S.unread = b.unread ?? S.unread;
  applyUserSettings(b.settings);
}

function setupScreen() {
  document.getElementById('app').innerHTML = html`<div class="auth-wrap"><div class="card auth-card" style="max-width:640px">
    <h1 class="h2 center">يلزم ضبط Supabase أولًا</h1>
    <p class="muted" style="margin:10px 0">لم تُضبط بيانات الاتصال بعد. افتح الملف <b dir="ltr">js/config.js</b> وضع فيه <b dir="ltr">SUPABASE_URL</b> و<b dir="ltr">SUPABASE_ANON_KEY</b>، ثم نفّذ <b dir="ltr">supabase/schema.sql</b> في SQL Editor. التفاصيل الكاملة في README.md.</p></div></div>`.s;
}

async function boot() {
  document.documentElement.dataset.base = '1';
  if (!configured || !sb) { setupScreen(); return; }
  try { S.config = await api.get('/api/config'); } catch { /* يعاد المحاولة عند أول طلب */ }
  try { document.body.insertAdjacentHTML('afterbegin', await (await fetch('assets/icons.svg')).text()); } catch { /* الأيقونات اختيارية */ }
  // روابط التأكيد/الاستعادة من Supabase تضيف #access_token... فنعيد الهاش لمسار صالح
  if (/access_token=|type=(signup|recovery|magiclink|email)/.test(location.hash) && !location.hash.startsWith('#/')) { await new Promise((r) => setTimeout(r, 400)); history.replaceState(null, '', location.pathname + location.search + '#/'); }
  try { setBootstrap(await api.get('/api/auth/me')); connectSocket(); } catch { S.user = null; }

  const L = (p) => () => import(p);
  route('/', L('./pages/landing.js'), { guest: true });
  route('/login', L('./pages/login.js'), { guest: true });
  route('/register', L('./pages/register.js'), { guest: true });
  route('/forgot', L('./pages/forgot.js'), { guest: true });
  route('/home', L('./pages/home.js'), { auth: true });
  route('/create', L('./pages/create.js'), { auth: true });
  route('/join', L('./pages/join.js'), { auth: true });
  route('/space', L('./pages/space.js'), { auth: true, needSession: true, key: 'space' });
  route('/space/:tab', L('./pages/space.js'), { auth: true, needSession: true, key: 'space' });
  route('/profile', L('./pages/profile.js'), { auth: true });
  route('/solo', L('./pages/soloGames.js'), { auth: true });
  route('/questions', L('./pages/questions.js'), { auth: true });
  route('/settings', L('./pages/settings.js'), { auth: true });
  route('/notifications', L('./pages/notifications.js'), { auth: true });
  await startRouter();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
addEventListener('unhandledrejection', (e) => { console.error(e.reason); if (e.reason?.message) toast(e.reason.message, 'bad'); });
boot();
