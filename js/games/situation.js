// واجهة «احزر الموقف». لا نعيد رسم خانة الكتابة عند وصول رسالة، حتى لا يضيع ما يكتبه اللاعب.
import { html, icon, toast, modal } from '../lib/dom.js';
import { compressImage, putFile, signedUrl, uuid, removeFiles } from '../backend/media.js';
import { S } from '../state.js';
import { t } from '../i18n.js';

export default {
  mount(el, { me, partner, send }) {
    el.innerHTML = '<div class="st"><p class="st-round"></p><div data-story></div><div class="st-thread" data-thread aria-live="polite"></div><div data-composer></div><div data-history></div></div>';
    const root = el.firstChild;
    const $ = (selector) => root.querySelector(selector);
    let mode = ''; let file = null; let preview = null; let busy = false; let view = null;
    const shown = { story: '', thread: '', history: '' };
    const photo = (path) => (path ? html`<button type="button" class="st-photo" data-zoom="${path}" aria-label="${t('تكبير الصورة')}"><img data-path="${path}" alt="${t('صورة مرفقة')}"></button>` : '');

    async function loadPhotos(box) {
      for (const img of box.querySelectorAll('img[data-path]')) {
        const url = await signedUrl(img.dataset.path);
        if (!url || !img.isConnected) continue;
        img.src = url;
        img.parentElement.style.setProperty('--photo', `url("${url}")`);
      }
    }
    const paint = (name, markup) => {
      if (shown[name] === markup) return false;
      shown[name] = markup;
      const box = $(`[data-${name}]`);
      box.innerHTML = markup;
      loadPhotos(box);
      return true;
    };
    function clearFile() {
      if (preview) URL.revokeObjectURL(preview);
      file = null; preview = null;
      const box = $('.st-preview');
      if (box) { box.hidden = true; $('[data-file]').value = ''; }
    }
    const attach = () => html`<div class="st-preview" hidden><img alt=""><button type="button" class="btn btn-sm btn-ghost" data-unfile>${icon('x')} ${t('إزالة الصورة')}</button></div>
      <label class="btn btn-sm btn-ghost st-attach">+ ${t('صورة')}<input type="file" accept="image/*" data-file></label>`;
    function composer(v) {
      const mine = v.turn === me.id;
      if (v.phase === 'write') {
        if (!mine) return html`<p class="st-wait">${partner.displayName} ${t('يكتب موقفًا الآن…')}</p>`;
        return html`<form class="st-form">
          <label>${t('احكِ موقفًا حصل معك (يراه الطرف الآخر)')}<textarea class="input" data-text rows="3" maxlength="500" placeholder="${t('مثال: امبارح في المواصلات حصلي حاجة عمرك ما هتتوقعها…')}"></textarea></label>
          <label>${t('اللي حصل فعلًا (سري، يظهر لك أنت فقط)')}<input class="input" data-answer maxlength="200" placeholder="${t('اختياري')}"></label>
          <div class="st-actions">${attach()}<button class="btn btn-primary">${t('ابعت الموقف')}</button></div></form>`;
      }
      if (v.phase === 'guess') {
        return html`<form class="st-form">
          <label>${mine ? t('ابعت تلميح') : t('خمّن: إيه اللي حصل؟')}<textarea class="input" data-text rows="2" maxlength="300"></textarea></label>
          <div class="st-actions">${attach()}<button class="btn btn-primary">${mine ? t('ابعت التلميح') : t('ابعت التخمين')}</button></div>
          ${mine ? html`<button type="button" class="btn btn-sm btn-ghost" data-act="reveal">${t('اكشف الإجابة وأنهِ الدور')}</button>` : ''}</form>`;
      }
      return html`<div class="st-done ${v.solved ? 'ok' : ''}"><b>${v.solved ? (mine ? `${partner.displayName} ${t('جابها صح!')}` : t('جبتها صح!')) : t('انتهى الدور بدون تخمين صحيح')}</b>
        <button type="button" class="btn btn-primary" data-act="next">${v.round >= v.total ? t('عرض النتيجة') : t('الدور التالي')}</button></div>`;
    }

    root.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy || !view) return;
      const form = event.target;
      const text = form.querySelector('[data-text]').value.trim();
      const type = view.phase === 'write' ? 'story' : view.turn === me.id ? 'hint' : 'guess';
      if (type === 'story' ? text.length < 2 : !text && !file) { toast(t(type === 'story' ? 'اكتب الموقف أولًا' : 'اكتب رسالة أو أضف صورة'), 'bad'); return; }
      busy = true;
      const button = form.querySelector('.btn-primary');
      button.disabled = true;
      let image = null;
      try {
        if (file) {
          const blob = await compressImage(file, { max: 1400, quality: 0.82 });
          if (blob.size > 5 * 1024 * 1024) throw new Error(t('الصورة كبيرة جدًا'));
          image = `s/${S.session.id}/g_${uuid()}.jpg`;
          await putFile(image, blob, 'image/jpeg');
        }
        const result = await send({ type, text, image, answer: form.querySelector('[data-answer]')?.value.trim() });
        if (result?.ok && form.isConnected) { form.reset(); clearFile(); }
        else if (image) await removeFiles([image]);
      } catch (error) {
        if (image) await removeFiles([image]).catch(() => {});
        toast(error.message || t('تعذّر رفع الصورة'), 'bad');
      } finally {
        busy = false;
        if (button.isConnected) button.disabled = false;
      }
    });
    root.addEventListener('change', (event) => {
      if (!event.target.matches('[data-file]') || !event.target.files[0]) return;
      const chosen = event.target.files[0];
      clearFile();
      file = chosen; preview = URL.createObjectURL(chosen);
      const box = $('.st-preview');
      box.querySelector('img').src = preview; box.hidden = false;
    });
    root.addEventListener('click', (event) => {
      if (event.target.closest('[data-unfile]')) return clearFile();
      const zoom = event.target.closest('[data-zoom]');
      if (zoom) {
        const src = zoom.querySelector('img').src;
        if (src) modal(html`<img class="st-full" src="${src}" alt="${t('صورة مرفقة')}">`);
        return;
      }
      const action = event.target.closest('[data-act]');
      if (action && !busy) {
        busy = true; action.disabled = true;
        Promise.resolve(send({ type: action.dataset.act, id: Number(action.dataset.id) || undefined }))
          .finally(() => { busy = false; if (action.isConnected) action.disabled = false; });
      }
    });

    return {
      update(v) {
        view = v;
        if (v.legacy) { root.innerHTML = html`<p class="st-wait">${t('أنهِ هذه الجولة وابدأ لعبة جديدة')}</p>`.s; return; }
        const mine = v.turn === me.id;
        const name = (id) => (id === me.id ? t('أنت') : partner.displayName);
        $('.st-round').textContent = `${t('الدور')} ${v.round} ${t('من')} ${v.total} · ${mine ? t('دورك تحكي') : t('دورك تخمّن')}`;
        paint('story', v.story ? html`<article class="st-story">
          <h2>${mine ? t('موقفك') : `${t('موقف')} ${partner.displayName}`}</h2>
          <p>${v.story.text}</p>${photo(v.story.image)}
          ${v.story.answer ? html`<p class="st-secret"><b>${t('اللي حصل')}:</b> ${v.story.answer}</p>` : ''}</article>`.s : '');
        const added = paint('thread', v.messages.map((message) => html`<div class="st-msg ${message.from === me.id ? 'me' : ''} ${message.kind} ${message.correct ? 'correct' : ''}">
          <small>${name(message.from)} · ${message.kind === 'hint' ? t('تلميح') : t('تخمين')}</small>
          ${message.text ? html`<p>${message.text}</p>` : ''}${photo(message.image)}
          ${message.correct ? html`<span class="st-stamp">${icon('check')} ${t('صح')}</span>` : mine && message.kind === 'guess' && v.phase === 'guess' ? html`<button type="button" class="btn btn-sm st-mark" data-act="correct" data-id="${message.id}">${icon('check')} ${t('ده صح')}</button>` : ''}</div>`.s).join(''));
        if (added) { const box = $('[data-thread]'); box.scrollTop = box.scrollHeight; }
        const next = `${v.round}:${v.phase}`;
        if (next !== mode) { mode = next; clearFile(); $('[data-composer]').innerHTML = composer(v).s; }
        paint('history', v.history.length ? html`<details class="st-history"><summary>${t('المواقف السابقة')} (${v.history.length})</summary>
          <ul>${v.history.map((item) => html`<li><b>${name(item.by)}:</b> ${item.text} <span>${item.solved ? t('اتعرف صح') : t('ما اتعرفش')}</span></li>`)}</ul></details>`.s : '');
      },
      destroy() { clearFile(); },
    };
  },
};
