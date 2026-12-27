// 字幕一整行只給一個時間時的斷句。每一項在 1.13.1 的 lib/captions.js 上會失敗。
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../lib/captions.js');

const line = (start, seconds, text) => ({ tStartMs: start * 1000, dDurationMs: seconds * 1000, segs: [{ utf8: text }] });
const asr = (...events) => C.buildSentences(C.parseAsrWords({ events }));
const texts = (cues) => cues.map((c) => c.text);

test('同一行裡的兩句有各自的開始時間，不會只看得到後面那句', () => {
  const cues = asr(line(1, 6, 'We tried it two times. It failed both of those times.'));
  assert.deepEqual(texts(cues), ['We tried it two times.', 'It failed both of those times.']);
  assert.ok(cues[1].start > cues[0].start + 1, JSON.stringify(cues));
});

test('時間只差一點點的兩行一起分配，後面的句子不會擠在同一瞬間', () => {
  const words = C.parseAsrWords({ events: [line(1, 4, 'we tried it two times'), line(1.05, 4, 'and it failed')] });
  for (let i = 1; i < words.length; i++) assert.ok(words[i].t - words[i - 1].t > 0.1, JSON.stringify(words));
});

test('字幕記錄：一行字很少、後面是長音樂時，那幾個字仍是一句', () => {
  const cues = C.buildSentences(C.transcriptWords([{ start: 0, text: 'thank you all' }, { start: 30, text: 'welcome back to the show' }]));
  assert.deepEqual(texts(cues), ['thank you all', 'welcome back to the show']);
});

test('字幕記錄：講得慢、一行很長時，句子不會碎成一兩個字', () => {
  const segs = ['what I would really like us to', 'think about before the next', 'release is who owns the tests'].map((text, i) => ({ start: i * 8, text }));
  const cues = C.buildSentences(C.transcriptWords(segs));
  cues.forEach((c) => assert.ok(c.text.split(' ').length >= 4, JSON.stringify(texts(cues))));
});

test('逐字有時間的自動字幕不受影響', () => {
  const data = { events: [{ tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: 'built' }, { utf8: ' a', tOffsetMs: 300 }, { utf8: ' framework.', tOffsetMs: 600 }] }] };
  assert.deepEqual(C.parseAsrWords(data), [{ t: 1, w: 'built' }, { t: 1.3, w: 'a' }, { t: 1.6, w: 'framework.' }]);
});

test('字幕記錄：每行約 5 秒、講得稍慢時，不在每一行的邊界硬切', () => {
  const segs = ['what I would really like us to', 'think about before the next', 'release is who owns the tests'].map((text, i) => ({ start: i * 5, text }));
  const cues = C.buildSentences(C.transcriptWords(segs));
  assert.ok(cues[0].text.includes('us to think'), JSON.stringify(texts(cues)));
});

test('行界之後真的停很久，還是照停頓斷句', () => {
  const cues = C.buildSentences(C.transcriptWords([{ start: 0, text: 'that is all for this part' }, { start: 9, text: 'now the second part begins' }]));
  assert.deepEqual(texts(cues), ['that is all for this part', 'now the second part begins']);
});

test('一行裡有長單字時，不在行中間把句子切開', () => {
  const cues = asr(line(0, 3.9, 'She mitigates the risk early.'), line(4, 3.9, 'Nothing here yet.'));
  assert.deepEqual(texts(cues), ['She mitigates the risk early.', 'Nothing here yet.']);
  const slow = C.buildSentences(C.transcriptWords([{ start: 0, text: 'our understanding of the situation changed' }, { start: 20, text: 'so we stopped' }]));
  assert.equal(slow[0].text, 'our understanding of the situation changed');
});
