import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '../js/engine/registry.js';
import { applyDraw } from '../js/engine/drawing.js';
import { createGameNet } from '../js/backend/game.js';
import { mulberry32, publicState } from '../js/engine/util.js';
import { GAME_RULES } from '../js/games/meta.js';
import { setLang, t as translate } from '../js/i18n.js';

const A = 'a'; const B = 'b';
let t = 1_000_000;
const ctx = () => ({ rng: mulberry32(7), now: () => t });
const mk = (key) => { const s = registry[key].init({ players: [A, B], ...ctx() }); s.players = [A, B]; return s; };
const act = (key, s, uid, a) => registry[key].action(s, uid, a, ctx());

test('كل الألعاب الـ18 تُنشأ وتعرض حالة وتعيد نتيجة', () => {
  assert.equal(Object.keys(registry).length, 18);
  for (const [k, m] of Object.entries(registry)) {
    const s = mk(k);
    const v = m.view ? m.view(s, A) : publicState(s);
    assert.ok(v, k);
    assert.equal(JSON.stringify(v).includes('_secret'), false, `${k} leaks`);
    assert.ok(m.result(s), k);
  }
});
test('لكل لعبة جماعية خطوات إرشادية ظاهرة', () => {
  for (const key of Object.keys(registry)) {
    assert.ok(Array.isArray(GAME_RULES[key]) && GAME_RULES[key].length >= 2, `missing instructions for ${key}`);
  }
});
test('إرشادات الألعاب وأسماؤها متاحة بالإنجليزية', () => {
  const previousDocument = globalThis.document;
  globalThis.document = { documentElement: {} };
  try {
    setLang('en');
    for (const [key, game] of Object.entries(registry)) {
      assert.notEqual(translate(game.name), game.name, `missing English title for ${key}`);
      assert.notEqual(translate(game.description), game.description, `missing English description for ${key}`);
      for (const step of GAME_RULES[key]) assert.notEqual(translate(step), step, `missing English instructions for ${key}`);
    }
  } finally {
    setLang('ar');
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});
test('حجر ورقة مقص: إخفاء الاختيار وحساب الفائز', () => {
  const s = mk('rps');
  act('rps', s, A, { type: 'pick', choice: 'rock' });
  assert.throws(() => act('rps', s, A, { type: 'pick', choice: 'paper' }));
  assert.equal(JSON.stringify(publicState(s)).includes('rock'), false);
  act('rps', s, B, { type: 'pick', choice: 'scissors' });
  assert.equal(s.scores[A], 1);
  for (let i = 0; i < 2; i++) { act('rps', s, A, { type: 'pick', choice: 'rock' }); act('rps', s, B, { type: 'pick', choice: 'scissors' }); }
  assert.equal(s.over, true);
  assert.equal(registry.rps.result(s).winner, A);
});
test('اختيارات القلب: تخفي الإجابات حتى يختار الطرفان وتمنح نقطة عند التوافق', () => {
  const s = mk('numberChallenge');
  assert.equal(registry.numberChallenge.name, 'اختيارات القلب');
  act('numberChallenge', s, A, { type: 'pick', choice: 0 });
  assert.deepEqual(registry.numberChallenge.view(s).answers, { [A]: true, [B]: false });
  assert.equal(s.last, null);
  act('numberChallenge', s, B, { type: 'pick', choice: 0 });
  assert.equal(s.phase, 'reveal');
  assert.equal(s.last.matched, true);
  assert.deepEqual(s.scores, { [A]: 1, [B]: 1 });
  t += 2300;
  registry.numberChallenge.tick(s, ctx());
  act('numberChallenge', s, A, { type: 'pick', choice: 0 });
  act('numberChallenge', s, B, { type: 'pick', choice: 1 });
  assert.equal(s.last.matched, false);
  assert.throws(() => act('numberChallenge', s, A, { type: 'pick', choice: 1 }));
});
test('احزر الموقف: يخفي الإجابة عن المخمّن ويحتسب التخمين الصحيح مرة واحدة', () => {
  const s = mk('situation');
  act('situation', s, A, { type: 'story', text: 'موقف حصل في السفر', answer: 'ضاع مني المفتاح', image: 's/session-1/g_photo.jpg' });
  assert.equal(registry.situation.view(s, B).story.answer, '');
  assert.equal(registry.situation.view(s, A).story.answer, 'ضاع مني المفتاح');
  assert.throws(() => act('situation', s, B, { type: 'guess', image: 's/other/../g_photo.jpg' }), /غير صالحة/);
  act('situation', s, B, { type: 'guess', text: 'ضاع المفتاح' });
  act('situation', s, A, { type: 'correct', id: 1 });
  assert.equal(s.scores[B], 1);
  assert.throws(() => act('situation', s, A, { type: 'correct', id: 1 }), /ليس هذا دورك/);
  assert.equal(s.scores[B], 1);
  act('situation', s, B, { type: 'next' });
  assert.equal(s.turn, B);
  assert.equal(s.round, 2);
});
test('إكس أو: الدور والفوز', () => {
  const s = mk('tictactoe');
  const first = s.turn; const second = first === A ? B : A;
  assert.throws(() => act('tictactoe', s, second, { type: 'move', i: 0 }));
  for (const [u, i] of [[first, 0], [second, 3], [first, 1], [second, 4], [first, 2]]) act('tictactoe', s, u, { type: 'move', i });
  assert.equal(s.scores[first], 1);
  assert.deepEqual(s.line, [0, 1, 2]);
});
test('الذاكرة: التطابق يعطي نقطة والخطأ يبدّل الدور', () => {
  const s = mk('memory');
  const first = s.turn;
  const sym = s._cards[0];
  const j = s._cards.findIndex((c, i) => i > 0 && c === sym);
  act('memory', s, first, { type: 'flip', i: 0 }); act('memory', s, first, { type: 'flip', i: j });
  assert.equal(s.scores[first], 1);
  const k = s._cards.findIndex((c, i) => !(i in s.matched));
  const l = s._cards.findIndex((c, i) => !(i in s.matched) && i !== k && c !== s._cards[k]);
  act('memory', s, first, { type: 'flip', i: k }); act('memory', s, first, { type: 'flip', i: l });
  assert.throws(() => act('memory', s, first, { type: 'flip', i: 15 }));
  t += 2000; registry.memory.tick(s, ctx());
  assert.notEqual(s.turn, first);
});
test('صح أم خطأ: النقاط حسب السرعة وانتهاء الوقت', () => {
  const s = mk('trueFalse');
  act('trueFalse', s, A, { type: 'answer', choice: s._correct });
  t += 1000;
  act('trueFalse', s, B, { type: 'answer', choice: 1 - s._correct });
  assert.equal(s.phase, 'reveal');
  assert.ok(s.scores[A] >= 100 && s.scores[B] === 0);
  assert.equal(JSON.stringify(registry.trueFalse.view(mk('trueFalse'), A)).includes('_correct'), false);
});
test('بنك الأسئلة المخصص يدخل الجولة ولا يكشف الإجابة قبل النتيجة', () => {
  const s = registry.quiz.init({
    players: [A, B], ...ctx(),
    questions: [{ prompt: 'سؤال اختباري؟', options: ['نعم', 'لا'], correct_index: 1 }],
  });
  s.players = [A, B];
  assert.equal(s.total, 1);
  assert.equal(registry.quiz.view(s, A).current.text, 'سؤال اختباري؟');
  assert.equal(JSON.stringify(registry.quiz.view(s, A)).includes('correct_index'), false);
  const correct = s._correct;
  act('quiz', s, A, { type: 'answer', choice: correct });
  act('quiz', s, B, { type: 'answer', choice: correct });
  assert.equal(s.last.correct, correct);
});
test('إضافة الأسئلة أثناء الجولة وتطبيع بنك صح أو خطأ المخصص', () => {
  const quiz = mk('quiz');
  const total = quiz.total;
  act('quiz', quiz, A, { type: 'add', text: 'سؤال مضاف؟', choices: ['إجابة أولى', 'إجابة صحيحة'], correct: 1 });
  assert.equal(quiz.total, total + 1);
  assert.deepEqual(quiz._items.at(-1), { q: 'سؤال مضاف؟', c: ['إجابة أولى', 'إجابة صحيحة'], a: 1 });
  assert.throws(() => act('quiz', quiz, A, { type: 'add', text: '?', choices: ['واحدة'], correct: 0 }));
  const tf = registry.trueFalse.init({
    players: [A, B], ...ctx(),
    questions: [{ prompt: 'اختبار مخصص؟', options: ['صح', 'خطأ'], correct_index: 1 }],
  });
  assert.equal(tf.current.text, 'اختبار مخصص؟');
  assert.equal(tf._correct, 1);
  act('trueFalse', tf, A, { type: 'add', text: 'إضافة عبارة؟', choices: ['صح', 'خطأ'], correct: 0 });
  assert.deepEqual(tf._items.at(-1), { s: 'إضافة عبارة؟', a: true });
  const sentence = mk('completeSentence');
  act('completeSentence', sentence, A, { type: 'add', text: 'أحب أن ...' });
  assert.equal(sentence._prompts.at(-1), 'أحب أن ...');
});
test('الأسئلة المحفوظة تغذي ألعاب المعرفة والجمل والرسم وخمّن الكلمة', () => {
  const init = (key, questions) => {
    const state = registry[key].init({ players: [A, B], questions, ...ctx() });
    state.players = [A, B];
    return state;
  };
  assert.equal(registry.whoKnows.view(init('whoKnows', [{ prompt: 'سؤال معرفة؟', options: ['أ', 'ب'] }]), A).question, 'سؤال معرفة؟');
  assert.equal(registry.completeSentence.view(init('completeSentence', [{ prompt: 'أكمل العبارة ...' }]), A).prompt, 'أكمل العبارة ...');
  const words = ['قمر', 'وردة', 'مدرسة'].map((prompt) => ({ prompt }));
  const drawing = init('drawGuess', words);
  assert.ok(words.every(({ prompt }) => drawing._words.includes(prompt)));
  assert.equal(registry.drawGuess.view(drawing, A).options.length, 3);
  assert.deepEqual(registry.guessWord.view(init('guessWord', words), A).suggestions, ['قمر', 'وردة', 'مدرسة']);
});
test('خمّن الكلمة: كشف الحروف وحساب الأخطاء والتطبيع', () => {
  const s = mk('guessWord');
  assert.throws(() => act('guessWord', s, B, { type: 'setWord', word: 'قمر' }));
  assert.throws(() => act('guessWord', s, A, { type: 'setWord', word: 'abc' }));
  act('guessWord', s, A, { type: 'setWord', word: 'مدرسة' });
  assert.equal(registry.guessWord.view(s, B).secretWord, null);
  act('guessWord', s, B, { type: 'guess', letter: 'ض' });
  assert.equal(s.wrong, 1);
  for (const l of ['م', 'د', 'ر', 'س', 'ه']) act('guessWord', s, B, { type: 'guess', letter: l }); // ة تُطابق ه
  assert.equal(s.phase, 'roundEnd');
  assert.equal(s.scores[B], 10 + 5 * 5);
});
test('الرسم: يحدد الحدود ويمنع تعديل خط الغير ويخفي رسمة الخصم', () => {
  const s = mk('drawChallenge');
  act('drawChallenge', s, A, { type: 'draw', id: 's1', c: '#ff0000', w: 4, pts: [0.1, 0.2, 5, -3] });
  assert.deepEqual(s.strokes[A][0].p, [0.1, 0.2, 1, 0]);
  assert.equal(registry.drawChallenge.view(s, B).strokes[A], undefined);
  act('drawChallenge', s, A, { type: 'done' }); act('drawChallenge', s, B, { type: 'done' });
  assert.equal(s.phase, 'rate');
  assert.ok(registry.drawChallenge.view(s, B).strokes[A]);
});
test('أدوات الرسم تحفظ بيانات الأشكال وتزامن تغييرات الطبقات بأمان', () => {
  const strokes = [];
  const layers = [{ id: 'layer-base', uid: null, name: 'الطبقة 1', visible: true, opacity: 1 }];
  const drawn = applyDraw(strokes, A, {
    type: 'draw', id: 'rect-1', tool: 'rect', c: '#ff0000', w: 5, opacity: .6,
    layerId: 'layer-base', pts: [.1, .2, .8, .9],
  }, layers);
  assert.equal(strokes[0].tool, 'rect');
  assert.equal(strokes[0].opacity, .6);
  assert.deepEqual(drawn.event.pts, [.1, .2, .8, .9]);

  const layer = { id: 'layer-a', name: 'طبقة جديدة' };
  applyDraw(strokes, A, { type: 'layer', operation: 'add', layer }, layers);
  const opacityUpdate = applyDraw(strokes, A, {
    type: 'layer', operation: 'update', id: layer.id, layer: { visible: false, opacity: .4 },
  }, layers);
  assert.equal(layers[1].visible, false);
  assert.equal(layers[1].opacity, .4);
  assert.equal(opacityUpdate.event.type, 'layers');
  assert.throws(() => applyDraw(strokes, B, { type: 'layer', operation: 'delete', id: layer.id }, layers));
  assert.throws(() => applyDraw(strokes, A, {
    type: 'draw', id: 'bad-fill', tool: 'bucket', layerId: 'layer-base', pts: [.5, .5],
  }, layers));
});
test('الثعبان: الاصطدام بالجدار وتحديد الفائز', () => {
  const s = mk('snake'); const c = ctx();
  t += 4000; registry.snake.tick(s, { ...c, now: () => t });
  assert.equal(s.phase, 'running');
  s.snakes[A].body = [[0, 5], [1, 5], [2, 5]]; s.snakes[A].dir = s.snakes[A].next = 'left';
  registry.snake.tick(s, { ...c, now: () => t });
  assert.equal(s.snakes[A].alive, false);
  assert.equal(s.scores[B], 1);
  assert.equal(s.phase, 'roundEnd');
});
test('هوكي الهواء: تسجيل هدف', () => {
  const s = mk('hockey');
  t += 3000; registry.hockey.tick(s, ctx());
  assert.equal(s.phase, 'running');
  s.puck = { x: 200, y: 5, vx: 0, vy: -10 };
  registry.hockey.tick(s, ctx());
  assert.equal(s.scores[A], 1);
  assert.equal(s.phase, 'countdown');
});
test('سباق: يرفض السرعة المستحيلة ويحدد الفائز عند الوصول', () => {
  for (const key of ['carRace', 'obstacleRace']) {
    const s = mk(key);
    t += 5000; registry[key].tick(s, ctx());
    act(key, s, A, { type: 'progress', d: 99999, lives: 3 });
    assert.ok(s.racers[A].d < 200, 'speed cap');
    t += 200000; // زمن كافٍ
    s.phase = 'racing';
    act(key, s, B, { type: 'progress', d: s.length, lives: 3 });
    assert.equal(s.over, true);
    assert.equal(registry[key].result(s).winner, B);
  }
});

// ---- لعب كامل بين طرفين عبر طبقة الشبكة (نقل في الذاكرة بدل Supabase Realtime) ----
function pair() {
  const A = 'ua'; const B = 'ub'; const db = { room: null, results: [] };
  const logs = { ua: [], ub: [] };
  const nets = {};
  const rpc = async (name, a) => {
    if (name === 'open_room') return db.room;
    if (name === 'close_room') { if (db.room) db.room.status = 'over'; return null; }
    if (name === 'save_room') { db.room = { id: a.p_id, host_id: nets.host, game_key: a.p_key, status: a.p_status, players: a.p_players, state: a.p_state, settings: a.p_settings, paused_by_host: a.p_paused, created_at: a.p_created }; return null; }
    if (name === 'record_game') { db.results.push(a); return null; }
    throw new Error('rpc ' + name);
  };
  const mk = (me, other) => createGameNet({
    me: () => me, meName: () => me, partnerId: () => other, playersOrder: () => [A, B], sessionId: () => 's1', rpc,
    isOwner: () => me === A,
    sendG: (msg) => queueMicrotask(() => nets[msg.to ?? other]?.onMessage({ ...msg, from: msg.from || me })),
    emit: (t, d) => logs[me].push([t, d]),
  });
  nets[A] = mk(A, B); nets[B] = mk(B, A);
  return { A, B, nets, logs, db, setHost: (u) => { nets.host = u; } };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

test('شبكة الألعاب: المضيف يبدأ، الضيف ينضم، لعب كامل، حفظ النتيجة، وإيقاف مؤقت عند الغياب', async () => {
  const { A, B, nets, logs, db, setHost } = pair();
  setHost(A);
  await assert.rejects(nets[B].handle('game:start', { key: 'rps' }), /المضيف فقط/);
  await assert.rejects(nets[A].handle('game:start', { key: 'nope' }));
  const r = await nets[A].handle('game:start', { key: 'rps' });
  assert.equal(r.room.status, 'waiting');
  await tick();
  assert.ok(logs[B].some(([t]) => t === 'invite'), 'الضيف تلقّى الدعوة');
  await assert.rejects(nets[A].handle('game:start', { key: 'tictactoe' }), /جارية/);
  await nets[A].handle('game:join');
  const jb = await nets[B].handle('game:join');
  assert.equal(jb.room.status, 'playing');
  await tick();
  // الضيف يلعب عبر المضيف
  for (let i = 0; i < 3; i++) { await nets[A].handle('game:action', { type: 'pick', choice: 'rock' }); await nets[B].handle('game:action', { type: 'pick', choice: 'scissors' }); await tick(); }
  await tick();
  const last = logs[B].filter(([t]) => t === 'state').at(-1)[1];
  assert.equal(last.status, 'over');
  assert.equal(last.result.winnerId, A);
  assert.equal(db.results.length, 1);
  assert.equal(db.results[0].p_game, 'rps');
  // المضيف وحده يعيد اللعب.
  await assert.rejects(nets[B].handle('game:rematch'), /المضيف فقط/);
  await nets[A].handle('game:rematch');
  await tick();
  assert.equal(logs[B].filter(([t]) => t === 'state').at(-1)[1].status, 'playing');
  await nets[A].handle('game:pause');
  await tick();
  assert.equal(logs[B].filter(([t]) => t === 'state').at(-1)[1].pausedByHost, true);
  await assert.rejects(nets[B].handle('game:resume'), /المضيف فقط/);
  await nets[A].handle('game:resume');
  // غياب الضيف يوقف اللعبة
  nets[A].presence(B, false);
  await tick();
  assert.equal(logs[B].filter(([t]) => t === 'state').at(-1)[1].paused, true);
  await assert.rejects(nets[A].handle('game:action', { type: 'pick', choice: 'rock' }), /عودة/);
  // مغادرة الضيف توقف الجولة ولا تغلق غرفة المضيف.
  await nets[B].handle('game:leave');
  await tick();
  assert.ok(logs[B].some(([t, d]) => t === 'closed' && d.left));
  assert.equal(nets[A].hosting(), true);
  assert.equal(logs[A].filter(([event, state]) => event === 'state' && state.paused).length > 0, true);
  // المضيف وحده ينهي الغرفة للجميع.
  await nets[A].handle('game:leave');
  await tick();
  assert.ok(logs[B].some(([t, d]) => t === 'closed' && !d.left));
  assert.equal(nets[A].hosting(), false);
  nets[A].destroy(); nets[B].destroy();
});

test('شبكة الألعاب: رفض الدعوة يغلق الغرفة المعلقة ويبلّغ المضيف', async () => {
  const { A, B, nets, logs, db, setHost } = pair();
  setHost(A);
  await nets[A].handle('game:start', { key: 'situation' });
  await tick();
  await nets[B].handle('game:decline');
  await tick();
  assert.equal(db.room.status, 'over');
  assert.equal(nets[A].hosting(), false);
  assert.ok(logs[A].some(([event]) => event === 'declined'));
  assert.ok(logs[B].some(([event, data]) => event === 'closed' && data.declined));
  nets[A].destroy(); nets[B].destroy();
});
