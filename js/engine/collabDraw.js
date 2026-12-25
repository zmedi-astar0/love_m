import { GameError } from './util.js';
import { applyDraw } from './drawing.js';

export default {
  key: 'collabDraw', name: 'رسم مشترك', category: 'drawing', icon: 'brush',
  description: 'لوحة واحدة ترسمان عليها معًا، ويمكنكما حفظها',
  init() {
    return {
      strokes: [], layers: [{ id: 'layer-base', uid: null, name: 'الطبقة 1', visible: true, opacity: 1 }],
      over: false,
    };
  },
  action(s, uid, a) {
    if (a.type === 'finish') { s.over = true; return; }
    s.layers ||= [{ id: 'layer-base', uid: null, name: 'الطبقة 1', visible: true, opacity: 1 }];
    const r = applyDraw(s.strokes, uid, a, s.layers);
    if (!r) throw new GameError('أمر غير معروف');
    return r;
  },
  result: () => ({ winner: null, scores: {} }), // لا فائز في الرسم المشترك
};
