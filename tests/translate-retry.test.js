// 整份翻譯沒翻出來之後的事（背景程式這一半）：本機橋接斷線再接回、額度用完不重打、使用者在等的那一批、重送時不再問 Google。
// 內容腳本隔多久重送、跳到缺譯文處，不在這個檔的範圍。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

// 假的本機橋接程式。h.state：'up' 正常回覆；'down' 一送就斷線、也啟動不了。h.answer(msg) 是正常時的回覆
function background({ sync = {} } = {}) {
  const h = { state: 'up', clock: 0, posted: [], google: 0, connects: 0 };
  h.answer = (msg) => ({ ok: true, items: msg.items.map((s) => '中' + s) });
  const area = (data) => ({ get: async (q) => (typeof q === 'string' ? { [q]: data[q] } : { ...q, ...data }), set: async (o) => { Object.assign(data, o); }, remove: async () => {}, setAccessLevel: async () => {} });
  const later = (f) => setImmediate(f);
  let onMessage;
  const runtime = {
    id: 'x', lastError: undefined, onMessage: { addListener: (f) => { onMessage = f; } }, onInstalled: { addListener() {} },
    connectNative() {
      h.connects++;
      let answered, dropped;
      return {
        onMessage: { addListener: (f) => { answered = f; } }, onDisconnect: { addListener: (f) => { dropped = f; } },
        disconnect() {},
        postMessage: (msg) => later(() => { if (h.state === 'down') return dropped(); h.posted.push(msg); answered(h.answer(msg)); })
      };
    },
    sendNativeMessage(host, msg, cb) {
      later(() => {
        if (h.state === 'down') runtime.lastError = { message: 'Native host has exited.' }; else h.posted.push(msg);
        cb(h.state === 'down' ? undefined : h.answer(msg));
        runtime.lastError = undefined;
      });
    }
  };
  const ctx = {
    chrome: { runtime, storage: { local: area({}), sync: area({ provider: 'claude_cli', fallback: true, ...sync }), onChanged: { addListener() {} } }, tabs: { query: (q, cb) => cb([]), sendMessage() {} } },
    URL, AbortController, structuredClone, console, clearTimeout,
    setTimeout: (f, ms = 0) => { const t = setTimeout(f, ms); if (ms >= 5000) t.unref(); return t; },
    fetch: async (url, opts = {}) => {
      h.google++;
      const q = opts.body ? new URLSearchParams(opts.body).get('q') : new URL(url).searchParams.get('q');
      return { ok: true, status: 200, json: async () => [[[q.split('\n').map((s) => '譯' + s).join('\n')]], null, 'en'], headers: { get: () => null } };
    }
  };
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.importScripts = (...files) => files.forEach((f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx));
  vm.createContext(ctx);
  vm.runInContext('{ const real = Date.now; Date.now = () => real() + globalThis.__clock(); }', Object.assign(ctx, { __clock: () => h.clock }));
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), ctx);
  h.cues = (items, extra = {}) => new Promise((r) => onMessage({ type: 'translateCues', items, provider: 'claude_cli', wait: true, ...extra },
    { id: 'x', url: 'https://www.youtube.com/' }, (res) => r(JSON.parse(JSON.stringify(res)))));
  return h;
}

test('本機橋接中途斷線：那一批先給 Google 暫譯，冷卻過後接回來照樣用 Claude', async () => {
  const h = background();
  assert.deepEqual((await h.cues(['a'])).vias, ['claude_cli']);
  h.state = 'down';
  const lost = await h.cues(['b']);
  assert.deepEqual([lost.ok, lost.vias, lost.items], [true, ['google'], ['譯b']]);
  h.state = 'up';
  const posted = h.posted.length;
  assert.deepEqual((await h.cues(['c'])).vias, ['google'], '剛斷線的一分鐘內不去啟動');
  assert.equal(h.posted.length, posted);
  h.clock += 61000;
  assert.deepEqual((await h.cues(['b', 'c'])).vias, ['claude_cli', 'claude_cli']);
});

test('額度用完（429）：回報多久後再送，冷卻期間一個請求都不打，使用者在等的也一樣', async () => {
  const h = background();
  h.answer = () => ({ ok: false, code: 'rate', message: 'Claude（ant）請求太頻繁或已達用量上限（429）' });
  const first = await h.cues(['a', 'b']);
  assert.deepEqual([first.ok, first.items], [true, [null, null]]);
  assert.ok(first.retryIn > 25000 && first.retryIn <= 30000, String(first.retryIn));
  for (const urgent of [false, true]) assert.ok((await h.cues(['c'], { urgent })).retryIn > 0);
  assert.equal(h.posted.length, 1);
  assert.equal(h.google, 0);
});

test('每分鐘上限快用完時，使用者跳到的那一批還送得出去', async () => {
  const h = background();
  for (let i = 0; i < 32; i++) await h.cues(['line ' + i]);
  assert.ok((await h.cues(['more'])).retryIn > 0);
  assert.equal(h.posted.length, 32);
  assert.deepEqual((await h.cues(['jumped here'], { urgent: true })).vias, ['claude_cli']);
});

test('重送已經有暫譯的行：Claude 還是沒翻出來就回失敗，不再問一次 Google', async () => {
  const h = background();
  h.answer = () => ({ ok: false, code: 'other', message: 'ant 執行失敗' });
  const r = await h.cues(['a', 'b'], { standIn: true });
  assert.deepEqual([r.ok, r.code], [false, 'other']);
  assert.equal(h.google, 0);
});
