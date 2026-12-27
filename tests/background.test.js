// 在 Node 的 vm 裡載入 background.js，用假的 chrome.* 與 fetch 驗證：
// API key 隔離、來源切換與退回、資料遷移、單字反查。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const EXT_ID = 'testextid';
const KEY = 'sk-ant-api03-' + 'S'.repeat(40) + 'WXYZ';

function makeArea(initial = {}) {
  const data = { ...initial };
  const listeners = [];
  const pick = (q) => {
    if (q == null) return { ...data };
    if (typeof q === 'string') return q in data ? { [q]: data[q] } : {};
    if (Array.isArray(q)) return Object.fromEntries(q.filter((k) => k in data).map((k) => [k, data[k]]));
    return Object.fromEntries(Object.entries(q).map(([k, d]) => [k, k in data ? structuredClone(data[k]) : d]));
  };
  return {
    data, listeners, accessLevel: null,
    get(q, cb) { const r = structuredClone(pick(q)); if (cb) cb(r); return Promise.resolve(r); },
    set(obj) { Object.assign(data, structuredClone(obj)); return Promise.resolve(); },
    remove(keys) { [].concat(keys).forEach((k) => delete data[k]); return Promise.resolve(); },
    setAccessLevel(o) { this.accessLevel = o.accessLevel; return Promise.resolve(); }
  };
}

// 閒置幾十秒才收掉的連線：測試做完就結束，不等它
const idle = (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); if (ms >= 15000) t.unref(); return t; };
function load({ local = {}, sync = {}, fetchImpl, native }) {
  const localArea = makeArea(local);
  const syncArea = makeArea(sync);
  let onMessage = null;
  const fetchCalls = [];
  const nativeCalls = [];
  const logs = [];
  const chrome = {
    runtime: {
      id: EXT_ID, lastError: undefined,
      onMessage: { addListener: (fn) => { onMessage = fn; } },
      onInstalled: { addListener: () => {} },
      // native messaging：native(host, msg) 回傳 { res } 或 { lastError }
      sendNativeMessage(host, msg, cb) {
        nativeCalls.push({ host, msg: JSON.parse(JSON.stringify(msg)) });
        const r = native ? native(host, msg) : { lastError: 'Specified native messaging host not found.' };
        setTimeout(() => {
          chrome.runtime.lastError = r.lastError ? { message: r.lastError } : undefined;
          cb(r.res);
          chrome.runtime.lastError = undefined;
        }, 0);
      }
    },
    storage: { local: localArea, sync: syncArea, onChanged: { addListener: () => {} } },
    tabs: { query: (q, cb) => cb([]), sendMessage: () => {} }
  };
  const ctx = {
    chrome, URL, AbortController, setTimeout: idle, clearTimeout, structuredClone, Promise, JSON, Date, Math,
    console: { log: (...a) => logs.push(a), warn: (...a) => logs.push(a), error: (...a) => logs.push(a) },
    fetch: async (url, opts) => { fetchCalls.push({ url, opts }); return fetchImpl(url, opts); }
  };
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.importScripts = (...files) => files.forEach((f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx));
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), ctx);

  const send = (msg, sender) => new Promise((resolve) => {
    // 回應來自另一個 vm realm，轉成本 realm 的物件才能用 deepStrictEqual 比較
    const r = onMessage(msg, sender, (res) => resolve(res === undefined ? res : JSON.parse(JSON.stringify(res))));
    if (r !== true) resolve(undefined);
  });
  const fromTab = { id: EXT_ID, tab: { id: 1 }, url: 'https://www.youtube.com/watch?v=abcDEF12345' };
  const fromPopup = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/popup.html` };
  return { chrome, localArea, syncArea, fetchCalls, nativeCalls, logs, send, fromTab, fromPopup };
}

const json = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => body,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null }
});
const googleOk = (text) => json(200, [[[text, 'x']], null, 'en']);

test('storage.local 鎖定為只有擴充功能自己的頁面可讀', async () => {
  const h = load({ fetchImpl: () => googleOk('x') });
  await h.send({ type: 'data.get' }, h.fromTab);
  assert.equal(h.localArea.accessLevel, 'TRUSTED_CONTEXTS');
});

test('內容腳本不能讀、寫或測試 API key；popup 可以，而且只拿到遮罩', async () => {
  const h = load({ local: { claudeApiKey: KEY }, fetchImpl: () => googleOk('x') });
  for (const type of ['key.status', 'key.set', 'key.clear', 'claude.test', 'bank.clear', 'learning.enable', 'learning.rollback', 'learning.status', 'learning.retry', 'history.read', 'speaking.feedback', 'constructor']) {
    assert.equal(await h.send({ type, key: KEY }, h.fromTab), undefined, type);
  }
  assert.equal(await h.send({ type: 'key.status' }, { id: 'other-extension', url: 'chrome-extension://other-extension/x.html' }), undefined);
  const st = await h.send({ type: 'key.status' }, h.fromPopup);
  assert.equal(st.set, true);
  assert.ok(!JSON.stringify(st).includes('SSSS'));
  assert.equal(h.localArea.data.claudeApiKey, KEY);
  const bad = await h.send({ type: 'key.set', key: 'nope' }, h.fromPopup);
  assert.equal(bad.ok, false);
  await h.send({ type: 'key.clear' }, h.fromPopup);
  assert.equal(h.localArea.data.claudeApiKey, undefined);
});

test('API key 不會寫進 sync，也不會出現在回應或 log', async () => {
  const h = load({ sync: { provider: 'claude' }, fetchImpl: (url) => url.includes('anthropic') ? json(401, { error: { type: 'authentication_error' } }) : googleOk('你好') });
  await h.send({ type: 'key.set', key: KEY }, h.fromPopup);
  const res = await h.send({ type: 'translate', text: 'Hello', target: 'zh-TW', provider: 'claude' }, h.fromTab);
  assert.equal(h.syncArea.data.claudeApiKey, undefined);
  assert.ok(!JSON.stringify(res).includes(KEY));
  assert.ok(!JSON.stringify(h.logs).includes(KEY));
});

test('Claude 翻譯：請求格式正確', async () => {
  const h = load({
    local: { claudeApiKey: KEY }, sync: { provider: 'claude' },
    fetchImpl: () => json(200, { content: [{ type: 'text', text: '你好' }], stop_reason: 'end_turn' })
  });
  const res = await h.send({ type: 'translate', text: 'Hello', provider: 'claude' }, h.fromTab);
  assert.deepEqual({ ok: res.ok, text: res.text, via: res.via, source: res.source }, { ok: true, text: '你好', via: 'claude', source: 'en' });
  const call = h.fetchCalls[0];
  assert.equal(call.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(call.opts.method, 'POST');
  assert.equal(call.opts.headers['x-api-key'], KEY);
  const body = JSON.parse(call.opts.body);
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.match(body.messages[0].content, /<subtitle>Hello<\/subtitle>/);
});

test('Claude 401 → 退回 Google 並提示；之後冷卻期間不再打 Claude', async () => {
  const h = load({
    local: { claudeApiKey: KEY }, sync: { provider: 'claude', fallback: true },
    fetchImpl: (url) => url.includes('anthropic') ? json(401, { error: { type: 'authentication_error' } }) : googleOk('你好')
  });
  const r1 = await h.send({ type: 'translate', text: 'Hello', provider: 'claude' }, h.fromTab);
  assert.equal(r1.ok, true);
  assert.equal(r1.via, 'google');
  assert.match(r1.notice, /401/);
  await h.send({ type: 'translate', text: 'Again', provider: 'claude' }, h.fromTab);
  assert.equal(h.fetchCalls.filter((c) => c.url.includes('anthropic')).length, 1);
});

test('Claude 429 且關閉退回 → 回傳錯誤訊息', async () => {
  const h = load({
    local: { claudeApiKey: KEY }, sync: { provider: 'claude', fallback: false },
    fetchImpl: () => json(429, { error: { type: 'rate_limit_error' } }, { 'retry-after': '20' })
  });
  const r = await h.send({ type: 'translate', text: 'Hello', provider: 'claude' }, h.fromTab);
  assert.equal(r.ok, false);
  assert.match(r.error, /429/);
});

test('沒有 API key → 不發請求，退回 Google', async () => {
  const h = load({ sync: { provider: 'claude' }, fetchImpl: () => googleOk('你好') });
  const r = await h.send({ type: 'translate', text: 'Hello', provider: 'claude' }, h.fromTab);
  assert.equal(r.via, 'google');
  assert.match(r.notice, /尚未設定/);
  assert.ok(h.fetchCalls.every((c) => !c.url.includes('anthropic')));
});

test('本機限流：一分鐘超過 40 次 Claude 請求就改用 Google', async () => {
  const h = load({
    local: { claudeApiKey: KEY }, sync: { provider: 'claude' },
    fetchImpl: (url) => url.includes('anthropic') ? json(200, { content: [{ type: 'text', text: '譯' }] }) : googleOk('g')
  });
  let google = 0;
  for (let i = 0; i < 45; i++) {
    const r = await h.send({ type: 'translate', text: 'line ' + i, provider: 'claude' }, h.fromTab);
    if (r.via === 'google') google++;
  }
  assert.equal(google, 5);
});

test('整份字幕（cues）與單字查詢走 Claude 時回傳陣列', async () => {
  const h = load({
    local: { claudeApiKey: KEY }, sync: { provider: 'claude' },
    fetchImpl: (url, opts) => {
      const n = (JSON.parse(opts.body).messages[0].content.match(/<item /g) || []).length;
      return json(200, { content: [{ type: 'text', text: JSON.stringify(Array.from({ length: n }, (_, i) => '譯' + i)) }] });
    }
  });
  const c = await h.send({ type: 'translateCues', items: ['a', 'b', 'c'], provider: 'claude' }, h.fromTab);
  assert.deepEqual(c.items, ['譯0', '譯1', '譯2']);
  const l = await h.send({ type: 'lookup', words: ['apt', 'take off'], context: 'An apt remark', provider: 'claude' }, h.fromTab);
  assert.deepEqual(l.items, ['譯0', '譯1']);
});

// ---------- Claude（本機 ant CLI，經 native messaging host） ----------
test('claude_cli：送出固定格式的請求給 host，不讀 API key、不打 Anthropic API', async () => {
  const h = load({
    local: { claudeApiKey: KEY }, sync: { provider: 'claude_cli', claudeModel: 'claude-sonnet-5-5' },
    fetchImpl: () => { throw new Error('不應該發出 fetch'); },
    native: () => ({ res: { ok: true, text: '你好' } })
  });
  const r = await h.send({ type: 'translate', text: 'Hello', provider: 'claude_cli' }, h.fromTab);
  assert.deepEqual({ ok: r.ok, text: r.text, via: r.via }, { ok: true, text: '你好', via: 'claude_cli' });
  assert.equal(h.fetchCalls.length, 0);
  assert.equal(h.nativeCalls[0].host, 'com.ytt.ant_bridge');
  assert.deepEqual(h.nativeCalls[0].msg, { v: 1, mode: 'line', model: 'claude-sonnet-5-5', target: 'zh-TW', text: 'Hello' });
  assert.ok(!JSON.stringify(h.nativeCalls).includes(KEY));
});

test('claude_cli：host 未安裝 → 退回 Google 並提示安裝；冷卻期間不再呼叫 host', async () => {
  const h = load({ sync: { provider: 'claude_cli', fallback: true }, fetchImpl: () => googleOk('你好') });
  const r = await h.send({ type: 'translate', text: 'Hello', provider: 'claude_cli' }, h.fromTab);
  assert.equal(r.via, 'google');
  assert.match(r.notice, /尚未安裝本機橋接程式/);
  await h.send({ type: 'translate', text: 'Again', provider: 'claude_cli' }, h.fromTab);
  assert.equal(h.nativeCalls.length, 1);
});

test('claude_cli：ant 未登入 → 退回 Google 並顯示 host 的訊息', async () => {
  const h = load({
    sync: { provider: 'claude_cli', fallback: true }, fetchImpl: () => googleOk('你好'),
    native: () => ({ res: { ok: false, code: 'auth', message: 'ant 尚未登入：請在終端機執行 ant auth login' } })
  });
  const r = await h.send({ type: 'translate', text: 'Hello', provider: 'claude_cli' }, h.fromTab);
  assert.equal(r.via, 'google');
  assert.match(r.notice, /ant auth login/);
});

test('claude_cli：關閉退回時回傳錯誤；host 回傳格式不對也算錯誤', async () => {
  const h = load({ sync: { provider: 'claude_cli', fallback: false }, fetchImpl: () => googleOk('x'), native: () => ({ res: { ok: true } }) });
  const r = await h.send({ type: 'translate', text: 'Hello', provider: 'claude_cli' }, h.fromTab);
  assert.equal(r.ok, false);
  assert.match(r.error, /沒有回傳譯文/);
  const h2 = load({ sync: { provider: 'claude_cli', fallback: false }, fetchImpl: () => googleOk('x'), native: (host, msg) => ({ res: { ok: true, items: [...msg.items, 'extra'] } }) });
  const c = await h2.send({ type: 'translateCues', items: ['a', 'b'], provider: 'claude_cli' }, h2.fromTab);
  assert.equal(c.ok, false);
});

test('claude_cli：整份字幕與單字查詢', async () => {
  const h = load({
    sync: { provider: 'claude_cli' }, fetchImpl: () => googleOk('x'),
    native: (host, msg) => ({ res: { ok: true, items: msg.items.map((_, i) => '譯' + i) } })
  });
  const c = await h.send({ type: 'translateCues', items: ['a', 'b', 'c'], provider: 'claude_cli' }, h.fromTab);
  assert.deepEqual([c.via, c.items], ['claude_cli', ['譯0', '譯1', '譯2']]);
  const l = await h.send({ type: 'lookup', words: ['apt'], context: 'An apt remark', provider: 'claude_cli' }, h.fromTab);
  assert.deepEqual(l.items, ['譯0']);
  assert.equal(h.nativeCalls[1].msg.context, 'An apt remark');
});

test('claude_cli：設定頁「測試連線」可指定來源；內容腳本不能呼叫', async () => {
  const h = load({ sync: { provider: 'claude_cli' }, fetchImpl: () => googleOk('x'), native: () => ({ res: { ok: true, text: '你好，世界。' } }) });
  assert.equal(await h.send({ type: 'claude.test', provider: 'claude_cli' }, h.fromTab), undefined);
  const r = await h.send({ type: 'claude.test', provider: 'claude_cli' }, h.fromPopup);
  assert.deepEqual(r, { ok: true, text: '你好，世界。' });
});

test('ping：回報背景程式版本（設定頁用來偵測插件沒有完整重新載入）', async () => {
  const h = load({ fetchImpl: () => googleOk('x') });
  const r = await h.send({ type: 'ping' }, h.fromPopup);
  assert.equal(r.ok, true);
  assert.equal(r.version, require('../manifest.json').version);
});

test('版本號一致：translate-core VERSION、manifest.json、package.json', () => {
  const T = require('../lib/translate-core.js');
  assert.equal(T.VERSION, require('../manifest.json').version);
  assert.equal(T.VERSION, require('../package.json').version);
  assert.equal(T.VERSION, require('../native-host/host-core.js').VERSION);
});

test('claude_cli：橋接程式回傳說明文字時過濾掉；只有說明就退回 Google', async () => {
  const chatty = '你好，我是字幕翻譯引擎。依照規則只輸出譯文： 來自星星的你 [音樂]';
  const h = load({ sync: { provider: 'claude_cli' }, fetchImpl: () => googleOk('谷歌譯文'), native: () => ({ res: { ok: true, text: chatty } }) });
  const r = await h.send({ type: 'translate', text: 'you from the star [Music]', target: 'zh-TW', provider: 'claude_cli' }, h.fromTab);
  assert.equal(r.text, '來自星星的你 [音樂]');
  const h2 = load({ sync: { provider: 'claude_cli' }, fetchImpl: () => googleOk('谷歌譯文'), native: () => ({ res: { ok: true, text: '我是字幕翻譯引擎，依照規則處理。' } }) });
  const r2 = await h2.send({ type: 'translate', text: 'you from the star', target: 'zh-TW', provider: 'claude_cli' }, h2.fromTab);
  assert.equal(r2.ok, true);
  assert.equal(r2.via, 'google');
  assert.match(r2.notice, /不是譯文/);
});

// ---- list／cues：id 對應、只重試缺的、逐項退回 Google ----
// Google 假回應：把每行原文加上「G:」，多行用換行接起來（與 googleList 的切法一致）
const googleEcho = (url) => {
  const q = decodeURIComponent(new URL(url).searchParams.get('q'));
  return googleOk(q.split('\n').map((s) => 'G:' + s).join('\n'));
};
// host 假回應：照 id 格式解析後的結果（等長、缺的是 null）。skip(text) 回傳 true 的那幾行「Claude 沒翻出來」
const hostSkipping = (skip) => (host, msg) => ({ res: { ok: true, items: msg.items.map((s) => (skip(s, msg) ? null : 'C:' + s)) } });

test('重現：音效標記 [Applause] 不送給 Claude，直接顯示 [掌聲]；重複的行只送一次', async () => {
  const h = load({ sync: { provider: 'claude_cli' }, fetchImpl: googleEcho, native: hostSkipping(() => false) });
  const r = await h.send({ type: 'translateCues', items: ['[Applause]', 'Thank you.', '[Applause]', 'Thank you.', '[Music]', 'Bye.'], provider: 'claude_cli' }, h.fromTab);
  assert.deepEqual(r.items, ['[掌聲]', 'C:Thank you.', '[掌聲]', 'C:Thank you.', '[音樂]', 'C:Bye.']);
  assert.equal(r.via, 'claude_cli');
  assert.equal(r.notice, undefined);
  assert.equal(h.nativeCalls.length, 1);
  assert.deepEqual(h.nativeCalls[0].msg.items, ['Thank you.', 'Bye.']);
  assert.equal(h.fetchCalls.length, 0); // 沒有退回 Google
});

test('部分回應：保留對上的結果，只把缺的送回 Claude 重試；重試成功就不退回 Google', async () => {
  let first = true;
  const h = load({
    sync: { provider: 'claude_cli' }, fetchImpl: googleEcho,
    native: (host, msg) => {
      const skip = first ? new Set(['b', 'd']) : new Set();
      first = false;
      return { res: { ok: true, items: msg.items.map((s) => (skip.has(s) ? null : 'C:' + s)) } };
    }
  });
  const r = await h.send({ type: 'translateCues', items: ['a', 'b', 'c', 'd'], provider: 'claude_cli' }, h.fromTab);
  assert.deepEqual(r.items, ['C:a', 'C:b', 'C:c', 'C:d']);
  assert.deepEqual(r.vias, ['claude_cli', 'claude_cli', 'claude_cli', 'claude_cli']);
  assert.equal(r.notice, undefined);
  assert.deepEqual(h.nativeCalls.map((c) => c.msg.items), [['a', 'b', 'c', 'd'], ['b', 'd']]);
  assert.equal(h.fetchCalls.length, 0);
});

test('重試後仍缺的才逐項退回 Google，提示寫出確切數量；其他項目仍是 Claude', async () => {
  const h = load({ sync: { provider: 'claude_cli' }, fetchImpl: googleEcho, native: hostSkipping((s) => s === 'apt') });
  const r = await h.send({ type: 'lookup', words: ['ubiquitous', 'apt', 'take off'], context: 'An apt remark', provider: 'claude_cli' }, h.fromTab);
  assert.deepEqual(r.items, ['C:ubiquitous', 'G:apt', 'C:take off']);
  assert.deepEqual(r.vias, ['claude_cli', 'google', 'claude_cli']);
  assert.equal(r.via, 'claude_cli');
  assert.match(r.notice, /1 個單字已改用 Google 翻譯/);
  // 第 0 輪 3 個，之後只重試 apt（最多再兩輪）
  assert.deepEqual(h.nativeCalls.map((c) => c.msg.items), [['ubiquitous', 'apt', 'take off'], ['apt'], ['apt']]);
  // 只有 apt 送去 Google
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(new URL(h.fetchCalls[0].url).searchParams.get('q'), 'apt');
});

test('整份字幕：舊版 host 數量不符（整批 parse 錯誤）→ 拆小批重試，不整批改用 Google', async () => {
  // 模擬已安裝的舊版 host：超過 2 行就「合併」成少一項 → host 回 parse 錯誤
  const h = load({
    sync: { provider: 'claude_cli' }, fetchImpl: googleEcho,
    native: (host, msg) => (msg.items.length > 2
      ? { res: { ok: false, code: 'parse', message: '單字查詢結果數量不符' } }
      : { res: { ok: true, items: msg.items.map((s) => 'C:' + s) } })
  });
  const items = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8'];
  const r = await h.send({ type: 'translateCues', items, provider: 'claude_cli' }, h.fromTab);
  assert.deepEqual(r.items, items.map((s) => 'C:' + s));
  assert.equal(r.notice, undefined);
  assert.deepEqual(h.nativeCalls.map((c) => c.msg.items.length), [8, 4, 4, 2, 2, 2, 2]);
  assert.equal(h.fetchCalls.length, 0);
});

test('整份字幕：Claude 一直缺同一行 → 只有那一行退回 Google，訊息是「行字幕」不是「單字」', async () => {
  const h = load({ sync: { provider: 'claude_cli' }, fetchImpl: googleEcho, native: hostSkipping((s) => s === 'that lasts?') });
  const items = ['to build something', 'that lasts?', '[Applause]', 'Thank you.'];
  const r = await h.send({ type: 'translateCues', items, provider: 'claude_cli' }, h.fromTab);
  assert.deepEqual(r.items, ['C:to build something', 'G:that lasts?', '[掌聲]', 'C:Thank you.']);
  assert.match(r.notice, /^Claude 重試後仍沒翻出來：1 行字幕已改用 Google 翻譯$/);
  assert.doesNotMatch(r.notice, /單字/);
});

test('認證／逾時這類錯誤不重試，剩下的全部退回 Google，提示寫出數量與原因', async () => {
  const h = load({ sync: { provider: 'claude_cli' }, fetchImpl: googleEcho,
    native: () => ({ res: { ok: false, code: 'auth', message: 'ant 尚未登入：請在終端機執行 ant auth login' } }) });
  const r = await h.send({ type: 'lookup', words: ['apt', 'meticulous'], provider: 'claude_cli' }, h.fromTab);
  assert.deepEqual(r.items, ['G:apt', 'G:meticulous']);
  assert.equal(r.via, 'google');
  assert.equal(h.nativeCalls.length, 1);
  assert.equal(r.notice, 'ant 尚未登入：請在終端機執行 ant auth login：2 個單字已改用 Google 翻譯');
});

test('關閉退回：部分結果照回，缺的留 null 並提示；全部失敗才回錯誤', async () => {
  const h = load({ sync: { provider: 'claude_cli', fallback: false }, fetchImpl: googleEcho, native: hostSkipping((s) => s === 'b') });
  const r = await h.send({ type: 'translateCues', items: ['a', 'b'], provider: 'claude_cli' }, h.fromTab);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items, ['C:a', null]);
  assert.match(r.notice, /1 行字幕 Claude 重試後仍沒翻出來（未開啟退回 Google）/);
  assert.equal(h.fetchCalls.length, 0);
});

test('Claude API（API key）路徑：id 物件回應缺一項 → 只重試那一項', async () => {
  const bodies = [];
  const h = load({
    local: { claudeApiKey: KEY }, sync: { provider: 'claude' },
    fetchImpl: (url, opts) => {
      if (!url.startsWith('https://api.anthropic.com')) return googleEcho(url);
      const content = JSON.parse(opts.body).messages[0].content;
      bodies.push(content);
      const ids = [...content.matchAll(/<item id="(\d+)">([^<]*)<\/item>/g)];
      const obj = Object.fromEntries(ids.filter(([, , t]) => bodies.length > 1 || t !== 'b').map(([, id, t]) => [id, '譯' + t]));
      return json(200, { content: [{ type: 'text', text: JSON.stringify(obj) }] });
    }
  });
  const r = await h.send({ type: 'translateCues', items: ['a', 'b', 'c'], provider: 'claude' }, h.fromTab);
  assert.deepEqual(r.items, ['譯a', '譯b', '譯c']);
  assert.equal(bodies.length, 2);
  assert.match(bodies[1], /<item id="1">b<\/item>/);
  assert.doesNotMatch(bodies[1], /<item id="2">/);
});

test('內容腳本先載入 word-list.js 再載入 content.js；本機通訊與 Anthropic API 是選用權限', () => {
  const manifest = require('../manifest.json');
  const js = manifest.content_scripts.find((c) => c.js.includes('content.js')).js;
  assert.ok(js.indexOf('lib/word-list.js') >= 0 && js.indexOf('lib/word-list.js') < js.indexOf('content.js'));
  assert.deepEqual(manifest.permissions, ['storage', 'alarms']);
  assert.deepEqual(manifest.optional_permissions, ['nativeMessaging']);
  // 跟讀只多開放一個頁面給 youtube.com 嵌入，不加任何權限
  assert.deepEqual(manifest.web_accessible_resources, [{ resources: ['practice.html'], matches: ['https://www.youtube.com/*'] }]);
  assert.deepEqual(manifest.optional_host_permissions, ['https://api.anthropic.com/*']);
});

test('還沒允許「與本機程式通訊」時，claude_cli 回清楚的錯誤；沒有人用的舊操作已移除', async () => {
  const h = load({ sync: { provider: 'claude_cli', fallback: true }, fetchImpl: () => googleOk('你好') });
  h.chrome.runtime.sendNativeMessage = undefined;
  const r = await h.send({ type: 'translate', text: 'Hello', provider: 'claude_cli' }, h.fromTab);
  assert.deepEqual([r.ok, r.text, r.via], [true, '你好', 'google']);
  assert.match(r.notice, /與本機程式通訊/);
  assert.equal(await h.send({ type: 'known.add', w: 'x' }, h.fromTab), undefined);
});


test('沒選 Google 又關掉「失敗時改用 Google」：任何要求 Google 的訊息都不送出；選了 Google 或允許退回就照常', async () => {
  const requests = [{ type: 'translate', text: 'Hi', provider: 'google' }, { type: 'lookup', words: ['hi'], provider: 'google' }, { type: 'translateCues', items: ['Hi'], provider: 'google' }];
  const googleHi = () => ({ ok: true, status: 200, json: async () => [[['嗨']], null, 'en'] });
  for (const provider of ['browser', 'claude']) {
    const h = load({ sync: { provider, fallback: false }, fetchImpl: googleHi });
    for (const m of requests) assert.equal((await h.send(m, h.fromTab)).ok, false);
    assert.equal(h.fetchCalls.length, 0);
  }
  for (const sync of [{ provider: 'browser', fallback: true }, { provider: 'google', fallback: false }]) {
    const h = load({ sync, fetchImpl: googleHi });
    for (const m of requests) assert.equal((await h.send(m, h.fromTab)).ok, true);
    assert.equal(h.fetchCalls.length, 3);
  }
});

// ---------- 跟讀回饋 ----------
const FEEDBACK = { missed: 'paradigm 沒有出現。', tips: ['先單獨練 paradigm。'] };
const ask = { type: 'speaking.feedback', sentence: 'We picked it up.', heard: 'we picked up' };
const fromPractice = { id: EXT_ID, tab: { id: 1 }, url: `chrome-extension://${EXT_ID}/practice.html` };

test('跟讀回饋：固定走本機 ant 的 Haiku，只送原句和辨識文字；不管設定的來源、模型或有沒有 API key', async () => {
  const h = load({ local: { claudeApiKey: KEY }, sync: { provider: 'claude', claudeModel: 'claude-opus-5-5' }, fetchImpl: () => googleOk('x'), native: () => ({ res: { ok: true, feedback: FEEDBACK } }) });
  assert.deepEqual(await h.send({ ...ask, extra: 'x', videoId: 'v' }, fromPractice), { ok: true, feedback: FEEDBACK });
  assert.deepEqual(h.nativeCalls.map((c) => c.msg), [{ v: 1, mode: 'speaking', model: 'claude-haiku-5-5', target: 'zh-TW', sentence: ask.sentence, heard: ask.heard }]);
  assert.equal(h.fetchCalls.length, 0);
  assert.equal((await h.send({ ...ask, heard: ' ' }, fromPractice)).ok, false);
  assert.equal(h.nativeCalls.length, 1);
});

test('跟讀回饋：失敗就回報，絕不改用 Google 或 API key；舊版橋接程式說明要重裝；裝好後馬上能再問', async () => {
  let reply = { lastError: 'Specified native messaging host not found.' };
  const h = load({ local: { claudeApiKey: KEY }, sync: { provider: 'google', fallback: true }, fetchImpl: () => googleOk('x'), native: () => reply });
  const missing = await h.send(ask, fromPractice);
  assert.deepEqual([missing.ok, missing.code], [false, 'host_missing']);
  reply = { res: { ok: false, code: 'bad_request', message: '不支援的 mode' } };
  assert.match((await h.send(ask, fromPractice)).error, /舊版，請重新執行「安裝Claude橋接」/);
  reply = { res: { ok: true, feedback: { missed: 1 } } };
  assert.equal((await h.send(ask, fromPractice)).code, 'parse');
  reply = { res: { ok: true, feedback: FEEDBACK } };
  assert.equal((await h.send(ask, fromPractice)).ok, true);
  assert.equal(h.fetchCalls.length, 0);
});

test('整片分析被限流時不影響字幕翻譯；登入失效才一起停', async () => {
  for (const [code, line] of [['rate', '你好'], ['auth', null]]) {
    const h = load({ sync: { provider: 'claude_cli', fallback: false }, fetchImpl: () => googleOk('x'),
      native: (host, msg) => ({ res: msg.mode === 'phrases' ? { ok: false, code, message: 'm', retryAfter: 60 } : { ok: true, text: '你好' } }) });
    const a = await h.send({ type: 'phrases.analyze', provider: 'claude_cli', target: 'zh-TW', lines: [{ id: 0, text: 'Hello there.' }], candidates: [], skip: [], minutes: 1 }, h.fromTab);
    assert.equal(a.ok, false);
    const r = await h.send({ type: 'translate', text: 'Hello', provider: 'claude_cli' }, h.fromTab);
    assert.equal(r.text ?? null, line, code);
  }
});

// ---------- 句型 ----------
const fromBank = { id: EXT_ID, tab: { id: 1 }, url: `chrome-extension://${EXT_ID}/bank.html` };
const CHECK = { type: 'patterns.check', frame: 'It turns out that {clause}', zh: '結果發現…', task: { type: 'own' }, answer: 'It turns out we were wrong.' };
const GRADE = { used: 'yes', grammar: 'ok', natural: 'ok', task: 'ok', sure: 'yes', fixed: '', note: '很好' };
test('句型請 Claude：固定走本機 ant 的 Sonnet 5.5，只送題目和答案；影片頁不能批改；格式不對再要一次', async () => {
  const replies = [{ ok: false, code: 'parse', message: 'x' }, { ok: true, data: GRADE }];
  const h = load({ local: { claudeApiKey: KEY }, sync: { provider: 'google', fallback: true }, fetchImpl: () => googleOk('x'), native: () => ({ res: replies.shift() }) });
  assert.equal(await h.send(CHECK, h.fromTab), undefined);
  assert.deepEqual(await h.send({ ...CHECK, videoId: 'v' }, fromBank), { ok: true, data: GRADE });
  const { type, ...sent } = CHECK;
  assert.deepEqual(h.nativeCalls.map((c) => c.msg), Array(2).fill({ v: 1, mode: 'pattern.check', model: 'claude-sonnet-5-5', ...sent }));
  assert.equal(h.fetchCalls.length, 0);
  assert.equal((await h.send({ ...CHECK, answer: '' }, fromBank)).code, 'bad_request');
  assert.equal(h.nativeCalls.length, 2);
});
test('句型遇到舊版橋接程式：說清楚要重裝，不進入冷卻，字幕翻譯照常', async () => {
  const h = load({ sync: { provider: 'claude_cli', fallback: false }, fetchImpl: () => googleOk('x'),
    native: (host, msg) => ({ res: msg.mode === 'line' ? { ok: true, text: '你好' } : { ok: false, code: 'bad_request', message: '不支援的 mode' } }) });
  for (const [m, from] of [[CHECK, fromBank], [{ type: 'patterns.tasks', frame: CHECK.frame, zh: CHECK.zh, source: 'It turns out it works.' }, fromBank], [{ type: 'patterns.find', lines: [{ id: 0, text: 'Hello there.' }], known: [], punctuated: true }, h.fromTab]]) {
    const r = await h.send(m, from);
    assert.deepEqual([r.ok, r.code], [false, 'old_bridge'], m.type);
    assert.match(r.error, /安裝Claude橋接/);
  }
  assert.equal((await h.send({ type: 'translate', text: 'Hello', provider: 'claude_cli' }, h.fromTab)).text, '你好');
  assert.equal(h.fetchCalls.length, 0);
});

// ---------- 橋接程式的連線重用 ----------
// 假的 connectNative：answer(msg, port) 回傳回覆；沒有回傳就不回
function withPorts(h, answer) {
  const ports = [];
  h.chrome.runtime.connectNative = (host) => {
    const on = { message: [], disconnect: [] }, port = { host, sent: [], open: true };
    Object.assign(port, {
      onMessage: { addListener: (f) => on.message.push(f) }, onDisconnect: { addListener: (f) => on.disconnect.push(f) },
      reply: (r) => on.message.forEach((f) => f(r)), die: () => { port.open = false; on.disconnect.forEach((f) => f()); },
      disconnect: () => { port.open = false; },
      postMessage: (m) => { port.sent.push(m); setTimeout(() => { const r = answer(m, port); if (r) port.reply(r); }, 5); }
    });
    ports.push(port);
    return port;
  };
  return ports;
}
const cliLine = (h, text) => h.send({ type: 'translate', text, target: 'zh-TW', provider: 'claude_cli' }, h.fromTab);

test('橋接程式的連線重用：先後的請求走同一條，同時的請求各走各的，回覆不會對錯', async () => {
  const h = load({ sync: { provider: 'claude_cli' }, fetchImpl: () => googleOk('x') });
  const ports = withPorts(h, (m) => ({ ok: true, text: '譯' + m.text }));
  assert.equal((await cliLine(h, 'one')).text, '譯one');
  assert.equal((await cliLine(h, 'two')).text, '譯two');
  assert.equal(ports.length, 1);
  const texts = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
  assert.deepEqual((await Promise.all(texts.map((t) => cliLine(h, t)))).map((r) => r.text), texts.map((t) => '譯' + t));
  assert.equal(ports.length, 6);
  assert.equal(ports.filter((p) => p.open).length, 4, '最多留 4 條');
  assert.equal(h.nativeCalls.length, 0);
});

test('連不上或中途斷線：退回 sendNativeMessage，同一則訊息原樣再送；之後一段時間不再試', async () => {
  const h = load({ sync: { provider: 'claude_cli' }, fetchImpl: () => googleOk('x'), native: (host, m) => ({ res: { ok: true, text: '舊' + m.text } }) });
  const ports = withPorts(h, (m, p) => { p.die(); });
  assert.equal((await cliLine(h, 'one')).text, '舊one');
  assert.deepEqual(JSON.parse(JSON.stringify(ports[0].sent)), [h.nativeCalls[0].msg]);
  assert.equal((await cliLine(h, 'two')).text, '舊two');
  assert.equal(ports.length, 1);
});

test('橋接程式回報錯誤的連線不再用；沒有橋接程式時的提示和以前一樣', async () => {
  const h = load({ sync: { provider: 'claude_cli', fallback: false }, fetchImpl: () => googleOk('x') });
  let ports = withPorts(h, (m) => (m.text === 'bad' ? { ok: false, code: 'other', message: '壞了' } : { ok: true, text: '譯' + m.text }));
  assert.equal((await cliLine(h, 'bad')).ok, false);
  assert.equal(ports[0].open, false);
  assert.equal((await cliLine(h, 'good')).text, '譯good');
  assert.equal(ports.length, 2);
  const missing = load({ sync: { provider: 'claude_cli', fallback: false }, fetchImpl: () => googleOk('x') }), before = load({ sync: { provider: 'claude_cli', fallback: false }, fetchImpl: () => googleOk('x') });
  withPorts(missing, (m, p) => { p.die(); });
  assert.deepEqual(await cliLine(missing, 'x'), await cliLine(before, 'x'));
});

test('讀這部影片的譯文時先開好一條連線（只有本機 ant）', async () => {
  const h = load({ sync: { provider: 'claude_cli' }, fetchImpl: () => googleOk('x') });
  const ports = withPorts(h, () => null);
  await h.send({ type: 'tr.get', id: 'abcDEF12345', provider: 'google', target: 'zh-TW' }, h.fromTab);
  assert.equal(ports.length, 0);
  await h.send({ type: 'tr.get', id: 'abcDEF12345', provider: 'claude_cli', target: 'zh-TW' }, h.fromTab);
  assert.equal(ports.length, 1);
  assert.deepEqual(ports[0].sent, []);
});
