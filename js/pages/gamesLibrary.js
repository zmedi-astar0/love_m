import { S } from '../state.js';
import { emitAck } from '../socket.js';
import { html, icon, toast, on } from '../lib/dom.js';
import { CATEGORIES, GAME_RULES } from '../games/meta.js';
import { go } from '../router.js';
import { t } from '../i18n.js';

export async function mount(el) {
  const games = S.config?.games || [];
  let current = null;
  try { current = (await emitAck('game:snapshot')).room; } catch { /* لا توجد غرفة */ }
  const live = current && current.status !== 'over' ? games.find((g) => g.key === current.key) : null;
  el.innerHTML = html`
    <div class="row wrap" style="margin-bottom:14px"><div class="spacer"><h1 class="h1">${t('الألعاب')}</h1><p class="muted">${t('جلسة لشخصين — المضيف يتحكم في بدء اللعبة.')}</p></div><label class="row">${t('صعوبة الأسئلة')}<select class="input" data-difficulty><option value="">${t('كل المستويات')}</option><option value="easy">${t('سهل')}</option><option value="medium">${t('متوسط')}</option><option value="hard">${t('صعب')}</option></select></label><a class="btn" href="#/questions">${icon('bulb')} ${t('إدارة الأسئلة')}</a></div>
    ${live ? html`<div class="card" style="margin-bottom:16px"><div class="row wrap"><b class="spacer">لعبة جارية: ${t(live.name)}</b><a class="btn btn-primary" href="#/space/play">العودة إليها</a></div></div>` : ''}
    ${CATEGORIES.map(([cat, label]) => html`<h2 class="h3" style="margin:18px 0 10px">${t(label)}</h2>
      <div class="gift-grid" style="grid-template-columns:repeat(auto-fill,minmax(230px,1fr))">${games.filter((g) => g.category === cat).map((g) => html`
        <div class="card tight col"><div class="row"><span class="big-icon" style="width:46px;height:46px;border-radius:16px;display:grid;place-items:center;color:#fff;background:linear-gradient(135deg,var(--accent),var(--accent2))">${icon(g.icon)}</span><b class="h3">${t(g.name)}</b></div>
          <p class="muted" style="font-size:var(--fs-sm);min-height:3em">${t(g.description)}</p>
          <details class="game-guide"><summary>${icon('bulb')} ${t('طريقة اللعب')}</summary><ol>${(GAME_RULES[g.key] || [g.description]).map((step) => html`<li>${t(step)}</li>`)}</ol></details>
          ${S.session.isOwner
            ? html`<button class="btn btn-primary btn-sm" data-start="${g.key}" ${live ? 'disabled' : ''}>${icon('play')} ${t('ابدأ اللعب')}</button>`
            : html`<p class="hint">مضيف الجلسة هو من يختار اللعبة ويبدأها.</p>`}
        </div>`)}</div>`)}`.s;
  on(el, 'click', '[data-start]', async (b) => {
    b.disabled = true;
    try { await emitAck('game:start', { key: b.dataset.start, settings: { difficulty: el.querySelector('[data-difficulty]')?.value || null } }); go('/space/play'); } catch (e) { toast(e.message, 'bad'); b.disabled = false; }
  });
}
