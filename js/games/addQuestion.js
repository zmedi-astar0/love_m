// نافذة إضافة سؤال أثناء اللعب
import { html, toast, modal } from '../lib/dom.js';
import { t } from '../i18n.js';

export const ADDABLE = ['quiz', 'trueFalse', 'whoKnows', 'completeSentence'];

export function addQuestion(key, send) {
  const tf = key === 'trueFalse'; const plain = key === 'completeSentence'; const graded = key === 'quiz' || tf;
  const answers = tf ? ['صح', 'خطأ'] : plain ? [] : [0, 1, 2, 3];
  const m = modal(html`<h3>${t(plain ? 'أضف جملة ناقصة' : 'أضف سؤال')}</h3>
    <textarea class="input" data-q rows="2" maxlength="160" placeholder="${t(plain ? 'أكتر حاجة بحبها فيك ...' : 'اكتب السؤال')}"></textarea>
    ${graded ? html`<p class="muted">${t('علّم على الإجابة الصحيحة')}</p>` : ''}
    ${answers.map((value, index) => html`<label class="row" style="margin-top:8px">${graded ? html`<input type="radio" name="ok" value="${index}">` : ''}${tf ? t(value) : html`<input class="input spacer" data-a maxlength="60" placeholder="${t('إجابة')} ${index + 1}${index > 1 ? ` (${t('اختياري')})` : ''}">`}</label>`)}
    <button class="btn btn-primary" data-send style="margin-top:16px">${t('إضافة')}</button>`);
  const $$ = (selector) => [...m.el.querySelectorAll(selector)];
  let busy = false;
  m.el.querySelector('[data-send]').onclick = async () => {
    if (busy) return;
    const text = m.el.querySelector('[data-q]').value.trim();
    const all = $$('[data-a]').map((input) => input.value.trim());
    const choices = all.filter(Boolean);
    const picked = m.el.querySelector('[name=ok]:checked');
    const correct = !picked ? -1 : tf ? +picked.value
      : all[+picked.value] ? all.slice(0, +picked.value).filter(Boolean).length : -1;
    if (text.length < 2 || (!tf && !plain && choices.length < 2) || (graded && correct < 0)) {
      toast(t('كمّل السؤال والإجابات'), 'bad');
      return;
    }
    busy = true;
    const button = m.el.querySelector('[data-send]');
    button.disabled = true;
    try {
      const result = await send({ type: 'add', text, choices, correct });
      if (result?.ok) m.close();
      else toast(t('تعذّر إضافة السؤال'), 'bad');
    } catch (error) {
      toast(error.message || t('تعذّر إضافة السؤال'), 'bad');
    } finally {
      busy = false;
      if (button.isConnected) button.disabled = false;
    }
  };
}
