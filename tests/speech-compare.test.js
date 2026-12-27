// 跟讀比對：寫法不同不算錯；沒聽到、聽成別的字、多出來的字分開標
const test = require('node:test');
const assert = require('node:assert/strict');
const { compare } = require('../lib/speech-compare.js');

const same = (a, b) => { const r = compare(a, b); assert.ok(r.ok === r.total && r.total > 0 && !r.extra.length, `${a} ｜ ${b} → ${JSON.stringify(r)}`); };
const marks = (a, b) => compare(a, b).tokens.filter((t) => t.word && t.status !== 'ok').map((t) => [t.text, t.status, t.heard || '']);

test('大小寫、標點、縮寫不算錯', () => {
  same("Well, I'm SURE it's fine!", 'well i am sure it is fine');
  same("We don't know; they'll call.", 'we do not know they will call');
  same('I am going to do it', "I'm gonna do it");
  same('It’s a state-of-the-art tool.', 'its a state of the art tool');
});

test('數字、金額、序數寫法不同不算錯', () => {
  same('25 people', 'twenty five people');
  same('twenty-five people', '25 people');
  same('It costs $20.', 'it costs twenty dollars');
  same('the 3rd time', 'the third time');
  same('1,000 users', 'one thousand users');
});

test('[Music] 這類聲音標記不用念', () => same('[Music] We made it.', 'we made it'));

test('沒聽到、聽成別的字、多出來的字分開標，其他字照樣對得上', () => {
  assert.deepEqual(marks('We picked it up again', 'we picked up again'), [['it', 'missing', '']]);
  assert.deepEqual(marks('We scrutinized the paradigm', 'we screw the paradigm'), [['scrutinized', 'diff', 'screw']]);
  const r = compare('Raise money now', 'raise more money now');
  assert.equal(r.ok, 3);
  assert.deepEqual(r.extra.map((x) => x.text), ['more']);
});

test('不同的數字、否定要標出來', () => {
  assert.equal(marks('25 people', 'thirty five people').length, 1);
  assert.notEqual(marks("I can't go", 'I can go').length, 0);
});

test('原文的字與標點一個都不能少；沒有辨識文字時全部算沒聽到', () => {
  const s = "Well, it's 25% — really!";
  assert.equal(compare(s, 'x').tokens.map((t) => t.text).join(''), s);
  const r = compare('We made it', '');
  assert.deepEqual([r.ok, r.total], [0, 3]);
  assert.ok(r.tokens.filter((t) => t.word).every((t) => t.status === 'missing'));
});
