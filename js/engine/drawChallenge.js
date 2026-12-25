import { GameError, pick, winnerByScore, publicState, shiftTimes } from './util.js';
import { applyDraw } from './drawing.js';

const PROMPTS = ['ارسم بيت أحلامكما', 'ارسم رحلتكما القادمة', 'ارسم الطرف الآخر ككائن لطيف', 'ارسم عشاءً رومانسيًا', 'ارسم مدينة في السماء', 'ارسم هدية للطرف الآخر', 'ارسم حيوانًا خياليًا', 'ارسم غروب الشمس'];
const DRAW_MS = 90000;

export default {
  key: 'drawChallenge', name: 'تحدي الرسم', category: 'drawing', icon: 'pencil',
  description: 'موضوع واحد لكليكما، ثم قيّم كلٌّ منكما رسمة الآخر',
  tickMs: 400,
  init({ players: [a, b], rng, now }) {
    return {
      prompt: pick(PROMPTS, rng), phase: 'draw', deadline: now() + DRAW_MS, strokes: { [a]: [], [b]: [] },
      layers: {
        [a]: [{ id: 'layer-base', uid: null, name: 'الطبقة 1', visible: true, opacity: 1 }],
        [b]: [{ id: 'layer-base', uid: null, name: 'الطبقة 1', visible: true, opacity: 1 }],
      },
      done: {}, _ratings: {}, rated: {}, scores: { [a]: 0, [b]: 0 }, over: false,
    };
  },
  // رسمة الطرف الآخر مخفية حتى مرحلة التقييم
  view(s, uid) {
    const strokes = s.phase === 'draw' ? { [uid]: s.strokes[uid] } : s.strokes;
    const layers = s.phase === 'draw' ? { [uid]: s.layers[uid] } : s.layers;
    return { ...publicState(s), strokes, layers };
  },
  action(s, uid, a) {
    if (a.type === 'done') {
      if (s.phase !== 'draw') throw new GameError('انتهى وقت الرسم');
      s.done[uid] = true;
      if (s.done[s.players[0]] && s.done[s.players[1]]) s.phase = 'rate';
      return;
    }
    if (a.type === 'rate') {
      if (s.phase !== 'rate') throw new GameError('لا يمكن التقييم الآن');
      if (s._ratings[uid]) throw new GameError('قيّمت بالفعل');
      const v = Number(a.value);
      if (!Number.isInteger(v) || v < 1 || v > 5) throw new GameError('التقييم من 1 إلى 5');
      s._ratings[uid] = v;
      s.rated[uid] = true;
      const [p1, p2] = s.players;
      if (s._ratings[p1] && s._ratings[p2]) {
        s.scores[p1] = s._ratings[p2] * 20;
        s.scores[p2] = s._ratings[p1] * 20;
        s.over = true;
      }
      return;
    }
    if (['draw', 'undo', 'clear', 'layer'].includes(a.type)) {
      if (s.phase !== 'draw') throw new GameError('انتهى وقت الرسم');
      s.layers ||= {};
      s.layers[uid] ||= [{ id: 'layer-base', uid: null, name: 'الطبقة 1', visible: true, opacity: 1 }];
      const r = applyDraw(s.strokes[uid], uid, a, s.layers[uid]);
      if (!r) throw new GameError('أمر غير معروف');
      return { silent: a.type !== 'clear' }; // لا نكشف الخطوط للطرف الآخر أثناء الرسم
    }
    throw new GameError('أمر غير معروف');
  },
  tick(s, { now }) {
    if (s.phase === 'draw' && now() >= s.deadline) { s.phase = 'rate'; return true; }
    return false;
  },
  onResume(s, ms) { shiftTimes(s, ms, ['deadline']); },
  result: (s) => ({ winner: winnerByScore(s), scores: s.scores }),
};
