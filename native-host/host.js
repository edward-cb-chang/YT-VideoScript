#!/usr/bin/env node
// Chrome native messaging host：插件的背景程式透過它請本機已登入的 ant CLI 翻譯。
// Chrome 每次 sendNativeMessage 都會啟動這個程式、送一則訊息、等一則回應。
// 不寫任何 log；ant 的登入憑證只留在 ant 自己手上（這裡不讀、不轉傳）。
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const H = require('./host-core.js');

function loadConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'host-config.json'), 'utf8'));
    if (cfg.antPath && !H.validAntPath(cfg.antPath)) return null;
    return cfg;
  } catch (e) {
    return null;
  }
}

function runAnt(inv) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', size = 0, done = false, timedOut = false, tooLarge = false;
    let child;
    try {
      // shell: false（預設）：參數以陣列直接交給作業系統，不經過任何 shell 解析
      child = spawn(inv.file, inv.args, { shell: false, windowsHide: true, env: H.childEnv(process.env), stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ spawnError: true });
      return;
    }
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, inv.timeoutMs);
    const take = (which) => (chunk) => {
      size += chunk.length;
      if (size > H.MAX_OUTPUT_BYTES) { tooLarge = true; child.kill(); return; }
      if (which === 'out') stdout += chunk; else stderr += chunk;
    };
    child.stdout.setEncoding('utf8').on('data', take('out'));
    child.stderr.setEncoding('utf8').on('data', take('err'));
    child.on('error', () => finish({ spawnError: true }));
    child.on('close', (exitCode) => finish({ exitCode, stdout, stderr, timedOut, tooLarge }));
    child.stdin.on('error', () => {});
    child.stdin.end(inv.stdin, 'utf8');
  });
}

async function handle(msg, bytes) {
  const learning = msg?.type === 'learning';
  const v = learning ? { ok: true } : H.validateRequest(msg, bytes);
  if (!v.ok) return v;
  const cfg = loadConfig();
  if (!cfg) return { ok: false, code: 'ant_missing', message: '橋接程式設定不完整（請重新執行「安裝Claude橋接」）' };
  // 第二道檢查：Chrome 會把呼叫者的 origin 當第一個參數傳進來，必須是安裝時指定的插件
  if (!H.originAllowed(process.argv.slice(2), cfg.extensionId)) return { ok: false, code: 'forbidden', message: '呼叫者不是允許的插件' };
  if (learning) {
    const db = require('./learning-db.js');
    try {
      const dir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'Library', 'Application Support'), 'YTTSubtitleTranslator', cfg.extensionId);
      return { ok: true, ...db.run(dir,msg) };
    } catch (err) {
      if (err.message === 'missing_database') return {ok:false,code:'learning',message:'找不到原本的 learning.db，已保留快取及待同步資料'};
      if (err.message === 'old_extension') return {ok:false,code:'learning',schema:db.SCHEMA,message:'本機橋接程式已是新版，插件還是舊版：請重新載入插件。learning.db 沒有變動'};
      const message = ['unsupported_schema', 'incomplete', 'stale', 'bad_request'].includes(err.message)
        ? err.message : 'SQLite 讀寫失敗，請檢查空間及 Node.js 版本';
      return { ok: false, code: 'learning', schema: db.SCHEMA, message };
    }
  }
  if (!cfg.antPath) return { ok: false, code: 'ant_missing', message: '請設定 ant CLI' };
  const inv = H.buildInvocation(v.req, cfg.antPath);
  let result = await runAnt(inv);
  if (H.neverSent(result)) result = await runAnt(inv); // 只重試一次；請求還沒送出，不會重複計費
  return H.interpretResult(result, v.req);
}

function send(obj) {
  process.stdout.write(H.encodeMessage(obj));
}

// Let Node drain stdout naturally, including paged reads larger than a pipe buffer.
const read = H.createReader(
  (msg, bytes) => {
    handle(msg, bytes)
      .catch(() => ({ ok: false, code: 'other', message: '橋接程式內部錯誤' }))
      .then(send);
  },
  (message) => { send({ ok: false, code: 'bad_request', message }); }
);
process.stdin.on('data', read);
