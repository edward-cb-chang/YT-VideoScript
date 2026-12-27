// 整句顯示：自動字幕重新切成句子、依播放時間找句子、取不到整份字幕時從畫面字幕累積
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../lib/captions.js');
const transcript = require('./fixtures/transcript-sample.json');
const rolling = require('./fixtures/rolling-asr-sample.json');

// 文字 → 每個字一個時間（間隔 step 秒）
const W = (text, t0 = 0, step = 0.3) => text.split(' ').map((w, i) => ({ t: t0 + i * step, w }));
const texts = (cues) => cues.map((c) => c.text);
const norm = (s) => s.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();

test('有標點：句號、問號斷句，太短的句子和下一句合併', () => {
  const cues = C.buildSentences(W('Okay, we are live. Hello chat. How is it going? Thanks for joining us today.'));
  assert.deepEqual(texts(cues), ['Okay, we are live.', 'Hello chat. How is it going?', 'Thanks for joining us today.']);
  cues.forEach((c, i) => {
    assert.ok(c.end > c.start);
    if (cues[i + 1]) assert.ok(c.end <= cues[i + 1].start + 1e-9);
  });
});

test('沒有標點：超過 softWords 在口語開頭詞前斷，超過 maxWords 一定斷', () => {
  const text = "we planted we've planted a row of mint by the window um we call it maple uh the pot the soil itself isn't that special but it holds a lot of our watering habits right into the pot so that even you know a neighbour";
  const cues = C.buildSentences(W(text));
  assert.ok(cues.length >= 3);
  cues.forEach((c) => assert.ok(c.text.split(' ').length <= 22, c.text));
  assert.equal(cues.map((c) => c.text).join(' '), text); // 不漏字、不重複
  assert.ok(/^(um|uh|so|and|but|right|like)\b/.test(cues[1].text), cues[1].text); // 斷在口語開頭詞前
});

test('長停頓斷句；單獨的 [Music] 自成一句，句中的標記略過', () => {
  const words = [...W('and that was the end of the first part', 0), { t: 6, w: '[Music]' }, { t: 9, w: '[Music]' },
    ...W('now we come back with [laughter] the second part', 15)];
  const cues = C.buildSentences(words);
  assert.deepEqual(texts(cues), ['and that was the end of the first part', '[Music]', 'now we come back with the second part']);
  assert.equal(cues[1].marker, true);
  assert.equal(C.markerZh('[Music]'), '[音樂]');
  assert.equal(C.markerZh('[Applause]'), '[掌聲]');
  assert.equal(C.markerZh('[crowd noise]'), '[crowd noise]');
  assert.equal(C.isMarker('[Music]'), true);
  assert.equal(C.isMarker('[Music] hello'), false);
  // 一句話中間停頓超過 1.2 秒也會斷
  const paused = C.buildSentences([...W('I think that we should', 0), ...W('probably go home now', 5)]);
  assert.deepEqual(texts(paused), ['I think that we should', 'probably go home now']);
});

test('超長句：沒有標點也沒有停頓，最多 22 個字、最長 9 秒', () => {
  const long = Array.from({ length: 70 }, (_, i) => 'word' + i).join(' ');
  const cues = C.buildSentences(W(long, 0, 0.2));
  cues.forEach((c) => assert.ok(c.text.split(' ').length <= 22));
  assert.equal(cues.map((c) => c.text).join(' '), long);
  const slow = C.buildSentences(W(Array.from({ length: 20 }, (_, i) => 'w' + i).join(' '), 0, 1.0)); // 每字 1 秒
  slow.forEach((c) => assert.ok(c.text.split(' ').length <= 10, c.text));
});

test('ASR json3：逐字時間（tOffsetMs），略過換行事件', () => {
  const data = { events: [
    { tStartMs: 0, dDurationMs: 99999, id: 1 },
    { tStartMs: 1000, dDurationMs: 4000, wWinId: 1, segs: [{ utf8: 'water' }, { utf8: ' the', tOffsetMs: 300 }, { utf8: ' mint.', tOffsetMs: 600 }] },
    { tStartMs: 2000, dDurationMs: 4000, wWinId: 1, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 2000, dDurationMs: 4000, wWinId: 1, segs: [{ utf8: '[Music]' }] }
  ] };
  const words = C.parseAsrWords(data);
  assert.deepEqual(words, [{ t: 1, w: 'water' }, { t: 1.3, w: 'the' }, { t: 1.6, w: 'mint.' }, { t: 2, w: '[Music]' }]);
  assert.deepEqual(texts(C.buildSentences(words)), ['water the mint.', '[Music]']);
  assert.deepEqual(C.parseAsrWords(null), []);
});

test('字幕記錄（合成資料）：照時間切的片段合併成完整句子', () => {
  const words = C.transcriptWords(transcript.segments);
  const cues = C.buildSentences(words);
  // 所有字都還在、順序不變（句中的 [sighs] 這類標記除外）
  assert.equal(norm(cues.filter((c) => !c.marker).map((c) => c.text).join(' ')), norm(transcript.segments.map((s) => s.text).join(' ')));
  cues.forEach((c, i) => {
    assert.ok(c.text.split(' ').length <= 22, c.text);
    if (i) assert.ok(c.start >= cues[i - 1].start);
  });
  // 跨片段的句子合成一句：「…you can set up one of your own,」這類句子原本被切在兩段
  assert.ok(cues.some((c) => /^Okay, we are live\.$/.test(c.text)));
  assert.ok(cues.some((c) => c.text === 'So, do I need to buy a special pot?'));
  assert.ok(cues.some((c) => /we call it maple/.test(c.text)));
  // 片段開頭的時間要對得上（第一句從 0.32 秒開始）
  assert.equal(cues[0].start, 0.32);
  // 段落之間空很久時，字不會被攤到空檔裡
  assert.ok(cues.every((c) => c.end - c.start <= 12));
});

test('時間對應與拖動進度：cueForTime', () => {
  const cues = C.buildSentences(C.transcriptWords(transcript.segments));
  assert.equal(C.cueForTime(cues, 0), -1);              // 第一句還沒開始
  assert.equal(C.cueForTime(cues, 0.32), 0);
  const k = cues.findIndex((c) => /we call it maple/.test(c.text));
  const mid = (cues[k].start + cues[k + 1].start) / 2;
  assert.equal(C.cueForTime(cues, mid), k);            // 一句顯示期間固定是同一句
  assert.equal(C.cueForTime(cues, cues[k + 1].start), k + 1);
  assert.equal(C.cueForTime(cues, cues[2].start + 0.01), 2); // 往回拖：直接重算，回到前面那句
  assert.equal(C.cueForTime(cues, mid), k);                 // 再拖回來
  assert.equal(C.cueForTime(cues, 1e9), cues.length - 1);
  assert.equal(C.cueForTime([], 3), -1);
});

// 從滾動字幕視窗組出逐字出現、兩行滾動的畫面
function rollingFrames() {
  const words = [];
  for (const w of rolling.windows) {
    let ws = w.split(' ');
    for (let k = Math.min(ws.length, 3); k > 0; k--) if (words.slice(-k).join(' ') === ws.slice(0, k).join(' ')) { ws = ws.slice(k); break; }
    words.push(...ws);
  }
  return { words, frames: words.map((_, i) => { const n = i + 1; const s = Math.max(0, (Math.ceil(n / 8) - 2) * 8); return words.slice(s, n).join(' '); }) };
}

test('退路（從畫面滾動字幕累積）：吐出完整句子，不漏字、不重複', () => {
  const { words, frames } = rollingFrames();
  const acc = C.createSentenceAccumulator();
  const out = [];
  frames.forEach((f, i) => out.push(...acc.push(f, i * 300)));
  assert.ok(acc.pending > 0);
  out.push(...acc.poll(frames.length * 300 + 2000)); // 停頓後吐出最後一句
  assert.equal(out.join(' '), words.join(' '));
  assert.equal(out[0], 'planted a row of mint, right?');
  assert.equal(out[1], 'Um we call it Maple.');
  out.forEach((s) => assert.ok(s.split(' ').length <= 22, s));
  // 同一個畫面重複出現（字幕沒變）不會重複加字
  const again = C.createSentenceAccumulator();
  again.push('hello there my friend', 0);
  assert.deepEqual(again.push('hello there my friend', 100), []);
  assert.deepEqual(again.poll(5000), ['hello there my friend']);
  // 太久沒有句尾：maxMs 到了也會吐出，不讓面板空白太久
  const slow = C.createSentenceAccumulator({ maxMs: 3000 });
  slow.push('so this keeps going', 0);
  slow.push('so this keeps going and going', 1000);
  assert.deepEqual(slow.poll(2000), []);
  slow.push('so this keeps going and going and going', 2000);
  assert.deepEqual(slow.poll(3100), ['so this keeps going and going and going']);
  // 標記
  const mk = C.createSentenceAccumulator();
  assert.deepEqual(mk.push('[Music]', 0), ['[Music]']);
});
