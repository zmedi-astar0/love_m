import { GameError, pickN, winnerByScore, shiftTimes } from './util.js';

const BANK = [
  { q: 'كيف تحب أن نقضي أمسية هادئة؟', c: ['فيلم في البيت', 'نزهة ليلية'] },
  { q: 'أي هدية تسعدك أكثر؟', c: ['رسالة مكتوبة', 'مفاجأة صغيرة'] },
  { q: 'ما موعدنا المثالي في عطلة نهاية الأسبوع؟', c: ['قهوة وحديث طويل', 'مغامرة ومكان جديد'] },
  { q: 'ما أجمل طريقة للاحتفال بذكرى خاصة؟', c: ['عشاء هادئ', 'يوم مليء بالأنشطة'] },
  { q: 'ما نوع الذكريات التي تحب الاحتفاظ بها؟', c: ['صور ورسائل', 'تذاكر وتذكارات'] },
  { q: 'أي وقت تحب أن تسمع فيه كلمة لطيفة؟', c: ['بداية اليوم', 'قبل النوم'] },
  { q: 'ما النشاط الذي تفضله معًا؟', c: ['لعبة وتحدٍّ', 'حديث واسترخاء'] },
  { q: 'كيف تفضل أن تكون المفاجأة؟', c: ['بسيطة وشخصية', 'كبيرة وغير متوقعة'] },
];
const ROUNDS = 6;
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

export default {
  key: 'numberChallenge', name: 'اختيارات القلب', category: 'challenge', icon: 'heart',
  description: 'اختارا إجاباتكما عن أسئلة لطيفة واكتشفا نقاط التوافق بينكما',
  tickMs: 300,
  init({ players: [a, b], rng }) {
    return {
      players: [a, b], _questions: pickN(BANK, ROUNDS, rng), index: 0,
      phase: 'pick', answers: {}, scores: { [a]: 0, [b]: 0 },
      last: null, nextAt: null, over: false,
    };
  },
  view(s) {
    const q = s._questions[s.index];
    return {
      index: s.index, total: s._questions.length, question: q.q, choices: q.c,
      phase: s.phase, answers: Object.fromEntries(s.players.map((p) => [p, has(s.answers, p)])),
      scores: s.scores, last: s.last, over: s.over,
    };
  },
  action(s, uid, a, { now }) {
    if (a.type !== 'pick') throw new GameError('أمر غير معروف');
    if (s.over || s.phase !== 'pick') throw new GameError('انتهى هذا السؤال');
    if (!s.players.includes(uid)) throw new GameError('لست ضمن هذه اللعبة');
    if (has(s.answers, uid)) throw new GameError('اخترت إجابتك بالفعل');
    const choice = Number(a.choice);
    if (!Number.isInteger(choice) || choice < 0 || choice >= s._questions[s.index].c.length) throw new GameError('اختيار غير صالح');
    s.answers[uid] = choice;
    if (s.players.every((p) => has(s.answers, p))) {
      const [first, second] = s.players;
      const matched = s.answers[first] === s.answers[second];
      if (matched) { s.scores[first]++; s.scores[second]++; }
      s.last = { picks: { [first]: s.answers[first], [second]: s.answers[second] }, matched };
      s.phase = 'reveal';
      s.nextAt = now() + 2200;
    }
  },
  tick(s, { now }) {
    if (s.phase !== 'reveal' || now() < s.nextAt) return false;
    if (s.index + 1 >= s._questions.length) { s.over = true; return true; }
    s.index++;
    s.answers = {};
    s.phase = 'pick';
    s.nextAt = null;
    return true;
  },
  onResume(s, ms) { shiftTimes(s, ms, ['nextAt']); },
  result: (s) => ({ winner: winnerByScore(s), scores: s.scores }),
};
