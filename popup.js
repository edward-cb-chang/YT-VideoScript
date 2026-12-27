const T = globalThis.YTTTranslate;
const DEFAULTS = T.SETTINGS_DEFAULTS;
const $ = (id) => document.getElementById(id);
$('appName').textContent = chrome.runtime.getManifest().name;
const ANTHROPIC = 'https://api.anthropic.com/*';
// 選用權限（nativeMessaging、Claude API 網域）：已經允許就直接回 true，不再詢問
const requestPermission = (perm) => chrome.permissions.request(perm).catch(() => false);
const RELOAD_HINT = '請到 chrome://extensions 按這個插件的「重新載入」';
if (/Mac/.test(navigator.userAgent)) $('undoKey').textContent = '⌘Z';
// 送訊息給背景程式；背景程式沒回應（例如還在跑舊版）時，最多等 timeoutMs 就回報錯誤，不會一直卡住
function call(msg, timeoutMs = 5000) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, error: '背景程式沒有回應（逾時）：' + RELOAD_HINT }), timeoutMs);
  });
  const reply = chrome.runtime.sendMessage(msg)
    .then((res) => res || { ok: false, error: '背景程式沒有回應：' + RELOAD_HINT },
      () => ({ ok: false, error: '背景程式沒有回應：' + RELOAD_HINT }));
  return Promise.race([reply, timeout]).finally(() => clearTimeout(timer));
}

// 檢查 Chrome 實際在跑的版本：設定頁的檔案是從磁碟即時讀的，但 manifest 和背景程式要重新載入插件才會更新
async function checkVersion() {
  const loaded = chrome.runtime.getManifest().version;
  const res = await call({ type: 'ping' }, 3000);
  let problem = '';
  if (loaded !== T.VERSION) problem = `Chrome 目前載入的是 ${loaded} 版，資料夾裡的檔案是 ${T.VERSION} 版。`;
  else if (!res.ok || res.version !== T.VERSION) problem = '背景程式還是舊版或沒有回應。';
  $('staleBox').hidden = !problem;
  $('staleText').textContent = problem ? problem + RELOAD_HINT + '，再重新整理 YouTube 分頁。' : '';
  return !problem;
}
checkVersion();

chrome.storage.sync.get(DEFAULTS, (cfg) => {
  for (const key of ['enabled', 'autoCC', 'hideOriginal', 'showVocab', 'pauseOnHover', 'pauseOnCard', 'fallback', 'sentenceMode']) {
    $(key).checked = cfg[key];
    $(key).addEventListener('change', () => chrome.storage.sync.set({ [key]: $(key).checked }));
  }

  // 瀏覽器翻譯還不能用時會怎麼做，要看這個開關
  $('fallback').addEventListener('change', () => { if ($('provider').value === 'browser') checkBrowser(); });

  T.CLAUDE_MODELS.forEach((m) => $('claudeModel').append(new Option(m.label, m.id)));
  if (!T.CLAUDE_MODELS.some((m) => m.id === cfg.claudeModel)) $('claudeModel').append(new Option(cfg.claudeModel, cfg.claudeModel));
  // 下拉選單：值存回同名設定（hints 存成數字）
  if (cfg.suggest === 'off') { // 1.8 的「關閉」：現在用「不提示」表示
    Object.assign(cfg, { suggest: 'offline', hints: 0 });
    chrome.storage.sync.set({ suggest: 'offline', hints: 0 });
  }
  for (const [key, parse = String] of [['captionPosition'], ['suggest'], ['hints', Number], ['skipCommon', Number], ['claudeModel']]) {
    $(key).value = String(cfg[key]);
    $(key).addEventListener('change', () => chrome.storage.sync.set({ [key]: parse($(key).value) }));
  }
  $('fontSize').value = cfg.fontSize;
  $('sizeValue').textContent = cfg.fontSize;
  $('fontSize').addEventListener('input', () => {
    const size = Number($('fontSize').value);
    $('sizeValue').textContent = size;
    chrome.storage.sync.set({ fontSize: size });
  });

  // 翻譯來源
  $('provider').value = T.normalizeProvider(cfg.provider);
  $('provider').addEventListener('change', () => {
    const p = $('provider').value;
    // 選用權限要在使用者操作當下要求；不等回覆，Chrome 會另外跳出詢問
    if (p === 'claude_cli') requestPermission({ permissions: ['nativeMessaging'] });
    if (p === 'claude') requestPermission({ origins: [ANTHROPIC] });
    chrome.storage.sync.set({ provider: p });
    showProviderBox();
  });
  showProviderBox();
});

function showProviderBox() {
  const p = $('provider').value;
  $('claudeBox').hidden = p !== 'claude';
  $('cliBox').hidden = p !== 'claude_cli';
  $('fallbackRow').hidden = p === 'google'; // 主服務就是 Google：沒有東西可以改用（偏好照樣留著）
  $('modelBox').hidden = $('suggestRow').hidden = !T.isClaudeProvider(p); // 只有 Claude 能分析片語
  $('extId').textContent = chrome.runtime.id;
  $('browserBox').hidden = true;
  if (p === 'browser') checkBrowser();
  $('setupBox').hidden = true;
  if (p === 'claude_cli') checkBridge();
}

// 本機橋接程式裝好了沒：送一則它一定會拒絕的訊息，有回應就是裝好了（不會呼叫 Claude）。還沒好就說明下一步
async function checkBridge() {
  const allowed = Boolean(chrome.runtime.sendNativeMessage); // 選用權限：還沒允許時沒有這個函式
  const problem = !allowed ? '還沒允許插件與本機程式通訊：請按下面的「測試連線」，再按「允許」。' : await new Promise((resolve) => {
    chrome.runtime.sendNativeMessage(T.NATIVE_HOST, { v: 1, mode: 'ping' }, () => {
      const err = chrome.runtime.lastError;
      resolve(err ? T.describeHostError(err.message) : '');
    });
  });
  $('setupText').textContent = problem;
  $('setupSteps').hidden = !allowed;
  $('setupBox').hidden = !problem || $('provider').value !== 'claude_cli';
}
chrome.permissions.onAdded.addListener(() => { if ($('provider').value === 'claude_cli') checkBridge(); });

// 提示文字：tone 是 ok／warn／''
function showHint(id, text, tone = '') {
  $(id).textContent = text;
  $(id).className = tone ? 'hint ' + tone : 'hint';
}

// 瀏覽器內建翻譯：只檢查支援狀況（實際翻譯在 YouTube 分頁裡執行）
async function checkBrowser() {
  const otherwise = $('fallback').checked ? '先用 Google 翻譯' : '不會有中文';
  const hint = (id, text, tone) => { showHint(id, text, tone); $('browserBox').hidden = !text || $('provider').value !== 'browser'; };
  if (typeof Translator === 'undefined') {
    hint('browserHint', '內建翻譯需要桌面版 Chrome 138 以上，' + otherwise + '。', 'warn');
    return;
  }
  try {
    const state = await Translator.availability({ sourceLanguage: 'en', targetLanguage: T.browserLangCode('zh-TW') });
    if (state === 'unavailable') hint('browserHint', '瀏覽器內建翻譯不支援英文 → 繁體中文，' + otherwise + '。', 'warn');
    else if (state === 'available') hint('browserHint', '');
    else hint('browserHint', '語言模型還沒下載，' + otherwise + '。在影片的字幕列上可以下載。', 'warn');
  } catch (e) {
    hint('browserHint', '無法檢查瀏覽器翻譯：' + e.message + '，' + otherwise + '。', 'warn');
  }
}

// Claude API key：輸入框不回填 key，只顯示遮罩後的狀態
async function refreshKey() {
  const res = await call({ type: 'key.status' });
  $('keyStatus').textContent = res && res.set ? '已設定 ' + res.masked : '未設定';
  $('keyClear').disabled = !(res && res.set);
}
$('keySave').addEventListener('click', async () => {
  const key = $('keyInput').value.trim();
  if (!key) return;
  requestPermission({ origins: [ANTHROPIC] });
  const res = await call({ type: 'key.set', key });
  $('keyInput').value = '';
  showHint('testResult', res.ok ? '已儲存' : res.error, res.ok ? 'ok' : 'warn');
  refreshKey();
});
$('keyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('keySave').click(); });
$('keyClear').addEventListener('click', async () => {
  await call({ type: 'key.clear' });
  showHint('testResult', '已清除');
  refreshKey();
});
$('keyTest').addEventListener('click', async () => {
  // 選用權限可能還沒允許過（選單沒有再變動就不會詢問），所以在這裡也要求一次
  if ($('provider').value === 'claude_cli' && !(await requestPermission({ permissions: ['nativeMessaging'] }))) {
    showHint('testResult', '需要允許插件與本機程式通訊才能使用 ant', 'warn');
    return;
  }
  showHint('testResult', '測試中…');
  if (!(await checkVersion())) {
    showHint('testResult', '插件沒有完整重新載入：' + RELOAD_HINT, 'warn');
    return;
  }
  // 背景程式等本機橋接程式最多 40 秒；這裡多留一點，確保一定會顯示結果
  const res = await call({ type: 'claude.test', provider: $('provider').value }, 50000);
  showHint('testResult', res.ok ? '連線成功：' + res.text : res.error, res.ok ? 'ok' : 'warn');
  if ($('provider').value === 'claude_cli') checkBridge();
});
refreshKey();

// 單字資料統計與清除（經由背景程式）
// fields：回應欄位 → 顯示的元素 id
async function showCounts(type, fields) {
  const res = await call({ type });
  if (res?.ok) for (const [field, id] of Object.entries(fields)) $(id).textContent = res[field];
}
const refreshStats = () => showCounts('stats', { bank: 'bankCount', videos: 'videoCount' });
const refreshDb = () => showCounts('db.stats', { videos: 'dbVideos', lines: 'dbLines' });
refreshStats();
refreshDb();
$('resetDb').addEventListener('click', async () => {
  if (!confirm('確定要清除本機紀錄（看過的影片、翻過的字幕、單字出現紀錄）嗎？單字庫不受影響。')) return;
  await call({ type: 'db.clear' });
  refreshDb();
});
$('resetBank').addEventListener('click', async () => {
  if (!confirm('確定要清空單字庫嗎？所有標記、標籤都會拿掉。')) return;
  const r = await call({ type: 'bank.clear' }, 30000);
  $('undoClear').hidden = r.undo == null;
  $('undoBank').onclick = async () => { await call({ type: 'terms.undo', id: r.undo }, 30000); $('undoClear').hidden = true; refreshStats(); };
  refreshStats();
});
$('resetVideos').addEventListener('click', async () => {
  if (!confirm('確定要清除所有影片的本片單字紀錄嗎？單字庫不受影響。')) return;
  await call({ type: 'videos.clear' });
  refreshStats();
});

$('learningId').textContent = chrome.runtime.id;
const LABELS = { videos: '影片', lines: '譯文', occurrences: '出現紀錄', bank: '收藏', known: '已會', vw: '本片單字',
  subtitles: '字幕', translations: '譯文', vocabulary: '收藏', meanings: '詞義', videoWords: '本片單字', terms: '單字與片語', tags: '標籤' };
const formatCounts = (obj) => Object.entries(obj || {}).map(([k, n]) => (LABELS[k] || k) + ' ' + n).join('、');
// 學習資料庫狀態：主要儲存在瀏覽器裡；同步到 SQLite 是選用的
async function learningAction(action) {
  const buttons = ['enableLearning', 'retryLearning', 'disableLearning'].map($);
  buttons.forEach((b) => { b.disabled = true; });
  $('learningState').textContent = '處理中，請稍候…';
  const r = await call({ type: 'learning.' + action }, 120000);
  buttons.forEach((b) => { b.disabled = false; });
  if (!r.ok) { $('learningState').textContent = 'SQLite 同步：' + r.error; return; }
  $('enableLearning').hidden = r.active;
  $('retryLearning').hidden = $('disableLearning').hidden = !r.active;
  $('learningState').textContent = r.active
    ? 'SQLite 同步中 · 待同步 ' + r.pending + ' 批' + (r.error ? '｜' + r.error : '') + (r.patterns?.oldBridge || r.practice?.oldBridge ? `｜本機橋接程式是舊版：${[[r.patterns, ' 個句型'], [r.practice, ' 筆練習紀錄']].filter(([x]) => x?.oldBridge && x.waiting).map(([x, unit]) => x.waiting + unit).join('、') || '新資料'}先留在瀏覽器，重新執行「安裝Claude橋接」之後會自動送出` : (r.patterns?.waiting ? ` · 句型 ${r.patterns.waiting} 個` : '') + (r.practice?.waiting ? ` · 練習紀錄 ${r.practice.waiting} 筆` : ''))
    : '未同步';
  if (r.active) $('syncBox').open = true;
  const p = r.primary;
  if (p?.source === 'legacy') {
    $('migrationReport').textContent = '已從 1.5 版的資料轉換：原始 ' + formatCounts(p.sourceCounts) + '；轉換後 ' + formatCounts(p.counts) +
      '（逐筆讀回確認）。原始資料保留未動。';
  }
  const skipped = p?.skipped || [];
  $('skippedBox').hidden = !skipped.length;
  $('skippedTitle').textContent = `有 ${p?.skippedCount} 筆舊資料格式不對，沒有轉換（原始資料還在）`;
  $('skippedList').replaceChildren(...skipped.map((x) => Object.assign(document.createElement('li'), { textContent: x.from + '：' + x.raw })));
  const up = r.upgraded;
  $('upgradeReport').textContent = up ? `學習資料已升到新格式：單字庫 ${up.from.vocabulary} 筆與熟悉度 ${up.from.familiarity} 筆合成 ${up.to.terms} 個字，逐筆核對過。舊資料保留未動。` +
    (r.cleanup?.merged ? `其中 ${r.cleanup.merged} 個詞形併到原形。` : '') : '';
  const c = r.cleanup;
  const cleaned = c?.at ? c.filled + c.emptied + c.meanings + c.videoWords : 0;
  $('cleanupReport').textContent = cleaned
    ? `已清掉以前存成詞義的「…」「（查不到翻譯）」：單字庫補回 ${c.filled} 個詞義、${c.emptied} 個改為空白，其他紀錄 ${c.meanings + c.videoWords} 筆。` : '';
  $('reportBox').hidden = !['migrationReport', 'upgradeReport', 'cleanupReport'].some((id) => $(id).textContent);
  if (action !== 'status') { refreshStats(); refreshDb(); }
}
$('enableLearning').onclick = async () => {
  if (!confirm('先備份 learning.db，再把這裡的學習資料同步過去（兩邊同一筆資料留較新的）？')) return;
  if (!await requestPermission({ permissions: ['nativeMessaging'] })) {
    $('learningState').textContent = '需要允許插件與本機程式通訊才能同步到 SQLite';
    return;
  }
  learningAction('enable');
};
$('retryLearning').onclick = () => learningAction('retry');
$('disableLearning').onclick = () => {
  if (confirm('停止同步到 SQLite？資料留在這個瀏覽器，learning.db 不會被刪除。之後可以再啟用。')) learningAction('disable');
};
learningAction('status');

// 匯出／匯入：同一個 JSON 格式（單字庫頁面的「全部學習資料」也是）
$('exportData').onclick = async () => {
  const r = await call({ type: 'learning.export' }, 60000);
  if (!r.ok) { showHint('dataResult', r.error, 'warn'); return; }
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([JSON.stringify(r.data)], { type: 'application/json' })), download: '字幕學習資料.json' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showHint('dataResult', '已匯出 ' + formatCounts(Object.fromEntries(Object.entries(r.data.tables).map(([k, v]) => [k, v.length]))), 'ok');
};
$('importData').onclick = () => $('importFile').click();
$('importFile').onchange = async () => {
  const file = $('importFile').files[0];
  $('importFile').value = '';
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { showHint('dataResult', '檔案不是 JSON', 'warn'); return; }
  showHint('dataResult', '匯入中…');
  const r = await call({ type: 'learning.import', data }, 120000);
  if (!r.ok) { showHint('dataResult', '沒有匯入：' + r.error, 'warn'); return; }
  showHint('dataResult', `檔案有 ${r.total} 筆，寫入 ${r.written} 筆（新的或較新的），${r.kept} 筆保留原有的`, 'ok');
  refreshStats();
  refreshDb();
};
