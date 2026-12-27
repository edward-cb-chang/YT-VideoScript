// 速度相關：限流閘門、Google 大批次與 429、Claude 限流時稍後再送、page-hook 一開頁面就要整份字幕。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const T = require('../lib/translate-core.js');
const H = require('../native-host/host-core.js');

const ROOT = path.join(__dirname, '..');
const KEY = 'sk-ant-api03-' + 'S'.repeat(40) + 'WXYZ';
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// 載入 background.js；等待不真的等，改成把假時間往前撥
function background({ sync = {}, local = {}, fetchImpl }) {
  const area = (data) => ({ get: async (q) => (typeof q === 'string' ? { [q]: data[q] } : { ...q, ...data }), set: async (o) => { Object.assign(data, o); }, remove: async () => {}, setAccessLevel: async () => {} });
  let onMessage;
  const calls = [];
  let clock = 0; // 假時間：等待多久就往前撥多久
  const ctx = {
    chrome: {
      runtime: { id: 'x', onMessage: { addListener: (f) => { onMessage = f; } }, onInstalled: { addListener() {} } },
      storage: { local: area(local), sync: area(sync), onChanged: { addListener() {} } },
      tabs: { query: (q, cb) => cb([]), sendMessage() {} }
    },
    URL, AbortController, structuredClone, console, clearTimeout,
    setTimeout: (f, ms = 0) => (ms >= 5000 ? setTimeout(f, 1e6).unref() : setTimeout(() => { clock += ms; f(); }, 0)), // 逾時用的長計時器不觸發
    fetch: async (url, opts = {}) => {
      const q = opts.body && !String(url).includes('anthropic') ? new URLSearchParams(opts.body).get('q') : new URL(url).searchParams.get('q');
      calls.push({ url: String(url), method: opts.method || 'GET', q, body: opts.body });
      return fetchImpl({ url: String(url), q, opts, n: calls.length });
    }
  };
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.importScripts = (...files) => files.forEach((f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx));
  vm.createContext(ctx);
  vm.runInContext('{ const real = Date.now; Date.now = () => real() + globalThis.__clock(); }', Object.assign(ctx, { __clock: () => clock }));
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), ctx);
  const send = (msg) => new Promise((r) => onMessage(msg, { id: 'x', url: 'https://www.youtube.com/' }, (res) => r(JSON.parse(JSON.stringify(res)))));
  return { send, calls };
}
const reply = (status, body, headers = {}) => ({ ok: status === 200, status, json: async () => body, headers: { get: (k) => headers[k] ?? null } });
const googleEcho = ({ q }) => reply(200, [[[q.split('\n').map((s) => '譯' + s).join('\n')]], null, 'en']);
const lines = (n) => Array.from({ length: n }, (_, i) => `This is caption line number ${i}.`);

test('createGate：同時最多 N 個，排隊時優先度小的先做，失敗不會卡住', async () => {
  const gate = T.createGate(1);
  const order = [];
  let running = 0;
  const job = (name, fail) => async () => { assert.equal(++running, 1); await tick(); running--; order.push(name); if (fail) throw Error(name); };
  const first = gate(2, job('first', true)).catch(() => 'failed');
  const rest = [gate(2, job('list')), gate(1, job('cues')), gate(0, job('line'))];
  assert.equal(await first, 'failed');
  await Promise.all(rest);
  assert.deepEqual(order, ['first', 'line', 'cues', 'list']);
});

test('createRateLimiter.waitMs：還要等多久才有名額', () => {
  const rl = T.createRateLimiter(1, 1000);
  assert.equal(rl.waitMs(0), 0);
  rl.tryTake(0);
  assert.equal(rl.waitMs(400), 600);
  assert.equal(rl.waitMs(1000), 0);
});

test('CUE_PLANS：每個來源都有；Claude 的批次不超過已安裝的橋接程式上限', () => {
  assert.deepEqual(Object.keys(T.CUE_PLANS).sort(), [...T.PROVIDERS].sort());
  for (const p of ['claude', 'claude_cli']) {
    const req = T.buildHostRequest({ mode: 'cues', items: lines(T.CUE_PLANS[p].items) });
    assert.equal(H.validateRequest(req).ok, true);
    assert.equal(req.items.length, T.CUE_PLANS[p].items);
  }
});

test('Google 整份字幕：80 行一個請求（長文字用 POST），逐行對齊', async () => {
  const h = background({ fetchImpl: googleEcho });
  const items = lines(80);
  const r = await h.send({ type: 'translateCues', items, provider: 'google', target: 'zh-TW' });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].method, 'POST');
  assert.deepEqual(r.items, items.map((s) => '譯' + s));
  await h.send({ type: 'translate', text: 'Hello', provider: 'google', target: 'zh-TW' });
  assert.equal(h.calls[1].method, 'GET');
});

test('Google 行數對不上：對半拆開重送，仍逐行對齊', async () => {
  const h = background({
    fetchImpl: ({ q }) => { // 含第 5 行的多行請求都會把第一個換行吃掉
      const zh = q.split('\n').map((s) => '譯' + s).join('\n');
      return reply(200, [[[/number 5\./.test(q) ? zh.replace('\n', ' ') : zh]], null, 'en']);
    }
  });
  const items = lines(16);
  const r = await h.send({ type: 'translateCues', items, provider: 'google', target: 'zh-TW' });
  assert.deepEqual(r.items, items.map((s) => '譯' + s));
});

test('Google 429：等一下再送就成功，不算失敗', async () => {
  const h = background({ fetchImpl: (c) => (c.n === 1 ? reply(429) : googleEcho(c)) });
  const r = await h.send({ type: 'translateCues', items: ['a', 'b'], provider: 'google', target: 'zh-TW' });
  assert.deepEqual(r.items, ['譯a', '譯b']);
  assert.equal(h.calls.length, 2);
});

test('Google 一直 429：整份字幕回報稍後再送（retryIn），期間不再打 Google；即時翻譯照舊回錯誤', async () => {
  const h = background({ fetchImpl: () => reply(429) });
  const r = await h.send({ type: 'translateCues', items: ['a', 'b'], provider: 'google', target: 'zh-TW', wait: true });
  assert.deepEqual([r.ok, r.items], [true, [null, null]]);
  assert.ok(r.retryIn > 0 && r.retryIn <= 10000, String(r.retryIn));
  const n = h.calls.length;
  assert.equal(n, 4);
  const live = await h.send({ type: 'translate', text: 'x', provider: 'google', target: 'zh-TW' });
  assert.equal(live.ok, false);
  assert.match(live.error, /429/);
  assert.equal(h.calls.length, n);
});

test('Google 同時最多兩個請求', async () => {
  let running = 0, max = 0;
  const h = background({ fetchImpl: async (c) => { max = Math.max(max, ++running); await tick(5); running--; return googleEcho(c); } });
  await Promise.all(lines(6).map((text) => h.send({ type: 'translate', text, provider: 'google', target: 'zh-TW' })));
  assert.equal(max, 2);
});

test('Claude 429：整份字幕（wait）不退回 Google，回報 retryIn；沒有 wait 時照舊退回', async () => {
  const h = background({
    local: { claudeApiKey: KEY }, sync: { provider: 'claude', fallback: true },
    fetchImpl: (c) => (c.url.includes('anthropic') ? reply(429, {}, { 'retry-after': '20' }) : googleEcho(c))
  });
  const r = await h.send({ type: 'translateCues', items: ['one', 'two'], provider: 'claude', wait: true });
  assert.deepEqual([r.ok, r.items], [true, [null, null]]);
  assert.ok(r.retryIn > 15000 && r.retryIn <= 20000, String(r.retryIn));
  assert.equal(h.calls.filter((c) => c.url.includes('googleapis')).length, 0);
  const old = await h.send({ type: 'translateCues', items: ['one', 'two'], provider: 'claude' });
  assert.deepEqual([old.via, old.items], ['google', ['譯one', '譯two']]);
});

test('Claude 認證錯誤：就算 wait 也直接退回 Google', async () => {
  const h = background({
    local: { claudeApiKey: KEY }, sync: { provider: 'claude', fallback: true },
    fetchImpl: (c) => (c.url.includes('anthropic') ? reply(401, {}) : googleEcho(c))
  });
  const r = await h.send({ type: 'translateCues', items: ['one'], provider: 'claude', wait: true });
  assert.equal(r.retryIn, undefined);
  assert.deepEqual(r.items, ['譯one']);
});

// ---- page-hook.js ----
const VIDEO = 'abcDEF12345';
const panel = (...texts) => ({ x: texts.map((simpleText, i) => ({ macroMarkersPanelItemViewModel: {
  item: { timelineItemViewModel: { contentItems: [{ transcriptSegmentViewModel: { simpleText } }] } },
  onTap: { innertubeCommand: { watchEndpoint: { videoId: VIDEO, startTimeSeconds: i * 5 } } } } })) });
function pageHook(responses) {
  const listeners = [], posted = [];
  let fetches = 0;
  const win = {
    addEventListener: (t, f) => listeners.push(f),
    postMessage: (m) => { posted.push(m); listeners.forEach((f) => f({ source: win, data: m })); },
    fetch: async () => { const r = responses[Math.min(fetches++, responses.length - 1)]; return { ok: Boolean(r), json: async () => r }; }
  };
  const ctx = { window: win, location: { origin: 'https://www.youtube.com', search: '?v=' + VIDEO }, URLSearchParams, URL, btoa, Date, Promise,
    setTimeout: (f, ms) => setTimeout(f, ms / 100), XMLHttpRequest: function () {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'page-hook.js'), 'utf8'), ctx);
  return { win, ask: () => win.postMessage({ source: 'ytt-content', type: 'transcript', videoId: VIDEO }),
    got: () => posted.filter((m) => m.source === 'ytt-hook' && m.type === 'transcript'), posted, fetches: () => fetches };
}
const ready = (win) => { win.ytcfg = { get: (k) => (k === 'INNERTUBE_CONTEXT' ? {} : '') }; };

test('page-hook：頁面設定還沒好就先要，設定一好馬上送；同一部影片只送一次請求，晚載入的內容腳本用 replay 拿到', async () => {
  const p = pageHook([panel('hello', 'world')]);
  p.ask();
  await tick(10);
  assert.equal(p.fetches(), 0);
  ready(p.win);
  p.ask();
  await tick(30);
  assert.equal(p.fetches(), 1);
  assert.equal(p.got().length, 1);
  assert.equal(p.got()[0].segments.map((s) => s.text).join(), 'hello,world');
  p.win.postMessage({ source: 'ytt-content', type: 'replay' });
  p.ask();
  assert.equal(p.got().length, 3);
  assert.equal(p.fetches(), 1);
});

test('page-hook：第一次沒拿到會再試；一直沒有就回空的', async () => {
  const p = pageHook([null, panel('late')]);
  ready(p.win);
  p.ask();
  await tick(60);
  assert.equal(p.fetches(), 2);
  assert.equal(p.got()[0].segments.length, 1);
  const none = pageHook([null]);
  ready(none.win);
  none.ask();
  await tick(120);
  assert.equal(none.fetches(), 3);
  assert.equal(none.got().map((m) => m.segments.length).join(), '0');
});

test('用量上限可以留幾個名額給比較急的請求', () => {
  const l = T.createRateLimiter(4, 1000);
  assert.deepEqual([l.tryTake(0, 2), l.tryTake(10, 2), l.tryTake(20, 2)], [true, true, false]);
  assert.equal(l.waitMs(20, 2), 980);
  assert.deepEqual([l.tryTake(20), l.tryTake(30), l.tryTake(40)], [true, true, false]);
  assert.equal(l.waitMs(40, 2), 980); // 要等到只剩一個（20 的那個也到期），才又有名額
  assert.equal(l.waitMs(40), 960);
});
