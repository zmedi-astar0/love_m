// «احزر الموقف»: صاحب الدور يكتب موقفًا حصل معه ويرسل تلميحات، والطرف الآخر يخمّن حتى يعلّم له صاحب الدور «صح».
import { GameError, winnerByScore, other } from './util.js';

const ROUNDS = 6;
const MAX_MESSAGES = 60;
const IMAGE = /^s\/[\w-]+\/g_[\w-]+\.jpg$/;

function read(a, { max, required = false }) {
  const text = String(a.text ?? '').trim();
  const image = a.image ? String(a.image) : null;
  if (image && !IMAGE.test(image)) throw new GameError('صورة غير صالحة');
  if (text.length > max) throw new GameError('النص أطول من المسموح');
  if (required ? text.length < 2 : !text && !image) throw new GameError(required ? 'اكتب الموقف أولًا' : 'اكتب رسالة أو أضف صورة');
  return { text, image };
}

export default {
  key: 'situation', name: 'احزر الموقف', category: 'challenge', icon: 'heart',
  description: 'احكِ موقفًا حصل معك، ولمّح لشريكك حتى يعرف ماذا حدث',
  init({ players: [a, b] }) {
    return {
      players: [a, b], turn: a, round: 1, total: ROUNDS, phase: 'write',
      story: null, messages: [], history: [], scores: { [a]: 0, [b]: 0 }, seq: 0, over: false,
    };
  },
  view(s, uid) {
    const story = s.story && (uid === s.turn || s.phase === 'done') ? s.story : s.story && { ...s.story, answer: '' };
    return {
      turn: s.turn, round: s.round, total: s.total, phase: s.phase, story,
      messages: s.messages, history: s.history, scores: s.scores, solved: !!s.solved, over: s.over,
    };
  },
  action(s, uid, a) {
    if (s.over) throw new GameError('انتهت اللعبة');
    if (!s.players.includes(uid)) throw new GameError('لست ضمن هذه اللعبة');
    const author = uid === s.turn;
    const need = (phase, mine) => {
      if (s.phase !== phase || author !== mine) throw new GameError('ليس هذا دورك الآن');
    };
    if (a.type === 'story') {
      need('write', true);
      const answer = String(a.answer ?? '').trim().slice(0, 200);
      s.story = { ...read(a, { max: 500, required: true }), answer };
      s.phase = 'guess';
    } else if (a.type === 'hint' || a.type === 'guess') {
      need('guess', a.type === 'hint');
      const body = read(a, { max: 300 });
      if (s.messages.length >= MAX_MESSAGES) s.messages.shift();
      s.messages.push({ id: ++s.seq, from: uid, kind: a.type, ...body });
    } else if (a.type === 'correct') {
      need('guess', true);
      const message = s.messages.find((item) => item.id === Number(a.id) && item.kind === 'guess');
      if (!message) throw new GameError('اختر تخمينًا من الطرف الآخر');
      if (message.correct) throw new GameError('تم احتساب هذا التخمين بالفعل');
      message.correct = true;
      s.scores[message.from]++;
      s.solved = true;
      s.phase = 'done';
    } else if (a.type === 'reveal') {
      need('guess', true);
      s.solved = false;
      s.phase = 'done';
    } else if (a.type === 'next') {
      if (s.phase !== 'done') throw new GameError('الدور لم ينتهِ بعد');
      s.history.push({ by: s.turn, text: s.story.text, solved: s.solved });
      if (s.round >= s.total) { s.over = true; return; }
      s.round++;
      s.turn = other(s.players, s.turn);
      s.phase = 'write'; s.story = null; s.messages = []; s.solved = false;
    } else throw new GameError('أمر غير معروف');
  },
  result: (s) => ({ winner: winnerByScore(s), scores: s.scores }),
};
