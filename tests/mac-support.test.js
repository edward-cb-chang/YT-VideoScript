// Mac 支援裡不需要 Mac 就能檢查的部分：安裝腳本的檔案清單、換行、訊息、資料庫位置。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const H = require('../native-host/host-core.js');
const T = require('../lib/translate-core.js');
const { hostFiles, copyHost } = require('./host-files');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const list = (file, name) => read(file).match(new RegExp(name + '=\\(([^)]*)\\)'))[1].trim().split(/\s+/);

test('install-host.sh 和 install-host.ps1 複製同一批檔案，uninstall-host.sh 也刪同一批', () => {
  const files = hostFiles(ROOT).sort();
  assert.deepEqual(list('native-host/install-host.sh', 'SOURCES').sort(), files);
  assert.deepEqual(list('native-host/uninstall-host.sh', 'FILES').sort(), [...files, 'native-host/ytt_ant_host.sh'].sort());
});

test('Mac 腳本是 LF 換行（有 CR 的腳本在 Mac 上跑不起來）', () => {
  for (const f of ['native-host/install-host.sh', 'native-host/uninstall-host.sh', '安裝Claude橋接.command', '移除Claude橋接.command']) {
    assert.ok(!read(f).includes('\r'), f);
    assert.ok(read(f).startsWith('#!/bin/bash\n'), f);
  }
});

test('橋接相關的訊息不指名某一個系統的安裝程式', () => {
  for (const m of ['Specified native messaging host not found.', 'Native host has exited.']) {
    const text = T.describeHostError(m);
    assert.ok(text.includes('安裝Claude橋接'), text);
    assert.ok(!/\.ps1|\.sh\b/.test(text), text);
  }
});

test('host.js：沒有 LOCALAPPDATA（Mac）時，learning.db 放在 ~/Library/Application Support', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ytt-mac-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const id = 'abcdefghijklmnopabcdefghijklmnop', home = path.join(tmp, 'home');
  copyHost(ROOT, tmp);
  fs.writeFileSync(path.join(tmp, 'native-host/host-config.json'), JSON.stringify({ antPath: '', extensionId: id }));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.LOCALAPPDATA;
  const r = spawnSync(process.execPath, [path.join(tmp, 'native-host/host.js'), `chrome-extension://${id}/`],
    { env, input: H.encodeMessage({ type: 'learning', v: 2, op: 'info' }) });
  const reply = JSON.parse(r.stdout.subarray(4).toString('utf8'));
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.ok(fs.existsSync(path.join(home, 'Library/Application Support/YTTSubtitleTranslator', id, 'learning.db')));
});
