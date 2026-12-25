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
        <button class="btn btn-sm" data-reset-fabs type="button" title="إعادة الأزرار العائمة إلى مواضعها الافتراضية">${icon('settings')} مواضع الأزرار</button>
        <button class="btn btn-sm btn-danger" data-end>${icon('logout')} إنهاء الجلسة</button>
      </div>
      <div class="space-body"><div class="tabs" id="tabs">${TABS.map((tab) => html`<a class="tab" data-tab="${tab.id}" href="#/space/${tab.id}">${icon(tab.icon)}${t(tab.label)}</a>`)}</div><div id="body"></div></div>
      <aside class="chat-panel glass" id="chat" aria-label="الشات"></aside>
      <button class="btn btn-primary btn-icon floating-btn chat-fab" id="fab" type="button" aria-label="فتح الشات">${icon('chat')}<span class="badge" id="fabbadge" hidden>0</span></button>
      <button class="btn btn-primary btn-icon floating-btn music-fab" id="music-fab" type="button" aria-label="فتح مشغل الموسيقى">${icon('music')}</button>
    </div>`, { wide: true }).s;

  const paintPill = () => { const pp = S.session?.partner; if (pp) el.querySelector('#pill').innerHTML = html`${avatar(pp, { size: 'sm' })}<b>${nameWithBadge(pp)}</b><span class="hint">${pp.online ? 'متصل' : 'غير متصل'}</span>`.s; };
  paintPill();
  const stopCd = startCountdown(el.querySelector('#cdt'), s.expiresAt, { onWarn: (m) => toast(m), onEnd: () => toast('انتهى الوقت...') });
  const cdEl = el.querySelector('#cd');
  const syncCd = setInterval(() => { const t = el.querySelector('#cdt'); if (t) { cdEl.className = `countdown ${t.className}`; } }, 1000);

  const chat = createChat(el.querySelector('#chat'), s);
  const host = el.querySelector('#chat');
  const fab = el.querySelector('#fab'); const musicFab = el.querySelector('#music-fab'); const badge = el.querySelector('#fabbadge');
  const margin = () => {
    const safeBottom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-b')) || 0;
    return matchMedia('(max-width: 999px)').matches ? 92 + safeBottom : 12 + safeBottom;
  };
  const bounds = (button) => {
    const r = button.getBoundingClientRect();
    const styles = getComputedStyle(document.documentElement);
    const minX = 8 + (parseFloat(styles.getPropertyValue('--safe-l')) || 0);
    const minY = 8 + (parseFloat(styles.getPropertyValue('--safe-t')) || 0);
    const maxX = Math.max(minX, innerWidth - r.width - 8 - (parseFloat(styles.getPropertyValue('--safe-r')) || 0));
    const maxY = Math.max(minY, innerHeight - r.height - margin());
    return { width: r.width, height: r.height, minX, maxX, minY, maxY };
  };
  const normalized = (button) => {
    const r = button.getBoundingClientRect(); const b = bounds(button);
    return {
      x: Math.max(0, Math.min(1, (r.left - b.minX) / (b.maxX - b.minX || 1))),
      y: Math.max(0, Math.min(1, (r.top - b.minY) / (b.maxY - b.minY || 1))),
    };
  };
  const placeFab = (button, x, y, other) => {
    const b = bounds(button);
    let left = Math.max(b.minX, Math.min(x, b.maxX)); let top = Math.max(b.minY, Math.min(y, b.maxY));
    if (other) {
      const o = other.getBoundingClientRect();
      const overlaps = (a, c) => a.x < c.right + 10 && a.x + b.width + 10 > c.left && a.y < c.bottom + 10 && a.y + b.height + 10 > c.top;
      if (overlaps({ x: left, y: top }, o)) {
        const options = [
          { x: left, y: o.top - b.height - 12 },
          { x: left, y: o.bottom + 12 },
          { x: o.left - b.width - 12, y: top },
          { x: o.right + 12, y: top },
        ].filter((p) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY);
        const free = options.find((p) => !overlaps(p, o));
        if (free) { left = free.x; top = free.y; }
      }
    }
    Object.assign(button.style, { left: `${left}px`, top: `${top}px`, right: 'auto', bottom: 'auto', insetInlineStart: 'auto', insetInlineEnd: 'auto' });
    return { x: left, y: top };
  };
  const dragCleanups = [];
  const savedPositions = new Map();
  const localPositionKey = (key) => `ls_fab_${key}`;
  const readLocalPosition = (key) => {
    try {
      const value = JSON.parse(localStorage.getItem(localPositionKey(key)) || 'null');
      return value && Number.isFinite(value.x) && Number.isFinite(value.y)
        ? { x: Math.max(0, Math.min(1, value.x)), y: Math.max(0, Math.min(1, value.y)) }
        : null;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      toast(error.message, 'bad');
      return null;
    }
  };
  const saveLocalPosition = (key, position) => {
    try { localStorage.setItem(localPositionKey(key), JSON.stringify(position)); }
    catch (error) { toast(error.message, 'bad'); }
  };
  const applyPosition = (button, key, position, other) => {
    savedPositions.set(key, position);
    const b = bounds(button);
    placeFab(button, b.minX + position.x * (b.maxX - b.minX), b.minY + position.y * (b.maxY - b.minY), other);
  };
  function makeDraggable(button, key, activate, other) {
    let drag = null; let didMove = false; let suppressClick = false; let suppressTimer = 0;
    const pointerDown = (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      const r = button.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: r.left, top: r.top };
      didMove = false;
      button.setPointerCapture?.(event.pointerId);
    };
    const pointerMove = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x; const dy = event.clientY - drag.y;
      if (!didMove && Math.hypot(dx, dy) < 7) return;
      didMove = true;
      event.preventDefault();
      button.classList.add('dragging');
      placeFab(button, drag.left + dx, drag.top + dy, other);
    };
    const pointerUp = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      if (didMove) {
        placeFab(button, button.getBoundingClientRect().left, button.getBoundingClientRect().top, other);
        clearTimeout(suppressTimer);
        suppressClick = true;
        suppressTimer = setTimeout(() => { suppressClick = false; }, 400);
        const position = normalized(button);
        savedPositions.set(key, position);
        saveLocalPosition(key, position);
        api.post(`/api/settings/floating-buttons/${key}`, position)
          .catch((error) => toast(error.message, 'bad'));
      }
      drag = null;
      button.classList.remove('dragging');
    };
    const click = (event) => {
      if (suppressClick) { event.preventDefault(); event.stopImmediatePropagation(); suppressClick = false; clearTimeout(suppressTimer); return; }
      activate();
    };
    const resize = () => {
      if (savedPositions.has(key)) applyPosition(button, key, savedPositions.get(key), other);
      else if (button.style.left) {
        const r = button.getBoundingClientRect();
        placeFab(button, r.left, r.top, other);
      }
    };
    button.addEventListener('pointerdown', pointerDown);
    button.addEventListener('pointermove', pointerMove);
    button.addEventListener('pointerup', pointerUp);
    button.addEventListener('pointercancel', pointerUp);
    button.addEventListener('click', click);
    addEventListener('resize', resize);
    dragCleanups.push(() => {
      button.removeEventListener('pointerdown', pointerDown); button.removeEventListener('pointermove', pointerMove);
      button.removeEventListener('pointerup', pointerUp); button.removeEventListener('pointercancel', pointerUp);
      button.removeEventListener('click', click); removeEventListener('resize', resize); clearTimeout(suppressTimer);
    });
  }
  makeDraggable(fab, 'chat', () => chat.toggle(), musicFab);
  makeDraggable(musicFab, 'music', () => go('/space/music'), fab);
  for (const [button, key, other] of [[fab, 'chat', musicFab], [musicFab, 'music', fab]]) {
    const position = readLocalPosition(key);
    if (position) applyPosition(button, key, position, other);
  }
  const openUnreadOnHover = (event) => {
    if (event.pointerType === 'mouse' && !badge.hidden) chat.open();
  };
  fab.addEventListener('pointerenter', openUnreadOnHover);
  dragCleanups.push(() => fab.removeEventListener('pointerenter', openUnreadOnHover));
  api.get('/api/settings/floating-buttons').then(({ positions }) => {
    if (positions?.chat && Number.isFinite(positions.chat.x) && Number.isFinite(positions.chat.y)) {
      applyPosition(fab, 'chat', positions.chat, musicFab);
      saveLocalPosition('chat', positions.chat);
    }
    if (positions?.music && Number.isFinite(positions.music.x) && Number.isFinite(positions.music.y)) {
      applyPosition(musicFab, 'music', positions.music, fab);
      saveLocalPosition('music', positions.music);
    }
  }).catch((error) => toast(error.message, 'bad'));
  on(el, 'click', '[data-reset-fabs]', async () => {
    if (!(await confirmBox('إعادة مواضع الأزرار؟', 'ستعود أزرار الدردشة والموسيقى إلى مواضعها الافتراضية على جميع أجهزتك.', { ok: 'إعادة الضبط' }))) return;
    try {
      await api.post('/api/settings/floating-buttons/reset');
      savedPositions.clear();
      for (const button of [fab, musicFab]) {
        button.style.left = ''; button.style.top = ''; button.style.right = ''; button.style.bottom = '';
        button.style.insetInlineStart = ''; button.style.insetInlineEnd = '';
      }
      for (const key of ['chat', 'music']) {
        try { localStorage.removeItem(localPositionKey(key)); }
        catch (error) { toast(error.message, 'bad'); }
      }
      toast('تمت إعادة مواضع الأزرار', 'good');
    } catch (error) { toast(error.message, 'bad'); }
  });
  host.addEventListener('unread', (e) => {
    badge.textContent = e.detail; badge.hidden = !e.detail; fab.classList.toggle('has-unread', !!e.detail);
  });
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
      stopCd(); clearInterval(syncCd); chat.destroy(); sub?.destroy?.(); offs.forEach((o) => o());
      dragCleanups.forEach((cleanup) => cleanup());
    },
  };
}
