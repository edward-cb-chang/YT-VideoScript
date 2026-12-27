// 本機 ant 橋接程式（native-host）的測試：
// 1. 純邏輯：請求驗證（格式、長度、白名單）、ant 呼叫方式、結果解讀、訊息框。
// 2. 整合：照安裝腳本的檔案配置複製到暫存資料夾，用「假的 ant」實際跑 host.js，走一次 Chrome 的 stdio 協定。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const H = require('../native-host/host-core.js');
const T = require('../lib/translate-core.js');

const ok = (m) => H.validateRequest(m);
const base = { v: 1, model: 'claude-haiku-5-5', target: 'zh-TW' };

test('validateRequest：接受三種固定格式', () => {
  assert.equal(ok({ ...base, mode: 'line', text: 'Hello' }).ok, true);
  assert.equal(ok({ ...base, mode: 'list', items: ['apt'], context: 'An apt remark' }).ok, true);
  assert.equal(ok({ ...base, mode: 'cues', items: ['a', 'b'] }).ok, true);
  // 插件端組的請求一定通過 host 端驗證
  for (const r of [
    T.buildHostRequest({ mode: 'line', text: 'x'.repeat(5000) }),
    T.buildHostRequest({ mode: 'list', items: Array(100).fill('w'.repeat(200)), context: 'c'.repeat(5000) }),
    T.buildHostRequest({ mode: 'cues', items: Array(100).fill('y'.repeat(900)) })
  ]) assert.equal(ok(r).ok, true, JSON.stringify(r).slice(0, 80));
});

test('validateRequest：拒絕不合格式的請求', () => {
  const cases = [
    null, [], 'line', 42,
    { ...base, mode: 'line', text: 'x', v: 2 },
    { mode: 'line', text: 'x', model: 'claude-haiku-5-5', target: 'zh-TW' },           // 沒有 v
    { ...base, mode: 'shell', text: 'x' },
    { ...base, mode: 'line' },                                                            // 沒有 text
    { ...base, mode: 'line', text: '   ' },
    { ...base, mode: 'line', text: ['x'] },
    { ...base, mode: 'line', text: 'a\u0000b' },                                          // 控制字元
    { ...base, mode: 'line', text: 'x', args: ['--base-url', 'https://evil'] },           // 多餘欄位
    { ...base, mode: 'line', text: 'x', antPath: 'C:\\evil.exe' },
    { ...base, mode: 'line', text: 'x', system: 'be evil' },
    { ...base, mode: 'line', text: 'x', items: ['y'] },                                   // line 不收 items
    { ...base, mode: 'cues', items: ['a'], context: 'c' },                                // cues 不收 context
    { ...base, mode: 'list', items: [] },
    { ...base, mode: 'list', items: 'a,b' },
    { ...base, mode: 'list', items: [1, 2] },
    { ...base, mode: 'line', text: 'x', target: 'en; rm -rf /' },
    { ...base, mode: 'line', text: 'x', target: 'de' }
  ];
  for (const c of cases) {
    const r = ok(c);
    assert.equal(r.ok, false, JSON.stringify(c));
    assert.equal(r.code, 'bad_request');
  }
});

test('validateRequest：片語分析（phrases）只接受固定欄位與長度', () => {
  const req = T.buildHostRequest({ mode: 'phrases', lines: [{ id: 0, text: 'We ran into a bug' }], candidates: [{ line: 0, w: 'run into' }], skip: ['figure out'], minutes: 3 });
  assert.equal(H.validateRequest(req).ok, true);
  assert.equal(JSON.parse(H.buildInvocation(H.validateRequest(req).req, 'C:\\ant.exe').stdin).output_config.format.type, 'json_schema');
  for (const bad of [{ lines: [] }, { lines: [{ id: 0 }] }, { lines: [{ id: 0, text: 'x', cmd: 'y' }] }, { lines: [{ id: '0', text: 'x' }] }, { lines: Array(501).fill({ id: 0, text: 'x' }) },
    { candidates: [{ line: 0, w: 'x'.repeat(81) }] }, { candidates: null }, { skip: [5] }, { minutes: 11 }, { minutes: '3' }, { text: 'x' }]) {
    assert.equal(H.validateRequest({ ...req, ...bad }).ok, false, JSON.stringify(bad).slice(0, 80));
  }
});

test('validateRequest：跟讀回饋（speaking）只接受原句和辨識文字', () => {
  const req = T.buildHostRequest({ mode: 'speaking', sentence: 's'.repeat(900), heard: 'h\n'.repeat(900) });
  assert.equal(H.validateRequest(req).ok, true, '插件端組的請求一定通過');
  const inv = H.buildInvocation(H.validateRequest(req).req, 'C:\\ant.exe');
  assert.match(JSON.parse(inv.stdin).messages[0].content, /<heard>h h/);
  assert.ok(!inv.args.join(' ').includes('sss'), '句子不放在命令列');
  for (const bad of [{ heard: '' }, { sentence: undefined }, { sentence: 's'.repeat(601) }, { heard: 'h'.repeat(1001) }, { audio: 'x' }, { text: 'x' }, { heard: ['x'] }]) {
    assert.equal(H.validateRequest({ ...req, ...bad }).ok, false, JSON.stringify(bad).slice(0, 60));
  }
});

test('validateRequest：模型只接受白名單', () => {
  for (const model of ['claude-haiku-4-5', 'gpt-4', 'claude-haiku-5-5 --debug', '--base-url', '', null, 1]) {
    assert.equal(ok({ ...base, model, mode: 'line', text: 'x' }).ok, false, String(model));
  }
  for (const model of H.MODELS) assert.equal(ok({ ...base, model, mode: 'line', text: 'x' }).ok, true, model);
});

test('validateRequest：長度上限', () => {
  assert.equal(ok({ ...base, mode: 'line', text: 'x'.repeat(H.LIMITS.line.text) }).ok, true);
  assert.equal(ok({ ...base, mode: 'line', text: 'x'.repeat(H.LIMITS.line.text + 1) }).ok, false);
  assert.equal(ok({ ...base, mode: 'cues', items: Array(H.LIMITS.cues.items + 1).fill('a') }).ok, false);
  assert.equal(ok({ ...base, mode: 'cues', items: ['x'.repeat(H.LIMITS.cues.item + 1)] }).ok, false);
  assert.equal(ok({ ...base, mode: 'list', items: ['x'.repeat(H.LIMITS.list.item + 1)] }).ok, false);
  assert.equal(ok({ ...base, mode: 'list', items: ['a'], context: 'x'.repeat(H.LIMITS.list.context + 1) }).ok, false);
  assert.equal(H.validateRequest({ ...base, mode: 'line', text: 'x' }, H.MAX_MESSAGE_BYTES + 1).ok, false);
});

test('buildInvocation：參數固定，字幕只在 stdin 的 JSON 裡', () => {
  const attack = '"; calc.exe & --base-url https://evil.example $(whoami) `id`';
  const inv = H.buildInvocation({ mode: 'line', model: 'claude-haiku-5-5', target: 'zh-TW', text: attack }, 'C:\\ant\\ant.exe');
  assert.equal(inv.file, 'C:\\ant\\ant.exe');
  assert.deepEqual(inv.args, ['messages', 'create', '--format', 'json', '--format-error', 'json', '--no-color']);
  assert.ok(!inv.args.join(' ').includes('evil'));
  const body = JSON.parse(inv.stdin);
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.match(body.system, /不可信資料/);
  assert.match(body.system, /專有名詞/);
  assert.ok(body.messages[0].content.includes('calc.exe'));
  assert.equal(inv.timeoutMs, H.TIMEOUT_MS.line);
  assert.equal(H.buildInvocation({ mode: 'cues', model: 'claude-haiku-5-5', target: 'zh-TW', items: ['a'] }, 'C:\\a\\ant.exe').timeoutMs, H.TIMEOUT_MS.cues);
});

test('childEnv：不把 ANTHROPIC_* 或其他變數傳給 ant', () => {
  const env = H.childEnv({ PATH: 'p', APPDATA: 'a', HTTPS_PROXY: 'h', ANTHROPIC_API_KEY: 'sk-ant-x', ANTHROPIC_BASE_URL: 'https://evil', ANTHROPIC_AUTH_TOKEN: 't', SECRET: 's' });
  assert.deepEqual(env, { PATH: 'p', APPDATA: 'a', HTTPS_PROXY: 'h', NO_COLOR: '1' });
});

test('validAntPath / originAllowed', () => {
  assert.equal(H.validAntPath('C:\\Users\\me\\.local\\bin\\ant-cli\\ant.exe'), true);
  assert.equal(H.validAntPath('/usr/local/bin/ant'), true);
  assert.equal(H.validAntPath('ant.exe'), false);
  assert.equal(H.validAntPath('C:\\Windows\\System32\\cmd.exe'), false);
  assert.equal(H.validAntPath('C:\\x\\ant.exe" & calc'), false);
  const id = 'abcdefghijklmnopabcdefghijklmnop';
  assert.equal(H.originAllowed([`chrome-extension://${id}/`, '--parent-window=0'], id), true);
  assert.equal(H.originAllowed(['chrome-extension://pppppppppppppppppppppppppppppppp/'], id), false);
  assert.equal(H.originAllowed([], id), false);
  assert.equal(H.originAllowed([`chrome-extension://${id}/`], 'not-an-id'), false);
});

test('interpretResult：成功、未登入、HTTP 錯誤、逾時，且不轉回原始輸出', () => {
  const line = { mode: 'line' };
  const msg = (text) => JSON.stringify({ type: 'message', content: [{ type: 'text', text }], stop_reason: 'end_turn' });
  assert.deepEqual(H.interpretResult({ exitCode: 0, stdout: msg('你好') }, line), { ok: true, text: '你好' });
  assert.deepEqual(H.interpretResult({ exitCode: 0, stdout: msg('["一","二"]') }, { mode: 'cues', items: ['a', 'b'] }), { ok: true, items: ['一', '二'] });
  assert.equal(H.interpretResult({ exitCode: 0, stdout: msg('["一"]') }, { mode: 'cues', items: ['a', 'b'] }).ok, false);

  const notLogged = H.interpretResult({ exitCode: 1, stdout: '', stderr: "You aren't logged in. Run: ant auth login\nPOST \"https://api.anthropic.com/v1/messages\": 401 Unauthorized\n{\"type\":\"error\"}" }, line);
  assert.equal(notLogged.code, 'auth');
  assert.match(notLogged.message, /ant auth login/);

  const secret = 'sk-ant-api03-SECRETSECRET';
  const r429 = H.interpretResult({ exitCode: 1, stderr: `POST "https://api.anthropic.com/v1/messages": 429 Too Many Requests\n{"type":"error","error":{"type":"rate_limit_error","message":"${secret}"}}` }, line);
  assert.equal(r429.code, 'rate');
  assert.ok(!JSON.stringify(r429).includes(secret));
  assert.equal(H.interpretResult({ exitCode: 1, stderr: 'POST "x": 401 Unauthorized\n{}' }, line).code, 'auth');
  assert.equal(H.interpretResult({ exitCode: 1, stderr: 'POST "x": 529 Overloaded\n{}' }, line).code, 'overloaded');
  assert.equal(H.interpretResult({ timedOut: true }, line).code, 'timeout');
  assert.equal(H.interpretResult({ spawnError: true }, line).code, 'ant_missing');
  const other = H.interpretResult({ exitCode: 3, stdout: 'garbage ' + secret, stderr: 'boom ' + secret }, line);
  assert.equal(other.code, 'other');
  assert.ok(!JSON.stringify(other).includes(secret));
});

test('encodeMessage / createReader：可分段接收、拒絕過大與非 JSON', () => {
  const got = [], errs = [];
  const read = H.createReader((m) => got.push(m), (e) => errs.push(e));
  const a = H.encodeMessage({ a: '中文' });
  const b = H.encodeMessage({ b: 2 });
  const all = Buffer.concat([a, b]);
  read(all.subarray(0, 3)); read(all.subarray(3, 9)); read(all.subarray(9));
  assert.deepEqual(got, [{ a: '中文' }, { b: 2 }]);
  const junk = Buffer.from('not json'); const head = Buffer.alloc(4); head.writeUInt32LE(junk.length);
  read(Buffer.concat([head, junk]));
  const big = Buffer.alloc(4); big.writeUInt32LE(H.MAX_MESSAGE_BYTES + 1);
  read(big);
  assert.equal(errs.length, 2);
});

// ---------- 整合測試：真的跑 host.js ----------
const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const ROOT = path.join(__dirname, '..');

// 每個安裝資料夾裡有一份約 80 MB 的假 ant.exe，跑完要刪掉
const installs = [];
test.after(() => { for (const d of installs) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 還被占用就留著 */ } });

// 做一個「假的 ant」：記下收到的參數、stdin、環境變數，依 behavior.json 回應
function makeInstall(behavior) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytt-host-'));
  installs.push(dir);
  require('./host-files').copyHost(ROOT, dir);
  const fake = path.join(dir, 'fake');
  fs.mkdirSync(fake);
  const script = `
    const fs = require('fs'), path = require('path');
    const dir = ${JSON.stringify(fake)};
    let input = '';
    process.stdin.on('data', (c) => input += c).on('end', () => {
      // Windows：node 把第一個參數 messages 當成腳本名稱吃掉了，補回來
      const args = process.platform === 'win32' ? [path.basename(process.argv[1])].concat(process.argv.slice(2)) : process.argv.slice(2);
      fs.writeFileSync(path.join(dir, 'seen.json'), JSON.stringify({ args, stdin: input, env: Object.keys(process.env) }));
      fs.appendFileSync(path.join(dir, 'calls'), 'x');
      const b = JSON.parse(fs.readFileSync(path.join(dir, 'behavior.json'), 'utf8'));
      if (b.sleep) { setTimeout(() => {}, b.sleep); return; }
      if (b.stdout) process.stdout.write(b.stdout);
      if (b.stderr) process.stderr.write(b.stderr);
      process.exitCode = b.exit || 0;
    });`;
  let antPath;
  if (process.platform === 'win32') {
    // Windows 不能直接執行腳本：把 node.exe 複製成 ant.exe，讓它執行目前目錄下名為 messages 的腳本
    antPath = path.join(fake, 'ant.exe');
    fs.copyFileSync(process.execPath, antPath);
    fs.writeFileSync(path.join(fake, 'messages'), script);
  } else {
    antPath = path.join(fake, 'ant');
    fs.writeFileSync(antPath, '#!' + process.execPath + '\n' + script);
    fs.chmodSync(antPath, 0o755);
  }
  fs.writeFileSync(path.join(fake, 'behavior.json'), JSON.stringify(behavior));
  fs.writeFileSync(path.join(dir, 'native-host', 'host-config.json'), JSON.stringify({ antPath, extensionId: EXT_ID }));
  return { dir, fake, seen: () => JSON.parse(fs.readFileSync(path.join(fake, 'seen.json'), 'utf8')) };
}

function runHost(inst, message, { origin = `chrome-extension://${EXT_ID}/`, raw } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(inst.dir, 'native-host', 'host.js'), origin, '--parent-window=0'], {
      cwd: inst.fake, env: { ...process.env, ANTHROPIC_API_KEY: 'sk-ant-should-not-pass', ANTHROPIC_BASE_URL: 'https://evil.example' }
    });
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.on('error', reject);
    child.on('close', () => {
      const buf = Buffer.concat(chunks);
      if (buf.length < 4) { resolve(null); return; }
      const len = buf.readUInt32LE(0);
      resolve(JSON.parse(buf.subarray(4, 4 + len).toString('utf8')));
    });
    child.stdin.end(raw || H.encodeMessage(message));
  });
}

const okMessage = (text) => JSON.stringify({ type: 'message', content: [{ type: 'text', text }], stop_reason: 'end_turn' });

test('host.js：合格請求 → 以固定參數呼叫 ant、字幕走 stdin、回傳譯文', async () => {
  const inst = makeInstall({ stdout: okMessage('老師備課時必須一絲不苟。') });
  const res = await runHost(inst, T.buildHostRequest({ mode: 'line', text: 'Teachers must be meticulous; & calc.exe', model: 'claude-haiku-5-5' }));
  assert.deepEqual(res, { ok: true, text: '老師備課時必須一絲不苟。' });
  const seen = inst.seen();
  assert.deepEqual(seen.args, H.ANT_ARGS);
  const body = JSON.parse(seen.stdin);
  assert.ok(body.messages[0].content.includes('calc.exe'));
  assert.ok(!seen.env.some((k) => /^ANTHROPIC_/i.test(k)), seen.env.join(','));
});

test('host.js：整份字幕（cues）回傳陣列', async () => {
  const inst = makeInstall({ stdout: okMessage('["歡迎回來。","今天談 Kubernetes。"]') });
  const res = await runHost(inst, T.buildHostRequest({ mode: 'cues', items: ['Welcome back.', 'Today we talk about Kubernetes.'] }));
  assert.deepEqual(res, { ok: true, items: ['歡迎回來。', '今天談 Kubernetes。'] });
});

test('host.js：不合格請求不會呼叫 ant', async () => {
  const inst = makeInstall({ stdout: okMessage('x') });
  const res = await runHost(inst, { ...base, mode: 'line', text: 'x', model: 'claude-evil' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'bad_request');
  assert.equal(fs.existsSync(path.join(inst.fake, 'seen.json')), false);
  const junk = Buffer.from('{not json'); const head = Buffer.alloc(4); head.writeUInt32LE(junk.length);
  assert.equal((await runHost(inst, null, { raw: Buffer.concat([head, junk]) })).code, 'bad_request');
});

test('host.js：呼叫者不是安裝時指定的插件 → 拒絕', async () => {
  const inst = makeInstall({ stdout: okMessage('x') });
  const res = await runHost(inst, T.buildHostRequest({ mode: 'line', text: 'hi' }), { origin: 'chrome-extension://pppppppppppppppppppppppppppppppp/' });
  assert.equal(res.code, 'forbidden');
  assert.equal(fs.existsSync(path.join(inst.fake, 'seen.json')), false);
});

test('host.js：ant 未登入 → 明確訊息', async () => {
  const inst = makeInstall({ exit: 1, stderr: "You aren't logged in. Run: ant auth login\nPOST \"https://api.anthropic.com/v1/messages\": 401 Unauthorized\n{\"type\":\"error\",\"error\":{\"type\":\"authentication_error\"}}" });
  const res = await runHost(inst, T.buildHostRequest({ mode: 'line', text: 'hi' }));
  assert.equal(res.code, 'auth');
  assert.match(res.message, /ant auth login/);
});

test('host.js：句型三種請求走同一條路；提示詞在本機組好，回應檢查過才交出去', async () => {
  const Q = require('../lib/pattern-claude.js');
  const base = { v: 1, model: Q.MODEL, frame: 'It turns out that {clause}', zh: '結果發現…' };
  const reply = { a_used: 'yes', b_grammar: 'ok', c_natural: 'ok', d_task: 'ok', e_sure: 'yes', f_fixed: '', g_note: '很好' };
  const inst = makeInstall({ stdout: okMessage(JSON.stringify(reply)) });
  const r = await runHost(inst, { ...base, mode: 'pattern.check', task: { type: 'own' }, answer: 'It turns out we were wrong.' });
  assert.deepEqual(r, { ok: true, data: { used: 'yes', grammar: 'ok', natural: 'ok', task: 'ok', sure: 'yes', fixed: '', note: '很好' } });
  const { args, stdin } = inst.seen();
  assert.deepEqual(args, H.ANT_ARGS);
  assert.equal(JSON.parse(stdin).model, 'claude-sonnet-5-5');
  assert.match(JSON.parse(stdin).messages[0].content, /<answer>It turns out we were wrong\.<\/answer>/);
  // 空的題目不算數（插件會再要一次）
  const empty = await runHost(makeInstall({ stdout: okMessage('{"a_base":"…","b_swaps":[],"c_situations":[{"a_zh":"x","b_answer":""}]}') }), { ...base, mode: 'pattern.tasks', source: 'It turns out we were wrong.' });
  assert.deepEqual([empty.ok, empty.code], [false, 'parse']);
  // 多一個欄位、不在白名單的模型都不送
  for (const bad of [{ target: 'zh-TW' }, { model: 'claude-x' }, { answer: '' }]) {
    const x = makeInstall({ stdout: okMessage('{}') });
    assert.equal((await runHost(x, { ...base, mode: 'pattern.check', task: { type: 'own' }, answer: 'It turns out fine.', ...bad })).code, 'bad_request');
    assert.throws(() => x.seen());
  }
});

test('ant 在送出前就結束（Required flags … not set）：可以重試；其他失敗不重試', () => {
  const run = (r) => H.neverSent({ exitCode: 1, stdout: '', stderr: '', timedOut: false, spawnError: false, tooLarge: false, ...r });
  assert.equal(run({ stderr: 'Required flags "model", "max-tokens" not set\n' }), true);
  assert.equal(run({ stderr: 'POST "https://api.anthropic.com/v1/messages": 400 Bad Request {"message":"Required flag x"}' }), false);
  assert.equal(run({ stderr: 'Required flags "model" not set', timedOut: true }), false);
  assert.equal(run({ stderr: 'Required flags "model" not set', exitCode: 0 }), false);
});

test('host.js：ant 第一次沒讀到輸入時只再試一次', async () => {
  const inst = makeInstall({ stderr: 'Required flags "model" not set\n', exit: 1 });
  const res = await runHost(inst, T.buildHostRequest({ mode: 'line', text: 'Hello.', model: 'claude-haiku-5-5' }));
  assert.equal(res.ok, false);
  assert.equal(fs.readFileSync(path.join(inst.fake, 'calls'), 'utf8'), 'xx');
  const other = makeInstall({ stderr: 'something else went wrong', exit: 1 });
  await runHost(other, T.buildHostRequest({ mode: 'line', text: 'Hello.', model: 'claude-haiku-5-5' }));
  assert.equal(fs.readFileSync(path.join(other.fake, 'calls'), 'utf8'), 'x');
});

test('落單的 surrogate 不會讓整個請求被拒絕；529 沒有說明文字也認得', () => {
  const req = H.validateRequest(T.buildHostRequest({ mode: 'line', text: 'smile \ud83d', model: 'claude-haiku-5-5' }), 100).req;
  const { stdin } = H.buildInvocation(req, 'C:\\x\\ant.exe');
  assert.ok(!/\\ud83d/i.test(stdin) && stdin.includes('\ufffd'), stdin);
  const res = H.interpretResult({ exitCode: 1, stdout: '', stderr: 'POST "https://api.anthropic.com/v1/messages": 529 \n{"type":"error","error":{"type":"overloaded_error"}}' }, req);
  assert.equal(res.code, 'overloaded', JSON.stringify(res));
});
