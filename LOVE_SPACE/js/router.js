// راوتر hash بسيط. كل صفحة: { mount(el, params) -> { destroy?, update?(params) } }
import { S } from './state.js';
const routes = [];
let current = null; // { key, inst }
export const route = (pattern, loader, opts = {}) => routes.push({ re: new RegExp(`^${pattern.replace(/:\w+/g, '([^/]+)')}$`), names: [...pattern.matchAll(/:(\w+)/g)].map((m) => m[1]), loader, ...opts });
export const go = (path) => { if (location.hash === `#${path}`) render(); else location.hash = path; };

export async function render() {
  const app = document.getElementById('app');
  const path = (location.hash.replace(/^#/, '') || '/').split('?')[0];
  const r = routes.find((x) => x.re.test(path));
  if (!r) return go('/');
  const params = {};
  const m = r.re.exec(path);
  r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
  if (r.auth && !S.user) return go('/login');
  if (r.guest && S.user) return go('/home');
  if (r.needSession && !S.session) return go('/home');
  const key = r.key || path;
  if (current && current.key === key && current.inst?.update) return current.inst.update(params);
  current?.inst?.destroy?.();
  app.innerHTML = '';
  const mod = await r.loader();
  const host = document.createElement('div'); // حاوية جديدة لكل صفحة: لا تتراكم مستمعات الأحداث
  app.appendChild(host);
  const inst = (await mod.mount(host, params)) || {};
  current = { key, inst };
  window.scrollTo(0, 0);
}
export const startRouter = () => { addEventListener('hashchange', render); return render(); };
