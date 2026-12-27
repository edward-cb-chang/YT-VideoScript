const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../lib/captions.js');

test('parseTimedTextUrl / isUploaderTrack', () => {
  const up = C.parseTimedTextUrl('/api/timedtext?v=abcDEF12345&lang=en&fmt=json3&pot=xyz');
  assert.deepEqual(up, { videoId: 'abcDEF12345', lang: 'en', kind: '', tlang: '', fmt: 'json3' });
  assert.equal(C.isUploaderTrack(up), true);
  assert.equal(C.isUploaderTrack(C.parseTimedTextUrl('https://www.youtube.com/api/timedtext?v=abcDEF12345&lang=en&kind=asr')), false);
  assert.equal(C.isUploaderTrack(C.parseTimedTextUrl('https://www.youtube.com/api/timedtext?v=abcDEF12345&lang=en&tlang=zh-Hant')), false);
  assert.equal(C.parseTimedTextUrl('https://evil.example.com/api/timedtext?v=abcDEF12345'), null);
  assert.equal(C.parseTimedTextUrl('https://www.youtube.com/api/timedtext?v=bad id'), null);
});

const json3 = {
  events: [
    { tStartMs: 0, dDurationMs: 1000 },                                  // 沒有 segs
    { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'Hello ' }, { utf8: 'there.' }] },
    { tStartMs: 3000, dDurationMs: 1500, segs: [{ utf8: '\n' }] },       // 只有換行
    { tStartMs: 3000, dDurationMs: 2000, segs: [{ utf8: 'I work at\nOpenStreetMap.' }] },
    { tStartMs: 6000, dDurationMs: 1000, segs: [{ utf8: 'Bye.' }] }
  ]
};

test('parseJson3：合併片段、略過空白事件', () => {
  const cues = C.parseJson3(json3);
  assert.deepEqual(cues, [
    { start: 1, end: 3, text: 'Hello there.' },
    { start: 3, end: 5, text: 'I work at OpenStreetMap.' },
    { start: 6, end: 7, text: 'Bye.' }
  ]);
  assert.deepEqual(C.parseJson3(null), []);
});

test('nextBatch：從播放位置往後挑還沒翻的行，第一批可以很小，到結尾再補前面', () => {
  const cues = Array.from({ length: 10 }, (_, i) => ({ start: i, end: i + 1, text: 'x'.repeat(9) }));
  const state = new Array(10).fill(0);
  assert.deepEqual(C.nextBatch(cues, state, 5, 2, 1000), [5, 6]);          // 第一批：播放位置附近，只取 2 行
  [5, 6].forEach((i) => { state[i] = 1; });                                 // 翻譯中的不會再挑
  assert.deepEqual(C.nextBatch(cues, state, 5, 4, 1000), [7, 8, 9]);       // 不跨過結尾拼到開頭
  [7, 8, 9].forEach((i) => { state[i] = 2; });
  assert.deepEqual(C.nextBatch(cues, state, 5, 4, 1000), [0, 1, 2, 3]);    // 後面都好了，補前面
  state[2] = 2;                                                            // 已翻好的（本機紀錄）跳過
  assert.deepEqual(C.nextBatch(cues, state, 0, 4, 1000), [0, 1, 3, 4]);
  assert.deepEqual(C.nextBatch(cues, state, 1, 100, 25), [1, 3]);          // 字數上限
  assert.deepEqual(C.nextBatch(cues, state, 99, 4, 1000), [0, 1, 3, 4]);   // 超出範圍的位置
  assert.deepEqual(C.nextBatch(cues, new Array(10).fill(2), 3, 4, 1000), []);
  // 拖動進度：同一份 state，從新位置重新挑
  const s2 = new Array(10).fill(0);
  [0, 1, 2].forEach((i) => { s2[i] = 2; });
  assert.deepEqual(C.nextBatch(cues, s2, 8, 4, 1000), [8, 9]);
});

test('cueIndexes：畫面文字對應到整份字幕的哪幾行', () => {
  const cues = C.parseJson3(json3);
  const tr = { cues, textIndex: C.buildTextIndex(cues) };
  assert.deepEqual(C.cueIndexes(tr, 'I work at  OpenStreetMap.', 0), [1]);
  assert.deepEqual(C.cueIndexes(tr, 'not in track', 1.5), []);
  assert.deepEqual(C.cueIndexes(null, 'Bye.', 6), []);
});

test('lookupTranslation：先比對文字，再比對時間', () => {
  const cues = C.parseJson3(json3);
  const track = { cues, textIndex: C.buildTextIndex(cues), translations: ['你好。', '我在 OpenStreetMap 工作。', null] };
  assert.equal(C.lookupTranslation(track, 'hello   THERE.', 0), '你好。');
  assert.equal(C.lookupTranslation(track, 'Bye.', 6.5), null); // 還沒翻好
  // 兩行同時顯示時用時間找
  const overlap = [{ start: 0, end: 5, text: 'One' }, { start: 1, end: 5, text: 'two' }];
  const t2 = { cues: overlap, textIndex: C.buildTextIndex(overlap), translations: ['一', '二'] };
  assert.equal(C.lookupTranslation(t2, 'One two', 2), '一 二');
  assert.equal(C.lookupTranslation(t2, 'One two', 6), null);
  assert.equal(C.lookupTranslation(null, 'x', 0), null);
});

test('cuesAt / indexAt', () => {
  const cues = [{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 5, end: 6 }];
  assert.deepEqual(C.cuesAt(cues, 1), [0]);
  assert.deepEqual(C.cuesAt(cues, 4.5), []);
  assert.equal(C.indexAt(cues, 5.5), 2);
  assert.equal(C.indexAt(cues, -1), 0);
});

test('createRollingWords：逐字冒出、兩行滾動時每個字只交出一次，附第一次出現的時間與最完整的句子', () => {
  const r = C.createRollingWords();
  const show = (text, t) => r.update(text.split(' ').map((w) => ({ w, phrase: '' })), text, t);
  assert.deepEqual([show('turn', 1), show('turn the', 1.4), show('turn the lights', 1.8)], [[], [], []]);
  assert.equal(r.timeOf(0, 'turn'), 1);
  assert.deepEqual(r.settle().map((x) => [x.w, x.t, x.ctx]), [['turn', 1, 'turn the lights'], ['the', 1.4, 'turn the lights'], ['lights', 1.8, 'turn the lights']]);
  assert.deepEqual(r.settle(), []);
  show('turn the lights off now', 3);
  assert.deepEqual(show('off now please', 5).map((x) => x.w), []);         // 捲走的那一行已經記過
  assert.deepEqual(show('something else', 6).map((x) => [x.w, x.t]), [['off', 3], ['now', 3], ['please', 5]]);
  show('turn again', 7);                                                    // 8 秒內同一個字：畫面重畫，不再算
  assert.deepEqual(r.settle().map((x) => x.w), ['again']);
  assert.equal(r.timeOf(0, 'turn'), 1);
  show('turn', 40);
  assert.deepEqual(r.settle().map((x) => [x.w, x.t]), [['turn', 40]]);
  r.reset();
  r.update([{ w: 'figure', phrase: 'figure out' }, { w: 'out', phrase: '' }], 'figure out', 2);
  assert.deepEqual(r.settle().map((x) => x.w), ['figure', 'figure out', 'out']);
});
