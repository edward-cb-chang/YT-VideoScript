// 本機 ant 橋接程式的純邏輯（不碰行程、檔案、網路），Node 測試直接載入。
//
// 安全原則：
// - 只接受固定格式的翻譯請求（v1），多一個欄位、型別不對、過長、模型或語言不在白名單都拒絕。
// - 請求永遠不會變成指令或參數：ant 的參數是寫死的陣列，翻譯內容只透過 stdin 以 JSON 傳給 ant。
// - 不讀取、不輸出、不記錄任何憑證；ant 的錯誤輸出不原樣轉回，只轉成固定的說明文字。
'use strict';
const T = require('../lib/translate-core.js');
const Q = require('../lib/pattern-claude.js');               // 句型：找句型、出練習題、批改（檢查、提示詞、回應都在那裡，插件用同一份）

const MODELS = T.CLAUDE_MODELS.map((m) => m.id);          // 模型白名單
const TARGETS = T.HOST_TARGETS;                             // 目標語言白名單
const PATTERN_MODES = Object.keys(Q.MODES);
const MODES = ['line', 'list', 'cues', 'phrases', 'speaking', ...PATTERN_MODES];
const LIMITS = T.HOST_LIMITS;
const MAX_MESSAGE_BYTES = 64 * 1024;                        // 單一請求上限
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;                   // ant 輸出上限，超過就中止
const TIMEOUT_MS = { line: 30000, list: 30000, cues: 75000, phrases: 90000, speaking: 30000, ...Q.TIMEOUT_MS };
// ant 的參數固定不變；只有 stdin 的 JSON 內容來自請求（且由 buildClaudeRequest 組成）
const ANT_ARGS = Object.freeze(['messages', 'create', '--format', 'json', '--format-error', 'json', '--no-color']);
// 傳給 ant 的環境變數白名單：不傳 ANTHROPIC_*（避免被改 base URL 或用別的憑證），保留代理設定
const ENV_ALLOW = ['SystemRoot', 'SYSTEMROOT', 'SystemDrive', 'SYSTEMDRIVE', 'windir', 'WINDIR', 'USERPROFILE', 'HOMEDRIVE',
  'HOMEPATH', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'PATH', 'Path', 'PATHEXT', 'COMPUTERNAME', 'USERNAME',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'XDG_CONFIG_HOME'];

const bad = (message) => ({ ok: false, code: 'bad_request', message });
const isStr = (x) => typeof x === 'string';

function checkString(name, value, max, { allowEmpty = false } = {}) {
  if (!isStr(value)) return `${name} 必須是字串`;
  if (!allowEmpty && !value.trim()) return `${name} 不可為空`;
  if (value.length > max) return `${name} 太長（上限 ${max} 字）`;
  // 控制字元（換行與 tab 以外）一律拒絕
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) return `${name} 含有不允許的控制字元`;
  return null;
}

// 驗證來自插件的請求；回傳 { ok: true, req } 或 { ok: false, code: 'bad_request', message }
function validateRequest(msg, rawBytes) {
  if (rawBytes != null && rawBytes > MAX_MESSAGE_BYTES) return bad('請求太大');
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return bad('請求必須是物件');
  if (msg.v !== 1) return bad('不支援的請求版本');
  if (!MODES.includes(msg.mode)) return bad('不支援的 mode');
  if (PATTERN_MODES.includes(msg.mode)) {
    const e = Q.validate(msg);
    return e ? bad(e) : { ok: true, req: msg }; // validate 已經擋掉多出來的欄位
  }
  const allowed = { line: ['v', 'mode', 'model', 'target', 'text'], list: ['v', 'mode', 'model', 'target', 'items', 'context'], cues: ['v', 'mode', 'model', 'target', 'items'],
    phrases: ['v', 'mode', 'model', 'target', 'lines', 'candidates', 'skip', 'minutes'],
    speaking: ['v', 'mode', 'model', 'target', 'sentence', 'heard'] }[msg.mode];
  const extra = Object.keys(msg).filter((k) => !allowed.includes(k));
  if (extra.length) return bad('不允許的欄位：' + extra.slice(0, 3).join(', ').slice(0, 60));
  if (!MODELS.includes(msg.model)) return bad('模型不在白名單內');
  if (!TARGETS.includes(msg.target)) return bad('目標語言不在白名單內');

  const req = { mode: msg.mode, model: msg.model, target: msg.target };
  if (msg.mode === 'line') {
    const e = checkString('text', msg.text, LIMITS.line.text);
    if (e) return bad(e);
    req.text = msg.text;
  } else if (msg.mode === 'speaking') {
    const e = checkString('sentence', msg.sentence, LIMITS.speaking.sentence) || checkString('heard', msg.heard, LIMITS.speaking.heard);
    if (e) return bad(e);
    Object.assign(req, { sentence: msg.sentence, heard: msg.heard });
  } else if (msg.mode === 'phrases') {
    const lim = LIMITS.phrases;
    const only = (x, keys) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
    const id = (x) => Number.isInteger(x) && x >= 0 && x < 1e6;
    if (!Array.isArray(msg.lines) || !msg.lines.length || msg.lines.length > lim.lines) return bad(`lines 必須是 1～${lim.lines} 行`);
    if (!Array.isArray(msg.candidates) || msg.candidates.length > lim.candidates) return bad(`candidates 最多 ${lim.candidates} 項`);
    if (!Array.isArray(msg.skip) || msg.skip.length > lim.skip) return bad(`skip 最多 ${lim.skip} 項`);
    if (!Number.isInteger(msg.minutes) || msg.minutes < 1 || msg.minutes > lim.minutes) return bad('minutes 不正確');
    for (const l of msg.lines) {
      const e = !only(l, ['id', 'text']) || !id(l.id) ? 'lines 格式不正確' : checkString('lines', l.text, lim.line);
      if (e) return bad(e);
    }
    for (const c of msg.candidates) {
      const e = !only(c, ['line', 'w']) || !id(c.line) ? 'candidates 格式不正確' : checkString('candidates', c.w, lim.term);
      if (e) return bad(e);
    }
    for (const w of msg.skip) {
      const e = checkString('skip', w, lim.term);
      if (e) return bad(e);
    }
    Object.assign(req, { lines: msg.lines, candidates: msg.candidates, skip: msg.skip, minutes: msg.minutes });
  } else {
    const lim = LIMITS[msg.mode];
    if (!Array.isArray(msg.items) || !msg.items.length) return bad('items 必須是非空陣列');
    if (msg.items.length > lim.items) return bad(`items 太多（上限 ${lim.items} 項）`);
    for (let i = 0; i < msg.items.length; i++) {
      const e = checkString(`items[${i}]`, msg.items[i], lim.item);
      if (e) return bad(e);
    }
    req.items = msg.items.slice();
    if (msg.mode === 'list' && msg.context !== undefined) {
      const e = checkString('context', msg.context, LIMITS.list.context, { allowEmpty: true });
      if (e) return bad(e);
      req.context = msg.context;
    }
  }
  return { ok: true, req };
}

// 組出要執行的 ant 命令：執行檔與參數固定，翻譯內容只放在 stdin
function buildInvocation(req, antPath) {
  const body = PATTERN_MODES.includes(req.mode) ? Q.build(req) : T.buildClaudeRequest(req); // 與插件直接呼叫 API 時完全相同的 prompt（防注入、保留專有名詞）
  // 表情符號被切成一半會留下落單的 surrogate，ant 會因此拒絕整個請求：先換成 U+FFFD
  const stdin = JSON.stringify(body, (k, x) => (isStr(x) ? x.toWellFormed() : x));
  return { file: antPath, args: ANT_ARGS.slice(), stdin, timeoutMs: TIMEOUT_MS[req.mode] };
}

function childEnv(env) {
  const out = {};
  for (const k of ENV_ALLOW) if (env && typeof env[k] === 'string') out[k] = env[k];
  out.NO_COLOR = '1';
  return out;
}

// ant 的設定檔路徑檢查：必須是絕對路徑、檔名是 ant.exe（或非 Windows 的 ant）
function validAntPath(p) {
  return isStr(p) && /^(?:[A-Za-z]:\\|\/)/.test(p) && /[\\/]ant(?:\.exe)?$/i.test(p) && !/["<>|*?\r\n]/.test(p);
}

const isExtensionId = (id) => typeof id === 'string' && /^[a-p]{32}$/.test(id);

// Chrome 啟動 host 時傳入的參數：第一個是 chrome-extension://<id>/
function originAllowed(argv, extensionId) {
  if (!isExtensionId(extensionId)) return false;
  return (argv || []).some((a) => a === `chrome-extension://${extensionId}/`);
}

function tryJson(s) {
  try { return JSON.parse(s); } catch (e) { return null; }
}

// ant 太早讀 stdin 時會當成沒有輸入，在送出請求之前就以「Required flags … not set」結束。
// 只認行首：API 的錯誤內容是 JSON，換行會跳脫，不會被誤認
function neverSent({ exitCode, stderr, timedOut, spawnError, tooLarge }) {
  return !timedOut && !spawnError && !tooLarge && exitCode !== 0 && /^Required flags?\b/m.test(String(stderr || ''));
}

// ant 執行結果 → 回給插件的回應（不帶任何 ant 原始輸出）
function interpretResult({ exitCode, stdout, stderr, timedOut, spawnError, tooLarge }, req) {
  if (spawnError) return { ok: false, code: 'ant_missing', message: '找不到或無法執行 ant CLI（請確認安裝路徑）' };
  if (timedOut) return { ok: false, code: 'timeout', message: 'ant 回應逾時' };
  if (tooLarge) return { ok: false, code: 'parse', message: 'ant 輸出過大' };
  const out = String(stdout || '');
  const err = String(stderr || '');
  const json = tryJson(out.trim());
  if (exitCode === 0 && json && json.type === 'message') {
    if (PATTERN_MODES.includes(req.mode)) {
      const r = Q.interpret(json, req);
      return r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code, message: r.error };
    }
    const n = req.items ? req.items.length : 0;
    const parsed = T.parseClaudeResponse(json, req.mode, n);
    if (!parsed.ok) return { ok: false, code: parsed.code || 'parse', message: parsed.error };
    if (req.mode === 'speaking') return { ok: true, feedback: parsed.feedback };
    return req.mode === 'line' ? { ok: true, text: parsed.text } : { ok: true, items: parsed.items };
  }
  const all = out + '\n' + err;
  if (/aren't logged in|not logged in|ant auth login/i.test(all)) {
    return { ok: false, code: 'auth', message: 'ant 尚未登入：請在終端機執行 ant auth login' };
  }
  const m = all.match(/:\s(\d{3})(?:\s+[A-Za-z{]|\s*$)/); // 529 沒有標準說明文字，後面直接是換行和 JSON
  if (m) {
    const status = Number(m[1]);
    const brace = all.indexOf('{');
    const body = brace >= 0 ? tryJson(all.slice(brace).trim()) : null;
    const d = T.describeClaudeError(status, body);
    const message = status === 401 ? 'ant 的登入已失效（401），請重新執行 ant auth login' : d.message.replace(/^Claude/, 'Claude（ant）');
    return { ok: false, code: d.code, message };
  }
  return { ok: false, code: 'other', message: 'ant 執行失敗（結束代碼 ' + exitCode + '）' };
}

// ---- Chrome native messaging 的訊息框：4 位元組（本機位元組序，小端）長度 + UTF-8 JSON ----
function encodeMessage(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

// 逐塊餵入 stdin 的資料，每湊滿一則訊息就呼叫 onMessage(obj, bytes)；格式錯誤呼叫 onError
function createReader(onMessage, onError) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (len > MAX_MESSAGE_BYTES) { buf = Buffer.alloc(0); onError('請求太大', len); return; }
      if (buf.length < 4 + len) return;
      const raw = buf.subarray(4, 4 + len);
      buf = buf.subarray(4 + len);
      const obj = tryJson(raw.toString('utf8'));
      if (obj === null) onError('請求不是合法的 JSON', len); else onMessage(obj, len);
    }
  };
}

module.exports = {
  VERSION: T.VERSION, MODELS, TARGETS, MODES, LIMITS, MAX_MESSAGE_BYTES, MAX_OUTPUT_BYTES, TIMEOUT_MS, ANT_ARGS,
  validateRequest, buildInvocation, childEnv, validAntPath, isExtensionId, originAllowed, neverSent, interpretResult, encodeMessage, createReader
};
