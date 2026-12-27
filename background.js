// 背景程式（service worker）：
// 1. 呼叫翻譯服務：Google 翻譯（免金鑰的公開介面）與 Claude API（使用者自己的 API key）。
//    API key 只在這裡讀取，內容腳本拿不到。
// 2. 學習資料的唯一寫入者（lib/learning-store.js 的 IndexedDB），所有寫入依序執行；選用同步到本機 SQLite。
importScripts('lib/translate-core.js', 'lib/captions.js', 'lib/vocab-store.js', 'lib/learning.js', 'lib/lemma.js', 'words.js', 'lib/legacy-import.js',
  'lib/word-list.js', 'lib/forms.js', 'lib/bank-store.js', 'lib/learning-store.js', 'lib/learning-ops.js',
  'lib/pattern-core.js', 'lib/pattern-list.js', 'lib/pattern-claude.js', 'lib/pattern-store.js', 'lib/pattern-ops.js',
  'lib/practice-log.js');
const T = self.YTTTranslate;
const S = self.YTTStore;
const C = self.YTTCaptions;
const M = self.YTTLearning;
const Q = self.YTTPatternClaude;

const KEY_NAME = 'claudeApiKey';
const CFG_DEFAULTS = { target: T.SETTINGS_DEFAULTS.target, ...T.PROVIDER_DEFAULTS };

// chrome.storage.local 只開放給擴充功能自己的頁面（popup、背景程式），內容腳本無法讀取 → API key 不會外流到網頁環境
const lockdown = chrome.storage.local.setAccessLevel
  ? chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {})
  : Promise.resolve();

// ---------- 工具 ----------
const getLocal = (defaults) => chrome.storage.local.get(defaults);
const getCfg = () => chrome.storage.sync.get(CFG_DEFAULTS);

// 所有資料寫入排隊執行，避免同時讀改寫造成資料遺失
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

// ---------- Google 翻譯 ----------
// 同時 3 個以上的請求會被擋（429），所以全部經過同一個閘門：畫面上這句先送，其次整份字幕，最後查單字
const GOOGLE_PRIORITY = { line: 0, cues: 1, list: 2 };
const GOOGLE_RETRY_MS = [600, 1500, 3500]; // 429／5xx 等一下再送
const GOOGLE_GET_MAX = 1800;               // 更長的文字改用 POST，網址才不會太長
const googleGate = T.createGate(2);
const GOOGLE_BLOCK_MS = 10000;             // 重試完還是被擋：這段時間不再送，直接回報
let googlePause = 0;   // 剛被擋：所有 Google 請求都先停到這個時間
let googleBlocked = 0; // 一直被擋：到這個時間之前都不送
class GoogleBusyError extends Error {}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function google(text, target, source, kind = 'line') {
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t' +
    '&sl=' + encodeURIComponent(source || 'auto') +
    '&tl=' + encodeURIComponent(target);
  const q = 'q=' + encodeURIComponent(text);
  const post = { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: q };
  for (let attempt = 0; ; attempt++) {
    const r = await googleGate(GOOGLE_PRIORITY[kind], async () => {
      if (Date.now() < googleBlocked) return { status: 429 };
      const wait = googlePause - Date.now();
      if (wait > 0) await pause(wait);
      const res = await (text.length > GOOGLE_GET_MAX ? fetch(url, post) : fetch(url + '&' + q));
      if (res.status === 429 && attempt < GOOGLE_RETRY_MS.length) googlePause = Date.now() + GOOGLE_RETRY_MS[attempt];
      return res;
    });
    if (r.ok) {
      const data = await r.json();
      return { text: (data[0] || []).map((seg) => seg[0] || '').join(''), source: data[2] || '' };
    }
    if (r.status === 429 && (attempt >= GOOGLE_RETRY_MS.length || Date.now() < googleBlocked)) {
      googleBlocked = Math.max(googleBlocked, Date.now() + (Date.now() < googleBlocked ? 0 : GOOGLE_BLOCK_MS));
      throw new GoogleBusyError('Google 翻譯失敗（HTTP 429）');
    }
    if ((r.status !== 429 && r.status < 500) || attempt >= GOOGLE_RETRY_MS.length) throw new Error('Google 翻譯失敗（HTTP ' + r.status + '）');
    if (r.status !== 429) await pause(GOOGLE_RETRY_MS[attempt]);
  }
}

// 一次送很多行；回來的行數對不上就對半拆開重送，合併錯誤只影響那幾行
async function googleList(items, target, source, kind = 'list') {
  const res = await google(items.join('\n'), target, source, kind);
  const parts = res.text.split('\n').map((s) => s.trim());
  if (parts.length === items.length) return parts;
  if (items.length === 1) return [parts.filter(Boolean).join(' ')];
  const half = items.length >> 1;
  const [a, b] = await Promise.all([items.slice(0, half), items.slice(half)].map((x) => googleList(x, target, source, kind)));
  return [...a, ...b];
}

// ---------- Claude API ----------
const limiter = T.createRateLimiter(40, 60 * 1000); // 每分鐘最多 40 次請求（兩種 Claude 來源共用），超過就暫時改用備援
const NO_COOLDOWN = { until: 0, code: '', message: '' };
const cooldowns = { claude: NO_COOLDOWN, claude_cli: NO_COOLDOWN }; // 各來源各自冷卻
const resetCooldowns = () => { cooldowns.claude = NO_COOLDOWN; cooldowns.claude_cli = NO_COOLDOWN; };
const coolDown = (provider, code, message, wait) => { if (wait) cooldowns[provider] = { until: Date.now() + wait, code, message }; };
// 整片分析只是加分：它被限流或伺服器忙不過來時，不要讓字幕翻譯跟著停（登入失效這類錯誤才一起停）
const cools = (mode, code) => mode !== 'phrases' || !['rate', 'overloaded', 'server'].includes(code);
const KEEP_FREE = 8; // 整份翻譯一次送很多批：留幾個名額給點字、跟讀這些有人在等的請求
const URGENT_FREE = 2; // 使用者跳到還沒翻的地方：那一批可以多用幾個保留名額
const keepFree = (mode, urgent) => (mode === 'cues' ? (urgent ? URGENT_FREE : KEEP_FREE) : 0);
function takeRequest(mode, urgent) {
  if (!limiter.tryTake(null, keepFree(mode, urgent))) throw new ClaudeError('local_rate', '本機用量保護：Claude 請求每分鐘上限 40 次');
}

chrome.storage.onChanged.addListener((changes, area) => {
  // 換了 key 或模型就重新嘗試
  if ((area === 'local' && changes[KEY_NAME]) || (area === 'sync' && (changes.claudeModel || changes.provider))) resetCooldowns();
});

class ClaudeError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// provider：'claude'（插件存的 API key，直接呼叫 API）或 'claude_cli'（本機 ant CLI，經 native messaging host）
async function claude(cfg, request, provider = 'claude') {
  const { mode, items } = request;
  const cd = cooldowns[provider] || NO_COOLDOWN;
  if (Date.now() < cd.until) throw new ClaudeError(cd.code, cd.message);
  if (provider === 'claude_cli') return claudeViaHost(cfg, request);
  const { [KEY_NAME]: key } = await getLocal({ [KEY_NAME]: '' });
  if (!key) throw new ClaudeError('no_key', '尚未設定 Claude API key（請在擴充功能設定中輸入）');
  takeRequest(mode, request.urgent);

  const body = T.buildClaudeRequest({ ...request, model: cfg.claudeModel, target: cfg.target });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), { cues: 60000, phrases: 90000 }[mode] || 15000);
  let r;
  try {
    r = await fetch(T.CLAUDE_ENDPOINT, {
      method: 'POST', headers: T.claudeHeaders(key), body: JSON.stringify(body), signal: ctrl.signal
    });
  } catch (e) {
    throw new ClaudeError('network', e.name === 'AbortError' ? 'Claude 回應逾時' : '無法連到 Claude API');
  } finally {
    clearTimeout(timer);
  }
  const json = await r.json().catch(() => null);
  if (!r.ok) {
    const err = T.describeClaudeError(r.status, json);
    if (cools(mode, err.code)) coolDown('claude', err.code, err.message, T.cooldownFor(err.code, r.headers.get('retry-after')));
    throw new ClaudeError(err.code, err.message);
  }
  const parsed = T.parseClaudeResponse(json, mode, items ? items.length : 0);
  if (!parsed.ok) throw new ClaudeError(parsed.code || 'parse', parsed.error);
  return parsed;
}

// ---------- Claude（本機 ant CLI，經 native messaging host） ----------
// 只有背景程式呼叫得到（內容腳本沒有 sendNativeMessage）；插件不碰任何 Claude 憑證，憑證留在 ant 自己手上。
// 啟動橋接程式（cmd＋node）每次約 0.25 秒，所以用過的連線留一下給下一則訊息。橋接程式本來就會一則一則處理，訊息格式不變；
// 回覆沒有編號，一條連線同時只送一則。連不上或中途斷線時，退回 sendNativeMessage（每則啟動一次）。
const PORT_IDLE_MS = 30 * 1000, PORT_LAST_MS = 5 * 60 * 1000, PORTS_KEPT = 4, PORT_RETRY_MS = 60 * 1000;
const idlePorts = [];
let portsOffUntil = 0;
function openPort() {
  if (!chrome.runtime.connectNative || Date.now() < portsOffUntil) return null;
  let raw;
  try { raw = chrome.runtime.connectNative(T.NATIVE_HOST); } catch (e) { return null; }
  const port = { raw, answer: null, used: false, timer: null };
  const drop = () => {
    clearTimeout(port.timer);
    const i = idlePorts.indexOf(port);
    if (i >= 0) idlePorts.splice(i, 1);
  };
  port.close = () => { drop(); port.answer = null; raw.disconnect(); };
  port.rest = () => { // 閒置太久就關掉，橋接程式跟著結束；最後一條留久一點，看影片時隔幾分鐘點一個字也不必重新啟動
    if (idlePorts.length >= PORTS_KEPT) { port.close(); return; }
    port.timer = setTimeout(() => {
      if (idlePorts.length > 1) port.close(); else port.timer = setTimeout(port.close, PORT_LAST_MS - PORT_IDLE_MS);
    }, PORT_IDLE_MS);
    idlePorts.push(port);
  };
  raw.onMessage.addListener((res) => { const answer = port.answer; port.answer = null; port.used = true; answer?.(res); });
  raw.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    drop();
    if (!port.used) portsOffUntil = Date.now() + PORT_RETRY_MS; // 從沒成功過：這段時間直接用原本的方式
    const answer = port.answer; port.answer = null; answer?.(null, true);
  });
  return port;
}
function takePort() {
  const port = idlePorts.pop(); // 最近用過的先用，其他的才會閒置到關掉
  if (port) clearTimeout(port.timer);
  return port || openPort();
}
// 等一下就會用到：先把橋接程式開好
const warmPort = () => { if (!idlePorts.length) openPort()?.rest(); };

function sendNative(message, timeoutMs) {
  return new Promise((resolve, reject) => {
    // nativeMessaging 是選用權限：還沒允許時 chrome.runtime 上沒有 sendNativeMessage
    if (!chrome.runtime.sendNativeMessage) {
      reject(new ClaudeError('host_missing', '尚未允許插件「與本機程式通訊」：請到設定頁啟用 ant CLI 或 SQLite 同步，並按「允許」'));
      return;
    }
    const port = takePort();
    const timer = setTimeout(() => { port?.close(); reject(new ClaudeError('timeout', '本機橋接程式回應逾時')); }, timeoutMs);
    const once = () => { try {
      chrome.runtime.sendNativeMessage(T.NATIVE_HOST, message, (res) => {
        clearTimeout(timer);
        const err = chrome.runtime.lastError;
        if (err) reject(new ClaudeError('host_missing', T.describeHostError(err.message)));
        else resolve(res);
      });
    } catch (e) {
      clearTimeout(timer);
      reject(new ClaudeError('host_missing', T.describeHostError(String(e && e.message))));
    } };
    if (!port) { once(); return; }
    port.answer = (res, lost) => {
      if (lost) { once(); return; }
      clearTimeout(timer);
      if (res?.ok) port.rest(); else port.close(); // 出錯的不留：橋接程式剛更新過的話，下次就是新的
      resolve(res);
    };
    try { port.raw.postMessage(message); } catch (e) { port.close(); once(); }
  });
}

async function claudeViaHost(cfg, request) {
  const { mode, items } = request;
  takeRequest(mode, request.urgent);
  const req = T.buildHostRequest({ ...request, model: cfg.claudeModel, target: cfg.target });
  let res;
  try {
    res = await sendNative(req, { cues: 80000, phrases: 95000 }[mode] || 40000);
  } catch (e) {
    if (e.code === 'host_missing') coolDown('claude_cli', e.code, e.message, 60 * 1000);
    throw e;
  }
  if (!res || typeof res !== 'object') throw new ClaudeError('parse', '本機橋接程式回應格式不正確');
  if (!res.ok) {
    const code = String(res.code || 'other');
    const message = (mode === 'phrases' || mode === 'speaking') && /不支援的 mode/.test(res.message) ? '本機橋接程式是舊版，請重新執行「安裝Claude橋接」' : String(res.message || '本機 ant 呼叫失敗').slice(0, 200);
    if (cools(mode, code)) coolDown('claude_cli', code, message, T.cooldownFor(code, res.retryAfter));
    throw new ClaudeError(code, message);
  }
  if (mode === 'line') {
    if (typeof res.text !== 'string' || !res.text) throw new ClaudeError('parse', '本機 ant 沒有回傳譯文');
    // 已安裝的橋接程式用的是安裝當時的 translate-core.js，這裡再過濾一次「說明文字」
    const text = T.cleanLine(res.text);
    if (!text) throw new ClaudeError('bad_output', 'Claude 回傳的不是譯文');
    return { ok: true, text: text.slice(0, 2000) };
  }
  if (mode === 'speaking') {
    const feedback = T.checkSpeaking(res.feedback);
    if (!feedback) throw new ClaudeError('parse', 'Claude 的回饋無法使用，請再試一次');
    return { ok: true, feedback };
  }
  if (mode === 'phrases') {
    const found = T.checkPhraseItems(res.items);
    if (!found) throw new ClaudeError('parse', '本機 ant 回傳的片語分析格式不正確');
    return { ok: true, items: found };
  }
  // 新版 host 回傳與請求等長、對不上的位置是 null；舊版 host 數量不符時直接回 parse 錯誤（由 claudeItems 拆小重試）
  if (!Array.isArray(res.items) || res.items.length !== (items || []).length) throw new ClaudeError('parse', mode === 'cues' ? '本機 ant 回傳的字幕行數不符' : '本機 ant 回傳的單字數量不符');
  return { ok: true, items: res.items.map((x) => (x == null || x === '' ? null : String(x).slice(0, 400))) };
}

// 使用者沒選 Google、又關掉「失敗時改用 Google」：任何文字都不送給 Google（內容腳本已經先擋，這裡再擋一次）
const googleAllowed = (cfg) => cfg.fallback || T.normalizeProvider(cfg.provider) === 'google';
const GOOGLE_OFF = { ok: false, code: 'google_off', error: '沒有送出：設定不允許改用 Google 翻譯' };

// 依設定的來源翻譯；Claude 失敗時視設定退回 Google
async function withProvider(requested, claudeFn, googleFn) {
  const cfg = await getCfg();
  const provider = T.normalizeProvider(requested);
  if (T.isClaudeProvider(provider)) {
    try {
      return { ...(await claudeFn(cfg, provider)), via: provider };
    } catch (e) {
      const message = e instanceof ClaudeError ? e.message : 'Claude 翻譯失敗';
      if (!cfg.fallback) return { ok: false, error: message, code: e.code };
      const res = await googleFn(cfg);
      return { ...res, via: 'google', notice: message + '，已暫時改用 Google 翻譯' };
    }
  }
  if (!googleAllowed(cfg)) return GOOGLE_OFF;
  return { ...(await googleFn(cfg)), via: 'google' };
}

async function handleTranslate(msg) {
  const text = String(msg.text || '').slice(0, T.MAX_INPUT_CHARS);
  return withProvider(msg.provider,
    async (cfg, provider) => {
      const r = await claude(cfg, { mode: 'line', text }, provider);
      return { ok: true, text: r.text, source: T.looksEnglish(text) ? 'en' : '' };
    },
    async (cfg) => ({ ok: true, ...(await google(text, msg.target || cfg.target, msg.source)) }));
}

// ---------- 一批單字（list）或字幕行（cues）走 Claude ----------
// 1. 不送的：空白、重複（同一批只送一次）、[Applause]／[Music] 這類音效標記（直接用對照的中文）。
// 2. Claude 先翻整批；回應以 id 對應，對不上的項目（或整批解析失敗）拆小批重試，最多再兩輪。
// 3. 重試後仍沒有的才「逐項」退回 Google（設定允許時），其他項目照用 Claude 的結果。
// 4. 認證、逾時、限流這類錯誤重試也沒用：剩下的直接退回 Google。
// 回傳 { ok, items, via, vias, notice }：vias[i] 是第 i 項實際的來源（'claude'／'claude_cli'／'google'；沒結果是 null）。
const RETRYABLE = new Set(['parse', 'bad_output', 'refusal']);
const RETRY_ROUNDS = 2;
const UNIT = { list: '個單字', cues: '行字幕' };

function splitChunks(keys, parts) {
  const size = Math.max(1, Math.ceil(keys.length / Math.max(1, parts)));
  const out = [];
  for (let i = 0; i < keys.length; i += size) out.push(keys.slice(i, i + size));
  return out;
}

async function googleEach(texts, target, source, kind) {
  try { return await googleList(texts, target, source, kind); } catch (e) { /* 多行合併送出對不上：改成一項一項送 */ }
  const out = [];
  for (const t of texts) {
    try { out.push((await google(t, target, source, kind)).text.trim() || null); } catch (e) { out.push(null); }
  }
  return out;
}

// 請求太多（API 的 429 或本機每分鐘上限）等一下就好的錯誤。整份字幕翻譯（wait）遇到時不退回 Google，
// 回報還要等多久（retryIn），由內容腳本稍後再送沒翻到的行；要等太久才照舊退回 Google。
const WAITABLE = new Set(['rate', 'local_rate', 'overloaded']);
const MAX_WAIT_MS = 60 * 1000;
const retryDelay = (code, provider, urgent) => Math.max(1000, code === 'local_rate' ? limiter.waitMs(null, keepFree('cues', urgent)) : cooldowns[provider].until - Date.now());

// urgent：使用者正在等的那一批。standIn：這批每一行畫面上都已經有 Google 暫譯，重試失敗不必再問 Google 一次
async function claudeItems(cfg, provider, mode, items, { context, target, source, wait, urgent, standIn } = {}) {
  const out = items.map(() => null);
  const vias = items.map(() => null);
  const slots = new Map(); // 去掉前後空白後的文字 → 原本的位置（重複的只送一次）
  items.forEach((s, i) => {
    const k = s.trim();
    if (!k) return;
    if (!slots.has(k)) slots.set(k, []);
    slots.get(k).push(i);
  });
  const fill = (k, v, via) => slots.get(k).forEach((i) => { out[i] = v; vias[i] = via; });

  let pending = [];
  for (const k of slots.keys()) {
    if (C.isMarker(k)) fill(k, C.markerZh(k), provider); // 音效標記不送給 Claude
    else pending.push(k);
  }

  let hardError = null;
  // 第 0 輪整批送。之後：部分對上的批次，缺的那幾項合成一小批重送；整批都對不上的（例如舊版 host 的
  // 「數量不符」）對半拆開再送（合併錯誤通常只影響附近幾行，拆小就對得上）。最多再 RETRY_ROUNDS 輪。
  let chunks = pending.length ? [pending] : [];
  for (let round = 0; round <= RETRY_ROUNDS && chunks.length && !hardError; round++) {
    const missing = [];
    const whole = [];
    for (const chunk of chunks) {
      if (hardError) { whole.push(chunk); continue; }
      try {
        const r = await claude(cfg, { mode, items: chunk, context, urgent }, provider);
        chunk.forEach((k, j) => { const v = r.items[j]; if (v) fill(k, v, provider); else missing.push(k); });
      } catch (e) {
        if (!(e instanceof ClaudeError) || !RETRYABLE.has(e.code)) hardError = e;
        whole.push(chunk);
      }
    }
    chunks = [...(missing.length ? [missing] : []), ...whole.flatMap((c) => splitChunks(c, 2))];
  }
  pending = chunks.flat();

  const ok = vias.some((v) => v === provider);
  const unit = UNIT[mode] || '項';
  const why = hardError ? (hardError instanceof ClaudeError ? hardError.message : 'Claude 翻譯失敗') : '';
  if (!pending.length) return { ok: true, items: out, via: provider, vias };
  if (wait && hardError && WAITABLE.has(hardError.code)) {
    const retryIn = retryDelay(hardError.code, provider, urgent);
    if (retryIn <= MAX_WAIT_MS) return { ok: true, items: out, via: provider, vias, retryIn, notice: why + '，稍後繼續' };
  }
  if (standIn) {
    if (!ok) return { ok: false, error: why || `Claude 重試後仍沒翻出這 ${pending.length} ${unit}`, code: hardError ? hardError.code : 'parse' };
    return { ok: true, items: out, via: provider, vias };
  }
  if (!cfg.fallback) {
    if (!ok && hardError) return { ok: false, error: why, code: hardError.code };
    if (!ok) return { ok: false, error: `Claude 重試後仍沒翻出這 ${pending.length} ${unit}`, code: 'parse' };
    return { ok: true, items: out, via: provider, vias,
      notice: `${pending.length} ${unit} Claude 重試後仍沒翻出來（未開啟退回 Google）` };
  }
  const zh = await googleEach(pending, target || cfg.target, source, mode);
  let fell = 0;
  pending.forEach((k, j) => { if (zh[j]) { fill(k, zh[j], 'google'); fell++; } });
  const notice = (why ? why + '：' : 'Claude 重試後仍沒翻出來：') + `${fell} ${unit}已改用 Google 翻譯` +
    (fell < pending.length ? `，${pending.length - fell} ${unit}沒有結果` : '');
  if (!ok && !fell) return { ok: false, error: why || `Claude 與 Google 都沒翻出這 ${pending.length} ${unit}`, code: hardError ? hardError.code : 'parse' };
  return { ok: true, items: out, via: ok ? provider : 'google', vias, notice };
}

async function withItems(msg, mode, items, googleSource) {
  const cfg = await getCfg();
  const provider = T.normalizeProvider(msg.provider);
  const target = msg.target || cfg.target;
  if (T.isClaudeProvider(provider)) {
    return claudeItems(cfg, provider, mode, items, { context: msg.context, target, source: googleSource, wait: msg.wait === true, urgent: msg.urgent === true, standIn: msg.standIn === true });
  }
  if (!googleAllowed(cfg)) return GOOGLE_OFF;
  try {
    return { ok: true, items: await googleList(items, target, googleSource, mode), via: 'google' };
  } catch (e) {
    if (msg.wait !== true || !(e instanceof GoogleBusyError)) throw e;
    return { ok: true, items: items.map(() => null), via: 'google', retryIn: Math.max(1000, googleBlocked - Date.now()), notice: 'Google 翻譯請求太頻繁，稍後繼續' };
  }
}

async function handleLookup(msg) {
  const words = (Array.isArray(msg.words) ? msg.words : []).map(String).slice(0, 40);
  if (!words.length) return { ok: true, items: [] };
  return withItems(msg, 'list', words, 'en');
}

async function handleCues(msg) {
  const items = (Array.isArray(msg.items) ? msg.items : []).map((s) => String(s).slice(0, 500))
    .slice(0, T.isClaudeProvider(T.normalizeProvider(msg.provider)) ? T.HOST_LIMITS.cues.items : T.CUE_PLANS.google.items);
  if (!items.length) return { ok: true, items: [] };
  return withItems(msg, 'cues', items, msg.source);
}

// 整片分析：挑出值得學的片語和單字。只有翻譯來源是 Claude 時才做；失敗就回報，沒有備援（Google 不會做這件事）
async function handlePhrases(msg) {
  const cfg = await getCfg();
  const provider = T.normalizeProvider(msg.provider);
  if (!T.isClaudeProvider(provider) || !Array.isArray(msg.lines) || !msg.lines.length) return { ok: false, error: '沒有可以分析的內容' };
  try {
    // 直接呼叫 API 也套用同一組長度上限
    const { lines, candidates, skip, minutes } = T.buildHostRequest({ ...msg, mode: 'phrases' });
    const r = await claude(cfg, { mode: 'phrases', lines, candidates, skip, minutes }, provider);
    return { ok: true, items: r.items, via: provider };
  } catch (e) {
    return { ok: false, error: e instanceof ClaudeError ? e.message : 'Claude 片語分析失敗', code: e.code };
  }
}

// 跟讀回饋：固定用本機 ant 的 Claude Haiku，只送原句和辨識出的文字。失敗就回報，不改用其他來源（也不用 API key）
async function handleSpeaking(msg) {
  const sentence = String(msg.sentence || '').trim(), heard = String(msg.heard || '').trim();
  if (!sentence || !heard) return { ok: false, error: '沒有可以對照的文字' };
  // 使用者自己按的：剛裝好橋接程式或剛按「允許」就再問一次，不必等冷卻
  if (cooldowns.claude_cli.code === 'host_missing') cooldowns.claude_cli = NO_COOLDOWN;
  try {
    return await claude({ claudeModel: T.PROVIDER_DEFAULTS.claudeModel, target: 'zh-TW' }, { mode: 'speaking', sentence, heard }, 'claude_cli');
  } catch (e) {
    return { ok: false, error: e instanceof ClaudeError ? e.message : 'Claude 回饋失敗', code: e.code };
  }
}

// 句型：找句型、出題、批改，都是使用者按了才送，固定用本機 ant 的 Claude Sonnet 5.5。失敗就回報，沒有備援（不用 API key，也不送 Google）
async function claudePattern(message) {
  if (cooldowns.claude_cli.code === 'host_missing') cooldowns.claude_cli = NO_COOLDOWN;
  const request = { v: 1, model: Q.MODEL, ...message };
  const bad = Q.validate(request);
  if (bad) return { ok: false, code: 'bad_request', error: '這個句型不能送出：' + bad };
  try {
    for (let attempt = 0; ; attempt++) {
      const cd = cooldowns.claude_cli;
      if (Date.now() < cd.until) throw new ClaudeError(cd.code, cd.message);
      takeRequest();
      const res = await sendNative(request, Q.TIMEOUT_MS[request.mode] + 5000);
      if (res?.ok) {
        // 橋接程式用的是安裝當時的檔案，這裡用同一套規則再檢查一次
        const data = { 'pattern.find': (x) => Q.checkFind({ patterns: x }), 'pattern.tasks': (x) => Q.checkTasks(x, request.frame), 'pattern.check': Q.checkGrade }[request.mode](res.data);
        if (data) return { ok: true, data };
      }
      const code = res?.ok || !res ? 'parse' : String(res.code || 'other'), message = String(res?.message || 'Claude 的回應格式不正確').slice(0, 200);
      if (/不支援的 mode/.test(message)) return { ok: false, code: 'old_bridge', error: '本機橋接程式是舊版，還不會處理句型。請重新執行「安裝Claude橋接」；其他功能照常使用' };
      if (code === 'parse' && attempt === 0 && request.mode !== 'pattern.find') continue; // 偶爾會回空的內容：再要一次
      if (cools('phrases', code)) coolDown('claude_cli', code, message, T.cooldownFor(code, res?.retryAfter));
      throw new ClaudeError(code, message);
    }
  } catch (e) {
    return { ok: false, error: e instanceof ClaudeError ? e.message : 'Claude 沒有完成', code: e.code };
  }
}

// ---------- 學習資料 ----------
const baseOf = self.YTTLemma.baseOf(new Map(YTT_WORDS.map((w, i) => [w, i]))); // 同一個字的不同詞形記在原形那一筆
const patternStore = self.createPatternStore(M);
const practiceStore = self.YTTPractice.createStore(M);
const learning = self.createLearningStore(sendNative, M, S, self.YTTLegacy, baseOf, { exclusive: (fn) => serial(fn), pulled: () => { notifyTabs(); notifyPatterns(); }, patterns: patternStore, practice: practiceStore });
const patterns = self.patternOperations(patternStore, learning, { M, S, P: self.YTTPattern, L: self.YTTPatternList, notify: () => notifyPatterns(), prompt: Q.PROMPT });
const { ops: dataOps, admin: adminOps, update19 } = self.learningOperations(learning, S, M, notifyTabs, baseOf, self.createBankStore());
// 送到 SQLite：看影片時每句字幕都有新資料，集中幾秒一起送。待送的已經存在 IndexedDB，這段時間關掉瀏覽器也不會少，下次啟動再送
const SYNC_DELAY_MS = 5000;
let retryTimer;
function scheduleSync() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    serial(ready).then(() => learning.syncNow()).catch(() => {});
  }, SYNC_DELAY_MS);
}
if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener(a => { if (a.name === 'learning') scheduleSync(); });
  learning.syncing().then(on => { if (on) chrome.alarms.create('learning', { periodInMinutes: 1 }); }, () => {});
}
// 所有資料操作依序執行：先確定主要儲存已準備好（第一次會轉換舊資料）。同步在旁邊進行，不讓字幕、面板等本機程式；
// SQLite 有別人改過的內容時，讀回來後再通知分頁重新讀取
// 1.6 以前預設用 Google 翻譯。從舊版升上來（已有資料）、沒自己選過來源的，留在 Google：已存的譯文都記在 Google 底下
async function ready() {
  const first = await learning.ready();
  if (first && first.source !== 'empty' && !(await chrome.storage.sync.get('provider')).provider) await chrome.storage.sync.set({ provider: 'google' });
}
let prepared = false;      // 這次背景程式啟動後，主要儲存已準備好
let cleanupFailed = false; // 清理失敗不擋其他資料操作；背景程式下次啟動再試
async function prepare() {
  await ready();
  prepared = true;
  learning.sync();
  if (cleanupFailed) return;
  try { if (await learning.cleanup()) notifyTabs(); await update19(); } catch (e) { cleanupFailed = true; console.warn('學習資料整理失敗', e); }
}
const withData = (op) => (msg, sender) => serial(async () => {
  await prepare();
  const response = await op(msg, sender);
  if (await learning.count('outbox')) scheduleSync();
  return response;
});
// 安裝或更新後馬上準備好主要儲存（舊資料的一次性轉換、佔位文字的一次性清理就在這時候做）
chrome.runtime.onInstalled.addListener(() => { withData(async () => ({ ok: true }))().catch(() => {}); });
// 句型改了就排一次同步；要不要送、橋接程式認不認得，由 learning-store.js 判斷
const withPatterns = (op) => withData(async (msg) => {
  const r = await op(msg);
  if (r?.ok && await learning.syncing()) scheduleSync();
  return r;
});
const patternWrites = (ops) => Object.fromEntries(Object.entries(ops).map(([type, op]) => [type, /\.(get|seen|list)$/.test(type) ? withData(op) : withPatterns(op)]));
// 只讀詞義、和排在前面的寫入無關：準備好之後就不排隊，畫面不必等存字幕
const readNow = (op) => { const queued = withData(op); return (msg, sender) => (prepared ? op(msg, sender) : queued(msg, sender)); };
const wrapAll = (ops) => Object.fromEntries(Object.entries(ops).map(([type, op]) => [type, withData(op)]));
// 開始或停止同步到 SQLite（每分鐘重試一次待送的資料）；分頁都要重新讀取
const setSync = (run, alarm) => withData(async () => {
  const result = await run();
  await alarm();
  notifyTabs();
  return result;
});
// 設定頁要看同步的結果：等同步做完（force：再送一次）才讀狀態。不能包在資料佇列裡等，讀回 SQLite 的內容時也要用佇列
const syncStatus = (force) => async () => {
  await withData(async () => {})();
  await (force ? learning.syncNow(true) : learning.sync());
  return serial(() => learning.status());
};
const enableSync = setSync(() => learning.enableSync(), () => chrome.alarms.create('learning', { periodInMinutes: 1 }));
const trustedOps = {
  'speaking.feedback': handleSpeaking, // 只有跟讀頁面（擴充功能自己的頁面）能呼叫
  ...wrapAll(adminOps),
  // 學習資料的檔案裡多 patterns、practice 兩個欄位；匯入時全部先檢查完才寫
  'learning.export': withData(async () => {
    const r = await adminOps['learning.export']();
    r.data.patterns = await patterns.exportData();
    r.data.practice = await practiceStore.exportData();
    return r;
  }),
  'learning.import': withPatterns(async (msg) => {
    const rows = patterns.checkImport(msg.data?.patterns), log = practiceStore.checkImport(msg.data?.practice);
    const r = await adminOps['learning.import'](msg), p = await patterns.importRows(rows), q = await practiceStore.importRows(log);
    const total = p.total + q.total, written = p.written + q.written;
    return { ...r, total: r.total + total, written: r.written + written, kept: r.kept + total - written };
  }),
  // 句型、練習紀錄那邊的一起處理：先記下，移除成功才拿掉
  'video.remove': withPatterns(async ({ id }) => {
    const log = await practiceStore.keysOf(String(id));
    const r = await adminOps['video.remove']({ id, extra: { found: await patterns.foundIn(String(id)), practice: log } });
    if (r.ok) { await patterns.forgetVideo(id); await practiceStore.setDeleted(log, true); }
    return r;
  }),
  'video.restore': withPatterns(async (msg) => {
    const r = await adminOps['video.restore'](msg);
    // 升級前移除的影片，extra 直接是「找過」那一筆
    const extra = r.extra && 'practice' in r.extra ? r.extra : { found: r.extra, practice: [] };
    if (r.ok) { await patterns.recallVideo(extra.found); await practiceStore.setDeleted(extra.practice, false); }
    return r;
  }),
  'db.clear': withPatterns(async (msg) => {
    await patterns.clearIndex();
    // 想練清單不是紀錄，留著；已經練過、離開清單的那幾部不能因為紀錄沒了又跑回來
    const waiting = new Set((await practiceVideos()).filter((v) => v.want).map((v) => v.id));
    await practiceStore.setDeleted(await practiceStore.keysOf(null, (r) => r.kind !== 'want' || !waiting.has(r.videoId)), true);
    return adminOps['db.clear'](msg);
  }),
  // 練習紀錄頁
  'practice.list': withData(async () => ({ ok: true, videos: await practiceVideos() })),
  ...patternWrites(patterns.admin),
  // 句型練了一題：知道是哪部影片時（v、t 由單字庫頁面帶來），另外記一筆練習紀錄
  'patterns.log': withPatterns(async (msg) => {
    const r = await patterns.admin['patterns.log'](msg);
    if (r.ok) await logPractice(msg.v, 'pattern', msg.t, r.history.at(-1).at);
    return r;
  }),
  'patterns.tasks': ({ frame, zh, source }) => claudePattern({ mode: 'pattern.tasks', frame, zh, source }),
  'patterns.check': ({ frame, zh, task, answer }) => claudePattern({ mode: 'pattern.check', frame, zh, task, answer }),
  'learning.status': syncStatus(false),
  'learning.enable': async (...args) => (await learning.syncing() ? syncStatus(true)() : enableSync(...args)),
  'learning.retry': syncStatus(true),
  'learning.disable': setSync(() => learning.disableSync(), () => chrome.alarms.clear('learning')),
  'key.status': async () => {
    const { [KEY_NAME]: key } = await getLocal({ [KEY_NAME]: '' });
    return { ok: true, set: Boolean(key), masked: key ? T.maskKey(key) : '' };
  },
  'key.set': async (msg) => {
    const key = String(msg.key || '').trim();
    if (!T.isLikelyKey(key)) return { ok: false, error: 'API key 格式不對（應以 sk-ant- 開頭）' };
    await chrome.storage.local.set({ [KEY_NAME]: key });
    return { ok: true, masked: T.maskKey(key) };
  },
  'key.clear': async () => {
    await chrome.storage.local.remove(KEY_NAME);
    return { ok: true };
  },
  // provider：'claude'（API key）或 'claude_cli'（本機 ant CLI）
  'claude.test': async (msg) => {
    resetCooldowns();
    const provider = msg.provider === 'claude_cli' ? 'claude_cli' : 'claude';
    try {
      const r = await claude(await getCfg(), { mode: 'line', text: 'Hello, world.' }, provider);
      return { ok: true, text: r.text };
    } catch (e) {
      return { ok: false, error: e instanceof ClaudeError ? e.message : 'Claude 測試失敗' };
    }
  },
};

// 練習紀錄只記在看過的影片上（移除掉的影片不會因此又出現）
async function logPractice(videoId, kind, t, at = Date.now()) {
  if (!S.isVideoId(videoId) || !await learning.get('videos', [videoId])) return;
  await practiceStore.add({ videoId, at, kind, t: M.time(t), title: '', updatedAt: at, deletedAt: -1 });
}
async function practiceVideos() {
  const [videos, terms, events] = await Promise.all([learning.all('videos'), learning.all('terms'), practiceStore.all()]);
  return self.YTTPractice.summarize(videos, terms, events);
}
// 大多數影片沒存過想練：那就不必讀整個單字庫
const isWanted = async (id) => (await practiceStore.keysOf(String(id), (r) => r.kind === 'want')).length > 0 &&
  Boolean((await practiceVideos()).find((v) => v.id === id)?.want);
// 存進或移出「想練」；一部影片同時只有一筆。回傳的 keys 給 want.restore 復原剛移出的
async function setWanted({ id, on, title }) {
  if (!S.isVideoId(id)) return { ok: false, error: '不是 YouTube 影片網址' };
  if (on && await isWanted(id)) return { ok: true, on: true, added: false };
  const keys = await practiceStore.keysOf(id, (r) => r.kind === 'want');
  await practiceStore.setDeleted(keys, true);
  const at = Date.now();
  if (on) await practiceStore.add({ videoId: id, at, kind: 'want', t: -1, title: String(title || '').slice(0, 200), updatedAt: at, deletedAt: -1 });
  return { ok: true, on: Boolean(on), added: Boolean(on), keys };
}

// A one-shot replay request is scoped to the newly created tab. Arbitrary
// YouTube URL parameters cannot trigger slow playback or a forced pause.
const contentOps = {
  'replay.open': async ({id,t,end,rate,practice,ctx}) => {
    if (!S.isVideoId(id) || !Number.isFinite(t) || t < 0 || ![1,0.75].includes(rate)) return {ok:false};
    const tab = await chrome.tabs.create({url:'about:blank'});
    const key = 'replay:' + tab.id;
    await chrome.storage.session.set({[key]:{id,t,end,rate,...(practice === true ? {practice:true,ctx:String(ctx||'').slice(0,500)} : {}),until:Date.now()+60000}});
    await chrome.tabs.update(tab.id,{url:S.videoUrl(id,t)});
    return {ok:true};
  },
  'replay.take': async ({id},sender) => {
    const key = 'replay:' + sender.tab?.id;
    const item = (await chrome.storage.session.get(key))[key];
    if (item) await chrome.storage.session.remove(key);
    return {ok:true,item:item?.id === id && item.until > Date.now() ? item : null};
  },
  ping: async () => ({ ok: true, version: T.VERSION }),
  translate: handleTranslate,
  lookup: handleLookup,
  translateCues: handleCues,
  'phrases.analyze': handlePhrases,
  'patterns.find': ({ lines, known, punctuated }) => claudePattern({ mode: 'pattern.find', lines, known, punctuated }),
  'patterns.scan': async () => { await serial(ready); return { ok: true, scanned: await patterns.scan() }; }, // 不排隊：看影片存資料不必等它
  ...patternWrites(patterns.ops),
  // 跟讀錄了一次音
  'history.speak': withPatterns(async ({ id, title, t }) => {
    if (!S.isVideoId(id)) return { ok: false };
    if (!await learning.get('videos', [id])) await dataOps['db.video']({ id, title });
    await logPractice(id, 'speak', t);
    return { ok: true };
  }),
  // 「想練」：影片頁的按鈕、練習紀錄頁貼網址與移除
  'want.get': withData(async ({ id }) => ({ ok: true, on: await isWanted(id) })),
  'want.set': withPatterns(setWanted),
  'want.restore': withPatterns(async ({ keys }) => { await practiceStore.setDeleted(Array.isArray(keys) ? keys : [], false); return { ok: true }; }),
  ...wrapAll(dataOps),
  'meaning.get': readNow(dataOps['meaning.get']),
  'wordlist.meanings': readNow(dataOps['wordlist.meanings'])
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || sender.id !== chrome.runtime.id) return;
  // 內容腳本的 sender.url 是 YouTube 網址；只有擴充功能自己的頁面（popup）網址是 chrome-extension://<自己的 id>/
  const fromExtensionPage = typeof sender.url === 'string' && sender.url.startsWith('chrome-extension://' + chrome.runtime.id + '/');
  const op = Object.hasOwn(contentOps,msg.type) ? contentOps[msg.type] :
    fromExtensionPage && Object.hasOwn(trustedOps,msg.type) ? trustedOps[msg.type] : null;
  if (!op) return;
  if (msg.type === 'tr.get' && msg.provider === 'claude_cli') warmPort(); // 剛開影片：接著就要翻譯
  lockdown
    .then(() => op(msg, sender))
    .then((res) => sendResponse(res), (err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true; // 非同步回覆
});

// 學習資料有變動時通知所有 YouTube 分頁。只動到幾個字的話附上 delta（見 lib/learning-ops.js），分頁不必整份重讀
function notifyTabs(delta) {
  chrome.tabs.query({}, (tabs) => { // 不要求 tabs 權限：送給每個分頁，沒有內容腳本的分頁會直接失敗
    if (chrome.runtime.lastError || !tabs) return;
    tabs.forEach((tab) => chrome.tabs.sendMessage(tab.id, { type: 'data.changed', delta }, () => void chrome.runtime.lastError));
  });
}
function notifyPatterns() {
  chrome.tabs.query({}, (tabs) => {
    if (chrome.runtime.lastError || !tabs) return;
    tabs.forEach((tab) => chrome.tabs.sendMessage(tab.id, { type: 'patterns.changed' }, () => void chrome.runtime.lastError));
  });
}
