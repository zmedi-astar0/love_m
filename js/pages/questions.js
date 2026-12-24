import { api } from '../api.js';
import { html, icon, toast, confirmBox } from '../lib/dom.js';
import { t } from '../i18n.js';

const GAMES = [
  ['quiz', 'اختبار المعلومات'],
  ['trueFalse', 'صح أم خطأ'],
  ['whoKnows', 'من يعرف الآخر أكثر'],
  ['completeSentence', 'أكمل الجملة'],
  ['guessWord', 'خمّن الكلمة'],
  ['drawGuess', 'ارسم وخمّن'],
];
const DIFFICULTIES = [['easy', 'سهل'], ['medium', 'متوسط'], ['hard', 'صعب']];

export async function mount(el) {
  let questions = [];
  let editing = null;
  const formHtml = () => html`
    <form class="card col" id="question-form">
      <h2 class="h3">${editing ? t('تعديل السؤال') : t('إضافة سؤال')}</h2>
      <label class="col">${t('اللعبة')}<select class="input" name="gameKey">${GAMES.map(([id, name]) => html`<option value="${id}">${t(name)}</option>`)}</select></label>
      <label class="col">${t('نص السؤال أو الكلمة')}<input class="input" name="prompt" maxlength="180" required></label>
      <div class="row wrap">
        <label class="col spacer">${t('التصنيف')}<input class="input" name="category" maxlength="40" value="عام" required></label>
        <label class="col spacer">${t('الصعوبة')}<select class="input" name="difficulty">${DIFFICULTIES.map(([id, name]) => html`<option value="${id}">${t(name)}</option>`)}</select></label>
      </div>
      <div class="col" data-choice-fields>
        <label class="col">${t('الخيارات — خيار في كل سطر')}<textarea class="input" name="options" rows="4" maxlength="605"></textarea></label>
        <label class="col" data-correct-wrap>${t('رقم الإجابة الصحيحة')}<select class="input" name="correctIndex"><option value="">${t('اختر')}</option>${[0,1,2,3,4,5].map((n) => html`<option value="${n}">${n + 1}</option>`)}</select></label>
      </div>
      <div class="row wrap"><button class="btn btn-primary" type="submit">${icon('check')} ${editing ? t('حفظ التعديلات') : t('حفظ السؤال')}</button><button class="btn" type="button" data-cancel>${t('إلغاء')}</button></div>
    </form>`.s;
  const render = () => {
    el.innerHTML = html`
      <div class="row wrap" style="margin-bottom:16px"><div class="spacer"><h1 class="h1">${t('إدارة الأسئلة')}</h1><p class="muted">${t('أسئلتك تحفظ في حسابك ويمكن استخدامها في الألعاب المتوافقة.')}</p></div><a class="btn" href="#/solo">${icon('arrow-right')} ${t('اللعب الفردي')}</a></div>
      ${formHtml()}
      <section class="col" style="margin-top:18px"><h2 class="h2">${t('أسئلتي')} (${questions.length})</h2>
        ${questions.length ? questions.map((q) => html`<article class="card tight row wrap">
          <div class="spacer"><b>${t(GAMES.find(([id]) => id === q.game_key)?.[1] || q.game_key)} · ${q.prompt}</b><p class="muted">${q.category} · ${t(DIFFICULTIES.find(([id]) => id === q.difficulty)?.[1] || q.difficulty)}${q.options?.length ? ` · ${q.options.map((x, i) => `${i + 1}. ${x}${i === q.correct_index ? ' ✓' : ''}`).join(' / ')}` : ''}</p></div>
          <button class="btn btn-sm" data-edit="${q.id}">${icon('edit')} ${t('تعديل')}</button><button class="btn btn-sm btn-danger" data-delete="${q.id}">${icon('trash')} ${t('حذف')}</button>
        </article>`) : html`<div class="card empty">${t('لم تضف أسئلة بعد.')}</div>`}
      </section>`.s;
    bindForm();
  };
  function bindForm() {
    const form = el.querySelector('#question-form');
    const game = form.elements.gameKey;
    const choices = form.querySelector('[data-choice-fields]');
    const correct = form.querySelector('[data-correct-wrap]');
    const updateFields = () => {
      choices.hidden = ['completeSentence', 'guessWord', 'drawGuess'].includes(game.value);
      correct.hidden = ['whoKnows', 'completeSentence', 'guessWord', 'drawGuess'].includes(game.value);
    };
    game.addEventListener('change', updateFields);
    updateFields();
    if (editing) {
      const q = questions.find((item) => item.id === editing);
      if (q) {
        form.elements.gameKey.value = q.game_key;
        form.elements.prompt.value = q.prompt;
        form.elements.category.value = q.category;
        form.elements.difficulty.value = q.difficulty;
        form.elements.options.value = (q.options || []).join('\n');
        form.elements.correctIndex.value = q.correct_index ?? '';
        updateFields();
      }
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const payload = {
        gameKey: data.get('gameKey'), prompt: data.get('prompt'), category: data.get('category'),
        difficulty: data.get('difficulty'), options: String(data.get('options') || '').split('\n').map((x) => x.trim()).filter(Boolean),
        correctIndex: data.get('correctIndex'),
      };
      const button = form.querySelector('[type=submit]');
      button.disabled = true;
      try {
        if (editing) await api.patch(`/api/questions/${editing}`, payload);
        else await api.post('/api/questions', payload);
        editing = null;
        questions = (await api.get('/api/questions')).questions;
        toast(t('تم حفظ السؤال'), 'good');
        render();
      } catch (error) { toast(error.message, 'bad'); button.disabled = false; }
    });
  }
  const handleClick = async (event) => {
    const edit = event.target.closest('[data-edit]');
    const remove = event.target.closest('[data-delete]');
    if (edit) { editing = edit.dataset.edit; render(); el.querySelector('#question-form').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    if (remove) {
      if (!(await confirmBox(t('حذف السؤال؟'), t('لا يمكن التراجع عن هذا الإجراء.'), { ok: t('حذف'), danger: true }))) return;
      try {
        await api.post(`/api/questions/${remove.dataset.delete}/delete`);
        questions = questions.filter((q) => q.id !== remove.dataset.delete);
        render(); toast(t('تم حذف السؤال'), 'good');
      } catch (error) { toast(error.message, 'bad'); }
    }
    if (event.target.closest('[data-cancel]')) { editing = null; render(); }
  };
  el.addEventListener('click', handleClick);
  try { questions = (await api.get('/api/questions')).questions; render(); }
  catch (error) { el.innerHTML = html`<div class="card">${t('تعذر تحميل الأسئلة')}: ${error.message}</div>`.s; }
  return { destroy: () => el.removeEventListener('click', handleClick) };
}
