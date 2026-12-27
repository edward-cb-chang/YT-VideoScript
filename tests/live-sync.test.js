// 即時翻譯排程（lib/captions.js createLiveSync）：滾動式自動字幕上，中文要跟著英文往前走，不能卡在舊句子。
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../lib/captions.js');
const fixture = require('./fixtures/rolling-asr-sample.json');

// 虛擬時鐘：setTimer / clearTimer / now 都走這裡
function clock() {
  let t = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer(fn, ms) { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer(id) { timers.delete(id); },
    advance(to) {
      for (;;) {
        let next = null;
        for (const [id, x] of timers) if (x.at <= to && (!next || x.at < next[1].at)) next = [id, x];
        if (!next) break;
        timers.delete(next[0]); t = next[1].at; next[1].fn();
      }
      t = to;
    }
  };
}

// 把四個字幕視窗串成逐字冒出來的字幕流（重疊的開頭去掉），再模擬播放器的兩行滾動顯示
function rollingStream() {
  const words = [];
  for (const w of fixture.windows) {
    let ws = w.split(' ');
    for (let k = Math.min(ws.length, 3); k > 0; k--) {
      if (words.slice(-k).join(' ') === ws.slice(0, k).join(' ')) { ws = ws.slice(k); break; }
    }
    words.push(...ws);
  }
  const frames = []; // { at, text, first }：每 250ms 多一個字；畫面最多兩行、每行 8 個字
  const PER_LINE = 8;
  words.forEach((_, i) => {
    const n = i + 1;
    const lineStart = Math.max(0, (Math.ceil(n / PER_LINE) - 2) * PER_LINE);
    frames.push({ at: 250 * n, text: words.slice(lineStart, n).join(' '), first: lineStart, last: i });
  });
  return { words, frames };
}

function simulate({ plan, latency }) {
  const ck = clock();
  const { words, frames } = rollingStream();
  let shown = null;
  const requests = [];
  const sync = C.createLiveSync({
    setTimer: ck.setTimer, clearTimer: ck.clearTimer, now: ck.now,
    request(text, kind, v) {
      const last = frames.find((fr) => fr.text === text).last; // 送出時畫面最後一個字的位置
      requests.push({ text, kind, at: ck.now() });
      ck.setTimer(() => sync.result(v, kind, { src: text, last, kind }), latency[kind]);
    },
    show(zh) { shown = zh; }
  });
  const snapshots = [];
  const end = frames[frames.length - 1].at + 6000;
  let f = 0;
  for (let t = 0; t <= end; t += 50) {
    ck.advance(t);
    while (f < frames.length && frames[f].at <= t) { sync.update(frames[f].text, plan); f++; }
    if (t >= 6000 && t % 2000 === 0 && f < frames.length) snapshots.push({ at: t, frame: frames[f - 1], shown });
  }
  return { words, frames, snapshots, requests };
}

for (const [name, plan, latency] of [
  ['Google 來源', { main: { debounce: 250, maxWait: 1000 } }, { main: 400 }],
  ['Claude + Google 先頂著', { fast: { debounce: 250, maxWait: 1000 }, main: { debounce: 600, maxWait: null } }, { fast: 400, main: 3500 }],
  ['Claude（沒開 Google 退回）', { main: { debounce: 600, maxWait: 2000 } }, { main: 3500 }]
]) {
  test(`滾動式自動字幕（合成字幕）：${name} 時中文跟著英文往前走`, () => {
    const { words, frames, snapshots } = simulate({ plan, latency });
    assert.ok(frames.length > 40 && snapshots.length >= 4);
    // 只有 Claude 時要等 2 秒 + 3.5 秒才回來，允許落後一行（8 個字）；有 Google 頂著時要和畫面上的英文重疊
    const allowBehind = plan.fast || latency.main < 1000 ? 0 : 8;
    const srcs = snapshots.map((s) => s.shown && s.shown.src);
    snapshots.forEach((s, i) => {
      assert.ok(s.shown, `第 ${i + 1} 次截圖時已經有中文`);
      // 顯示的譯文來源要和畫面上的英文有重疊（或只落後很少），不能停在很久以前的句子
      const behind = s.frame.first - s.shown.last;
      assert.ok(s.shown.last >= s.frame.first || (allowBehind && behind <= allowBehind),
        `第 ${i + 1} 次截圖：英文「${s.frame.text}」，中文來源「${s.shown.src}」`);
    });
    assert.ok(new Set(srcs).size >= snapshots.length - 1, '中文要一直更新，不能多次停在同一句');
  });
}

test('舊版行為（只在回來時字幕還是同一句才顯示）在滾動字幕上會卡住：確認測試能抓到這個問題', () => {
  const ck = clock();
  const { frames } = rollingStream();
  let current = '';
  let shown = null;
  let timer = null;
  let shownCount = 0;
  for (let t = 0, f = 0; t <= frames[frames.length - 1].at + 2000; t += 50) {
    ck.advance(t);
    while (f < frames.length && frames[f].at <= t) {
      const text = frames[f++].text;
      current = text;
      ck.clearTimer(timer);
      timer = ck.setTimer(() => ck.setTimer(() => { if (text === current) { shown = text; shownCount++; } }, 3500), 600);
    }
  }
  assert.ok(shownCount <= 1, '舊版在字幕持續滾動時幾乎不會更新中文');
  assert.ok(shown === null || shown === frames[frames.length - 1].text);
});

test('createLiveSync：同一版本 main 取代 fast；舊版本的結果不覆蓋新的；known 立刻顯示並取消排程', () => {
  const ck = clock();
  const shown = [];
  const reqs = [];
  const sync = C.createLiveSync({ setTimer: ck.setTimer, clearTimer: ck.clearTimer, now: ck.now,
    request: (text, kind, v) => reqs.push({ text, kind, v }), show: (zh, kind) => shown.push(kind + ':' + zh) });
  const plan = { fast: { debounce: 250, maxWait: 1000 }, main: { debounce: 600 } };
  const v1 = sync.update('Hello there.', plan);
  ck.advance(700);
  assert.deepEqual(reqs.map((r) => r.kind), ['fast', 'main']);
  assert.equal(sync.result(v1, 'fast', 'G1'), true);
  assert.equal(sync.result(v1, 'main', 'C1'), true);   // 同版本，品質較好 → 取代
  assert.equal(sync.result(v1, 'fast', 'G1b'), false); // 同版本，品質較差 → 不蓋掉
  const v2 = sync.update('Next line.', plan);
  ck.advance(1000);
  assert.equal(sync.result(v2, 'fast', 'G2'), true);
  assert.equal(sync.result(v1, 'main', 'C1-late'), false); // 舊版本晚回來 → 不覆蓋
  assert.equal(sync.isCurrent(v2), true);
  sync.update('Known line.', plan);
  const before = reqs.length;
  assert.equal(sync.known('已知'), true);
  ck.advance(5000);
  assert.equal(reqs.length, before, 'known 之後不再送請求');
  assert.deepEqual(shown, ['fast:G1', 'main:C1', 'fast:G2', 'known:已知']);
  // maxWait：字幕每 200ms 變一次（debounce 永遠等不到），最晚 1 秒也會送出最新的文字
  reqs.length = 0;
  for (let i = 0; i < 10; i++) { sync.update('w' + i, { main: { debounce: 250, maxWait: 1000 } }); ck.advance(ck.now() + 200); }
  assert.ok(reqs.length >= 1 && reqs.every((r) => r.kind === 'main'));
  assert.equal(reqs[0].text, 'w4');
});

test('整句顯示：上一句的翻譯晚到，不能蓋到下一句英文上', () => {
  const shown = [], asked = [];
  const c = clock();
  const live = C.createLiveSync({ request: (text, kind, v) => asked.push({ text, v }), show: (zh) => shown.push(zh),
    setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now, whole: () => true });
  live.update('First sentence.', { fast: { debounce: 0 } });
  c.advance(1);
  live.update('Second sentence.', { fast: { debounce: 0 } });
  assert.equal(live.result(asked[0].v, 'fast', '第一句'), false);
  c.advance(2);
  live.update('Second sentence.', { main: { debounce: 0 } }); // 同一句重排：先前送出的翻譯照用
  assert.equal(live.result(asked[1].v, 'fast', '第二句'), true);
  assert.deepEqual(shown, ['第二句']);
});
