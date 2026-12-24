// المساحة الخاصة: تحتفظ بالشات حيًّا بينما تتبدل الألسنة (نظرة عامة، ألعاب، بطاقات، هدايا)
import { S, bus } from '../state.js';
import { api } from '../api.js';
import { html, icon, avatar, nameWithBadge, toast, confirmBox, on } from '../lib/dom.js';
import { shell } from '../shell.js';
import { createChat } from '../chat.js';
import { startCountdown } from '../lib/countdown.js';
import { go } from '../router.js';
import { t } from '../i18n.js';

const TABS = [
  { id: 'overview', label: 'نظرة عامة', icon: 'heart', load: () => import('./overview.js') },
  { id: 'games', label: 'الألعاب', icon: 'gamepad', load: () => import('./gamesLibrary.js') },
  { id: 'cards', label: 'بطاقات الحب', icon: 'mail', load: () => import('./cards.js') },
  { id: 'gifts', label: 'الهدايا', icon: 'gift', load: () => import('./gifts.js') },
  { id: 'music', label: 'الموسيقى', icon: 'music', load: () => import('./music.js') },
];

export function mount(el, params) {
  const s = S.session;
  if (s.status !== 'active') { go('/create'); return {}; }
  const p = s.partner;
  el.innerHTML = shell('space', html`
    <div class="space">
      <div class="space-head">
        <div class="partner-pill" id="pill"></div>
        <span class="countdown" id="cd" title="الوقت المتبقي">${icon('clock')}<span id="cdt">--:--</span></span>
        <span class="spacer"></span>
        <button class="btn btn-sm btn-danger" data-end>${icon('logout')} إنهاء الجلسة</button>
      </div>
      <div class="space-body"><div class="tabs" id="tabs">${TABS.map((tab) => html`<a class="tab" data-tab="${tab.id}" href="#/space/${tab.id}">${icon(tab.icon)}${t(tab.label)}</a>`)}</div><div id="body"></div></div>
      <aside class="chat-panel glass" id="chat" aria-label="الشات"></aside>
      <button class="btn btn-primary btn-icon chat-fab" id="fab" aria-label="فتح الشات">${icon('chat')}<span class="badge" id="fabbadge" hidden>0</span></button>
    </div>`, { wide: true }).s;

  const paintPill = () => { const pp = S.session?.partner; if (pp) el.querySelector('#pill').innerHTML = html`${avatar(pp, { size: 'sm' })}<b>${nameWithBadge(pp)}</b><span class="hint">${pp.online ? 'متصل' : 'غير متصل'}</span>`.s; };
  paintPill();
  const stopCd = startCountdown(el.querySelector('#cdt'), s.expiresAt, { onWarn: (m) => toast(m), onEnd: () => toast('انتهى الوقت...') });
  const cdEl = el.querySelector('#cd');
  const syncCd = setInterval(() => { const t = el.querySelector('#cdt'); if (t) { cdEl.className = `countdown ${t.className}`; } }, 1000);

  const chat = createChat(el.querySelector('#chat'), s);
  const host = el.querySelector('#chat');
  const fab = el.querySelector('#fab'); const badge = el.querySelector('#fabbadge');
  let drag = null; let moved = false; let suppressClickTimer = 0;
  const placeFab = (x, y) => {
    const r = fab.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, innerWidth - r.width - 8));
    const top = Math.max(8, Math.min(y, innerHeight - r.height - 8));
    Object.assign(fab.style, { left: `${left}px`, top: `${top}px`, right: 'auto', bottom: 'auto', insetInlineStart: 'auto', insetInlineEnd: 'auto' });
    return { x: left, y: top };
  };
  try {
    const saved = JSON.parse(localStorage.getItem('ls_chat_fab_position') || 'null');
    if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) placeFab(saved.x, saved.y);
  } catch { /* يستخدم الموضع الافتراضي عند تعذر التخزين */ }
  const pointerDown = (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    const r = fab.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: r.left, top: r.top };
    moved = false;
    fab.setPointerCapture?.(event.pointerId);
  };
  const pointerMove = (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x; const dy = event.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 6) return;
    moved = true;
    fab.classList.add('dragging');
    placeFab(drag.left + dx, drag.top + dy);
  };
  const pointerUp = (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    if (moved) {
      const r = fab.getBoundingClientRect();
      const position = placeFab(r.left, r.top);
      try { localStorage.setItem('ls_chat_fab_position', JSON.stringify(position)); } catch { /* يظل الزر قابلًا للتحريك */ }
      clearTimeout(suppressClickTimer);
      suppressClickTimer = setTimeout(() => { moved = false; suppressClickTimer = 0; }, 350);
    }
    drag = null;
    fab.classList.remove('dragging');
  };
  const resizeFab = () => {
    if (fab.style.left) {
      const r = fab.getBoundingClientRect();
      placeFab(r.left, r.top);
    }
  };
  fab.addEventListener('pointerdown', pointerDown);
  fab.addEventListener('pointermove', pointerMove);
  fab.addEventListener('pointerup', pointerUp);
  fab.addEventListener('pointercancel', pointerUp);
  addEventListener('resize', resizeFab);
  fab.addEventListener('click', (event) => {
    if (moved) { event.preventDefault(); event.stopImmediatePropagation(); moved = false; clearTimeout(suppressClickTimer); suppressClickTimer = 0; return; }
    chat.toggle();
  });
  host.addEventListener('unread', (e) => { badge.textContent = e.detail; badge.hidden = !e.detail; });
  host.addEventListener('toggle-open', () => chat.markSeen());

  let sub = null; let curTab = null; let seq = 0; let destroyed = false;
  async function showTab(tab) {
    if (destroyed) return;
    if (tab === 'chat') { chat.open(); tab = curTab || 'overview'; }
    if (!TABS.some((t) => t.id === tab) && tab !== 'play') tab = 'overview';
    if (tab === curTab) return;
    const mine = ++seq;
    sub?.destroy?.(); sub = null; curTab = tab;
    el.querySelectorAll('[data-tab]').forEach((a) => a.classList.toggle('active', a.dataset.tab === (tab === 'play' ? 'games' : tab)));
    const body = el.querySelector('#body');
    body.innerHTML = '<div class="spinner"></div>';
    const mod = tab === 'play' ? await import('./gameScreen.js') : await TABS.find((t) => t.id === tab).load();
    if (destroyed || mine !== seq) return;
    body.innerHTML = '';
    const host = document.createElement('div'); // حاوية جديدة لكل تبويب حتى لا تتراكم مستمعات الأحداث
    body.appendChild(host);
    const mounted = (await mod.mount(host, { session: S.session })) || {};
    if (destroyed || mine !== seq) { mounted.destroy?.(); return; }
    sub = mounted;
  }
  showTab(params.tab || 'overview');

  on(el, 'click', '[data-end]', async () => {
    if (!(await confirmBox('إنهاء الجلسة؟', 'سيُغلق الكود وتُحذف الرسائل والصور والرسومات المؤقتة للطرفين.', { ok: 'إنهاء الجلسة', danger: true }))) return;
    try { await api.post(`/api/sessions/${S.session.id}/end`); } catch (e) { toast(e.message, 'bad'); }
  });
  const offs = [bus.on('presence', paintPill), bus.on('session', paintPill)];
  return {
    update: (pr) => showTab(pr.tab || 'overview'),
    destroy() {
      destroyed = true; seq++;
      stopCd(); clearInterval(syncCd); clearTimeout(suppressClickTimer); chat.destroy(); sub?.destroy?.(); offs.forEach((o) => o());
      fab.removeEventListener('pointerdown', pointerDown); fab.removeEventListener('pointermove', pointerMove);
      fab.removeEventListener('pointerup', pointerUp); fab.removeEventListener('pointercancel', pointerUp);
      removeEventListener('resize', resizeFab);
    },
  };
}
