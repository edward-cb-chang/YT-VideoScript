const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../lib/pattern-practice.js');
const frame = 'What if we {verb} instead of {ving}?';
const grade = (o = {}) => ({ used: 'yes', grammar: 'ok', natural: 'ok', task: 'ok', fixed: '', note: 'n', ...o });
const v = (o, answer = 'What if we wait instead of rushing?') => X.verdict(grade(o), { answer, frame });

test('結論由批改項目算出來', () => {
  assert.equal(v().result, 'good');
  assert.equal(v({ grammar: 'minor', fixed: 'x y z w' }).result, 'almost');
  assert.equal(v({ natural: 'odd', fixed: 'x y z w' }).result, 'almost');
  assert.equal(v({ task: 'partial' }).result, 'almost');
  assert.equal(v({ grammar: 'wrong', fixed: 'x y z w' }).result, 'retry');
  assert.equal(v({ task: 'off' }).result, 'retry');
  assert.equal(v({ used: 'no' }, 'We should use a cache because it is slow').result, 'retry');
});

test('對的答案不因為語序、that、標點、縮寫被判錯', () => {
  assert.equal(v({ used: 'no', fixed: 'What if we just patched it instead of rewriting it?' }, 'What if, instead of rewriting it, we just patched it?').result, 'good');
  const r = X.verdict(grade({ grammar: 'minor', fixed: "The reason we're late is that they left." }), { answer: "the reason we're late is they left", frame: 'The reason {clause} is that {clause}' });
  assert.deepEqual([r.result, r.fixed], ['good', '']);
  assert.equal(v({ grammar: 'minor', fixed: 'What if we wait, instead of rushing?' }).result, 'good');
});

test('真的有錯時不會被上面的規則放過', () => {
  assert.equal(v({ grammar: 'wrong', fixed: 'What if we use a cache instead of querying it?' }, 'What if we use a cache instead of query it?').result, 'retry');
  assert.equal(v({ grammar: 'wrong', fixed: 'What if we wait instead of rushing?' }).result, 'unsure'); // 模型說結構錯卻給不出不同的改法：不當成對，也不說錯
});

test('自己沒把握的批改照實說不確定；只換順序的「改正」不算錯', () => {
  assert.equal(v({ natural: 'odd', sure: 'no', fixed: 'What if we hold on instead of rushing?' }).result, 'unsure');
  assert.equal(v({ natural: 'odd', sure: 'yes', fixed: 'What if we hold on instead of rushing?' }).result, 'almost');
  assert.equal(v({ sure: 'no' }).result, 'good');
  assert.equal(v({ natural: 'odd', sure: 'yes', fixed: 'Instead of rushing, what if we wait?' }).result, 'good');
});

test('送出前的本機檢查', () => {
  const swap = { type: 'swap', source: 'What if we wait instead of rushing' };
  for (const a of ['', '   ', '如果我們等一下呢', 'What if', 'w '.repeat(300), "what if we wait instead of rushing!"]) assert.ok(X.precheck(a, swap), a.slice(0, 20));
  assert.equal(X.precheck('What if we ask Kevin instead of guessing?', swap), null);
  assert.equal(X.precheck('What if we ask 小明 instead of guessing?', swap), null); // 夾一個中文名字可以
});

test('排題：有 Claude 的題就用，沒有也練得下去', () => {
  const p = { frame, slots: ['verb', 'ving'], examples: [{ text: 'what if we use this' }] };
  assert.deepEqual(X.session(p, { base: 'B.', swaps: [{ cue: 'c', answer: 'a' }], situations: [{ zh: 'z', answer: 'a' }] }).map((t) => [t.type, t.source]), [['swap', 'B.'], ['situation', undefined], ['own', undefined]]);
  const local = X.session(p, null);
  assert.ok(local.length >= 3 && local.at(-1).type === 'own');
  assert.deepEqual(X.session({ frame, slots: ['verb'] }, null).map((t) => t.type), ['own']);
});

test('狀態只提議、不自動改', () => {
  const day = (d, type = 'own', result = 'good') => ({ type, result, at: Date.UTC(2026, 0, d, 4) });
  assert.equal(X.suggestState('no', [day(1, 'swap')]), null);
  assert.equal(X.suggestState('no', [day(1)]), 'mid');
  assert.equal(X.suggestState('mid', [day(1), day(1)]), null);
  assert.equal(X.suggestState('mid', [day(1), day(3, 'situation')]), 'ok');
  assert.equal(X.suggestState('ok', [day(1), day(3)]), null);
});

test('念出來：用改好的句子接到跟讀', () => {
  assert.deepEqual(X.speakingItem({ zh: '情境' }, 'mine', { fixed: 'Fixed.' }), { text: 'Fixed.', zh: '情境', timed: false, index: 1, total: 1, prev: false, next: false });
});
