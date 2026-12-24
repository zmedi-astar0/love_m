import { html, raw, icon, esc } from '../lib/dom.js';
import { shapeSvg } from './kit.js';
import { t } from '../i18n.js';

const NAME = { rock: 'حجر', paper: 'ورقة', scissors: 'مقص' };

export const rps = {
  mount(el, { me, partner, send }) {
    let mine = null; let lastRound = 0;
    el.innerHTML = '<div class="gm-center" id="r"></div>';
    const root = el.firstChild;
    root.addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (!b || b.disabled) return; mine = b.dataset.c; send({ type: 'pick', choice: mine }); b.closest('.gm-center').querySelectorAll('[data-c]').forEach((x) => { x.disabled = true; x.classList.toggle('sel', x === b); }); });
    return {
      update(v) {
        if (v.last && v.last.round !== lastRound) { lastRound = v.last.round; mine = null; }
        const picked = v.picked[me.id];
        const l = v.last;
        root.innerHTML = html`
          <p class="muted">الجولة ${v.round} · الأول إلى ${v.target}</p>
          <div class="gm-row">${['rock', 'paper', 'scissors'].map((c) => html`<button class="gm-btn big ${mine === c ? 'sel' : ''}" data-c="${c}" ${picked ? 'disabled' : ''}>${raw(shapeSvg(c, 'xl'))}<span>${NAME[c]}</span></button>`)}</div>
          <p class="muted">${picked ? (v.picked[partner.id] ? '' : `بانتظار ${partner.displayName}…`) : 'اختر بسرعة، اختيارك مخفي عن الطرف الآخر'}</p>
          ${l ? html`<div class="card tight gm-last"><span>${raw(shapeSvg(l.picks[me.id]))} أنت</span><b>${l.winner ? (l.winner === me.id ? 'فزت بالجولة' : 'خسرت الجولة') : 'تعادل'}</b><span>${partner.displayName} ${raw(shapeSvg(l.picks[partner.id]))}</span></div>` : ''}`.s;
      },
    };
  },
};
export const tictactoe = {
  mount(el, { me, partner, send }) {
    el.innerHTML = '<div class="gm-center" id="t"></div>';
    const root = el.firstChild;
    root.addEventListener('click', (e) => { const c = e.target.closest('[data-i]'); if (c) send({ type: 'move', i: +c.dataset.i }); });
    return {
      update(v) {
        const myTurn = v.turn === me.id && !v.nextAt;
        root.innerHTML = html`
          <p class="muted">الجولة ${v.round} من ${v.maxRounds} · الأول إلى ${v.target}</p>
          <p><b>${v.roundWinner !== undefined && v.nextAt ? (v.roundWinner ? (v.roundWinner === me.id ? 'فزت بالجولة!' : 'خسرت الجولة') : 'تعادل الجولة') : myTurn ? 'دورك' : `دور ${partner.displayName}`}</b> · أنت: <b class="mk ${v.marks[me.id]}">${v.marks[me.id]}</b></p>
          <div class="ttt">${v.board.map((c, i) => html`<button class="ttt-cell ${c || ''} ${v.line?.includes(i) ? 'win' : ''}" data-i="${i}" ${c || !myTurn ? 'disabled' : ''}>${c}</button>`)}</div>`.s;
      },
    };
  },
};
export const numberChallenge = {
  mount(el, { me, partner, send }) {
    el.innerHTML = '<div class="gm-center" id="n"></div>';
    const root = el.firstChild;
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-choice]');
      if (b && !b.disabled) send({ type: 'pick', choice: Number(b.dataset.choice) });
    });
    return {
      update(v) {
        const answered = v.answers[me.id];
        root.innerHTML = html`
          <p class="muted">${t('السؤال')} ${v.index + 1} ${t('من')} ${v.total} · ${t('نقاط التوافق')}: ${v.scores[me.id]}</p>
          <h2 class="h2 q-text">${t(v.question)}</h2>
          <div class="gm-row">${v.choices.map((choice, i) => html`<button class="gm-btn" data-choice="${i}" ${answered || v.phase !== 'pick' ? 'disabled' : ''}>${t(choice)}</button>`)}</div>
          <p class="muted">${v.phase === 'reveal'
            ? t(v.last.matched ? 'إجابة متطابقة! نقطة توافق لكل منكما.' : 'اختياران مختلفان؛ جرّبا السؤال التالي.')
            : answered ? `${t('تم اختيار إجابتك. بانتظار')} ${partner.displayName}…` : t('اختارا إجابتكما بسرية؛ لن تظهر الإجابات قبل اختيار الطرفين.')}</p>
          ${v.phase === 'reveal' ? html`<div class="gm-two"><div class="card tight"><b>${t('أنت')}</b><p>${t(v.choices[v.last.picks[me.id]])}</p></div><div class="card tight"><b>${partner.displayName}</b><p>${t(v.choices[v.last.picks[partner.id]])}</p></div></div>` : ''}`.s;
      },
    };
  },
};
