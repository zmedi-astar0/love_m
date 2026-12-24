// شاشة اللعب: تدير الغرفة (انتظار، إيقاف مؤقت، نتيجة، إعادة) وتسلّم الحالة لواجهة اللعبة
import { S, bus } from '../state.js';
import { emitAck } from '../socket.js';
import { html, icon, avatar, toast, confirmBox, on } from '../lib/dom.js';
import { GAME_UI } from '../games/index.js';
import { GAME_META } from '../games/meta.js';
import { go } from '../router.js';
import { playEffect } from '../fx.js';
import { t } from '../i18n.js';
import { addQuestion, ADDABLE } from '../games/addQuestion.js';

export async function mount(el) {
  const me = S.user; const partner = S.session.partner;
  const people = { [me.id]: me, [partner.id]: partner };
  let room = null; let ui = null; let uiKey = null; let loading = false; let celebrated = false;

  el.innerHTML = html`<div class="game-wrap">
    <div class="card tight game-head"><b id="g-name" class="h3"></b><span class="spacer"></span><div class="scoreboard" id="g-score"></div>
      ${S.session.isOwner ? html`<button class="btn btn-sm btn-ghost" data-control="pause" hidden>${icon('pause')} إيقاف مؤقت</button><button class="btn btn-sm btn-ghost" data-control="resume" hidden>${icon('play')} استئناف</button><button class="btn btn-sm btn-ghost" data-control="restart" hidden>${icon('refresh')} إعادة البدء</button>` : ''}
      <button class="btn btn-sm ${S.session.isOwner ? 'btn-danger' : 'btn-ghost'}" data-leave>${icon('x')} ${S.session.isOwner ? 'إنهاء اللعبة' : 'مغادرة اللعبة'}</button></div>
    <div id="g-banner"></div><div id="g-stage" class="game-stage"></div><button class="btn" data-addq type="button" hidden>+ أضف سؤال</button><div id="g-over"></div></div>`.s;
  const $ = (s) => el.querySelector(s);

  const scoreHtml = (view) => {
    const scores = view?.scores || {};
  return html`${[me.id, partner.id].map((id) => html`<span class="score-pill ${view?.turn === id || view?.drawer === id ? 'turn' : ''}">${avatar({ ...people[id], online: undefined }, { size: 'sm' })}<span>${id === me.id ? t('أنت') : people[id].displayName}</span><b>${scores[id] ?? 0}</b></span>`)}`;
  };

  async function sync(r) {
    room = r;
    if (!r) { $('#g-stage').innerHTML = html`<div class="empty card">لا توجد لعبة جارية.<br><a class="btn btn-primary" style="margin-top:12px" href="#/space/games">اختر لعبة</a></div>`.s; $('#g-name').textContent = ''; return; }
    $('#g-name').textContent = t(GAME_META[r.key]?.name || r.key);
    $('#g-score').innerHTML = scoreHtml(r.view).s;
    const pause = $('[data-control="pause"]'); const resume = $('[data-control="resume"]'); const restart = $('[data-control="restart"]');
    if (pause) pause.hidden = r.status !== 'playing' || r.pausedByHost;
    if (resume) resume.hidden = r.status !== 'playing' || !r.pausedByHost;
    if (restart) restart.hidden = r.status === 'waiting';
    $('[data-addq]').hidden = r.status !== 'playing' || r.paused || !ADDABLE.includes(r.key);
    const banner = $('#g-banner');
    banner.innerHTML = r.status === 'waiting'
      ? html`<div class="card tight center">${r.joined.includes(me.id) ? `بانتظار انضمام ${partner.displayName}…` : 'جارٍ الانضمام…'}</div>`.s
      : r.paused ? html`<div class="card tight center" style="border-color:var(--warn)">${r.pausedByHost ? 'أوقف مضيف الجلسة اللعبة مؤقتًا.' : `${partner.displayName} غير متصل أو غادر اللعبة. ستُستأنف عند عودته.`}</div>`.s : '';
    if (r.view && r.status !== 'waiting') {
      if (uiKey !== r.key || !ui) {
        if (loading) return;
        loading = true;
        ui?.destroy?.(); $('#g-stage').innerHTML = '';
        const mod = await GAME_UI[r.key]();
        ui = await mod.mount($('#g-stage'), { me, partner, people, send: (a) => emitAck('game:action', a).catch((e) => toast(e.message, 'bad')), room: r });
        uiKey = r.key; loading = false;
      }
      ui.update(r.view, r);
    } else if (r.status === 'waiting') { ui?.destroy?.(); ui = null; uiKey = null; $('#g-stage').innerHTML = ''; }
    const over = $('#g-over');
    if (r.status === 'over' && r.result) {
      const w = r.result.winnerId;
      if (!celebrated) { celebrated = true; if (w === me.id) playEffect('confetti'); }
      const compatibility = r.key === 'numberChallenge';
      over.innerHTML = html`<div class="card center result-card"><h2 class="h2">${compatibility
          ? `${t('توافقكما')}: ${r.result?.scores?.[me.id] ?? 0} ${t('نقطة')}`
          : w ? (w === me.id ? t('فزت!') : `${t('فاز')} ${partner.displayName}`) : t(r.key === 'collabDraw' ? 'اكتملت اللوحة' : 'تعادل')}</h2>
        <p class="muted">${compatibility ? t('تم احتساب نقاط التوافق') : t('تُحفظ نتيجة اللعبة في ملفك الشخصي')}</p><div class="row wrap" style="justify-content:center;margin-top:12px">${S.session.isOwner ? html`<button class="btn btn-primary" data-rematch>${icon('play')} ${t('إعادة اللعب')}</button>` : ''}<a class="btn" href="#/space/games">${t('اختيار لعبة أخرى')}</a></div></div>`.s;
    } else { over.innerHTML = ''; celebrated = false; }
  }

  async function join() {
    try { const r = await emitAck('game:join'); await sync(r.room); } catch (e) { toast(e.message, 'bad'); }
  }
  const offs = [
    bus.on('game:state', (r) => sync(r)),
    bus.on('game:event', (ev) => ui?.event?.(ev)),
    bus.on('game:closed', ({ by }) => { toast(by === me.id ? 'أُغلقت اللعبة' : `${partner.displayName} أنهى اللعبة`); go('/space/games'); }),
    bus.on('socket:connect', join),
    bus.on('presence', (on) => { if (on) join(); }),
  ];
  on(el, 'click', '[data-leave]', async () => {
    if (S.session.isOwner) {
      if (!(await confirmBox('إنهاء اللعبة للجميع؟', 'سيعود اللاعبان إلى مساحة الجلسة.', { ok: 'إنهاء اللعبة', danger: true }))) return;
      try { await emitAck('game:leave'); } catch (e) { toast(e.message, 'bad'); }
    } else {
      if (!(await confirmBox('مغادرة اللعبة؟', 'ستتوقف الجولة مؤقتًا حتى تعود.', { ok: 'مغادرة' }))) return;
      try { await emitAck('game:away'); go('/space/games'); } catch (e) { toast(e.message, 'bad'); }
    }
  });
  on(el, 'click', '[data-addq]', () => addQuestion(room.key, (a) => emitAck('game:action', a)));
  on(el, 'click', '[data-rematch]', async () => { try { await emitAck('game:rematch'); celebrated = false; } catch (e) { toast(e.message, 'bad'); } });
  on(el, 'click', '[data-control="pause"]', async () => { try { await emitAck('game:pause'); } catch (e) { toast(e.message, 'bad'); } });
  on(el, 'click', '[data-control="resume"]', async () => { try { await emitAck('game:resume'); } catch (e) { toast(e.message, 'bad'); } });
  on(el, 'click', '[data-control="restart"]', async () => {
    if (!(await confirmBox('إعادة بدء اللعبة؟', 'ستبدأ جولة جديدة ويُحتفظ بنتيجة الجولة السابقة.', { ok: 'إعادة البدء' }))) return;
    try { await emitAck('game:rematch'); celebrated = false; } catch (e) { toast(e.message, 'bad'); }
  });
  await join();
  return {
    destroy() { offs.forEach((o) => o()); ui?.destroy?.(); emitAck('game:away').catch(() => {}); },
  };
}
