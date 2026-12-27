// 內容腳本：
// 1. 雙語字幕預設放在播放器原本的框裡：畫面縮一點，底部空出來的一條放字幕；也可移到影片下方。
// 2. 每個字三種狀態：不懂、理解中、熟悉（字幕上都是 2px 的框，只差顏色）；沒標過的是未分類，一句最多提示兩個。點字開學習卡，按 1、2、3 標記。
// 3. 在右側欄顯示面板：這部影片的字詞，分單字、片語、句型，依狀態篩選；左緣可拖寬。整個單字庫在 bank.html。
// 4. 拿到整份字幕時一次翻好，播放時直接對照顯示。
// 單字資料由背景程式保存；這個腳本讀不到 chrome.storage.local（也就讀不到 API key）。
(() => {
  const M = globalThis.YTTLearning;
  const T = globalThis.YTTTranslate;
  const S = globalThis.YTTStore;
  const C = globalThis.YTTCaptions;
  const W = globalThis.YTTWordList;
  const P = globalThis.YTTPhrases;
  const L = globalThis.YTTLemma;
  const { h, icon, states, quick, term } = globalThis.YTTUi;
  const DEFAULTS = T.SETTINGS_DEFAULTS;
  const DEBOUNCE_MS = 250;          // 字幕停止變動多久後才送翻譯（自動字幕是逐字跳出的）
  const DEBOUNCE_CLAUDE_MS = 600;   // Claude 要錢：等字幕穩定久一點再送
  const MAX_WAIT_MS = 1000;         // 滾動式自動字幕一直在變：最晚 1 秒也要送一次，中文才跟得上
  const MAX_WAIT_CLAUDE_MS = 2000;  // 沒有 Google 頂著時，Claude 最晚 2 秒送一次
  const NEAR_LINES = 16;            // 整份翻譯：播放位置往後這幾行用較小的批次，越快回來越好
  const RETRY_MS = [3000, 10000, 30000, 90000]; // 整份翻譯沒翻出來的行：隔多久重送；四次都不行就停
  const RETRY_JUMP_MS = 5000;       // 跳到這種行：距離上次失敗超過這麼久就馬上再試
  const TOUCH_FLUSH_MS = 5000;
  const CACHE_LIMIT = 500;
  const AUTO_LIMIT = 400;           // 拿不到整份字幕、逐句挑字時最多保留幾項
  const PANEL_WIDTH = { min: 260, max: 760, step: 20, presets: [[280, '窄', 6], [380, '中', 10], [520, '寬', 15]] };
  const ROW = 50;                   // 面板一列的高度；清單只畫看得到的那幾列
  const TOAST_MS = 7000;            // 「復原」顯示多久
  const LOOKUP_PAUSE_MS = 30000;    // 拿不到整份字幕時，自動查義至少隔這麼久一批
  const CHUNK_SECONDS = 600;        // Claude 分析：10 分鐘一段
  const ANALYSIS_PARALLEL = 4;      // 同時分析幾段
  const LOOKUP_PARALLEL = 3;        // 自動查義同時送幾批（只有 Claude；Google 同時送太多會被擋）
  const NOTE_MS = 5000;             // 狀態訊息顯示多久
  const HOVER_MS = 120;             // 滑鼠停在字上這麼久就先查這一句的意思，點下去時多半已經回來
  const HOVER_SPARE_LINES = 100;    // 先查了卻沒點的字：每 100 行新翻譯最多一個，短片和重看不預查
  const TRACK_WAIT_MS = 6000;       // 影片可以播之後，最多等播放器的字幕軌這麼久；這段期間先用「字幕記錄」翻目前附近幾行
  const ROLL_SETTLE_MS = 1500;      // 滾動式字幕停住這麼久才記錄出現過的字
  const BROWSER_RECHECK_MS = 5000;  // 等瀏覽器翻譯模型時多久再看一次（可能在別的分頁下載好了）
  const FAST_TICK_MS = 200;         // 影片剛開、字幕還沒處理好時檢查得勤一點（最多 START_MS）
  const START_MS = 20000;
  const PRACTICE_WAIT_MS = 8000;    // 從別的影片開過來跟讀時，最多等整份字幕多久
  const PRACTICE_GAP_MS = 700;      // 跟讀：原句連播好幾次時中間停多久
  const NOTICE = /自動產生|自動生成|auto-generated|按一下.{0,6}設定|click.{0,12}settings/i; // YouTube 自己的提示，不是字幕
  const WAITING = '等待字幕…';
  const STALE = '插件更新過了';
  const STOP_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu'];

  let cfg = { ...DEFAULTS };
  let levels = {};               // 每個字存著的級數；三種狀態由 W.stateOf 換算
  // 選「瀏覽器內建翻譯」時，模型已經在這台電腦上才用它；沒有 Translator API、不支援這組語言、模型還沒下載時：
  //   開著「失敗時改用 Google」→ 先用 Google；模型可以下載的話，在字幕列上點一下開始下載（需要使用者手勢）。
  //   關著 → blocked()：什麼都不送出，字幕列顯示狀態與「下載翻譯模型」「改用 Google 翻譯」兩個按鈕（renderSetup）。
  let browserOk = false, browserNeedsClick = false, browserState = '', browserCheckedAt = 0, downloading = false;
  const blocked = () => cfg.provider === 'browser' && !browserOk && !cfg.fallback;
  const provider = () => (cfg.provider === 'browser' && !browserOk && cfg.fallback ? 'google' : cfg.provider);
  const NOT_TRANSLATING = '（翻譯尚未啟用）';
  const BROWSER_HINT = '暫用 Google 翻譯 · 點字幕下載模型';
  async function checkBrowser() {
    let state = 'unavailable';
    try {
      if (typeof Translator !== 'undefined') state = await Translator.availability({ sourceLanguage: 'en', targetLanguage: T.browserLangCode(cfg.target) });
    } catch (e) { /* 當成不支援 */ }
    browserState = state;
    browserCheckedAt = Date.now();
    browserOk = state === 'available';
    browserNeedsClick = cfg.provider === 'browser' && cfg.fallback && (state === 'downloadable' || state === 'downloading');
    if (browserNeedsClick) setNote(BROWSER_HINT, true);
  }
  let bank = [];                 // 我的單字庫：{ w, m, ctx, at, src: [{ v, t, at }] }
  let titles = {};               // 影片 ID → 標題
  const pendingBank = new Map();   // 已經先顯示、背景程式還沒回覆的單字庫項目
  const pendingLevels = new Map(); // 已經先顯示、背景程式還沒回覆的熟悉度
  const cache = new Map();       // 整句翻譯快取
  const interim = new Map();     // 整份翻譯還沒回來時先用 Google 頂著的譯文（不寫進本機紀錄）
  const contextMeanings = new Map();
  const asking = new Map();      // 正在查的（同樣的 key）→ 等結果的
  const contextKey = (w, ctx, via = provider()) => JSON.stringify([w, ctx, via, cfg.target]);
  const meaningFor = (w, ctx) => contextMeanings.get(contextKey(w, ctx)) || (cfg.fallback && contextMeanings.get(contextKey(w, ctx, 'google')));
  const replay = createSentenceReplay();
  let pendingReplay;
  const rank = new Map();        // 單字 → 頻率排名
  (typeof YTT_WORDS !== 'undefined' ? YTT_WORDS : []).forEach((w, i) => rank.set(w, i));

  const rarity = (w) => (rank.has(w) ? rank.get(w) : rank.size);
  const baseOf = L.baseOf(rank);
  const keyLists = new Map();    // 字 → lookupKeys 的結果，不重算
  const keysOf = (w) => { if (!keyLists.has(w)) keyLists.set(w, L.lookupKeys(w, baseOf)); return keyLists.get(w); };
  const listed = (w) => Object.hasOwn(levels, w) || inBank(w);
  // 別的寫法 → 哪一筆：看過的詞形，以及以前存成彎引號的字。單字資料變了就重建
  let aliases = null;
  function aliasOf(w) {
    if (!aliases) {
      aliases = new Map();
      for (const k of [...bank.map((b) => b.w), ...Object.keys(levels)]) if (k.includes('’')) aliases.set(L.plain(k), k);
      for (const b of bank) for (const f of b.forms || []) if (f !== b.w && !aliases.has(f)) aliases.set(f, b.w);
    }
    return aliases.get(w);
  }
  const resolve = (w) => (listed(w) ? w : aliasOf(w));
  // 字幕上的字 → 學習資料裡的那一筆：自己、去掉所有格、看過的詞形、原形；連字號的字看裡面有沒有標過的。都沒有就用原形
  function keyOf(word) {
    const { keys, parts, fallback } = keysOf(L.plain(word));
    for (const k of keys) { const w = resolve(k); if (w) return w; }
    for (const k of parts) { const w = resolve(k); if (w && stateOf(w) !== 'new') return w; }
    return fallback;
  }
  // 標過的、有標籤的一定列。收進單字庫但沒有狀態的（標了又取消、舊版自動收的）、Claude 建議的：很常用的單字照樣略過
  const keep = (w) => stateOf(w) !== 'new' || Boolean(tagged[w]?.length) || ((listed(w) || Boolean(analysis?.terms.has(w))) && !(rank.get(w) < cfg.skipCommon));
  // 語助詞不收、不列；自己標成不懂、理解中或加了標籤的除外
  const noise = (w) => W.hidden(w, { level: levels[w], tags: tagged[w] });
  // 影片網址裡的字詞清單用同一套挑法（lib/word-list.js）
  let picker = null;
  const pickWord = (token, info) => (picker ||= W.createPicker({ rank, base: baseOf, cut: cfg.skipCommon, keyOf, keep, exclude: noise }))(token, info);

  // 片語比對：內建清單、Claude 在這部影片找到的、單字庫裡自己選的。資料變了才重建
  let phraseIndex = null;
  function phraseRules() {
    if (phraseIndex) return phraseIndex;
    const rules = new Map(bank.concat(Object.keys(levels).map((w) => ({ w }))).filter((e) => e.w.includes(' ')).map((e) => [e.w, { w: e.w, kind: 'verb' }]));
    for (const x of analysis?.terms.values() || []) if (x.kind !== 'word') rules.set(x.w, { w: x.w, kind: x.kind });
    for (const x of YTT_PHRASE_LIST) rules.set(x.w, x);
    phraseIndex = P.compile([...rules.values()]);
    return phraseIndex;
  }
  const matchPhrases = (text) => P.match(P.tokenize(text), phraseRules());

  const seenWords = new Set();   // 這部影片已自動處理過的字
  const touched = new Set();     // 這部影片已記錄過出現位置的單字庫單字
  let pendingTouch = [];         // 待送出的 { w, t }
  // 整份字幕：{ videoId, lang, cues, translations, textIndex, source, timed, provider, state, pump }
  // source：uploader（上傳者字幕）／asr（自動字幕的 json3）／transcript（字幕記錄）
  // timed：照播放時間整句顯示（自動字幕的整句模式），不看畫面上的字幕
  let track = null;
  const acc = C.createSentenceAccumulator(); // 退路：從畫面上的滾動字幕累積成句子
  let accTimer = null;
  let shownCue = -1;             // 整句模式目前顯示的句子
  let playableSince = 0;         // 這部影片可以播（廣告之後）的時間（毫秒），0＝還不能播
  let switchedAt = Date.now();   // 開始看這部影片的時間（毫秒）
  let settledFor = '';           // 不再等播放器字幕軌的影片：字幕軌已經到了，或等過頭了
  let transcriptAsked = '';      // 已經向 page-hook 要過字幕記錄的影片
  let lastTranscript = null;     // { videoId, segments }：換翻譯來源時重建用
  let lastTimedText = null;      // 最後一份字幕軌，換翻譯來源時可以重翻
  let watchedVideoEl = null;     // 已經掛上 timeupdate 的 <video>
  let memo = new Map();          // 這部影片、目前翻譯來源已翻過的字幕：正規化原文 → 譯文
  let memoKey = '';              // memo 對應的 videoId|provider|target
  let memoReady = null;          // 載入 memo 的 Promise
  let pendingLines = [];         // 待存進 DB 的譯文
  let pendingOcc = [];           // 待存進 DB 的單字出現紀錄 { w, t, end, ctx }
  let videoRecorded = '';        // 已經記錄過觀看的影片
  let wl = null;                 // 本片的字詞 { key, videoId, entries, partial }；partial：拿不到整份字幕，逐句累積的
  let analysis = null;           // Claude 整片分析 { key, videoId, terms: Map w → { w, kind, zh, useful }, done, total }
  let tagged = {};               // 單字 → 標籤 id
  let tags = [];                 // [{ id, name }]
  let wlCues = null;             // { videoId, cues }：設定改了要重整時用
  let seenCues = [];             // 沒有整份字幕時的退路：這部影片顯示過的句子 { start, end, text }

  let bar, zhEl, enEl, noteEl, toolsEl, setupEl, lookupEl, progressEl;   // 字幕列
  let panel, panelList, ui;      // 右側面板；ui：各個控制項與目前的篩選
  let staleEl = null, toastEl = null;
  let observedContainer = null, observer = null;
  let lastText = '', lastTextTime = 0;
  let ccHandledFor = '', currentVideo = '';
  let pausedByHover = null;
  let cardHold = null;           // 被學習卡暫停的影片：關卡時繼續播放（使用者自己按了播放就放掉）
  let watchedPlayer = null, adObserver = null, watchedCC = null, ccObserver = null;
  const rolling = C.createRollingWords(); // 滾動式字幕裡新說的字（關掉整句顯示時）
  let rollTimer = null;
  let videoLoadSeq = 0;
  let ready = false;             // 設定與單字資料載入完成
  let browserTranslator = null;
  // 即時翻譯排程：決定什麼時候送、回來的結果要不要顯示（見 lib/captions.js 的 createLiveSync）
  const live = C.createLiveSync({
    request: liveRequest,
    whole: () => wholeLines(),
    // data-live／data-zh-for 給除錯／測試看：哪種來源（fast／main／known）、這段中文是哪句英文的翻譯
    show: (zh, kind, src) => {
      setChinese(zh);
      if (bar) { bar.dataset.live = kind; bar.dataset.zhFor = src; }
    }
  });

  // 等 AI 譯文：開影片或跳到還沒翻譯的地方先暫停（規矩見 lib/translate-hold.js，判斷在下面「等 AI 譯文」）
  const hold = createTranslateHold({ video: () => player()?.querySelector('video'), status: holdStatus, resume: holdResume, changed: holdChanged });
  let playerInfo = null;         // page-hook 回報的 { videoId, live, english }
  let memoLoaded = false;        // 這部影片存過的譯文讀進來了
  let pointerOnPlayer = false;   // 正按著播放器（拖進度條）：先不判斷
  let playGesture = 0;           // 使用者最後一次按播放（點影片、播放鈕、空白鍵、k、媒體鍵）
  let lastPlayed = -1;           // 最後播到的時間：分辨跳轉
  let adEnded = 0;               // 廣告剛結束時的跳動不算使用者跳轉

  // ---------- 小工具 ----------
  const button = (text, title, onclick, props) => h('button', { type: 'button', title, 'aria-label': title, onclick, ...props }, text);
  const stopEvents = (el, types) => types.forEach((type) => el.addEventListener(type, (e) => e.stopPropagation()));
  const pageVideoId = () => new URLSearchParams(location.search).get('v') || '';
  const isVideo = () => S.isVideoId(currentVideo);
  const player = () => document.querySelector('#movie_player');
  const currentTime = () => document.querySelector('#movie_player video')?.currentTime || 0;
  const normLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const memoId = () => currentVideo + '|' + provider() + '|' + cfg.target;
  const ownTrack = () => (track && track.videoId === currentVideo ? track : null);
  const timedTrack = () => Boolean(ownTrack()?.timed);
  // 一次換一整句（有整份字幕或整句顯示）；否則是逐字滾動的字幕
  const wholeLines = () => Boolean(ownTrack()) || cfg.sentenceMode;
  const trim = (map) => { if (map.size > CACHE_LIMIT) map.delete(map.keys().next().value); };
  let bankIndex = null;          // 單字 → 項目；bank 換了或變長變短就重建
  function bankEntry(w) {
    if (bankIndex?.list !== bank || bankIndex.size !== bank.length) bankIndex = { list: bank, size: bank.length, map: new Map(bank.map((b) => [b.w, b])) };
    return bankIndex.map.get(w);
  }
  const inBank = (w) => Boolean(bankEntry(w));
  // w：學習資料裡的那一筆（keyOf 的結果，或片語本身）
  const stateOf = (w) => W.stateOf(Object.hasOwn(levels, w) ? levels[w] : 'new');

  function send(message, callback = () => {}) {
    try {
      if (!chrome.runtime?.id) throw Error('stale');
      chrome.runtime.sendMessage(message, (res) => callback(chrome.runtime.lastError || !res ? null : res));
    } catch (e) {
      showStale(); // 插件更新或重新載入過，這個分頁的程式已經連不上
      callback(null);
    }
  }
  const saveSettings = (values) => { try { chrome.storage.sync.set(values); } catch (e) { showStale(); } };
  // 舊分頁：字幕列和面板上方一直顯示，按一下重新整理
  function showStale() {
    if (staleEl || !bar) return;
    const box = (text) => h('div', { class: 'ytt-stale', role: 'alert' }, h('span', { text }), button('重新整理', null, () => location.reload(), { class: 'ytt-reload', 'aria-label': null, title: null }));
    staleEl = box(STALE);
    bar.prepend(staleEl);
    refit();
    panel?.prepend(box(STALE));
  }

  let watchTitle = ''; // 迷你播放器時頁面是首頁等，標題沿用觀看頁看到的
  function videoTitle() {
    if (location.pathname !== '/watch') return watchTitle;
    const t = document.querySelector('ytd-watch-metadata h1')?.textContent.trim() ||
      document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/, '');
    return (watchTitle = t.slice(0, 120));
  }

  // ---------- 啟動 ----------
  let dataLoaded = false;
  function loadData(done) {
    send({ type: 'data.get' }, (res) => {
      dataLoaded = true;
      if (res?.ok) {
        levels = { ...(res.levels || {}) };
        for (const [w, level] of pendingLevels) levels[w] = level; // 還在送的熟悉度先蓋上去，畫面不會閃回舊狀態
        bank = res.bank;
        bank = [...[...pendingBank.values()].filter((e) => !inBank(e.w)).reverse(), ...bank];
        titles = res.titles || {};
        tagged = res.tagged || {};
        tags = res.tags || [];
        phraseIndex = aliases = null;
      }
      done?.();
    });
  }

  // 單字資料要等背景程式（SQLite 同步時還要先啟動本機程式）；翻譯不必等它，設定讀到就開始
  loadData(() => {
    refreshViews();
    loadVideoWords(currentVideo);
    if (wlCues) buildWordList(wlCues.videoId, wlCues.cues, wlCues.draft); else if (wl?.partial) renderPanel();
    if (ready && lastText && !C.isMarker(lastText)) noteBankWords(lastText);
  });
  chrome.storage.sync.get(DEFAULTS, async (saved) => {
      cfg = { ...DEFAULTS, ...saved };
      await checkBrowser();
      setInterval(tick, 1000);
      setInterval(() => { if (starting()) tick(); }, FAST_TICK_MS);
      document.addEventListener('yt-navigate-finish', tick);
      setInterval(() => { flushTouch(); flushDb(); }, TOUCH_FLUSH_MS);
      window.addEventListener('pagehide', () => { replay.stop(); settleRolling(); flushTouch(); flushDb(); });
      document.addEventListener('fullscreenchange', tick);
      ready = true;
      tick();
      if (lastTimedText) onTimedText(lastTimedText.url, lastTimedText.body);
      else window.postMessage({ source: 'ytt-content', type: 'replay' }, location.origin);
  });

  // 其他分頁或 popup 改了單字資料 → 背景程式通知這裡重新讀取
  // 只動到幾個字時附上那幾筆（delta）：直接套用，不必整份重讀；和畫面上一樣（多半是自己剛改的）就連畫面都不用更新
  let reloadTimer = null, deltaTimer = null, patternTimer = null;
  const deltaWords = new Set();
  chrome.runtime.onMessage.addListener((msg) => {
    if (typeof msg?.type === 'string' && msg.type.startsWith('practice.')) { fromPractice(msg); return; }
    if (msg?.type === 'patterns.changed') { clearTimeout(patternTimer); patternTimer = setTimeout(() => patterns.load(), 200); return; }
    if (msg?.type !== 'data.changed') return;
    if (wanted) loadWanted(); // 標了字就算練過
    if (msg.delta && dataLoaded) {
      if (!applyDelta(msg.delta)) return;
      clearTimeout(deltaTimer);
      for (const x of msg.delta.terms) deltaWords.add(x.w);
      deltaTimer = setTimeout(() => { changedWords([...deltaWords]); deltaWords.clear(); refreshViews(); }, 100);
      return;
    }
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => loadData(dataChanged), 300);
  });
  function applyDelta({ terms, titles: names }) {
    Object.assign(titles, names);
    const entries = new Map();   // 有變的單字庫項目；null＝移出
    let changed = false;
    for (const { w, level, tags: ids, entry } of terms) {
      const now = pendingLevels.get(w) ?? level ?? undefined, item = entry || pendingBank.get(w) || null; // 還在送的以畫面上的為準
      const known = listed(w);
      if (levels[w] !== now) { changed = true; if (now === undefined) delete levels[w]; else levels[w] = now; }
      if (JSON.stringify(tagged[w] || []) !== JSON.stringify(ids)) { changed = true; tagged[w] = ids; }
      if (JSON.stringify(bankEntry(w) || null) !== JSON.stringify(item)) entries.set(w, item);
      if (w.includes(' ') && known !== (Boolean(item) || now !== undefined)) phraseIndex = null;
    }
    if (entries.size) {
      const kept = bank.filter((b) => !entries.has(b.w));
      bank = [...kept, ...[...entries.values()].filter(Boolean)].sort((a, b) => b.at - a.at);
    }
    if (changed || entries.size) aliases = null;
    return changed || entries.size > 0;
  }

  // 別的分頁改過單字：清單裡可能多了這部影片有的字
  function dataChanged() {
    if (fullList() && wlCues) wl.entries = compileWords(wlCues.cues);
    refreshViews();
  }

  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'sync') return;
    for (const key of Object.keys(changes)) cfg[key] = changes[key].newValue;
    if (changes.panelWidth) applyWidth(cfg.panelWidth);
    if (changes.target || changes.provider || changes.fallback) await checkBrowser();
    if (changes.skipCommon) picker = null;
    if ((changes.skipCommon || changes.suggest || changes.claudeModel) && !changes.provider && !changes.target && wlCues) buildWordList(wlCues.videoId, wlCues.cues, wlCues.draft);
    // 模型還不能用時，「失敗時改用 Google」決定是先用 Google 還是什麼都不送
    if (changes.provider || changes.target || changes.sentenceMode || (changes.fallback && cfg.provider === 'browser' && !browserOk)) {
      browserTranslator = null;
      providerChanged();
    }
    tick();
    refreshViews();
  });
  // 實際使用的翻譯來源變了：快取與整份字幕翻譯都重來，本機紀錄改讀新來源的
  function providerChanged() {
    flushDb();
    live.reset(); lastText = ''; closeLookup();
    if (bar) { delete bar.dataset.zhFor; setChinese(WAITING, true); }
    cache.clear(); interim.clear(); contextMeanings.clear(); asking.clear(); hoverSpare.clear(); hovering = false; track = null;
    resetSentenceState();
    setProgress();
    memoKey = ''; loadMemo();
    if (lastTimedText) onTimedText(lastTimedText.url, lastTimedText.body);
    if (lastTranscript && !track) onTranscript(lastTranscript.videoId, lastTranscript.segments);
  }

  // 播放器下載整份字幕時，page-hook.js（頁面環境）會把內容轉過來
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || e.origin !== location.origin || d?.source !== 'ytt-hook') return;
    if (d.type === 'player' && typeof d.videoId === 'string') { playerInfo = { videoId: d.videoId, live: d.live === true, english: d.english === true }; checkHold(); return; }
    if (d.type === 'transcript' && typeof d.videoId === 'string' && Array.isArray(d.segments)) onTranscript(d.videoId, d.segments);
    else if (d.type === 'timedtext' && typeof d.url === 'string' && typeof d.body === 'string') onTimedText(d.url, d.body);
  });

  // ---------- 主迴圈：YouTube 是單頁應用，換影片不會重新載入頁面 ----------
  // 剛開影片：播放器還沒出現、換了影片、或還沒開字幕
  const starting = () => cfg.enabled && location.pathname === '/watch' &&
    (!bar?.isConnected || pageVideoId() !== currentVideo ||
      (Date.now() - switchedAt < START_MS && ((cfg.autoCC && ccHandledFor !== currentVideo) || Boolean(track?.provisional))));
  const adShowing = (p = player()) => Boolean(p?.classList.contains('ad-showing'));

  // 迷你播放器：網址已經離開觀看頁，播放器整個搬進 ytd-miniplayer；還是同一部影片才繼續放字幕
  const inMini = (p) => {
    if (location.pathname === '/watch' || !currentVideo || !p?.closest('ytd-miniplayer')) return false;
    const playing = /[?&]v=([\w-]+)/.exec(p.querySelector('.ytp-title-link')?.href || '')?.[1];
    return !playing || playing === currentVideo;
  };

  function tick() {
    const p = player();
    if (!chrome.runtime?.id) showStale();
    const mini = inMini(p);
    if (!p || (location.pathname !== '/watch' && !mini) || !cfg.enabled) {
      closePractice(false);
      closeMulti(false);
      hideToast();
      closeLookup(!cfg.enabled); // 只是關掉插件：把學習卡暫停的影片放掉
      hold.cancel(!cfg.enabled && location.pathname === '/watch');
      replay.stop();
      resumeHover();
      bar?.remove();
      setStrip(0);
      if (panel?.isConnected) { widenSidebar(0); panel.remove(); }
      p?.classList.remove('ytt-hide-original');
      return;
    }
    buildBar();
    buildPanel();
    const videoId = mini ? currentVideo : pageVideoId();
    if (videoId !== currentVideo) switchVideo(videoId);
    if (mini) { closePractice(false); closeMulti(false); closeLookup(false); } // 小框裡放不下，只看字幕

    placeBar(p);
    if (!mini) { placePanel(); placePractice(p); }
    const dark = isDarkTheme();
    bar.classList.toggle('ytt-dark', dark);
    panel.classList.toggle('ytt-dark', dark || Boolean(multi?.docked));
    p.classList.toggle('ytt-hide-original', cfg.hideOriginal);

    if (p !== watchedPlayer) {
      watchedPlayer = p;
      adObserver?.disconnect();
      adObserver = new MutationObserver(onAdChange);
      adObserver.observe(p, { attributes: true, attributeFilter: ['class'] });
    }
    if (p.querySelector('.ytp-subtitles-button') !== watchedCC) {
      ccObserver?.disconnect();
      ccObserver = new MutationObserver(fitBar);
      watchedCC = p.querySelector('.ytp-subtitles-button');
      if (watchedCC) ccObserver.observe(watchedCC, { attributes: true, attributeFilter: ['aria-pressed'] });
    }
    onAdChange();
    renderSetup();
    fitBar();
    if (blocked() && !downloading && Date.now() - browserCheckedAt > BROWSER_RECHECK_MS) {
      checkBrowser().then(() => { renderSetup(); if (cfg.provider === 'browser' && browserOk) providerChanged(); });
    }

    const container = p.querySelector('.ytp-caption-window-container');
    if (container && container !== observedContainer) {
      observer?.disconnect();
      observer = new MutationObserver(onCaptionChange);
      observer.observe(container, { childList: true, subtree: true, characterData: true });
      observedContainer = container;
    }
    onCaptionChange();

    // 整句模式：照播放時間換句（timeupdate 一秒約 4 次）；拿不到字幕軌就改讀字幕記錄；退路累積的句子到時間就吐出
    const video = p.querySelector('video');
    if (video && pendingReplay && !p.classList.contains('ad-showing') && video.readyState >= 1) {
      const { t, end, rate, ctx } = pendingReplay;
      if (!pendingReplay.practice) { pendingReplay = null; replayAt(videoId, t, end, rate); }
      else if (ownTrack() || Date.now() - switchedAt > PRACTICE_WAIT_MS) { pendingReplay = null; openPractice({ ctx, t, end }); } // 等整份字幕，才有上一句、下一句
    }
    if (video && video !== watchedVideoEl) {
      watchedVideoEl = video;
      video.addEventListener('timeupdate', onTimeUpdate);
      video.addEventListener('seeked', onTimeUpdate);
      video.addEventListener('play', () => { if (!replay.active) cardHold = null; }); // 使用者自己繼續播放了
      watchForHold(video);
    }
    onTimeUpdate();
    // 一開影片就要「字幕記錄」（整份，不必開 CC、不必等廣告播完）；播放器的字幕軌到了再換過去
    if (cfg.sentenceMode && !track && videoId) requestTranscript(videoId);
    if (!track && lastTranscript?.videoId === videoId && !lastTranscript.unusable) onTranscript(videoId, lastTranscript.segments);
    pollSentences();
    if (cfg.autoCC) autoEnableCaptions(p, videoId);
    settleTrack(p, video);
    checkHold();
  }

  // 播放器的字幕軌一直沒來（沒開 CC、內容是空的）：就用字幕記錄翻完整份
  function settleTrack(p, video) {
    if (!track?.provisional || !video || video.readyState < 2 || adShowing(p)) return;
    playableSince ||= Date.now();
    const ccOff = !cfg.autoCC && p.querySelector('.ytp-subtitles-button')?.getAttribute('aria-pressed') === 'false';
    if (!ccOff && Date.now() - playableSince < TRACK_WAIT_MS) return;
    settledFor = track.videoId;
    track.provisional = false;
    track.early.forEach((line) => remember(...line));
    saveTrack(track);
    track.pump?.();
  }

  // 廣告的播放時間和字幕都不是這部影片的：收起字幕列，也不記錄
  function onAdChange() {
    if (!bar || bar.classList.contains('ytt-ad') === adShowing()) return;
    bar.classList.toggle('ytt-ad', adShowing());
    if (adShowing()) closePractice(false); else adEnded = Date.now();
    fitBar();
    onTimeUpdate();
    checkHold();
  }

  // ---------- 等 AI 譯文 ----------
  // 開影片、或跳到還沒翻譯的地方：暫停並在字幕位置轉圈，目前這句和接下來幾句到了就續播
  const HOLD_AHEAD = 3, SEEK_S = 1.5, GESTURE_MS = 1000;
  function holdStatus() {
    if (!cfg.enabled || !isVideo() || !T.isClaudeProvider(provider())) return 'off';
    const p = player();
    if (!p) return 'unknown';
    if (adShowing(p)) return 'blocked';
    if (practice || multi || lookupEl || replay.active) return 'off';
    if (pointerOnPlayer || pendingReplay) return 'unknown';
    const info = playerInfo?.videoId === currentVideo ? playerInfo : null;
    if (!info) window.postMessage({ source: 'ytt-content', type: 'player' }, location.origin);
    if (info?.live || p.querySelector('.ytp-time-display.ytp-live')) return 'off';
    if (p.querySelector('.ytp-subtitles-button')?.getAttribute('aria-pressed') === 'false') return cfg.autoCC && ccHandledFor !== currentVideo ? 'unknown' : 'off';
    if (!memoLoaded) return 'unknown';
    const tr = ownTrack();
    if (!tr) { // 整份字幕還沒到
      if (info?.english === false || (lastTranscript?.videoId === currentVideo && lastTranscript.unusable)) return 'ready';
      return cfg.sentenceMode && info?.english && !memo.size ? 'waiting' : 'unknown';
    }
    if (!tr.state) return 'unknown';
    const i = Math.max(0, C.cueForTime(tr.cues, currentTime()));
    const need = tr.state.slice(i, i + 1 + HOLD_AHEAD).map((s, j) => (tr.translations[i + j] ? 2 : s)); // 重送中的行已有暫譯，不必等
    if (need[0] === 3 || need.every((s) => s >= 2)) return 'ready';
    // 「字幕記錄」的切句和存過的譯文對不太起來時，看起來像沒翻過：不要因此停下來
    if (tr.source === 'transcript' && memo.size && tr.matched * 2 < Math.min(memo.size, tr.cues.length)) return 'unknown';
    return 'waiting';
  }
  function checkHold() {
    if (!bar) return;
    hold.check();
    if (hold.holding) {
      track?.pump?.();
      // 停著時播放器可能還沒畫出字幕：先把這個時間的英文放上去
      const tr = ownTrack(), i = tr ? C.cueForTime(tr.cues, currentTime()) : -1;
      if (!lastText && i >= 0) showLine(tr.cues[i].text, tr.cues[i].start);
    }
    bar.classList.toggle('ytt-nozh', Boolean(lastText && trackPending(lastText, lastTextTime))); // 這句的 AI 中文還沒到
  }
  function holdResume(video) {
    if (cfg.pauseOnHover && bar?.matches(':hover')) pausedByHover = video; // 滑鼠還在字幕列上：移開才繼續
    else video.play().catch(() => {});
  }
  function holdChanged(on) {
    bar?.classList.toggle('ytt-holding', on);
    refit();
  }
  function watchForHold(video) {
    lastPlayed = -1;
    video.addEventListener('timeupdate', () => { if (!video.seeking) lastPlayed = video.currentTime; checkHold(); });
    video.addEventListener('seeked', checkHold);
    video.addEventListener('seeking', () => {
      const from = lastPlayed;
      lastPlayed = video.currentTime;
      if (Math.abs(video.currentTime - from) < SEEK_S) return;
      if (adShowing() || Date.now() - adEnded < 2000 || practice || multi || replay.active) return;
      ownTrack()?.jumped?.();
      hold.arm();
    });
    // 暫停中的影片動起來了：是這裡自己停的就放手；還沒停過的，使用者按的播放才算
    video.addEventListener('play', () => {
      const byUser = Date.now() - playGesture < GESTURE_MS;
      if (!video.paused && (hold.holding || byUser)) hold.played(byUser);
    });
  }
  // 點影片、播放鈕算按播放；按著進度條（控制列其他地方）只記「正在拖」
  const OWN_UI = '#ytt-bar, #ytt-panel, .ytt-practice';
  document.addEventListener('pointerdown', (e) => {
    if (!player()?.contains(e.target) || e.target.closest(OWN_UI)) return;
    pointerOnPlayer = true;
    if (!e.target.closest('.ytp-chrome-bottom') || e.target.closest('.ytp-play-button')) playGesture = Date.now();
  }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => {
    if (!pointerOnPlayer) return;
    pointerOnPlayer = false;
    setTimeout(checkHold);
  }, true);
  document.addEventListener('keydown', (e) => {
    if ([' ', 'k', 'K', 'MediaPlayPause', 'MediaPlay'].includes(e.key) && !e.target.closest?.('input, textarea, [contenteditable="true"], #ytt-bar, #ytt-panel')) playGesture = Date.now();
  }, true);

  // ---------- 想練 ----------
  let wanted = false;          // 目前這部影片在「想練」裡
  function showWanted(on) { wanted = Boolean(on); ui?.want.setAttribute('aria-pressed', String(wanted)); }
  function loadWanted() {
    const id = currentVideo;
    if (S.isVideoId(id)) send({ type: 'want.get', id }, (r) => { if (r?.ok && id === currentVideo) showWanted(r.on); });
  }
  function toggleWanted() {
    const id = currentVideo, on = !wanted;
    showWanted(on);
    send({ type: 'want.set', id, on, title: videoTitle() }, (r) => { if (id === currentVideo) showWanted(r?.ok ? r.on : !on); });
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadWanted(); }); // 可能在別的分頁改過

  function switchVideo(videoId) {
    closePractice(false);
    closeLookup(false);
    hold.cancel(true); // 上一部停著等譯文就換影片：使用者本來在看，讓它播
    pausedByHover = null;
    settleRolling();
    rolling.reset();
    flushTouch();
    flushDb();
    replay.stop();
    pendingReplay = null;
    currentVideo = videoId;
    send({ type: 'replay.take', id: videoId }, (r) => {
      if (r?.item && currentVideo === videoId) { pendingReplay = r.item; tick(); }
    });
    videoRecorded = '';
    cache.clear(); interim.clear(); contextMeanings.clear(); asking.clear(); hoverSpare.clear(); hovering = false;
    seenWords.clear();
    touched.clear();
    if (wl && wl.videoId !== videoId) wl = null;
    if (analysis && analysis.videoId !== videoId) { analysis = null; phraseIndex = null; }
    if (wlCues && wlCues.videoId !== videoId) wlCues = null;
    seenCues = [];
    closeMulti(false);
    hideToast();
    lastText = '';
    captioned = ''; noted.clear(); grown = noStrip = null;
    showWanted(false);
    loadWanted();
    toolsEl.hidden = true;
    live.reset();
    resetSentenceState();
    playableSince = 0;
    switchedAt = Date.now();
    settledFor = '';
    transcriptAsked = '';
    enEl.textContent = '';
    if (track?.videoId !== videoId) { track = null; delete bar.dataset.track; }
    setChinese(WAITING, true);
    delete bar.dataset.zhFor;
    setNote('');
    setProgress();
    patterns.reset();
    renderPanel();
    loadVideoWords(videoId);
    loadMemo();
    lastPlayed = -1;
    hold.arm();
  }

  // 判斷 YouTube 目前是不是深色主題：看頁面文字的實際顏色，文字偏亮就代表背景是深色
  function isDarkTheme() {
    if (document.documentElement.hasAttribute('dark')) return true;
    const probe = document.querySelector('ytd-watch-metadata, ytd-watch-flexy, ytd-app') || document.body;
    const rgb = getComputedStyle(probe).color.match(/[\d.]+/g);
    if (!rgb || rgb.length < 3) return false;
    const [r, g, b] = rgb.map(Number);
    return 0.299 * r + 0.587 * g + 0.114 * b > 140;
  }

  // 一般、劇院、全螢幕都放在播放器的框裡；全螢幕暫時覆蓋「影片下方」設定。
  // 做法：播放器（#movie_player）在 YouTube 給的框（它的上一層）裡少掉底部一條，字幕列就放在那一條。
  // 只用一條樣式表規則改高度，再發一次 resize，YouTube 就照新的大小自己排畫面、控制列、預覽圖、選單、片尾畫面和卡片；
  // 它寫在行內的尺寸一個都不改。框的大小不受字幕影響，所以監看框不會繞圈。
  let noStrip = null;            // 縮不了的框（YouTube 改版、高度不固定）：這部影片退回疊在畫面上的樣子
  let captioned = '';            // 這部影片已經有字幕了（影片 ID）
  let frame = null, strip = 0;   // 播放器的框、底部留了多高
  let grown = null;              // 長句放不下而加高過 { key, px }：同樣大小就維持，不會一句高一句低
  let fitted = '', fitTimer = 0, sized = '', shrinkTimer = null;
  const frameObserver = new ResizeObserver(() => { if (bar?.isConnected) fitBar(); });
  function placeBar(p) {
    const below = cfg.captionPosition === 'below' && !document.fullscreenElement &&
      (document.querySelector('ytd-watch-flexy #below') || document.querySelector('#below'));
    const over = !below && noStrip === p.parentElement;
    const host = below || (over ? p : p.parentElement);
    if (frame !== p.parentElement) {
      setStrip(0);
      frameObserver.disconnect();
      frame = p.parentElement;
      frameObserver.observe(frame);
    }
    if (bar.parentElement !== host) {
      resumeHover();
      if (below) host.prepend(bar); else host.appendChild(bar);
      fitted = '';
    }
    bar.classList.toggle('ytt-in-player', !below);
    bar.classList.toggle('ytt-over', over);
    if (!below) {
      // 學習卡、訊息放在控制列上面；全螢幕在進度條上方還有一排按讚、分享等按鈕。
      bar.style.setProperty('--ytt-controls', controlsHeight(p) + 'px');
    }
  }
  function setStrip(px) {
    // 切換劇院模式時頁面可能整段重寫框的 style，原來保留的高度也得補回去。
    if (px === strip && (!px || (frame.classList.contains('ytt-frame') && frame.style.getPropertyValue('--ytt-strip') === px + 'px'))) return;
    strip = px;
    frame.classList.toggle('ytt-frame', px > 0);
    if (px) frame.style.setProperty('--ytt-strip', px + 'px'); else frame.style.removeProperty('--ytt-strip');
    refitting = true;
    window.dispatchEvent(new Event('resize'));
    refitting = false;
  }
  // 字幕內容變了：下一次畫面更新前排一次
  function refit() {
    fitted = '';
    fitTimer ||= requestAnimationFrame(() => { fitTimer = 0; if (bar?.isConnected) fitBar(); });
  }
  // 字多大：跟著畫面寬度（800 px 時英文 20、960 時 22、迷你 16，全螢幕等比放大），使用者的字體大小當比例（22 = 原樣）。
  // 英文是主體，中文約八成。
  function captionSizes(width) {
    const scale = cfg.fontSize / 22;
    const en = Math.max(12, Math.round(Math.max(16, width < 960 ? width / 80 + 10 : width * 22 / 960) * scale));
    return { en, zh: Math.max(11, Math.round(14 * scale), Math.round(en * 0.83)) };
  }
  // 決定要不要留那一條、字多大。一般播放器留兩行英文加一行中文的高度，長短句不會忽高忽低；放不下才加高。
  // 寬 480 以下（迷你播放器）：兩行英文加兩行中文、最多 98 px；超長的句子只有那一句加高，下一句就回來，字不縮
  function fitBar() {
    const p = player();
    if (!p || !bar?.isConnected || !frame) return;
    const inside = bar.parentElement === frame;
    const muted = zhEl.classList.contains('ytt-muted'); // 狀態訊息（等待字幕…）比譯文小
    if (!inside) {
      setStrip(0);
      bar.classList.remove('ytt-off', 'ytt-small', 'ytt-big');
      const { en, zh } = captionSizes(p.clientWidth);
      bar.style.fontSize = cfg.fontSize + 'px';
      enEl.style.cssText = `font-size:${en}px`;
      zhEl.style.cssText = `font-size:${muted ? Math.round(zh * 0.8) : zh}px`;
      return;
    }
    const ccOff = watchedCC?.getAttribute('aria-pressed') === 'false';
    const on = (captioned === currentVideo || hold.holding) && !ccOff && !practice && !adShowing(p);
    bar.classList.toggle('ytt-off', !on);
    if (ccOff) closeLookup();
    if (!on) { fitted = ''; setStrip(0); return; }
    const w = frame.clientWidth, height = frame.clientHeight;
    const overlay = () => { noStrip = frame; setStrip(0); placeBar(p); fitBar(); };
    if (!strip && height && Math.abs(p.offsetHeight - height) > 2) { overlay(); return; } // 播放器本來就不是佔滿整個框
    const key = [w, height, cfg.fontSize].join();
    if (strip) setStrip(strip);
    if (fitted === key || !w || !height) return;
    fitted = key;
    if (grown?.key !== key) grown = { key, px: 0 };
    const small = w <= 480;
    bar.classList.toggle('ytt-small', small);
    bar.classList.toggle('ytt-big', height >= 700); // 全螢幕大小：右側小工具跟著放大
    const { en, zh } = captionSizes(Math.min(w, Math.round(height * 16 / 9)));
    const pad = small ? 14 : 16; // 上下各 5（一般 6）、兩行中間 4
    const base = small ? Math.min(98, 2 * Math.round(en * 1.375) + 2 * Math.round(zh * 10 / 7) + pad)
      : Math.ceil((w < 640 ? 1 : 2) * en * 1.35 + zh * 1.4 + pad);
    const most = height * (small ? 0.9 : 0.6); // 那一條最高到哪裡
    bar.style.fontSize = zh + 'px';
    bar.classList.remove('ytt-long');
    const lines = [{ el: enEl, max: en }, { el: zhEl, max: muted ? Math.round(zh * 0.8) : zh }];
    for (const x of lines) x.el.style.cssText = `font-size:${x.max}px;white-space:nowrap;width:max-content`;
    for (const x of lines) x.wide = x.el.offsetWidth;
    const room = bar.clientWidth - 2 * parseFloat(getComputedStyle(bar).paddingLeft);
    for (const x of lines) {
      const one = x.wide > room ? Math.floor(x.max * room / x.wide * 0.985 * 2) / 2 : x.max; // 一行放得下的大小
      x.wrap = one < x.max * 0.9; // 差一點點就縮到一行；差多了照原大小換行
      x.size = x.wrap ? x.max : one;
      x.el.style.cssText = `font-size:${x.size}px`;
    }
    const tall = () => zhEl.offsetHeight + enEl.offsetHeight + pad;
    const shrink = (x, to) => { x.el.style.fontSize = (x.size = Math.max(to, x.size - 1)) + 'px'; };
    if (!small) for (const x of lines.filter((l) => l.wrap)) while (x.size > x.max * 0.9 && tall() > Math.max(base, grown.px)) shrink(x, x.max * 0.9);
    const extra = (setupEl.hidden ? 0 : setupEl.offsetHeight + 4) + (staleEl ? staleEl.offsetHeight + 4 : 0);
    // 超過那一條的上限（超長句）：兩行一起縮，字不裁掉；縮到 12 還放不下才可以捲
    while (tall() + extra > most && lines.some((x) => x.size > 12)) for (const x of lines) if (x.size > 12) shrink(x, 12);
    if (!small && tall() > base) grown.px = Math.max(grown.px, tall());
    const need = Math.max(base, Math.min(small ? tall() : grown.px, most - extra)) + extra;
    bar.classList.toggle('ytt-long', tall() + extra > most);
    const px = Math.round(Math.min(most, need)), moving = sized !== key;
    sized = key;
    clearTimeout(shrinkTimer);
    if (moving && px < strip && strip < most) shrinkTimer = setTimeout(refit, 250); // 正在改大小：先留著，停下來再縮，YouTube 不必每一格重排兩次
    else setStrip(px);
    if (Math.abs(p.offsetHeight + strip - height) > 2) { overlay(); return; } // 播放器沒有跟著框縮：不要硬來
    bar.style.setProperty('--ytt-room', Math.max(120, height - strip - controlsHeight(p) - 8) + 'px');
  }
  function controlsHeight(p) {
    const extra = document.fullscreenElement || p.classList.contains('ytp-fullscreen') ? 60 : 0;
    return Math.max(64, (p.querySelector('.ytp-chrome-bottom')?.offsetHeight || 0) + 12) + extra;
  }

  // 單字面板：放在右側欄最上面（推薦影片的上方）。視窗窄時（約 1000 px 以下）YouTube 改成一欄、把側欄收起來：放到影片資訊下面
  function placePanel() {
    if (multi?.docked) return; // 疊在播放器裡挑字
    const side = document.querySelector('ytd-watch-flexy #secondary-inner') || document.querySelector('#secondary-inner');
    const below = side && !side.clientWidth ? (document.querySelector('ytd-watch-flexy #below') || document.querySelector('#below')) : null;
    const host = below || side;
    if (!cfg.showVocab || !host) { if (panel.isConnected) { widenSidebar(0); panel.remove(); } return; }
    panel.classList.remove('ytt-docked');
    const info = below && [...below.children].find((el) => el.matches('ytd-watch-metadata') || el.querySelector('ytd-watch-metadata')); // YouTube 可能晚一點才放進來，到時再移過去
    if (panel.parentElement === host && (!info || info.nextElementSibling === panel)) return;
    if (below) widenSidebar(0);
    panel.classList.toggle('ytt-stacked', Boolean(below));
    if (info) info.after(panel); else if (below) below.append(panel); else side.prepend(panel);
    applyWidth(cfg.panelWidth);
  }

  // 自動開啟字幕（每部影片只試一次，之後尊重手動的開關；廣告播完再處理）
  function autoEnableCaptions(p, videoId) {
    if (!videoId || ccHandledFor === videoId) return;
    const video = p.querySelector('video');
    const cc = p.querySelector('.ytp-subtitles-button');
    if (!video || !cc || video.readyState < 2 || p.classList.contains('ad-showing')) return;
    ccHandledFor = videoId;
    if (cc.getAttribute('aria-pressed') === 'false') cc.click();
  }

  // ---------- 讀取目前畫面上的字幕 ----------
  function readCaptionText(container) {
    // 由上到下讀：滾動式的自動字幕，較早的句子在上面
    // 開字幕時 YouTube 會另開一個字幕框顯示語言名稱與「Click for settings」（真實影片上確認過：都是 .ytp-caption-segment）。
    // 只要框裡有 YouTube 自己的提示，整個框都不是字幕（否則語言名稱「English」會被當成字幕翻譯、寫進紀錄）。
    const windows = [...container.querySelectorAll('.caption-window')]
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    let parts = windows.map((win) => [...win.querySelectorAll('.ytp-caption-segment')].map((seg) => seg.textContent.trim()))
      .filter((texts) => !texts.some((t) => NOTICE.test(t))).flat();
    // 後備：YouTube 改版導致找不到上面的元素時，直接讀整個字幕區的文字
    if (!parts.some(Boolean)) parts = (container.innerText || '').split('\n').map((line) => line.trim());
    return parts.filter((t) => t && !NOTICE.test(t)).join(' ').replace(/\s+/g, ' ').trim();
  }

  function onCaptionChange() {
    if (!cfg.enabled || !observedContainer || !bar || timedTrack() || adShowing()) return; // 整句模式有整份字幕：照時間顯示
    const text = readCaptionText(observedContainer);
    if (!text) return;
    if (cfg.sentenceMode && !track) { // 整句模式的退路：從滾動字幕累積成句子，句子完整才顯示
      acc.push(text, Date.now()).forEach((sentence) => showLine(sentence, currentTime()));
      clearTimeout(accTimer);
      if (acc.pending) accTimer = setTimeout(pollSentences, 1300);
      return;
    }
    if (text !== lastText) showLine(text, currentTime()); // 兩句之間的空檔保留上一句，不清空
  }

  // 退路：畫面字幕停頓夠久、或這句累積太久，就把累積的字當一句吐出
  function pollSentences() {
    if (cfg.sentenceMode && !track && acc.pending && !adShowing()) acc.poll(Date.now()).forEach((sentence) => showLine(sentence, currentTime()));
  }

  // 整句模式：播放時間變了 → 換成那個時間的句子（拖動進度也一樣，直接重算）
  function onTimeUpdate() {
    if (!cfg.enabled || !bar || !timedTrack() || adShowing()) return; // 廣告的播放時間和字幕無關
    const i = C.cueForTime(track.cues, currentTime());
    if (i === shownCue) return;
    shownCue = i;
    bar.dataset.cue = String(i); // 給除錯／測試看
    if (i >= 0) showLine(track.cues[i].text, track.cues[i].start);
  }

  function resetSentenceState() {
    acc.reset();
    clearTimeout(accTimer);
    shownCue = -1;
    if (bar) delete bar.dataset.cue;
  }

  // 一句字幕的時間範圍：對得上整份字幕就用那句的開始與結束
  function sentenceRange(ctx, t) {
    const tr = ownTrack();
    if (tr) {
      const cue = tr.cues[C.cueForTime(tr.cues, t)];
      if (cue && normLine(cue.text) === normLine(ctx)) return { t: cue.start, end: cue.end };
      const idx = C.cueIndexes(tr, ctx, t);
      if (idx.length) return { t: tr.cues[idx[0]].start, end: tr.cues[idx.at(-1)].end };
    }
    return { t, end: -1 };
  }

  // 顯示一句英文並安排中文：整份翻譯有就直接用，否則快取 → 本機紀錄 → 即時翻譯
  function showLine(text, time) {
    if (wholeLines() && text !== lastText) { // 上一句的中文不能留在新的英文底下
      zhEl.classList.add('ytt-wait');
      setChinese('');
      delete bar.dataset.live;
      delete bar.dataset.zhFor;
    }
    lastText = text;
    toolsEl.hidden = false; // 有字幕之後才顯示挑字／標記
    captioned = currentVideo;
    const range = sentenceRange(text, time);
    lastTextTime = range.t;
    renderEnglish(text); // 英文立刻更新
    showExample();
    const marker = C.isMarker(text);
    if (!marker && seenCues.at(-1)?.text !== text) {
      seenCues.push({ start: range.t, end: range.end, text });
      if (seenCues.length > 400) seenCues.shift();
    }
    recordVideoOnce();
    if (!marker) noteBankWords(text);
    paintNow();
    live.update(text, null); // 新版本：先取消還沒送出的請求
    if (marker) { live.known(C.markerZh(text)); return; } // [Music] 這類標記不送翻譯
    // 第一句可能比 IndexedDB 或本機橋接程式先到：這部影片、這個來源的紀錄載入前，不送付費請求
    const version = live.version;
    const loaded = loadMemo();
    loaded.then(() => { if (loaded === memoReady && live.isCurrent(version) && cfg.enabled) resolveLine(text); });
  }

  function resolveLine(text) {
    const tr = ownTrack();
    const pre = tr ? C.lookupTranslation(tr, text, lastTextTime) : null; // 整份字幕已翻好的話直接拿來用
    const remembered = memoKey === memoId() ? memo.get(normLine(text)) : null; // 以前翻過（存在本機紀錄 DB）
    const known = pre || cache.get(text) || remembered;
    if (known) {
      live.known(known);
      if (remembered && !pre && !cache.has(text)) cache.set(text, remembered);
      if (pre ? /^en/i.test(tr.lang) : T.looksEnglish(text)) collectHardWords(text, lastTextTime);
      return;
    }
    if (blocked()) { setChinese(''); return; } // 模型狀態和可用操作已在 setupEl
    if (tr && C.cueIndexes(tr, text, lastTextTime).length) {
      if (!tr.state) return; // startTrack 載入本機紀錄後會再檢查一次
      if (C.cueIndexes(tr, text, lastTextTime).some((i) => tr.state[i] < 2) && (!T.isClaudeProvider(tr.provider) || !cfg.fallback)) {
        tr.pump?.();
        return;
      }
    }
    scheduleLive(text);
  }

  // 安排即時翻譯。選 Claude 時翻得比較慢：先用 Google 逐句頂著（「失敗時改用 Google」有開才會），Claude 回來再換掉。
  // 整份翻譯（Claude）還沒輪到這句時：有開 Google 退回就只用 Google 頂著；沒開的話直接用 Claude 逐句翻，不讓畫面停在上一句。
  function scheduleLive(text) {
    const fast = { debounce: DEBOUNCE_MS, maxWait: MAX_WAIT_MS };
    const claude = T.isClaudeProvider(provider());
    const interimOk = claude && cfg.fallback;
    if (timedTrack()) fast.debounce = 0; // 整句一次出現，不必等它停止變動
    const pending = trackPending(text, lastTextTime);
    if (pending) track.pump?.(); // 例如剛拖動進度：目前這句還沒送出的話馬上送
    const slow = { debounce: DEBOUNCE_CLAUDE_MS, maxWait: interimOk ? null : MAX_WAIT_CLAUDE_MS };
    const plan = !claude ? { main: fast }
      : pending ? (interimOk ? { fast } : { main: slow })
        : { fast: interimOk ? fast : null, main: slow };
    live.update(text, plan);
    if (plan.fast && interim.has(text)) live.result(live.version, 'fast', interim.get(text));
  }

  // 這句字幕屬於整份翻譯（Claude）中、還沒翻好也還沒失敗的行
  function trackPending(text, time) {
    const tr = ownTrack();
    if (!tr?.state || !T.isClaudeProvider(tr.provider)) return false;
    return C.cueIndexes(tr, text, time).some((i) => tr.state[i] < 2 && !tr.translations[i]);
  }

  // 載入這部影片在目前翻譯來源下翻過的字幕
  function loadMemo() {
    const key = memoId();
    if (memoKey === key && memoReady) return memoReady;
    memoKey = key;
    memoLoaded = false;
    const destination = memo = new Map();
    memoReady = !isVideo() ? Promise.resolve() : new Promise((resolve) => {
      send({ type: 'tr.get', id: currentVideo, provider: provider(), target: cfg.target }, (res) => {
        if (res?.ok && memoKey === key && destination === memo) res.lines.forEach((l) => memo.set(normLine(l.src), l.zh));
        if (memoKey === key && destination === memo) memoLoaded = true;
        resolve();
        queueMicrotask(checkHold);
      });
    });
    return memoReady;
  }

  // 譯文回來時才決定實際來源與目標語言（不是送出時）
  function remember(text, zh, via, start, end) {
    if (!isVideo() || !zh || !M.provider.includes(via)) return;
    const k = normLine(text);
    if (via === provider() && memoKey === memoId()) {
      if (memo.get(k) === zh) return;
      memo.set(k, zh);
    }
    pendingLines.push({ src: k, zh, start, end, provider: via, target: cfg.target });
    if (pendingLines.length >= 100) flushDb();
    else if (pendingLines.length === 1) queueMicrotask(flushDb);
  }

  function recordVideoOnce() {
    if (!isVideo() || videoRecorded === currentVideo) return;
    videoRecorded = currentVideo;
    send({ type: 'db.video', id: currentVideo, title: videoTitle(), lang: ownTrack()?.lang || '' });
  }

  function flushDb() {
    if (!isVideo()) { pendingLines = []; pendingOcc = []; return; }
    if (pendingLines.length || pendingOcc.length) recordVideoOnce();
    const groups = new Map();
    for (const { provider, target, ...line } of pendingLines.splice(0)) {
      const key = provider + '|' + target;
      if (!groups.has(key)) groups.set(key, { type: 'tr.save', id: currentVideo, provider, target, items: [] });
      groups.get(key).items.push(line);
    }
    groups.forEach((msg) => send(msg));
    while (pendingOcc.length) send({ type: 'occ.add', id: currentVideo, items: pendingOcc.splice(0, 200) });
  }

  // ---------- 翻譯 ----------
  // 送到背景程式的來源只會是 google 或 claude（瀏覽器翻譯在這裡本地執行）
  const remoteProvider = () => (T.isClaudeProvider(provider()) ? provider() : 'google');
  class BrowserTranslateError extends Error {}

  // 瀏覽器內建翻譯（Chrome Translator API），在頁面裡本地執行，不經網路
  async function getBrowserTranslator() {
    if (browserTranslator) return browserTranslator;
    if (typeof Translator === 'undefined') throw new BrowserTranslateError('這個瀏覽器不支援內建翻譯 API（需要桌面版 Chrome 138 以上）');
    const opts = { sourceLanguage: 'en', targetLanguage: T.browserLangCode(cfg.target) };
    const state = await Translator.availability(opts);
    if (state === 'unavailable') throw new BrowserTranslateError('瀏覽器內建翻譯不支援這組語言');
    browserTranslator = await Translator.create({
      ...opts,
      monitor(m) { m.addEventListener('downloadprogress', (e) => setNote('下載模型 ' + Math.round(e.loaded * 100) + '%')); }
    });
    return browserTranslator;
  }

  // 依設定的來源執行：瀏覽器翻譯呼叫 local(translator)，其他來源送給背景程式。
  // 瀏覽器翻譯失敗時，開了「失敗時改用 Google」就改送 Google（explain：逐句翻譯會附上原因），否則回傳錯誤。
  function viaProvider(msg, local, done, explain = false) {
    if (blocked()) { done({ ok: false, error: '翻譯尚未啟用，沒有送出' }); return; }
    const remote = (provider, why) => send({ ...msg, target: cfg.target, provider }, (res) =>
      done(explain && why && res?.ok ? { ...res, notice: why + '，已暫時改用 Google 翻譯' } : res));
    if (provider() !== 'browser') { remote(remoteProvider()); return; }
    getBrowserTranslator().then(local).then((res) => done({ ok: true, via: 'browser', ...res }), (err) => {
      const why = err instanceof BrowserTranslateError ? err.message : '瀏覽器翻譯失敗';
      if (cfg.fallback) remote('google', why); else done({ ok: false, error: why });
    });
  }
  const translateOne = (text, done, fast) => (fast
    ? send({ type: 'translate', text, target: cfg.target, provider: 'google' }, done)
    : viaProvider({ type: 'translate', text }, async (tr) => ({ text: await tr.translate(text), source: T.looksEnglish(text) ? 'en' : '' }), done, true));
  const translateCues = (items, wait, extra, done) => viaProvider({ type: 'translateCues', items, wait, ...extra }, async (tr) => {
    const out = [];
    for (const s of items) out.push(await tr.translate(s));
    return { items: out };
  }, done);
  // 查一批單字的中文意思；回傳 { ok, items, via, vias, notice }，vias[i] 是第 i 個字實際的來源
  const lookupWords = (words, context, done) => viaProvider({ type: 'lookup', words, context },
    async (tr) => ({ items: await Promise.all(words.map((w) => tr.translate(w))) }), done);

  // live 排程送出的請求。kind = 'fast'：Google 先頂著（不寫進快取與本機紀錄，也不蓋掉進度提示）；'main'：選定的來源。
  // 結果只要比畫面上的新就顯示（live.result 判斷），不要求回來時字幕還是同一句。
  function liveRequest(text, kind, v) {
    const at = lastTextTime, video = currentVideo, generation = memoReady;
    translateOne(text, (res) => {
      if (video !== currentVideo || generation !== memoReady) return;
      if (!res?.ok) {
        if (kind === 'main' && live.isCurrent(v)) {
          setChinese(res ? '⚠ 翻譯失敗：' + res.error : '⚠ 無法連到插件背景程式，請按 F5 重新整理頁面', true);
          if (res) setNote('');
        }
        return;
      }
      if (kind === 'fast') {
        interim.set(text, res.text);
        trim(interim);
        live.result(v, 'fast', res.text);
        return;
      }
      if (res.via === provider()) { cache.set(text, res.text); trim(cache); }
      if (live.result(v, 'main', res.text) && res.notice) setNote(res.notice, true);
      remember(text, res.text, res.via, at);
      if (res.source === 'en') collectHardWords(text, at);
    }, kind === 'fast');
  }

  // 查單字在這句裡的中文意思（一次查一批），結果存進 contextMeanings 與本機資料
  function lookup(words, context, done) {
    const generation = memoReady;
    const pending = words.filter((w) => !contextMeanings.has(contextKey(w, context)));
    if (!pending.length) { done(); return; }
    lookupWords(pending, context, (res) => {
      if (generation !== memoReady) return;
      if (res?.notice) setNote(res.notice, true);
      if (res?.ok && res.items?.length === pending.length) {
        pending.forEach((w, i) => {
          const via = res.vias?.[i] || res.via;
          const m = M.gloss(res.items[i]).slice(0, 512);
          if (!m || m.toLowerCase() === w) return;
          trim(contextMeanings);
          contextMeanings.set(contextKey(w, context, via), { m, provider: via });
          send({ type: 'meaning.save', w, ctx: context, m, provider: via });
        });
      }
      done();
    });
  }

  // ---------- 整份字幕翻譯 ----------
  function onTimedText(url, body) {
    const info = C.parseTimedTextUrl(url);
    // 播放器常在 tick() 偵測到換影片之前就下載字幕，所以直接看網址
    if (!info || info.videoId !== pageVideoId()) return;
    lastTimedText = { url, body };
    if (!ready || !cfg.enabled || /^zh/i.test(info.lang)) return; // 設定還沒載入時先存著；本來就是中文的不翻
    let data = null;
    try { data = JSON.parse(body); } catch (e) { /* 只處理 json3 格式 */ }
    if (!C.isUploaderTrack(info)) {
      // 自動產生的字幕：用逐字時間重新切成句子；內容是空的就改讀字幕記錄
      if (info.kind !== 'asr' || info.tlang) return;
      const cues = data ? C.buildSentences(C.parseAsrWords(data)) : [];
      if (!cfg.sentenceMode) { // 不整句顯示也一樣：拿整份字幕整理本片單字表
        if (cues.length >= 3 && /^en/i.test(info.lang)) buildWordList(info.videoId, cues);
      } else if (cues.length >= 3) startTrack(info.videoId, info.lang, cues, 'asr');
      else requestTranscript(info.videoId);
      return;
    }
    if (track?.videoId === info.videoId && track.lang === info.lang && track.provider === provider() && track.source === 'uploader') return;
    const cues = data ? C.parseJson3(data) : [];
    if (cues.length >= 3) startTrack(info.videoId, info.lang, cues, 'uploader');
  }

  // 請 page-hook 讀一次這部影片的「字幕記錄」（每部影片只要一次）
  function requestTranscript(videoId) {
    if (!S.isVideoId(videoId) || transcriptAsked === videoId) return;
    transcriptAsked = videoId;
    window.postMessage({ source: 'ytt-content', type: 'transcript', videoId }, location.origin);
  }

  // 字幕記錄回來了：照時間切的片段（一句常被切成兩三段）→ 合併成完整的句子
  function onTranscript(videoId, segments) {
    if (videoId !== pageVideoId() || !ready || !cfg.enabled) return;
    const segs = segments.slice(0, 5000)
      .filter((x) => typeof x?.text === 'string' && Number.isFinite(Number(x.start)))
      .map((x) => ({ start: Number(x.start), text: x.text.slice(0, 2000) }));
    lastTranscript = { videoId, segments: segs, unusable: true }; // 做得出整份字幕才拿掉 unusable
    if (!cfg.sentenceMode || (track?.videoId === videoId && track.provider === provider())) return;
    const cues = C.buildSentences(C.transcriptWords(segs));
    if (cues.length < 3) return;
    const sample = cues.filter((c) => !c.marker).slice(0, 30).map((c) => c.text).join(' ');
    const english = T.looksEnglish(sample);
    if (/[\u4e00-\u9fff]/.test(sample) && !english) return; // 本來就是中文
    lastTranscript.unusable = false;
    startTrack(videoId, english ? 'en' : 'und', cues, 'transcript');
  }

  // 開始整份翻譯：uploader 照畫面上的字幕對照；asr／transcript 照播放時間整句顯示
  function startTrack(videoId, lang, cues, source) {
    if (source !== 'uploader' && track?.videoId === videoId && track.provider === provider() && !(track.provisional && source === 'asr')) return;
    if (currentVideo !== videoId) tick();
    if (currentVideo !== videoId) return;
    const timed = source !== 'uploader';
    // [Applause]、[Music] 這類音效標記不送翻譯，直接用對照的中文
    const translations = cues.map((c) => (c.marker || C.isMarker(c.text) ? C.markerZh(c.text) : null));
    // 字幕記錄的切句和播放器字幕軌不同（已存的譯文多半照字幕軌切），所以先當暫用：只翻目前附近幾行，
    // 譯文放在 early、確定用這份字幕（settleTrack）才存，也先不整理單字
    if (source !== 'transcript') settledFor = videoId;
    const provisional = settledFor !== videoId;
    const reuse = track?.provisional && track.videoId === videoId && track.provider === provider() ? track.early : new Map(); // 暫用時翻好、句子剛好一樣的
    const tr = track = { videoId, lang, provider: provider(), cues, source, timed, translations, provisional, early: new Map(), textIndex: C.buildTextIndex(cues) };
    captioned = videoId;
    if (zhEl?.textContent === WAITING) setChinese(''); // 字幕拿到了，只是還沒說話
    refit();
    if (bar) bar.dataset.source = source; // 給除錯／測試看：整份字幕從哪裡來
    acc.reset();
    shownCue = -1;
    if (timed) onTimeUpdate(); // 馬上換成整句顯示
    else if (bar) { delete bar.dataset.cue; onCaptionChange(); }
    // 先用本機紀錄 DB 裡翻過的字幕補上，只翻沒翻過的部分
    loadMemo().then(() => {
      if (track !== tr) return;
      tr.matched = 0; // 有幾行直接對到存過的譯文
      if (memoKey === memoId()) cues.forEach((c, i) => { const zh = memo.get(normLine(c.text)); if (zh) { tr.translations[i] = zh; tr.matched++; } });
      cues.forEach((c, i) => {
        const line = !tr.translations[i] && reuse.get(normLine(c.text));
        if (!line) return;
        tr.translations[i] = line[1];
        if (provisional) tr.early.set(normLine(c.text), line); else remember(c.text, line[1], line[2], c.start, c.end);
      });
      translateTrack(tr);
      if (!tr.provisional) saveTrack(tr);
      else if (/^en/i.test(tr.lang)) buildWordList(tr.videoId, tr.cues, true); // 先列出來看，不存、不分析
      if (lastText && C.cueIndexes(tr, lastText, lastTextTime).length) resolveLine(lastText);
      checkHold();
    });
  }

  // 確定用這份字幕：存進學習資料庫、整理本片單字表
  function saveTrack(tr) {
    for (let i = 0; i < tr.cues.length; i += 200) {
      send({ type: 'cues.save', id: tr.videoId, items: tr.cues.slice(i, i + 200).map((c) => ({ src: c.text, start: c.start, end: c.end })) });
    }
    if (/^en/i.test(tr.lang)) buildWordList(tr.videoId, tr.cues);
  }

  // 翻譯從哪裡開始：影片還沒載入或正在播廣告時，用網址的 t=
  function playPosition() {
    const video = document.querySelector('#movie_player video');
    if (video && video.readyState >= 1 && !adShowing()) return video.currentTime;
    const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(new URLSearchParams(location.search).get('t') || '');
    return m ? (m[1] || 0) * 3600 + (m[2] || 0) * 60 + Number(m[3] || 0) : 0;
  }

  // 整份翻譯：每次都從目前播放位置挑下一批（拖動進度後自動改從新位置開始），第一批（和拖動後的第一批）特別小，
  // 批次大小與並行數依來源而定（T.CUE_PLANS）。還沒翻好的句子由即時翻譯先頂著。
  function translateTrack(tr) {
    const { first, near, even, items, chars, lead, parallel: maxParallel, ahead } = T.CUE_PLANS[tr.provider];
    let parallel = maxParallel, waits = 0, waitTimer = null; // 被限流時：先停一下，之後並行數減半
    // state：0 = 還沒處理、1 = 翻譯中、2 = 已翻好、3 = 這次沒翻出來（先用 Google 暫譯或即時翻譯頂著，隔一段時間重送）
    tr.state = tr.translations.map((t) => (t ? 2 : 0));
    const tries = tr.cues.map(() => 0), failedAt = tr.cues.map(() => 0);
    let retryTimer = null, pushedAt = -1;
    const fail = (k) => { tr.state[k] = 3; tries[k]++; failedAt[k] = Date.now(); };
    const retriable = (k) => tr.state[k] === 3 && tries[k] <= RETRY_MS.length;
    // 放回待送；這段時間即時翻譯已經翻到的行不重送
    const requeue = (k) => {
      const known = memo.get(normLine(tr.cues[k].text));
      if (known) { tr.translations[k] = known; tr.state[k] = 2; } else tr.state[k] = 0;
    };
    const retryDue = () => {
      retryTimer = null;
      if (ownTrack() !== tr) return; // 這部影片已經不在了
      if (!cfg.enabled) { retryTimer = setTimeout(retryDue, RETRY_MS[0]); return; } // 插件關著不送
      // 快到時間的一起送：同一輪的各批不是同一刻失敗的，分開送就會多打幾個請求
      tr.state.forEach((_, k) => { if (retriable(k) && failedAt[k] + RETRY_MS[tries[k] - 1] <= Date.now() + 1500) requeue(k); });
      showCurrent();
      pump();
    };
    const scheduleRetry = () => {
      if (retryTimer) return;
      let at = Infinity;
      tr.state.forEach((_, k) => { if (retriable(k)) at = Math.min(at, failedAt[k] + RETRY_MS[tries[k] - 1]); });
      if (at === Infinity) return;
      retryTimer = setTimeout(retryDue, Math.max(0, at - Date.now()));
    };
    // 使用者跳到別處：那附近沒翻出來的行不等排定的時間，馬上再試（次數用完的也再給一次）
    tr.jumped = () => {
      const pos = C.indexAt(tr.cues, playPosition());
      for (let k = pos; k < Math.min(tr.cues.length, pos + NEAR_LINES); k++) {
        if (tr.state[k] === 3 && Date.now() - failedAt[k] >= RETRY_JUMP_MS) requeue(k);
      }
      pushedAt = -1;
      pump();
    };
    tr.fresh = tr.state.filter((v) => v === 0).length;
    const short = even && tr.fresh < items; // 短片沿用 4 + 12 行開頭，避免為最後幾行多送一份提示詞
    const reused = tr.translations.filter((t, i) => t && !tr.cues[i].marker && !C.isMarker(tr.cues[i].text)).length;
    let started = 0, leadTimer = null;
    let batches = 0, running = 0, failed = 0, notice = '';
    if (bar) bar.dataset.reused = String(reused); // 給除錯／測試看：有幾行直接用本機紀錄
    const finish = () => {
      if (bar) bar.dataset.track = 'done';
      const said = [failed && tr.state.includes(3) ? `${failed} 段失敗，改用即時翻譯` : '', notice].filter(Boolean).join('｜'); // 順利翻完不必說
      if (said) setNote(said, true);
    };
    const showCurrent = () => {
      const pre = lastText && C.lookupTranslation(tr, lastText, lastTextTime);
      if (pre) { live.known(pre); if (/^en/i.test(tr.lang)) collectHardWords(lastText, lastTextTime); } // 換掉先頂著的 Google 譯文
    };
    const pump = () => {
      if (track !== tr || blocked()) return; // 換影片或換來源了；還不能翻譯時等 providerChanged 重來
      for (;;) {
        // 目前播放的這句還沒送出（剛開始播、或剛拖動進度）：送小批，而且可以多開一條；其他時候送大批
        const pos = C.indexAt(tr.cues, playPosition());
        const urgent = tr.state[pos] === 0;
        // 限流等待中：只有使用者眼前缺的那一批照送一次（背景程式還在冷卻的話不會真的打出去）
        const jumping = Boolean(waitTimer) && urgent && pos !== pushedAt;
        if (waitTimer && !jumping) break;
        if (running >= parallel + (urgent ? 1 : 0)) break;
        const close = tr.state.slice(pos, pos + NEAR_LINES).includes(0);
        const early = lead && batches && !urgent && !close ? started + lead - Date.now() : 0;
        if (early > 0) { leadTimer ||= setTimeout(() => { leadTimer = null; pump(); }, early); break; }
        started ||= Date.now();
        const left = even && !short ? tr.state.filter((v) => v === 0).length : 0;
        const share = left ? Math.min(items, Math.ceil(left / Math.max(1, Math.min(parallel - running, Math.round(left / even))))) : items;
        const initial = short ? 4 : first;
        const idx = C.nextBatch(tr.cues, tr.state, pos, jumping ? near : urgent ? initial : close ? near : share, chars)
          .filter((k) => !tr.provisional || (k >= pos && k < pos + ahead));
        if (!idx.length) break;
        const retry = idx.some((k) => tries[k]);
        if (retry && running && !urgent) break; // 重送一次一批：Claude 還是不行的話，不要同時打出很多個
        if (jumping) pushedAt = pos;
        batches++;
        running++;
        idx.forEach((k) => { tr.state[k] = 1; });
        if (bar) {
          bar.dataset.track = 'translating';
          if (batches === 1) bar.dataset.firstBatch = idx[0] + ':' + idx.length; // 給測試看：第一批從哪一行開始、幾行
        }
        const extra = { urgent, standIn: idx.every((k) => tr.translations[k]) };
        translateCues(idx.map((k) => tr.cues[k].text), waits < 5, extra, (res) => {
          running--;
          if (track !== tr) return;
          if (res?.retryIn) { // 被限流：沒翻到的放回去，等一下再送
            hold.retryIn(res.retryIn);
            if (!waitTimer) { // 同時送出的幾批一起被擋，只算一次
              waits++;
              parallel = Math.max(1, parallel >> 1);
              waitTimer = setTimeout(() => { waitTimer = null; pump(); }, res.retryIn);
            }
            setNote(res.notice, true);
          } else if (res?.notice) notice = res.notice;
          if (res?.ok && res.items?.length === idx.length) {
            let got = 0;
            idx.forEach((k, j) => {
              const zh = res.items[j], via = res.vias?.[j] || res.via;
              // 選 Claude 卻退回 Google 的行只是暫譯，之後還要重送
              const final = Boolean(zh) && (!T.isClaudeProvider(tr.provider) || via === tr.provider);
              if (zh) tr.translations[k] = zh;
              if (final) { tr.state[k] = 2; got++; } else if (res.retryIn) tr.state[k] = 0; else fail(k);
              // 逐行退回 Google 的行記成 google
              if (tr.videoId !== currentVideo || !zh) return;
              const line = [tr.cues[k].text, zh, via, tr.cues[k].start, tr.cues[k].end];
              if (tr.provisional) tr.early.set(normLine(line[0]), line); else remember(...line);
            });
            if (retry && !got && !res.retryIn) giveUpRound();
            showCurrent();
          } else {
            if (!retry) failed++;
            idx.forEach(fail);
            if (retry) giveUpRound();
            // 目前這句的整份翻譯失敗：改走一般即時翻譯
            if (lastText && !C.lookupTranslation(tr, lastText, lastTextTime) && C.cueIndexes(tr, lastText, lastTextTime).some((k) => idx.includes(k))) {
              scheduleLive(lastText);
            }
          }
          pump();
          linesReady();
          checkHold();
        });
      }
      scheduleRetry();
      if (waitTimer) return;
      if (running) setProgress(tr.state.filter((v) => v >= 2).length, tr.cues.length);
      else { setProgress(); if (!tr.provisional) finish(); }
    };
    // 重送的一批完全沒翻出來（多半是額度或連線的問題）：同一輪其他要重送的行不再打，一起等下一輪
    function giveUpRound() { tr.state.forEach((s, k) => { if (s === 0 && tries[k]) fail(k); }); }
    tr.pump = pump; // 拖動進度後讓新位置馬上送出
    pump();
  }

  // ---------- 字幕列 ----------
  function resumeHover() {
    const video = pausedByHover;
    pausedByHover = null;
    if (video?.isConnected && video.paused) video.play().catch(() => {});
  }

  // 僅在使用者按下喇叭時朗讀。重播時中斷前一次，忽略舊語音延遲送達的事件。
  let speaking = null;
  function speaker(word, accent) {
    const b = h('button', { type: 'button', class: 'ytt-speak' });
    const tag = accent === 'en-GB' ? '英' : '美';
    const state = (mark, label) => {
      b.replaceChildren(accent ? tag + ' ' : '', mark || icon('say'));
      b.title = label + (accent ? `（${tag}式）` : '') + '：' + word;
      b.setAttribute('aria-label', b.title);
    };
    const reset = () => state('', '播放英文發音');
    reset();
    b.onclick = () => {
      const synth = window.speechSynthesis;
      const fail = () => state('⚠', '無法播放，請檢查英文語音後再試');
      if (!synth || !window.SpeechSynthesisUtterance) { fail(); return; }
      if (speaking) { speaking.reset(); speaking = null; synth.cancel(); }
      const utterance = new SpeechSynthesisUtterance(word);
      const voices = synth.getVoices().filter((v) => /^en(-|$)/i.test(v.lang));
      const voice = accent ? voices.find((v) => v.lang === accent)
        : voices.find((v) => v.localService && v.lang === 'en-US') || voices.find((v) => v.localService) || voices[0];
      if (voice) utterance.voice = voice;
      utterance.lang = voice ? voice.lang : (accent || 'en-US');
      utterance.rate = 0.9;
      speaking = { utterance, reset };
      utterance.onstart = () => { if (speaking?.utterance === utterance) state('', '播放中，按一下重播'); };
      utterance.onend = utterance.onerror = (event) => {
        if (speaking?.utterance !== utterance) return;
        speaking = null;
        if (event.type === 'error') fail(); else reset();
      };
      synth.speak(utterance);
    };
    return b;
  }

  function removeCard() {
    if (!lookupEl) return;
    lookupEl.cleanup?.();
    lookupEl.remove();
    lookupEl = null;
    enEl.querySelectorAll('.ytt-picked').forEach((el) => el.classList.remove('ytt-picked'));
  }
  function resumeHeld() {
    const video = cardHold;
    cardHold = null;
    if (!video?.isConnected) return;
    replay.stop(); // 正在重播這一句：恢復原速度，直接播下去
    if (!video.paused) return;
    if (cfg.pauseOnHover && bar.matches(':hover')) pausedByHover = video; // 滑鼠還在字幕列上：移開才繼續
    else video.play().catch(() => {});
  }
  // 關掉學習卡。影片是這張卡暫停的才繼續播放（resume = false：換影片或交給面板挑字，不播放）
  function closeLookup(resume = true) {
    if (!lookupEl) return;
    removeCard();
    if (resume) resumeHeld(); else cardHold = null;
  }
  function holdForCard() {
    if (!cfg.pauseOnCard) return;
    const video = document.querySelector('#movie_player video');
    const waiting = hold.take(); // 正停著等譯文：改由學習卡負責繼續
    if (video && !video.paused) { video.pause(); cardHold = video; }
    else if (waiting?.paused) cardHold = waiting;
    else if (pausedByHover?.paused) cardHold = pausedByHover;
    pausedByHover = null;
  }
  // 一句字幕已有的中文（整份翻譯、快取、本機紀錄），沒有就是空的
  function chineseOf(ctx, t) {
    const tr = ownTrack();
    return (tr && C.lookupTranslation(tr, ctx, t)) || cache.get(ctx) || memo.get(normLine(ctx)) || interim.get(ctx) || '';
  }
  // 學習卡開著而字幕已經換句：把查詢時的那一句（和已有的譯文）放回卡片；那一句又回到畫面上就收起來
  function showExample() {
    const box = lookupEl?.querySelector('.ytt-example');
    if (!box) return;
    const { ctx, t } = lookupEl.sentence;
    box.hidden = normLine(lastText).includes(normLine(ctx));
    if (box.hidden) return;
    const zh = chineseOf(ctx, t);
    box.replaceChildren(h('div', { text: ctx }), zh ? h('small', { text: zh }) : '');
  }

  const wordSpans = () => [...enEl.querySelectorAll('.ytt-w')];
  // 把片語的幾個字（含中間夾的字與空白）包成一段 .ytt-ph，點哪個字都選到整組
  function markPhrases(text) {
    const spans = wordSpans();
    const tokens = P.tokenize(text);
    if (tokens.length !== spans.length) return;
    for (const { w, idx } of P.match(tokens, phraseRules())) {
      const group = spans.slice(idx[0], idx.at(-1) + 1);
      const [first, last] = [group[0], group.at(-1)];
      if (first.parentNode !== last.parentNode) continue;
      group.forEach((el, i) => {
        el.dataset.phrase = w;
        el.dataset.group = String(idx[0]);
        if (!idx.includes(idx[0] + i)) el.dataset.gap = '1';
      });
      const ph = h('span', { class: 'ytt-ph', 'data-phrase': w });
      if (group.length <= 3) ph.dataset.short = '1'; // 短片語整組換行，不拆開
      first.before(ph);
      for (let node = first; node;) {
        const next = node.nextSibling;
        ph.append(node);
        node = node === last ? null : next;
      }
    }
  }
  // 提示還沒分類的字：一句最多 cfg.hints 個，片語優先，再來是 Claude 建議的、罕見的
  function markSuggestions() {
    enEl.querySelectorAll('[data-suggest]').forEach((el) => { delete el.dataset.suggest; });
    const max = cfg.suggest === 'off' ? 0 : cfg.hints;
    // 這一句已經有 3 個以上要學的標記：不再提示
    const marks = enEl.querySelectorAll('.ytt-ph:is([data-st="no"], [data-st="mid"]), .ytt-w:is([data-st="no"], [data-st="mid"]):is(:not([data-phrase]), [data-own])').length;
    if (!max || marks >= 3) return;
    const phrases = [...enEl.querySelectorAll('.ytt-ph[data-st="new"]')];
    const words = wordSpans().filter((el, i) => !el.dataset.phrase && el.dataset.st === 'new' &&
      pickWord(el.textContent, { initial: i === 0 || /[.!?]["'(\s]*$/.test(el.previousSibling?.textContent || '') }));
    const better = (el) => (analysis?.terms.has(keyOf(el.textContent)) ? rank.size + 1 : rarity(L.plain(el.textContent)));
    words.sort((a, b) => better(b) - better(a));
    for (const el of [...phrases, ...words].slice(0, max)) el.dataset.suggest = '1';
  }

  // 點一個字：在片語裡就選整組；片語沒標、裡面的字標過，就只選那個字。Shift：先前選過同一句的字 → 從那裡選到這裡；否則只選這一個字
  const groupOf = (el, spans) => (el.dataset.phrase && !el.dataset.own ? spans.flatMap((x, k) => (x.dataset.group === el.dataset.group ? [k] : [])) : [spans.indexOf(el)]);
  function chooseToken(el, shift) {
    const spans = wordSpans();
    const i = spans.indexOf(el);
    const group = groupOf(el, spans);
    const from = shift && lookupEl?.sel?.text === lastText ? lookupEl.sel : null;
    if (from && (i < from.a || i > from.b)) selectRange(Math.min(from.a, i), Math.max(from.b, i));
    else if (shift) selectRange(i, i);
    else selectRange(group[0], group.at(-1));
  }
  function selectRange(a, b) {
    const words = wordSpans().slice(a, b + 1);
    if (!words.length) return;
    if (!marking) openCard(a, b);
    else if (words.length <= 8) toggleMark(entryHere(termOf(words), words));
  }
  // 選到的幾個字 → 存在哪個條目：清單裡的片語用原形（picked it up → pick up），單字用原形，自己組的片語只還原動詞的時態
  function termOf(words) {
    const texts = words.map((el) => L.plain(el.textContent));
    if (texts.length === 1) return keyOf(texts[0]);
    const text = texts.join(' ');
    const whole = matchPhrases(text).find((x) => x.idx[0] === 0 && x.idx.at(-1) === texts.length - 1);
    if (whole) return whole.w;
    if (resolve(text)) return resolve(text);
    return [/s$/.test(texts[0]) ? texts[0] : baseOf(texts[0]), ...texts.slice(1)].join(' ');
  }
  // 目前這一句裡的條目，標記時連同句子、時間、詞義一起存
  function entryHere(w, words) {
    const spoken = rollingMode() ? rolling.timeOf(wordSpans().indexOf(words[0]), words[0].textContent.toLowerCase()) : null; // 滾動式字幕：說到這個字的時間
    return { w, form: words.map((el) => L.plain(el.textContent)).join(' '), ctx: lastText, ...sentenceRange(lastText, spoken ?? lastTextTime), m: '' };
  }

  function replayAt(id, t, end, rate) {
    if (id !== currentVideo) {
      send({ type: 'replay.open', id, t, end, rate }, (r) => { if (!r?.ok) setNote('無法開啟影片'); });
      return;
    }
    const p = player();
    if (p?.classList.contains('ad-showing')) { setNote('廣告結束後再試'); return; }
    pausedByHover = null;
    replay.play(p?.querySelector('video'), t, end, rate, () => setNote('無法自動播放，請按播放鍵'));
  }
  function replayControls(id, t, end) {
    const box = h('span', { class: 'ytt-replay' });
    if (t == null || !(t >= 0)) return box;
    for (const rate of [1, 0.75]) {
      const title = (rate === 1 ? '重播' : '慢速重播') + S.formatTime(t) + (end > t ? ' 至 ' + S.formatTime(end) : '（約 5 秒）');
      box.append(button(rate === 1 ? '▶ ' + S.formatTime(t) : '0.75×', title, () => replayAt(id, t, end, rate), { class: 'ytt-time' }));
    }
    return box;
  }

  // 和 w 同一個字族、但分開記的字（refreshing 與 refresh）：學習卡上一起列出意思
  function familyOf(w) {
    if (w.includes(' ')) return [];
    const mine = L.lemmas(w);
    return bank.filter((b) => b.m && b.w !== w && b.w.slice(0, 3) === w.slice(0, 3) && !b.w.includes(' ') && (mine.has(b.w) || L.lemmas(b.w).has(w))).slice(0, 3);
  }

  // 滑鼠停在字上：先送點下去時會送的同一個請求（只有 Claude；一次一個）
  let hoverTimer = null, hovering = false;
  const hoverSpare = new Set(); // 先查了、還沒點的
  function lookAhead(el) {
    if (hovering || marking || blocked() || !el.isConnected || !T.isClaudeProvider(provider()) || hoverSpare.size >= Math.floor((ownTrack()?.fresh || 0) / HOVER_SPARE_LINES)) return;
    const spans = wordSpans(), group = groupOf(el, spans), words = spans.slice(group[0], group.at(-1) + 1);
    if (!words.length || words.length > 8) return;
    const { form, ctx } = entryHere(termOf(words), words), spoken = words.length > 1 ? termOf(words) : form;
    if (form.length > 80 || contextMeanings.has(contextKey(spoken, ctx)) || asking.has(contextKey(spoken, ctx))) return;
    hovering = true;
    meaningInContext(spoken, ctx, () => { hovering = false; }, () => hoverSpare.add(contextKey(spoken, ctx)));
  }

  // 學習卡：點字後的小卡。看意思、標狀態；「例句與出處」展開調整範圍、重播、出現過的影片
  function openCard(a, b) {
    const words = wordSpans().slice(a, b + 1);
    if (panel?.contains(document.activeElement)) document.activeElement.blur(); // 1～3 才是標這張卡，不是面板那一列
    removeCard(); // 直接換一張卡：影片維持暫停，等最後一張關掉才繼續
    const close = h('button', { type: 'button', class: 'ytt-icon ytt-close', title: '關閉（Esc）', 'aria-label': '關閉查詢', onclick: () => closeLookup() }, icon('x'));
    const card = lookupEl = h('div', { class: 'ytt-lookup', 'aria-live': 'polite', role: 'region', 'aria-label': '學習卡' });
    bar.append(card);
    holdForCard();
    const word = termOf(words);
    const entry = entryHere(word, words);
    const { form, ctx, t, end } = entry;
    if (words.length > 8 || form.length > 80) {
      card.append('片語最多 8 個字', close);
      return;
    }
    const spoken = words.length > 1 ? word : form; // 查義、發音用的字：單字照句子裡的樣子
    card.entry = entry;
    card.dataset.w = word;
    card.sel = { a, b, text: lastText };
    words.forEach((el) => el.classList.add('ytt-picked'));
    const id = currentVideo;
    card.sentence = { ctx, t };
    const known = wlMeaning(word); // 已經有的意思先給看，這一句的意思查到再換
    const meaning = h('div', { class: 'ytt-definition', 'aria-busy': 'true', text: known || '查詢中…' });
    const family = familyOf(word);
    const voices = h('span', { class: 'ytt-voices' });
    const updateVoices = () => {
      const list = window.speechSynthesis?.getVoices() || [];
      const accents = ['en-US', 'en-GB'].filter((code) => list.some((v) => v.lang === code));
      voices.replaceChildren(...(accents.length ? accents.map((x) => speaker(spoken, x)) : [speaker(spoken)]));
    };
    updateVoices();
    window.speechSynthesis?.addEventListener('voiceschanged', updateVoices);
    card.cleanup = () => window.speechSynthesis?.removeEventListener('voiceschanged', updateVoices);

    // ---- 例句與出處 ----
    const last = wordSpans().length - 1;
    const range = (text, title, x, y) => button(text, title, () => selectRange(x, y), { class: 'ytt-chipbtn' });
    const ranges = h('div', { class: 'ytt-range', role: 'group', 'aria-label': '選取範圍' },
      a > 0 ? range('加前一字', '把前一個字也選進來', a - 1, b) : '',
      b < last ? range('加後一字', '把後一個字也選進來', a, b + 1) : '',
      ...(words.length > 1 ? words.map((el, k) => range('只選 ' + el.textContent, '只選這個字', a + k, a + k)) : []));
    const summary = h('small', { class: 'ytt-seen', text: '' });
    const sources = h('div', { class: 'ytt-sources' }, summary);
    const more = h('div', { class: 'ytt-more', hidden: true }, ranges, replayControls(id, t, end), sources);
    const tagrow = h('div', { class: 'ytt-tagrow', hidden: true });
    const fold = (box, act, title, open) => {
      const b = button('', title, () => { box.hidden = !box.hidden; b.setAttribute('aria-expanded', String(!box.hidden)); if (!box.hidden) open?.(); },
        { 'data-act': act, 'aria-expanded': 'false', 'aria-label': null });
      return b;
    };
    const tagBtn = fold(tagrow, 'tags', '標籤');
    const moreBtn = fold(more, 'more', null, () => fillSources());
    moreBtn.textContent = '例句與出處';
    let groups = null;
    const fillSources = () => { if (groups && !more.hidden && !sources.querySelector('.ytt-videos')) sources.append(videoList({ src: groups })); }; // 展開才建：常見的字有幾百次

    card.append(
      h('div', { class: 'ytt-heading' }, h('strong', { text: word }), form !== word ? h('small', { class: 'ytt-form', title: '這一句裡的寫法', text: form }) : '', voices, close),
      h('div', { class: 'ytt-mean' }, meaning, family.length ? h('small', { class: 'ytt-family', title: '同字族' }, icon('fam'), family.map((x) => x.w + ' ' + x.m).join('；')) : ''),
      h('div', { class: 'ytt-example', hidden: true }),
      h('div', { class: 'ytt-marks' }),
      h('div', { class: 'ytt-links' }, button('跟讀這句', '跟讀這句（⇧S）', () => openPractice({ ctx, t, end }), { 'data-act': 'practice', 'aria-label': null }), tagBtn, moreBtn),
      tagrow, more);
    renderCardMarks();
    // 字幕列在影片下方時，學習卡可能落在畫面外：捲到看得到為止
    if (!bar.classList.contains('ytt-in-player')) card.scrollIntoView({ block: 'nearest' });
    hoverSpare.delete(contextKey(spoken, ctx));
    meaningInContext(spoken, ctx, (result) => {
      if (result?.m) entry.m = result.m;
      const stored = bankEntry(word);
      if (stored && result?.m && result.m !== stored.m && stored.ctx === ctx) send({ type: 'bank.update', w: word, m: result.m });
      if (card !== lookupEl) return;
      meaning.textContent = result?.m || known || (blocked() ? NOT_TRANSLATING : '查不到翻譯');
      meaning.removeAttribute('aria-busy');
      card.dataset.via = result?.provider || ''; // 給測試看：意思從哪裡來
    });
    send({ type: 'occ.add', id, items: [{ w: spoken, t, end, ctx }] }, () => fetchWordVideos(word, (found) => {
      if (lookupEl !== card) return;
      groups = found;
      summary.textContent = !groups.length ? '' : groups.reduce((sum, g) => sum + Math.max(1, g.n), 0) + ' 次 · ' + groups.length + ' 部影片';
      fillSources();
    }));
  }
  // 學習卡上的狀態與標籤：資料變了就重畫，輸入到一半的新標籤不動
  function renderCardMarks() {
    const card = lookupEl;
    if (!card?.entry) return;
    const { w } = card.entry;
    const box = card.querySelector('.ytt-marks'), focus = box.contains(document.activeElement) && document.activeElement.dataset.f;
    box.replaceChildren(states(w, stateOf(w), setFromCard));
    if (focus) box.querySelector(`[data-f="${focus}"]`)?.focus({ preventScroll: true });
    const names = tagNames(w);
    card.querySelector('[data-act="tags"]').replaceChildren(icon('tag'), names ? names.replaceAll(' ', '、') : '加標籤');
    const row = card.querySelector('.ytt-tagrow');
    const input = row.querySelector('input') || h('input', { class: 'ytt-newtag', placeholder: '＋新標籤', maxLength: 20, 'aria-label': '新標籤名稱' });
    input.onkeydown = (e) => {
      if (e.key !== 'Enter' || e.isComposing || !input.value.trim()) return;
      e.preventDefault();
      send({ type: 'tag.add', name: input.value }, (r) => {
        if (!r?.ok) { setNote(r?.error || '無法新增標籤'); return; }
        if (!tags.some((x) => x.id === r.id)) tags.push({ id: r.id, name: input.value.trim() });
        input.value = '';
        toggleTag(card.entry, r.id, true);
      });
    };
    row.querySelectorAll('button').forEach((x) => x.remove());
    row.prepend(...tags.map((x) => button(x.name, '標籤：' + x.name, () => toggleTag(card.entry, x.id),
      { class: 'ytt-chipbtn', 'aria-pressed': String((tagged[w] || []).includes(x.id)), 'data-tag': x.id })));
    if (!input.isConnected) row.append(input);
  }
  // 從學習卡標記：標「熟悉」就關卡，繼續看影片
  function setFromCard(state) {
    const { entry } = lookupEl;
    mark([entry], W.LEVEL[state]);
    if (state === 'ok') closeLookup();
  }
  // 加上或拿掉標籤：字會收進單字庫，狀態不變
  function toggleTag(entry, id, on = !(tagged[entry.w] || []).includes(id)) {
    const { w } = entry;
    tagged[w] = (tagged[w] || []).filter((x) => x !== id).concat(on ? id : []);
    refreshViews();
    send({ type: 'tags.set', w, tags: tagged[w], m: entry.m, ctx: entry.ctx }, (r) => { if (!r?.ok) { setNote('無法儲存標籤'); loadData(refreshViews); } });
  }

  // ---------- 選了瀏覽器翻譯、但還不能用，又不允許改用 Google ----------
  function renderSetup() {
    if (!setupEl) return;
    if (setupEl.hidden === blocked()) refit();
    setupEl.hidden = !blocked();
    if (setupEl.hidden) return;
    const canDownload = browserState === 'downloadable' || browserState === 'downloading';
    const [text, download] = setupEl.children;
    text.textContent = canDownload ? '尚未下載模型，字幕未送出' : '不支援內建翻譯，字幕未送出';
    download.hidden = !canDownload;
    download.disabled = downloading;
  }
  // 下載模型要由使用者按下才能開始（Chrome 的規定）
  function downloadModel() {
    if (downloading) return;
    downloading = true;
    browserNeedsClick = false;
    renderSetup();
    getBrowserTranslator().then(() => { browserOk = true; downloading = false; setNote(''); providerChanged(); tick(); },
      (err) => {
        downloading = false;
        browserNeedsClick = cfg.provider === 'browser' && cfg.fallback;
        setNote('⚠ ' + (err.message || '瀏覽器翻譯無法啟用'));
        renderSetup();
      });
  }

  function buildBar() {
    if (bar) return;
    zhEl = h('div', { class: 'ytt-zh' });
    enEl = h('div', { class: 'ytt-en', title: '點字查義 · Shift 選片語' });
    noteEl = h('div', { class: 'ytt-note' });
    const tool = (label, name, title, onclick) => h('button', { type: 'button', title, 'aria-label': title, onclick, 'aria-pressed': 'false', 'data-tool': name },
      h('span', { class: 'ytt-tool-label', text: label }), icon(name));
    toolsEl = h('div', { class: 'ytt-tools', hidden: true },
      tool('挑字', 'pick', '挑字（⇧W）', () => (multi ? closeMulti() : openMulti())),
      tool('標記', 'pen', '標記模式（⇧M）', () => setMarking(!marking)),
      tool('跟讀', 'mic', '跟讀練習（⇧S）', () => openPractice()));
    progressEl = h('div', { class: 'ytt-progress', role: 'progressbar', 'aria-label': '翻譯進度', 'aria-valuemin': '0', 'aria-valuemax': '100', hidden: true });
    setupEl = h('div', { class: 'ytt-setup', hidden: true, role: 'status' }, h('span'),
      button('下載翻譯模型', '下載到這台電腦，之後在本機翻譯', downloadModel, { 'aria-label': null }),
      button('改用 Google 翻譯', '把翻譯來源改成 Google：字幕會送到 Google', () => saveSettings({ provider: 'google' }), { 'aria-label': null }));
    bar = h('div', { id: 'ytt-bar', class: 'ytt-ui' }, enEl, zhEl, setupEl, toolsEl, noteEl, progressEl);
    setChinese(WAITING, true);

    // 瀏覽器翻譯第一次下載模型需要使用者點擊；下載好之後改用瀏覽器翻譯
    bar.addEventListener('click', () => {
      if (browserNeedsClick && cfg.provider === 'browser') downloadModel();
    });
    if (browserNeedsClick) setNote(BROWSER_HINT, true);
    enEl.addEventListener('keydown', (e) => {
      if (!e.target.matches('.ytt-w') || !['Enter', ' '].includes(e.key)) return;
      e.preventDefault();
      chooseToken(e.target, e.shiftKey);
      lookupEl?.querySelector('button')?.focus();
    });
    // 只攔下字幕列自己用到的鍵（Enter、空白、Esc 與表單欄位裡的輸入）；其他鍵（k、j、l、f…）照樣交給 YouTube
    bar.addEventListener('keydown', (e) => {
      if (['Enter', ' ', 'Escape'].includes(e.key) || e.target.matches('select, input, textarea')) e.stopPropagation();
      if (e.key === 'Escape') { const prev = enEl.querySelector('.ytt-picked'); closeLookup(); prev?.focus(); }
    });
    // 按下去就先暫停，拖曳選片語時才不會換句、選到下一句的字；放開時沒開卡就繼續播
    enEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || marking || lookupEl || !e.target.closest('.ytt-w, .ytt-ph')) return;
      holdForCard();
      const card = lookupEl;
      const release = () => setTimeout(() => { if (lookupEl === card) resumeHeld(); });
      window.addEventListener('mouseup', release, { once: true, capture: true });
    });
    // 只讀這一句內的選取範圍，從字中間起拖也取完整單字。
    enEl.addEventListener('mouseup', (e) => {
      if (e.button !== 0) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) {
        const range = selection.getRangeAt(0);
        if (!enEl.contains(range.commonAncestorContainer)) return;
        const picked = wordSpans().flatMap((el, i) => (range.intersectsNode(el.firstChild) ? [i] : []));
        selection.removeAllRanges();
        if (picked.length > 1) { selectRange(picked[0], picked.at(-1)); return; }
      }
      const el = e.target.closest('.ytt-w') || e.target.closest('.ytt-ph')?.querySelector('.ytt-w');
      if (el) chooseToken(el, e.shiftKey);
      // 用滑鼠點的字不留焦點，之後按空白鍵、k 等才會回到 YouTube，而不是重開學習卡
      if (enEl.contains(document.activeElement)) document.activeElement.blur();
    });
    // 滑鼠移到字幕列上時暫停，移開後繼續播
    bar.addEventListener('mouseenter', () => {
      const video = document.querySelector('#movie_player video');
      if (!replay.active && cfg.pauseOnHover && video && !video.paused) { video.pause(); pausedByHover = video; }
    });
    bar.addEventListener('mouseleave', resumeHover);
    bar.addEventListener('mouseover', (e) => {
      clearTimeout(hoverTimer);
      const el = e.target.closest?.('.ytt-w');
      if (el) hoverTimer = setTimeout(lookAhead, HOVER_MS, el);
    });
    bar.addEventListener('mouseleave', () => clearTimeout(hoverTimer));
    // 全螢幕時字幕列疊在播放器上：別讓點擊變成暫停或全螢幕切換
    stopEvents(bar, [...STOP_EVENTS, 'selectstart']);
  }

  let waitingTimer = null;
  function setChinese(text, muted = false) {
    zhEl.textContent = text;
    zhEl.classList.toggle('ytt-muted', muted);
    clearTimeout(waitingTimer);
    if (text === WAITING) waitingTimer = setTimeout(setChinese, NOTE_MS, '');
    refit();
  }

  // 字幕列底下的小字提示（翻譯來源退回、整份翻譯進度等）
  // 都是過幾秒就消失；auto：程式自己報的，同一部影片同一句只報一次（否則每句字幕都報，等於一直在）
  const noted = new Set();
  let noteTimer = null;
  function setNote(text, auto = false) {
    if (!noteEl || (auto && noted.has(text))) return;
    if (auto) noted.add(text);
    noteEl.textContent = text;
    noteEl.hidden = !text;
    clearTimeout(noteTimer);
    if (text) noteTimer = setTimeout(setNote, NOTE_MS, '');
  }
  // 整份翻譯的進度：字幕列邊上一條細線，不放文字；翻完就收起來
  function setProgress(done = 0, total = 0) {
    if (!progressEl) return;
    progressEl.hidden = !(total && done < total);
    if (!total) return;
    progressEl.style.setProperty('--done', (done / total).toFixed(3));
    progressEl.setAttribute('aria-valuenow', String(Math.round(100 * done / total)));
  }

  const tagNames = (w) => (tagged[w] || []).map((id) => tags.find((x) => x.id === id)?.name).filter(Boolean).join(' ');
  // 片語整段一個框（外層 .ytt-ph）。片語沒標或熟悉、裡面的字標了不懂或理解中：那個字留著自己的線（data-own）
  function styleWord(el) {
    const phrase = el.dataset.phrase, own = keyOf(el.textContent), st = stateOf(own);
    const keep = phrase && ['new', 'ok'].includes(stateOf(phrase)) && ['no', 'mid'].includes(st);
    if (keep) el.dataset.own = '1'; else delete el.dataset.own;
    const w = phrase && !keep ? phrase : own;
    el.dataset.st = stateOf(w);
    // 熟悉的線：片語沒標過時，裡面標過熟悉的字也畫，但點下去照樣選整組
    if (st === 'ok' && !noise(own) && (!phrase || stateOf(phrase) === 'new')) el.dataset.line = 'ok'; else delete el.dataset.line;
    if (!phrase) el.dataset.tags = tagNames(w);
    el.setAttribute('aria-label', (w === phrase ? '片語 ' : '') + w + '，' + W.NAMES[el.dataset.st] + '，查詢');
  }
  function stylePhrase(ph) {
    ph.dataset.st = noise(ph.dataset.phrase) ? 'new' : stateOf(ph.dataset.phrase);
    ph.dataset.tags = tagNames(ph.dataset.phrase);
  }
  function styleLine() {
    enEl.querySelectorAll('.ytt-w').forEach(styleWord);
    enEl.querySelectorAll('.ytt-ph').forEach(stylePhrase);
    markSuggestions();
    refit(); // 畫框會讓那一行變寬
  }

  // ---------- 標記：先更新畫面，背景程式失敗再改回來 ----------
  function refreshViews() { // 狀態或單字庫變了：字幕、學習卡、面板一起更新
    rerenderEnglish();
    renderCardMarks();
    renderPanel();
  }
  // 所有標記都走這裡（學習卡、面板、多選、標記模式）。entries：[{ w, form, ctx, t, end, m }]；level：W.LEVEL 的值，'new'＝取消標記。
  // 整批一個訊息（terms.mark），背景程式一次寫入，連同句子收進單字庫。
  function mark(entries, level, { text } = {}) {
    const videoId = currentVideo, seen = new Set();
    const items = entries.filter((e) => e && !seen.has(e.w) && seen.add(e.w) && (level !== 'new' || stateOf(e.w) !== 'new'));
    if (!items.length) return;
    const title = videoTitle(), now = Date.now();
    if (isVideo()) titles[videoId] = title;
    const before = items.map(({ w }) => ({ w, level: levels[w], fresh: !inBank(w) }));
    const added = level === 'new' ? [] : items.filter((e) => !inBank(e.w)).map((e) => ({ w: e.w, m: e.m || wlMeaning(e.w), ctx: e.ctx || '', at: now, forms: [],
      src: isVideo() ? [{ v: videoId, t: e.t >= 0 ? e.t : undefined, at: now }] : [] }));
    for (const e of added) pendingBank.set(e.w, e);
    if (added.length) bank = [...added, ...bank];
    for (const { w } of items) { levels[w] = level; pendingLevels.set(w, level); touched.add(w); }
    changedWords(items.map((e) => e.w));
    refreshViews();
    const payload = items.map((e) => ({ w: e.w, form: e.form, m: e.m || wlMeaning(e.w), ctx: e.ctx || '', t: e.t, end: e.end }));
    const saved = new Promise((resolve) => send({ type: 'terms.mark', id: videoId, title, level, items: payload }, (r) => {
      for (const { w } of items) if (pendingLevels.get(w) === level) pendingLevels.delete(w);
      for (const e of added) if (pendingBank.get(e.w) === e) pendingBank.delete(e.w);
      if (!r?.ok) { putBack(before); toast('沒有存成功，請再試一次'); }
      resolve(r?.ok ? r.undo : null);
    }));
    toast(text || (items.length > 1 ? `${items.length} 個字詞` : `「${items[0].w}」`) + (level === 'new' ? '取消標記，回到未分類' : `標為${W.NAMES[W.stateOf(level)]}`), async () => {
      const id = await saved;
      if (id == null) return;
      putBack(before);
      send({ type: 'terms.undo', id }, (r) => { toast(r?.ok ? '已復原' : r?.error || '沒有復原成功'); if (!r?.ok) loadData(dataChanged); });
    });
  }
  function putBack(before) {
    const gone = new Set(before.filter((x) => x.fresh).map((x) => x.w));
    if (gone.size) bank = bank.filter((b) => !gone.has(b.w));
    for (const { w, level } of before) { if (level === undefined) delete levels[w]; else levels[w] = level; }
    changedWords(before.map((x) => x.w));
    refreshViews();
  }
  // 比對用的索引要重建；整份字幕的清單裡還沒有的字（標了一個很常用的字）補進去
  function changedWords(words) {
    aliases = null;
    if (words.some((w) => w.includes(' '))) phraseIndex = null;
    if (fullList() && wlCues) { const have = new Set(wl.entries.map((e) => e.w)); if (words.some((w) => !have.has(w) || stateOf(w) === 'new')) wl.entries = compileWords(wlCues.cues); }
  }

  // 底部的提示，附「復原」（顯示中也可以按 Ctrl+Z）。全螢幕時放在播放器裡才看得到
  let toastTimer = null;
  function toast(text, undo) {
    toastEl ||= h('div', { class: 'ytt-ui ytt-toast', role: 'status', hidden: true });
    const host = document.fullscreenElement ? player() || document.body : document.body;
    if (toastEl.parentElement !== host) host.append(toastEl);
    toastEl.classList.toggle('ytt-dark', isDarkTheme());
    toastEl.undo = undo ? () => { toastEl.undo = null; hideToast(); undo(); } : null;
    toastEl.replaceChildren(h('span', { text }), undo ? button('復原', /Mac/.test(navigator.userAgent) ? '復原（⌘Z）' : '復原（Ctrl+Z）', () => toastEl.undo?.(), { 'aria-label': null }) : '');
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, undo ? TOAST_MS : 2500);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    if (toastEl) toastEl.hidden = true;
  }

  const SOUND_CUE_SPLIT = /(\[[^\]\[]{1,40}\])/;
  function renderEnglish(text) {
    const frag = document.createDocumentFragment();
    text.split(SOUND_CUE_SPLIT).forEach((part, j) => {
      if (!part) return;
      if (j % 2 === 1) { frag.append(h('span', { class: 'ytt-cue', text: part })); return; } // 音效標記不是單字，不能點、不上色
      part.split(/([A-Za-z]+(?:['’-][A-Za-z]+)*)/).forEach((piece, i) => {
        if (!piece) return;
        if (i % 2 === 0) { frag.append(piece); return; } // 空白與標點
        const span = h('span', { class: 'ytt-w', text: piece, tabIndex: 0, role: 'button' });
        frag.append(span);
      });
    });
    enEl.replaceChildren(frag);
    renderedWith = phraseRules();
    markPhrases(text);
    styleLine();
    if (flashTerm) wordSpans().filter((el) => (el.dataset.phrase || keyOf(el.textContent)) === flashTerm).forEach((el) => (el.closest('.ytt-ph') || el).classList.add('ytt-flash'));
  }

  let renderedWith = null;       // 畫這一句時用的片語規則；規則變了（多了一個片語）才整句重畫
  let flashTerm = '';            // 從面板跳過來：這個字在字幕上閃一下
  function rerenderEnglish() {
    if (!enEl || !lastText) return;
    if (renderedWith === phraseRules()) { styleLine(); return; } // 保留正在拖曳的範圍
    renderEnglish(lastText);
    const sel = lookupEl?.sel;
    if (sel?.text === lastText) wordSpans().slice(sel.a, sel.b + 1).forEach((el) => el.classList.add('ytt-picked'));
  }

  // ---------- 句型（面板的第三頁，內容見 lib/pattern-panel.js） ----------
  const patterns = globalThis.createPatternPanel({
    send, toast, videoId: () => currentVideo, chineseOf: (ctx, t) => chineseOf(ctx, t), speak: (from) => openPractice(from), openAt: (v, t, end) => replayAt(v, t, end, 1),
    jump: (times) => jumpTo({ w: '', t: times[0], times }), changed: () => { if (panel) renderPanel(); }
  });
  const onPatterns = () => ui.kind === 'pattern' && !multi;

  // ---------- 右側面板：這部影片的字詞 ----------
  // 單字、片語、句型分三頁，依狀態篩選。整個單字庫在 bank.html（下方的「單字庫」）。
  function buildPanel() {
    if (panel) return;
    ui = { kind: 'word', filter: 'new', pfilter: 'all', q: '', open: '', openHeight: 0, list: [], from: 0, to: 0 };
    const set = (values) => { Object.assign(ui, { open: '' }, values); panelList.scrollTop = 0; renderPanel(); };
    const iconBtn = (name, title, onclick, props) => h('button', { type: 'button', class: 'ytt-icon', title, 'aria-label': title, onclick, ...props }, icon(name));
    const seg = (cls, label, list, make) => h('div', { class: 'ytt-seg ' + cls, role: 'group', 'aria-label': label }, ...list.map(make));
    const count = () => h('span', { class: 'ytt-count' });
    ui.widths = PANEL_WIDTH.presets.map(([w, name, size]) => h('button', { type: 'button', 'data-w': String(w), title: `${name}（${w} px）`, 'aria-label': '面板' + name, onclick: () => saveWidth(w) }, Object.assign(h('i'), { style: `width:${size}px` })));
    ui.find = iconBtn('find', '搜尋本片字詞', () => { const on = ui.search.hidden; ui.search.hidden = !on; ui.search.value = ''; set({ q: '' }); if (on) ui.search.focus(); }, { 'data-act': 'search' });
    ui.search = h('input', { type: 'search', class: 'ytt-search', hidden: true, placeholder: '找英文或中文', 'aria-label': '搜尋本片字詞', oninput: () => set({ q: ui.search.value.trim().toLowerCase() }) });
    ui.kinds = seg('ytt-kinds', '種類', [['word', '單字'], ['phrase', '片語'], ['pattern', '句型']], ([v, name]) => h('button', { type: 'button', 'data-kind': v, onclick: () => { if (ui.kind !== v && ui.q) { ui.search.hidden = true; ui.search.value = ''; } set({ kind: v, q: ui.kind === v ? ui.q : '' }); } }, name, count()));
    ui.filters = h('div', { class: 'ytt-filters', role: 'group', 'aria-label': '狀態' }, ...['new', ...W.STATES].map((v) =>
      h('button', { type: 'button', 'data-filter': v, onclick: () => { ui.search.hidden = true; ui.search.value = ''; set({ filter: v, q: '' }); } }, h('b', {}, icon(v), count()), W.NAMES[v])));
    // 句型很少，先全部列出來，不必一類一類翻
    ui.pfilters = h('div', { class: 'ytt-filters', role: 'group', 'aria-label': '句型的狀態' }, ...['all', ...W.STATES].map((v) =>
      h('button', { type: 'button', 'data-pfilter': v, onclick: () => { ui.search.hidden = true; ui.search.value = ''; patterns.collapse(); set({ pfilter: v, q: '' }); } }, h('b', {}, v === 'all' ? '' : icon(v), count()), v === 'all' ? '全部' : W.NAMES[v])));
    ui.ask = h('div', { class: 'ytt-ask', hidden: true });
    ui.sort = h('select', { 'aria-label': '排序', title: '排序', onchange: () => { cfg.panelSort = ui.sort.value; saveSettings({ panelSort: cfg.panelSort }); panelList.scrollTop = 0; renderPanel(); } },
      new Option('依時間', 'time'), new Option('依次數', 'count'), new Option('依字母', 'az'));
    ui.info = h('span', { class: 'ytt-info' });
    ui.rest = h('button', { type: 'button', 'data-act': 'rest', onclick: () => mark(shownEntries(), W.LEVEL.ok) });
    // 多選（⇧W）
    ui.scopes = seg('ytt-scopes', '範圍', [['line', '這一句'], ['video', '整部影片']], ([v, name]) => h('button', { type: 'button', 'data-scope': v, onclick: () => { multi.scope = v; panelList.scrollTop = 0; renderPanel(); } }, name, count()));
    ui.all = h('button', { type: 'button', 'data-act': 'all', onclick: () => {
      const list = shownEntries(), on = !list.every((e) => multi.selected.has(e.w));
      for (const e of list) if (on) multi.selected.add(e.w); else multi.selected.delete(e.w);
      renderPanel();
    } });
    ui.multi = h('div', { class: 'ytt-multi', hidden: true });
    ui.practice = h('button', { type: 'button', class: 'ytt-btn', 'data-act': 'practice', title: '跟讀練習（⇧S）', 'aria-pressed': 'false', onclick: () => (practice ? closePractice() : openPractice()) }, icon('mic'), ' 跟讀練習');
    panelList = h('ul', { class: 'ytt-list' });
    panelList.addEventListener('scroll', () => paintRows(), { passive: true });
    ui.grip = h('div', { class: 'ytt-grip', role: 'separator', tabIndex: 0, title: '調整寬度', 'aria-label': '面板寬度，可拖曳或用左右鍵', 'aria-orientation': 'vertical',
      'aria-valuemin': String(PANEL_WIDTH.min), 'aria-valuemax': String(PANEL_WIDTH.max) }, h('i'));
    bindGrip(ui.grip);
    panel = h('div', { id: 'ytt-panel', class: 'ytt-ui', tabIndex: -1, role: 'region', 'aria-label': '本片字詞' }, ui.grip,
      h('div', { class: 'ytt-phd' }, h('b', { text: '本片字詞' }), ui.want = iconBtn('want', '想練', toggleWanted, { 'data-act': 'want', 'aria-pressed': String(wanted) }), h('span', { class: 'ytt-widths', role: 'group', 'aria-label': '面板寬度' }, ...ui.widths), ui.find,
        ui.close = iconBtn('x', '結束挑字（Esc）', () => closeMulti(), { 'data-act': 'close', hidden: true })),
      ui.kinds, ui.scopes, ui.search, ui.filters, ui.pfilters, ui.hint = h('div', { class: 'ytt-hint' }, ui.sort, ui.info, ui.rest, ui.all), panelList, ui.ask, ui.multi,
      ui.foot = h('div', { class: 'ytt-foot' }, ui.practice,
        h('button', { type: 'button', class: 'ytt-btn', 'data-act': 'bank', onclick: () => send({ type: 'bank.open' }) }, icon('book'), ' 單字庫')),
      ui.pfoot = h('div', { class: 'ytt-foot', hidden: true }, h('button', { type: 'button', class: 'ytt-btn', 'data-act': 'drill', onclick: () => patterns.practiseFirst() }, icon('rev'), ' 練習'),
        h('button', { type: 'button', class: 'ytt-btn', 'data-act': 'library', onclick: () => patterns.openLibrary() }, icon('book'), ' 句型庫')));
    panel.addEventListener('keydown', panelKeys);
    for (const type of [...STOP_EVENTS, 'wheel']) panel.addEventListener(type, (e) => { if (multi?.docked) e.stopPropagation(); }); // 疊在播放器裡：點擊不變成暫停
    panel.addEventListener('mousedown', (e) => { if (multi && !e.target.closest('select, input')) { e.preventDefault(); panel.focus({ preventScroll: true }); } }); // 用滑鼠點列不移走焦點，Enter 才是「標不懂並關閉」
    applyWidth(cfg.panelWidth);
    window.addEventListener('resize', () => { if (refitting || !panel.isConnected) return; placePanel(); applyWidth(cfg.panelWidth); });
    new ResizeObserver(() => paintRows()).observe(panelList);
    renderPanel();
  }
  // 焦點在面板時的按鍵：1～3 標記那一列（多選時由文件層處理）、上下鍵換列；其他鍵不變成 YouTube 的快捷鍵
  function panelKeys(e) {
    if (e.target.matches('input, select')) {
      e.stopPropagation();
      if (e.key === 'Escape' && e.target === ui.search) { e.preventDefault(); ui.find.click(); ui.find.focus(); }
      return;
    }
    if (['Enter', ' '].includes(e.key)) { e.stopPropagation(); return; }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], row = e.target.closest('.ytt-row');
    if (!step || (!row && !multi)) return;
    e.preventDefault();
    e.stopPropagation();
    if (onPatterns()) { const next = step > 0 ? row.nextElementSibling : row.previousElementSibling; next?.querySelector('[data-f="open"]')?.focus(); return; }
    const at = row ? ui.list.findIndex((x) => x.w === row.dataset.w) + step : 0;
    if (ui.list[at]) focusRow(at);
  }
  function focusRow(at, f = 'open') {
    const e = ui.list[at];
    if (!e) return;
    const y = at * ROW;
    if (y < panelList.scrollTop) panelList.scrollTop = y;
    else if (y + ROW > panelList.scrollTop + panelList.clientHeight) panelList.scrollTop = y + ROW - panelList.clientHeight;
    paintRows();
    const row = rowOf(e.w);
    (row?.querySelector(`[data-f="${f}"]`) || row?.querySelector('[data-f="open"]'))?.focus({ preventScroll: true });
  }

  // ---- 寬度：比 YouTube 側欄窄就靠右。拖得比側欄寬：拖的時候先往左蓋，放開後把 YouTube 的側欄一起加寬，播放器跟著縮小、不會被蓋住 ----
  const clampWidth = (w) => Math.round(Math.max(PANEL_WIDTH.min, Math.min(Number(w) || DEFAULTS.panelWidth, PANEL_WIDTH.max, innerWidth * 0.6)));
  function applyWidth(width, dragging = false) {
    if (!panel) return;
    if (multi?.docked || panel.classList.contains('ytt-stacked')) { panel.style.width = panel.style.marginLeft = panel.style.maxWidth = ''; panel.classList.remove('ytt-wide'); return; } // 一欄版面：跟著內容寬度
    const w = clampWidth(width);
    if (!dragging) widenSidebar(w);
    // 右緣永遠對齊側欄（margin 用百分比算，側欄之後變寬變窄都跟著），不會超出視窗。
    // 平常不超過側欄：播放器有最小寬度，側欄只能加寬到那裡，不蓋住影片（記住的寬度不變）。拖的時候、或 YouTube 改版找不到側欄的設定時，往左蓋
    const over = dragging || !document.querySelector('ytd-watch-flexy');
    panel.style.width = w + 'px';
    panel.style.maxWidth = over ? 'none' : '100%';
    panel.style.marginLeft = over ? `calc(100% - ${w}px)` : 'auto';
    panel.classList.toggle('ytt-wide', over && w > (panel.parentElement?.clientWidth || w));
    ui.grip.setAttribute('aria-valuenow', String(w));
    for (const b of ui.widths) b.setAttribute('aria-pressed', String(Number(b.dataset.w) === Math.round(Number(cfg.panelWidth))));
  }
  // YouTube 自己算側欄寬度，寫在行內樣式，載入中和每次 resize 都會重寫；所以改用樣式表的 !important 蓋過去（content.css 的 .ytt-side），
  // 行內那個值一直是 YouTube 原本要的寬度。
  const SIDEBAR = '--ytd-watch-flexy-sidebar-width';
  let sideWidth = 0;             // 現在加寬到多少；0＝沒有動
  let refitting = false;
  function widenSidebar(w) {
    const el = document.querySelector('ytd-watch-flexy'), root = document.documentElement;
    const native = el ? parseFloat(el.style.getPropertyValue(SIDEBAR)) || 402 : Infinity; // 402：YouTube 樣式表裡的預設
    const next = w > native ? w : 0;
    if (next === sideWidth && root.classList.contains('ytt-side') === next > 0) return;
    sideWidth = next;
    root.classList.toggle('ytt-side', next > 0);
    if (next) root.style.setProperty('--ytt-side', next + 'px'); else root.style.removeProperty('--ytt-side');
    refitting = true; // 播放器聽 resize 重新量大小
    window.dispatchEvent(new Event('resize'));
    refitting = false;
  }
  function saveWidth(width) {
    cfg.panelWidth = clampWidth(width);
    applyWidth(cfg.panelWidth);
    saveSettings({ panelWidth: cfg.panelWidth });
  }
  function bindGrip(grip) {
    let drag = null;
    grip.onpointerdown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, w: panel.offsetWidth, now: panel.offsetWidth };
      panel.classList.add('ytt-resizing');
    };
    grip.onpointermove = (e) => { if (drag) applyWidth(drag.now = drag.w + drag.x - e.clientX, true); };
    grip.onpointerup = grip.onpointercancel = () => {
      if (!drag) return;
      panel.classList.remove('ytt-resizing');
      if (drag.now !== drag.w) saveWidth(drag.now);
      drag = null;
    };
    grip.ondblclick = () => saveWidth(DEFAULTS.panelWidth);
    grip.onkeydown = (e) => {
      const step = { ArrowLeft: PANEL_WIDTH.step, ArrowRight: -PANEL_WIDTH.step }[e.key];
      if (!step && e.key !== 'Home') return;
      e.preventDefault();
      e.stopPropagation(); // 方向鍵不要變成快轉
      saveWidth(step ? panel.offsetWidth + step : DEFAULTS.panelWidth);
    };
  }

  // ---- 清單 ----
  const listEntries = () => (wl?.videoId === currentVideo ? wl.entries : []);
  const inLine = (e) => W.atTime(e, lastTextTime);
  // 目前要列出的項目。多選時單字、片語一起列，只列還沒分類的
  function shownEntries(all = listEntries()) {
    const keep = multi ? (e) => stateOf(e.w) === 'new' && (multi.scope === 'video' || inLine(e))
      : (e) => e.kind === ui.kind && (ui.q ? e.w.includes(ui.q) || wlMeaning(e.w).includes(ui.q) : stateOf(e.w) === ui.filter);
    return W.sortEntries(all.filter(keep), cfg.panelSort);
  }
  const rowOf = (w) => [...panelList.children].find((x) => x.dataset.w === w);

  function renderPanel() {
    if (!panel) return;
    if (multi && multi.videoId !== currentVideo) { closeMulti(false); return; }
    const all = listEntries();
    const list = shownEntries(all);
    const active = panel.contains(document.activeElement) ? document.activeElement : null;
    const row = active?.closest('.ytt-row');
    const focus = row && { w: row.dataset.w, f: active.dataset.f, at: ui.list.findIndex((e) => e.w === row.dataset.w) };
    const counts = { new: 0, no: 0, mid: 0, ok: 0 }, kinds = { word: 0, phrase: 0, pattern: patterns.counts().all }, scopes = { line: 0, video: 0 };
    for (const e of all) {
      const st = stateOf(e.w);
      kinds[e.kind]++;
      if (e.kind === ui.kind) counts[st]++;
      if (st === 'new') { scopes.video++; if (inLine(e)) scopes.line++; }
    }
    const show = (group, key, value, n) => { for (const b of group.children) { b.setAttribute('aria-pressed', String(b.dataset[key] === value)); b.querySelector('.ytt-count').textContent = n[b.dataset[key]]; } };
    show(ui.kinds, 'kind', ui.kind, kinds);
    show(ui.filters, 'filter', ui.q ? '' : ui.filter, counts);
    show(ui.scopes, 'scope', multi?.scope, scopes);
    const onP = onPatterns();
    ui.kinds.hidden = ui.find.hidden = Boolean(multi);
    ui.filters.hidden = Boolean(multi) || onP;
    ui.pfilters.hidden = ui.pfoot.hidden = !onP;
    ui.hint.hidden = ui.foot.hidden = onP;
    if (!onP) ui.ask.hidden = true;
    ui.scopes.hidden = ui.close.hidden = ui.all.hidden = ui.multi.hidden = !multi;
    if (multi) ui.search.hidden = true;
    ui.find.setAttribute('aria-pressed', String(!ui.search.hidden));
    if (onP) {
      show(ui.pfilters, 'pfilter', ui.q ? '' : ui.pfilter, patterns.counts());
      panel.dataset.view = 'pattern-' + ui.pfilter;
      ui.list = [];
      patterns.render(panelList, ui.ask, { filter: ui.pfilter, q: ui.q, now: lastTextTime });
      return;
    }
    ui.sort.value = ['count', 'az'].includes(cfg.panelSort) ? cfg.panelSort : 'time';
    const store = videoMeanings();
    ui.rest.hidden = Boolean(multi) || Boolean(ui.q) || ui.filter !== 'new' || !list.length;
    ui.info.textContent = store.busy ? '查意思中…' : analysis?.busy ? `Claude 分析中 ${analysis.done}/${analysis.total}` : ''; // 有幾個，上面的篩選鈕已經寫了
    ui.rest.textContent = `其餘 ${list.length} 個都熟悉`;
    panel.dataset.view = multi ? 'multi' : ui.kind + '-' + ui.filter;
    panel.dataset.lookups = String(store.lookups); // 給測試看：這部影片自動查了幾批意思
    panel.dataset.busy = String(store.busy);
    panelList.dataset.empty = ui.q ? '沒有符合的字' : multi ? (multi.scope === 'line' ? '這一句都分好了' : '這部影片都分好了')
      : !all.length ? '還沒有字幕' : ui.filter === 'new' ? '這部影片都分好了' : '沒有字詞';
    if (multi) renderMulti(list);
    if (ui.open && !list.some((e) => e.w === ui.open)) ui.open = '';
    ui.list = list;
    paintRows(true);
    if (focus) {
      const same = list.findIndex((e) => e.w === focus.w);
      focusRow(same >= 0 ? same : Math.min(focus.at, list.length - 1), same >= 0 ? focus.f : 'open'); // 標完那一列就移走了：接著下一列
    }
    ensureMeanings(all.map((e) => e.w));
  }
  // 只畫看得到的那幾列（一列固定 ROW px，展開的那一列另外量），上下用空白撐住捲軸
  function paintRows(force = false) {
    if (onPatterns()) return; // 句型一次全畫，沒有這一套
    const { list } = ui;
    const openAt = ui.open ? list.findIndex((e) => e.w === ui.open) : -1;
    const extra = openAt >= 0 ? ui.openHeight : 0;
    const from = Math.max(0, Math.floor((panelList.scrollTop - extra) / ROW) - 4);
    const to = Math.min(list.length, Math.ceil((panelList.scrollTop + (panelList.clientHeight || 600)) / ROW) + 4);
    if (!force && from === ui.from && to === ui.to) return;
    const scroll = panelList.scrollTop;
    Object.assign(ui, { from, to });
    const space = (px) => Object.assign(h('li', { class: 'ytt-space', 'aria-hidden': 'true' }), { style: `height:${px}px` });
    const below = space(0);
    panelList.replaceChildren(...(list.length ? [space(from * ROW + (openAt >= 0 && openAt < from ? extra : 0)), ...list.slice(from, to).map((e, i) => rowEl(e, from + i, list.length)), below] : []));
    if (openAt >= from && openAt < to) ui.openHeight = Math.max(0, (rowOf(ui.open)?.offsetHeight || ROW) - ROW);
    below.style.height = (list.length - to) * ROW + (openAt >= to ? ui.openHeight : 0) + 'px';
    panelList.scrollTop = scroll;
    scheduleLookups(videoMeanings().last ? 400 : 0); // 捲動時等停下來；這部影片的第一批馬上查
  }
  // 換句了：這一句的字在清單裡標出來
  function paintNow() {
    if (!panel) return;
    if (multi?.scope === 'line') { renderPanel(); return; }
    if (onPatterns()) { patterns.paintNow(panelList, lastTextTime); return; }
    for (const row of panelList.children) if (row.dataset.w) row.classList.toggle('ytt-now', row.dataset.t.split(' ').includes(String(lastTextTime)));
  }

  // 一列：狀態、字詞、意思、時間；滑鼠移上或鍵盤移到時換成三個標記圖示。按一下展開句子
  function rowEl(e, at, total) {
    const st = stateOf(e.w), open = !multi && ui.open === e.w, picked = Boolean(multi?.selected.has(e.w));
    const store = videoMeanings();
    const zh = wlMeaning(e.w), line = zh ? '' : chineseOf(e.ctx, e.t);
    const meaning = zh || (line ? `「${line}」` : blocked() || (store.asked.has(e.w) && !store.busy) ? '—' : '…');
    const toggle = () => {
      if (multi) { if (picked) multi.selected.delete(e.w); else multi.selected.add(e.w); renderPanel(); return; }
      ui.open = open ? '' : e.w;
      if (!open) lookupOne(e);
      paintRows(true);
      rowOf(e.w)?.querySelector('[data-f="open"]')?.focus({ preventScroll: true });
    };
    const main = h('button', { type: 'button', class: 'ytt-main', 'data-f': 'open', title: e.ctx, ...(multi ? { role: 'checkbox', 'aria-checked': String(picked) } : { 'aria-expanded': String(open) }) },
      multi ? h('span', { class: 'ytt-box' }, picked ? icon('ok') : '') : icon(st),
      h('span', { class: 'ytt-words' }, term(e.w, st), tagNames(e.w) ? h('small', { class: 'ytt-tags', text: tagNames(e.w) }) : '', h('span', { class: 'ytt-meaning' + (line ? ' ytt-from-line' : ''), text: meaning })),
      h('span', { class: 'ytt-tm', text: (e.count > 1 ? '×' + e.count + ' ' : '') + (e.t >= 0 ? S.formatTime(e.t) : '') }));
    main.setAttribute('aria-label', `${e.w}，${W.NAMES[st]}，${zh || '還沒有意思'}`);
    const head = h('div', { class: 'ytt-r1', onclick: toggle }, main, multi || open ? '' : quick(e.w, st, (to) => mark([e], W.LEVEL[to])));
    const li = h('li', { class: 'ytt-row' + (inLine(e) ? ' ytt-now' : ''), 'data-w': e.w, 'data-st': st, 'data-kind': e.kind, 'data-count': String(e.count),
      'data-t': (e.times.length ? e.times : [e.t]).join(' '), 'aria-setsize': String(total), 'aria-posinset': String(at + 1) }, head);
    if (open) li.append(h('div', { class: 'ytt-open' },
      h('p', {}, h('span', { class: 'ytt-line' }, ...highlight(e)), h('small', { text: chineseOf(e.ctx, e.t) })),
      states(e.w, st, (to) => mark([e], W.LEVEL[to])),
      h('div', { class: 'ytt-acts' },
        e.t >= 0 ? h('button', { type: 'button', 'data-act': 'jump', onclick: () => jumpTo(e) }, icon('play'), '聽這句') : '',
        speaker(e.w), h('button', { type: 'button', 'data-act': 'practice', onclick: () => openPractice({ ctx: e.ctx, t: e.t, end: e.end }) }, icon('mic'), '跟讀'))));
    return li;
  }
  // 例句裡把這個字標出來
  function highlight(e) {
    const text = e.ctx, i = text.toLowerCase().indexOf(String(e.form || e.w).toLowerCase());
    if (i < 0) return [text];
    const n = String(e.form || e.w).length;
    return [text.slice(0, i), h('mark', { text: text.slice(i, i + n) }), text.slice(i + n)];
  }
  // 跳到清單項目的那一句：已經在這一句就跳到下一次出現
  function jumpTo(e) {
    const video = player()?.querySelector('video');
    if (!video) return;
    if (adShowing()) { setNote('廣告結束後再試'); return; }
    replay.stop();
    const now = video.currentTime;
    flashTerm = e.w;
    video.currentTime = e.times.find((t) => t > now + 0.5 && e.times.some((x) => x <= now)) ?? e.t;
    if (!multi) video.play().catch(() => {});
    setTimeout(() => { flashTerm = ''; }, 1500);
    if (lastText) rerenderEnglish();
  }

  // ---------- 拿不到整份字幕時：字幕播到時逐句挑出建議的字詞，依影片保存 ----------
  const fullList = () => wl?.videoId === currentVideo && !wl.partial;
  function partialList() {
    if (wl?.videoId !== currentVideo) wl = { key: memoId(), videoId: currentVideo, entries: [], partial: true };
    return wl;
  }
  function addPartial({ w, form, m, ctx, t, provider }) {
    const list = partialList(), range = sentenceRange(ctx, t);
    const old = list.entries.find((e) => e.w === w);
    if (old) { if (!old.times.includes(range.t)) { old.times.push(range.t); old.count++; } }
    else list.entries.push({ w, form: form || w, kind: w.includes(' ') ? 'phrase' : 'word', count: 1, t: range.t, end: range.end, ctx, times: [range.t] });
    if (list.entries.length > AUTO_LIMIT) list.entries.shift();
    const store = videoMeanings();
    if (m) { store.meanings.set(w, { m, provider }); store.loaded.add(w); }
  }
  // 再開同一部影片時，把上次整理好的載回來
  function loadVideoWords(videoId) {
    if (!dataLoaded || !S.isVideoId(videoId)) return; // 標過哪些字還不知道，讀到之後再載
    const seq = ++videoLoadSeq;
    send({ type: 'video.get', id: videoId }, (res) => {
      if (!res?.ok || seq !== videoLoadSeq || videoId !== currentVideo || fullList()) return;
      res.words.toReversed().forEach((x) => { if (x.w.includes(' ') ? noise(x.w) : !pickWord(x.w)) return; seenWords.add(x.w); // 以前存的清單也照現在的設定略過常用字、語助詞
        addPartial({ ...x, w: keyOf(x.w), form: x.w }); });
      renderPanel();
    });
  }
  function collectHardWords(text, t) {
    if (wlCues?.videoId === currentVideo) return; // 有整份字幕：一次整理，不逐句挑
    const found = new Map(); // 字 → 句子裡的寫法
    const plain = W.stripSoundCues(text); // [Applause] 這類音效標記不是生字
    for (const m of plain.matchAll(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g)) if (pickWord(m[0], { initial: /(^|[.!?])["'(\s]*$/.test(plain.slice(0, m.index)) })) found.set(keyOf(m[0]), L.plain(m[0]));
    for (const { w } of matchPhrases(text)) if (!noise(w)) found.set(w, w);
    if (!found.size) return;
    const fresh = [];
    for (const [w, form] of found) {
      addPartial({ w, form, ctx: text, t });
      if (!seenWords.has(w)) { seenWords.add(w); fresh.push({ w, m: '', ctx: text, t }); }
    }
    renderPanel();
    saveIndex(5000);
    if (fresh.length) send({ type: 'video.addWords', id: currentVideo, title: videoTitle(), words: fresh });
  }

  // ---------- 整份字幕的字詞：一次整理，存成這部影片的清單；意思分批查 ----------
  const compileWords = (cues) => W.compile(cues, { candidate: pickWord, base: keyOf, phrases: matchPhrases, exclude: noise });
  // 這部影片的清單交給單字庫頁面（收件匣、各影片的字詞）
  let indexTimer = null;
  function saveIndex(delay = 1500) {
    clearTimeout(indexTimer);
    const videoId = currentVideo;
    indexTimer = setTimeout(() => {
      if (dataLoaded && wl?.videoId === videoId && videoId === currentVideo && wl.entries.length) send({ type: 'index.save', id: videoId, title: videoTitle(), cut: cfg.skipCommon, items: W.pack(wl.entries) });
    }, delay);
  }

  // ---- 本片詞義。不綁句子，存在學習資料庫（meanings 表 ctx 為空字串），再開同一部影片不再查 ----
  let vm = null; // { key, videoId, meanings: Map w → {m, provider}, asked, loaded, busy, lookups }
  function videoMeanings() {
    const key = memoId();
    if (vm?.key !== key) vm = { key, videoId: currentVideo, meanings: new Map(), asked: new Set(), reading: new Set(), loaded: new Set(), busy: 0, lookups: 0, last: 0 };
    return vm;
  }
  const wlMeaning = (w) => (vm?.videoId === currentVideo ? vm.meanings.get(w)?.m : '') || bankEntry(w)?.m || '';
  // 先讀學習資料庫裡存過的（每個字只讀一次）
  function ensureMeanings(words) {
    const store = videoMeanings();
    const fresh = words.filter((w) => !store.reading.has(w));
    fresh.forEach((w) => store.reading.add(w));
    for (const part of W.chunks(fresh, 1000)) {
      send({ type: 'wordlist.meanings', words: part }, (r) => {
        part.forEach((w) => store.loaded.add(w)); // 讀完才算：讀取途中不會搶先去查
        for (const [w, rows] of Object.entries(r?.meanings || {})) {
          const picked = W.pickMeaning(rows, provider(), cfg.fallback);
          if (picked && !store.meanings.has(w)) store.meanings.set(w, picked);
        }
        if (vm === store) renderPanel();
      });
    }
  }
  // 自動查意思：面板看得到的那幾列先查，其他的等整份字幕翻完；最多同時 LOOKUP_PARALLEL 批、每部影片最多 W.LOOKUP_MAX 批，不和字幕翻譯搶。
  // 已經熟悉的不查。超過上限的，點開那一列才查（lookupOne）。
  let lookupTimer = null, lookupWaits = false;
  // 眼前幾句或整份字幕翻好了：在等的分析、自動查義馬上接著做，不必等下一次檢查
  function linesReady() {
    analysis?.next?.();
    if (lookupWaits) scheduleLookups(0);
  }
  function scheduleLookups(delay = 400) {
    clearTimeout(lookupTimer);
    lookupTimer = setTimeout(autoLookup, delay);
  }
  function autoLookup() {
    lookupWaits = false;
    const later = (ms) => { scheduleLookups(ms); lookupWaits = true; };
    if (blocked() || !panel?.isConnected || wl?.videoId !== currentVideo) return;
    const store = videoMeanings(), tr = ownTrack();
    if (store.busy >= (T.isClaudeProvider(provider()) ? LOOKUP_PARALLEL : 1) || store.lookups >= W.LOOKUP_MAX) return;
    if (!tr && !wl.partial && cfg.sentenceMode) { scheduleLookups(1000); return; }
    const wait = wl.partial ? store.last + LOOKUP_PAUSE_MS - Date.now() : 0;
    if (wait > 0) { scheduleLookups(wait); return; }
    if ((tr && !tr.state) || (!wl.partial && wlCues?.draft)) { later(1000); return; }
    const pos = tr ? C.indexAt(tr.cues, playPosition()) : 0, claude = T.isClaudeProvider(provider());
    if (!claude && tr?.state.slice(pos, pos + NEAR_LINES).some((v) => v < 2)) { later(1000); return; } // 眼前幾句的字幕先翻；Claude 可以同時做，不必等
    const need = (e) => store.loaded.has(e.w) && !store.asked.has(e.w) && !wlMeaning(e.w) && stateOf(e.w) !== 'ok';
    const visible = ui.list.slice(ui.from, ui.to).some(need);
    const idle = !tr || !tr.state.some((v) => v < 2);
    if (!visible && (!idle || analysis?.busy)) { if (wl.entries.some(need)) later(3000); return; }
    const from = visible ? ui.from : 0;
    const words = [...new Set([...ui.list.slice(from), ...wl.entries].filter(need).map((e) => e.w))];
    if (!words.length) return;
    // 一批查不完時，最先看到的那幾列自己一小批，早一點回來；不算在上限裡
    const quick = claude && tr?.fresh >= T.CUE_PLANS[tr.provider].items && visible && !store.last && words.length > W.LOOKUP_BATCH ? ui.list.slice(ui.from, ui.to).filter(need).length : 0;
    const batch = words.slice(0, Math.min(quick || W.LOOKUP_BATCH, W.LOOKUP_BATCH));
    if (!quick) store.lookups++;
    store.last = Date.now();
    lookupMeanings(batch, () => scheduleLookups(0));
    if (!wl.partial) autoLookup(); // 還有要查的：同時再送一批
  }
  function lookupOne({ w }) {
    const store = videoMeanings();
    if (!blocked() && !wlMeaning(w) && !(store.asked.has(w) && store.busy)) lookupMeanings([w]);
  }
  function lookupMeanings(words, next) {
    const store = videoMeanings();
    words.forEach((w) => store.asked.add(w));
    store.busy++;
    lookupWords(words, '', (res) => {
      store.busy--;
      const save = [];
      if (res?.ok && res.items?.length === words.length) {
        words.forEach((w, i) => {
          const m = M.gloss(res.items[i]).trim().slice(0, 512);
          const via = res.vias?.[i] || res.via;
          if (!m || m.toLowerCase() === w || !M.provider.includes(via)) return;
          // 整片分析可能在一般查義送出後先回來。通用詞義可快取，但不能蓋掉本片的語境詞義。
          if (vm !== store || !analysis?.terms.has(w)) store.meanings.set(w, { m, provider: via });
          save.push({ w, m, provider: via });
        });
      } else store.lookups = Math.max(store.lookups, W.LOOKUP_MAX); // 查詢失敗（額度、沒連線）：這部影片不再自動查
      if (save.length) send({ type: 'wordlist.saveMeanings', items: save });
      if (vm !== store) return;
      if (res?.notice) setNote(res.notice, true);
      renderPanel();
      next?.();
    });
    if (vm === store) { panel.dataset.busy = String(store.busy); panel.dataset.lookups = String(store.lookups); }
  }

  // draft：字幕還是暫用的那一份（見 startTrack），確定後會用正式的再整理一次
  function buildWordList(videoId, cues, draft = false) {
    if (!S.isVideoId(videoId) || videoId !== currentVideo) return;
    wlCues = { videoId, cues, draft };
    if (!dataLoaded) return; // 單字資料到了會再呼叫一次
    if (!draft) startAnalysis();
    wl = { key: memoId(), videoId, entries: compileWords(cues) }; // 面板關著也整理：收件匣要用；意思等面板開著才查
    renderPanel();
    markSuggestions();
    if (!draft) { saveIndex(); patterns.setCues(videoId, cues); }
  }

  // ---------- Claude 整片分析：找內建清單沒有的片語和值得學的字 ----------
  // 10 分鐘一段，從正在看的那段開始，同時 ANALYSIS_PARALLEL 段；等眼前幾句翻好才開始。每段的結果存起來，再開同一部影片不再花錢。
  function startAnalysis() {
    if (cfg.suggest !== 'claude' || !T.isClaudeProvider(provider())) { if (analysis) phraseIndex = null; analysis = null; return; }
    const { videoId, cues } = wlCues;
    const model = cfg.claudeModel;
    const key = [videoId, model, cfg.target, T.PHRASE_PROMPT].join('|');
    if (analysis?.key === key) return;
    const run = analysis = { key, videoId, terms: new Map(), done: 0, total: 0, busy: true };
    const chunks = new Map();
    cues.forEach((c, id) => {
      if (c.marker || !(c.start >= 0)) return;
      const n = Math.floor(c.start / CHUNK_SECONDS);
      if (!chunks.has(n)) chunks.set(n, []);
      chunks.get(n).push({ id, text: c.text });
    });
    run.total = chunks.size;
    const add = (items) => {
      const store = videoMeanings();
      for (const x of items) {
        if (run.terms.has(x.w) || W.isFiller(x.w)) continue;
        run.terms.set(x.w, x);
        store.meanings.set(x.w, { m: x.zh, provider: x.via }); // 依這部影片的句子給的意思，比不看句子查到的準
      }
      run.done++;
    };
    const show = () => {
      phraseIndex = null;
      if (wl && !wl.partial) wl.entries = compileWords(cues);
      refreshViews();
    };
    let timer = null;
    const next = () => {
      if (analysis !== run || !run.busy) return;
      clearTimeout(timer);
      if (!chunks.size) { if (!run.running) { run.busy = false; renderPanel(); saveIndex(); scheduleLookups(0); } return; }
      if (run.running >= ANALYSIS_PARALLEL) return;
      const tr = ownTrack();
      const pos = tr?.state ? C.indexAt(tr.cues, playPosition()) : 0;
      if (tr?.state && tr.state.slice(pos, pos + NEAR_LINES).some((s) => s < 2)) { timer = setTimeout(next, 1000); return; }
      const at = Math.floor(playPosition() / CHUNK_SECONDS);
      const n = [...chunks.keys()].sort((x, y) => (x < at) - (y < at) || x - y)[0];
      const lines = chunks.get(n);
      chunks.delete(n);
      run.running = (run.running || 0) + 1;
      const found = [];
      for (const l of lines) for (const x of matchPhrases(l.text)) if (stateOf(x.w) === 'new' && !found.some((f) => f.w === x.w)) found.push({ line: l.id, w: x.w });
      const skip = Object.keys(levels).filter((w) => w.includes(' ') && stateOf(w) === 'ok');
      send({ type: 'phrases.analyze', provider: provider(), target: cfg.target, lines, candidates: found, skip, minutes: Math.ceil((cues[lines.at(-1).id].start - cues[lines[0].id].start + 5) / 60) }, (r) => {
        run.running--;
        if (analysis !== run) return;
        if (!r?.ok) { // 分析只是加分：失敗就停，內建清單的建議照舊；下次開影片再試沒做完的段
          run.busy = false;
          chunks.clear();
          run.error = r?.error || '沒有回應';
          setNote('Claude 片語分析沒完成：' + run.error);
          renderPanel();
          return;
        }
        // 模型的結果逐項核對：字幕裡找不到、原形對不上的丟掉
        const items = r.items.flatMap((x) => {
          const w = x.base.trim().toLowerCase().replace(/’/g, "'");
          const phrase = w.includes(' ');
          if (!/^[a-z'-]+( [a-z'-]+)*$/.test(w) || w.length > 80 || (x.kind === 'word') === phrase || !P.locate({ ...x, base: w }, lines)) return [];
          return [{ w: phrase ? w : baseOf(w), kind: !phrase ? 'word' : x.kind === 'phrasal' ? 'sep' : 'verb', zh: x.zh, useful: x.useful, via: r.via }];
        });
        send({ type: 'analysis.save', key, chunk: n, items });
        add(items);
        show();
        next();
      });
      next();
    };
    send({ type: 'analysis.get', key }, (r) => {
      if (analysis !== run) return;
      for (const [n, items] of Object.entries(r?.chunks || {})) if (chunks.delete(Number(n))) add(items);
      if (run.done) show();
      run.next = next; // 讀完已存的分析，才讓字幕翻譯完成的通知喚醒它，避免重送
      next();
    });
  }

  // ---------- 一次標好幾個字（⇧W）：面板只列還沒分類的，單字、片語一起，點選後一起標 ----------
  // 影片先暫停，關掉後繼續。面板看不到時（全螢幕、劇院模式、面板關著、捲到別處）暫時疊在播放器右邊。
  let multi = null; // { scope: 'line'｜'video', selected: Set, resume, docked, videoId }
  function panelVisible() {
    if (!panel?.isConnected || document.fullscreenElement) return false;
    const r = panel.getBoundingClientRect();
    return r.width > 0 && Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) >= Math.min(260, r.height);
  }
  function openMulti() {
    const p = player();
    if (multi || practice || !p || !bar || !panel) return;
    const held = cardHold; // 學習卡暫停的影片改由這裡負責繼續
    closeLookup(false);
    if (marking) setMarking(false);
    const video = p.querySelector('video');
    let resume = null;
    const waiting = hold.take();
    if (video && !video.paused) { resume = video; video.pause(); }
    else if (held?.paused) resume = held;
    else if (waiting?.paused) resume = waiting;
    else if (pausedByHover?.paused) resume = pausedByHover;
    pausedByHover = null;
    multi = { scope: 'line', selected: new Set(), resume, docked: false, videoId: currentVideo };
    if (!panelVisible()) {
      if (panel.isConnected) widenSidebar(0);
      multi.docked = true;
      panel.classList.remove('ytt-stacked');
      panel.classList.add('ytt-docked', 'ytt-dark');
      p.append(panel);
      panel.style.bottom = controlsHeight(p) + 'px';
      applyWidth(cfg.panelWidth);
    }
    if (!shownEntries().length) multi.scope = 'video';
    panelList.scrollTop = 0;
    renderPanel();
    panel.focus({ preventScroll: true });
    updateTools();
  }
  function closeMulti(resume = true) {
    if (!multi) return;
    const m = multi;
    multi = null;
    Object.assign(ui, { filter: 'new', q: '', open: '' });
    if (panel.contains(document.activeElement)) document.activeElement.blur();
    if (m.docked) {
      panel.classList.remove('ytt-docked');
      panel.style.bottom = '';
      panel.classList.toggle('ytt-dark', isDarkTheme());
      panel.remove();
      placePanel();
    }
    renderPanel();
    updateTools();
    if (resume && m.resume?.isConnected && m.resume.paused) m.resume.play().catch(() => {});
  }
  // close：標完就關掉、繼續播放（Enter）
  function applyMulti(state, close = false) {
    const list = listEntries().filter((e) => multi.selected.has(e.w));
    if (!list.length) { toast('還沒有選字'); return; }
    multi.selected.clear();
    mark(list, W.LEVEL[state]);
    if (close) closeMulti();
  }
  function renderMulti(list) {
    const have = new Set(listEntries().filter((e) => stateOf(e.w) === 'new').map((e) => e.w));
    for (const w of multi.selected) if (!have.has(w)) multi.selected.delete(w);
    const n = multi.selected.size;
    ui.all.textContent = list.length && list.every((e) => multi.selected.has(e.w)) ? '取消全選' : '全選';
    ui.all.disabled = !list.length;
    ui.multi.replaceChildren(h('b', { text: `已選 ${n} 個` }), states(`選取的 ${n} 個`, '', (s) => applyMulti(s)));
    ui.multi.querySelectorAll('.ytt-st3 button').forEach((b) => { b.disabled = !n; });
  }

  // ---------- 跟讀練習 ----------
  // 介面、麥克風、錄音、辨識都在擴充功能自己的頁面（practice.html，放在播放器裡的 iframe）：
  // 麥克風權限只給擴充功能、不給 youtube.com，網頁也拿不到錄音。這裡只負責影片：給句子、播放、暫停。
  let practice = null; // { list, i, frame, box, resume, run, zh }
  const practiceCues = () => (ownTrack()?.cues || (wlCues?.videoId === currentVideo && wlCues.cues) || seenCues)
    .filter((c) => !c.marker && !C.isMarker(c.text) && /[A-Za-z]/.test(c.text));
  // from：{ ctx, t, end }；沒給就從目前這一句開始
  function openPractice(from) {
    const p = player();
    if (!p || !bar || !cfg.enabled || !isVideo()) return;
    if (adShowing()) { setNote('廣告結束後再試'); return; }
    const video = p.querySelector('video');
    const waiting = hold.take();
    const resume = practice ? practice.resume : video && (!video.paused || [cardHold, pausedByHover, waiting].includes(video)) ? video : null;
    const at = from || { ctx: lastText, ...sentenceRange(lastText, lastTextTime) };
    const list = practiceCues();
    let i = at.t >= 0 ? C.cueForTime(list, at.t + 0.01) : -1;
    // 那個時間真的有這一句才用整份字幕；否則只練給的這一句
    if (i >= 0 && !(list[i].end > at.t || normLine(list[i].text) === normLine(at.ctx))) i = -1;
    if (i < 0 && !from) i = list.findIndex((c) => c.start >= currentTime()); // 目前在 [Music] 或還沒開始：下一句
    if (i < 0 && !/[A-Za-z]/.test(at.ctx || '')) { setNote('字幕出現後再試'); return; }
    closePractice(false);
    closeLookup(false);
    closeMulti(false);
    if (marking) setMarking(false);
    pausedByHover = null;
    replay.stop();
    video?.pause();
    const frame = h('iframe', { src: chrome.runtime.getURL('practice.html'), allow: 'microphone; autoplay', title: '跟讀練習' });
    const box = h('div', { class: 'ytt-practice' }, frame);
    stopEvents(box, [...STOP_EVENTS, 'wheel']);
    practice = { ...(i >= 0 ? { list, i } : { list: [{ start: at.t ?? -1, end: at.end ?? -1, text: at.ctx }], i: 0 }), frame, box, resume, run: 0, videoId: currentVideo };
    bar.classList.add('ytt-practicing');
    fitBar();
    p.append(box);
    placePractice(p);
    updateTools();
  }
  function closePractice(resume = true) {
    const p = practice;
    if (!p) return;
    practice = null;
    p.box.remove(); // 頁面一拿掉，錄音、麥克風、辨識都跟著結束
    window.speechSynthesis?.cancel();
    if (replay.active) { replay.stop(); player()?.querySelector('video')?.pause(); } // 原句播到一半離開：進入前是暫停的就停著
    bar?.classList.remove('ytt-practicing');
    fitBar();
    updateTools();
    if (resume && p.resume?.isConnected && p.resume.paused) p.resume.play().catch(() => {});
  }
  // 高度依內容，最多到播放器頂端；全螢幕、控制列高度變了就跟著調
  function placePractice(p) {
    if (!practice) return;
    if (practice.box.parentElement !== p) { closePractice(false); return; } // YouTube 換掉了播放器
    const bottom = controlsHeight(p);
    practice.box.style.bottom = bottom + 'px';
    practice.box.style.height = Math.max(120, Math.min(practice.height || 210, p.clientHeight - bottom - 8)) + 'px';
    const cue = practice.list[practice.i];
    const zh = chineseOf(cue.text, cue.start);
    if (zh !== practice.zh && practice.shown) { practice.zh = zh; send({ type: 'practice.zh', zh }); } // 譯文晚一點才到
  }
  function showPractice() {
    const p = practice, cue = p.list[p.i];
    p.run++;
    p.shown = true;
    p.zh = chineseOf(cue.text, cue.start);
    send({ type: 'practice.show', text: cue.text, zh: p.zh, index: p.i + 1, total: p.list.length, prev: p.i > 0, next: p.i < p.list.length - 1, timed: cue.start >= 0, autoplay: true });
  }
  function playPractice({ rate, count }) {
    const p = practice, cue = p.list[p.i], run = ++p.run;
    const live = () => practice === p && p.run === run;
    const report = (done, error) => { if (live()) send({ type: 'practice.played', done, error }); };
    let left = Math.min(5, Math.max(1, Math.round(count) || 1));
    const slow = rate === 0.75 ? 0.75 : 1;
    const after = (done) => {
      if (!live()) return;
      if (done && --left > 0) setTimeout(once, PRACTICE_GAP_MS); else report(done);
    };
    const once = () => {
      if (!live()) return;
      if (cue.start >= 0) { replay.play(player()?.querySelector('video'), cue.start, cue.end, slow, () => report(false, '影片沒辦法自動播放，請再按一次「原句」。'), after); return; }
      const synth = window.speechSynthesis;
      if (!synth) { report(false, '這一句沒有影片時間，這個瀏覽器也沒有英文語音。'); return; }
      const u = new SpeechSynthesisUtterance(cue.text);
      u.lang = 'en-US';
      u.rate = slow;
      u.onend = () => after(true);
      u.onerror = () => report(false, '這一句沒有影片時間，電腦語音也無法播放。');
      synth.speak(u);
    };
    window.speechSynthesis?.cancel();
    once();
  }
  // 跟讀頁面送來的訊息
  function fromPractice(msg) {
    const p = practice;
    if (!p) return;
    const video = player()?.querySelector('video');
    if (msg.type === 'practice.ready') { showPractice(); p.frame.focus(); }
    else if (msg.type === 'practice.height' && msg.h > 0) { p.height = Math.ceil(msg.h); placePractice(player()); }
    else if (msg.type === 'practice.play') playPractice(msg);
    else if (msg.type === 'practice.stop') { p.run++; window.speechSynthesis?.cancel(); replay.stop(); video?.pause(); }
    else if (msg.type === 'practice.go' && p.list[p.i + Math.sign(msg.d)]) { p.i += Math.sign(msg.d); showPractice(); }
    else if (msg.type === 'practice.take') send({ type: 'history.speak', id: p.videoId, title: videoTitle(), t: p.list[p.i].start }, loadWanted);
    else if (msg.type === 'practice.exit') closePractice();
  }
  // ---------- 標記模式（⇧M）：在字幕上連點不懂的字，不開學習卡；再點一次回到原本的狀態 ----------
  let marking = false;
  const original = new Map();  // 這次標記模式裡標成不懂的字 → 原本的級數
  function setMarking(on) {
    marking = !!on;
    original.clear();
    closeLookup();
    bar?.classList.toggle('ytt-marking', marking);
    setNote(marking ? '標記模式已開啟' : '');
    updateTools();
  }
  function toggleMark(entry) {
    const { w } = entry;
    if (!w || w.length > 80 || !/[a-z]/.test(w)) return;
    if (stateOf(w) === 'no') { mark([entry], original.get(w) || 'new'); original.delete(w); return; }
    original.set(w, Object.hasOwn(levels, w) ? levels[w] : 'new');
    mark([entry], W.LEVEL.no);
  }
  function updateTools() {
    if (!toolsEl) return;
    ui?.practice.setAttribute('aria-pressed', String(!!practice));
    const [pickBtn, markBtn] = toolsEl.children;
    pickBtn.setAttribute('aria-pressed', String(!!multi));
    markBtn.setAttribute('aria-pressed', String(marking));
  }
  // 快捷鍵：1～3 標記（學習卡、面板那一列、多選）；⇧W 挑字、⇧M 標記模式、⇧S 跟讀；Ctrl+Z 復原剛才的標記。輸入框裡不作用。
  // 用 capture 先攔下，不讓 YouTube 收到；沒開卡時數字鍵照樣給 YouTube。
  document.addEventListener('keydown', (e) => {
    if (!cfg.enabled || location.pathname !== '/watch' || !bar?.isConnected) return;
    const take = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); };
    const t = e.target, typing = t && (t.isContentEditable || (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && t.type !== 'checkbox'));
    if (e.key === 'Escape') {
      if (practice) return take(closePractice);
      if (multi) return take(closeMulti);
      // 用滑鼠開的學習卡（焦點不在字幕列）：Esc 直接關掉，焦點不移到字上
      if (lookupEl && !typing && !bar.contains(document.activeElement)) return take(closeLookup);
      if (marking && !lookupEl) return take(() => setMarking(false));
    }
    if (typing) return;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && toastEl?.undo && !toastEl.hidden) return take(() => toastEl.undo());
    if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    const state = W.STATES[['1', '2', '3'].indexOf(e.key)];
    const press = (now) => (now === state ? 'new' : state);
    if (multi) {
      if (state) return take(() => applyMulti(state));
      if (e.key === 'Enter' && !document.activeElement?.closest?.('#ytt-panel button')) return take(() => applyMulti('no', true));
    } else if (state && !practice) {
      const row = panel?.isConnected && document.activeElement?.closest?.('#ytt-panel .ytt-row');
      if (row?.dataset.k) return take(() => patterns.press(row.dataset.k, state));
      const entry = row && ui.list.find((x) => x.w === row.dataset.w);
      if (entry) return take(() => mark([entry], W.LEVEL[press(stateOf(entry.w))]));
      if (lookupEl?.entry) return take(() => setFromCard(press(stateOf(lookupEl.entry.w))));
    }
    if (!e.shiftKey) return;
    if (e.code === 'KeyS') take(() => (practice ? closePractice() : openPractice()));
    else if (practice) return;
    else if (e.code === 'KeyW') take(() => (multi ? closeMulti() : openMulti()));
    else if (e.code === 'KeyM') take(() => { if (multi) closeMulti(); setMarking(!marking); });
  }, true);

  // ---------- 單字反查：記下單字庫的字出現在哪些影片 ----------
  // 逐字冒出的字幕（關掉整句顯示、也沒有整份字幕可以對照）
  const rollingMode = () => !cfg.sentenceMode && !ownTrack();
  function recordOcc(items) {
    if (!items.length || !isVideo()) return;
    pendingOcc.push(...items);
    queueMicrotask(flushDb);
  }
  function settleRolling() {
    clearTimeout(rollTimer);
    recordOcc(rolling.settle().map((x) => ({ ...x, end: -1 })));
  }
  function noteBankWords(text) {
    if (!isVideo() || adShowing()) return;
    const { t, end } = sentenceRange(text, lastTextTime);
    const words = wordSpans().map((el, i) => ({ w: el.textContent.toLowerCase().slice(0, 80),
      phrase: el.dataset.phrase && Number(el.dataset.group) === i ? el.dataset.phrase : '' }));
    const hits = new Set(words.flatMap((x) => [x.w, x.phrase]).filter(Boolean));
    if (rollingMode()) {
      recordOcc(rolling.update(words, text, t).map((x) => ({ ...x, end: -1 })));
      clearTimeout(rollTimer);
      rollTimer = setTimeout(settleRolling, ROLL_SETTLE_MS);
    } else recordOcc([...hits].map((w) => ({ w, t, end, ctx: text })));
    for (const form of hits) {
      const w = form.includes(' ') ? form : keyOf(form);
      const entry = !touched.has(w) && bankEntry(w);
      if (!entry) continue;
      touched.add(w);
      if (!(entry.src || []).some((x) => x.v === currentVideo)) pendingTouch.push({ w, form, t });
    }
  }

  function flushTouch() {
    const items = pendingTouch;
    pendingTouch = [];
    if (items.length && isVideo()) send({ type: 'bank.touch', src: { v: currentVideo }, title: videoTitle(), items });
  }

  // 一個字在這句裡的意思：這次查過的 → 學習資料庫裡同一句、同來源的 → 現在查。done({ m, provider } 或 undefined)
  // 同一個字正在查（例如滑鼠停在上面時先查了）就等那一次。sent：真的送出查詢時呼叫
  function meaningInContext(word, context, done, sent) {
    const key = contextKey(word, context), cached = contextMeanings.get(key);
    if (cached) { done(cached); return; }
    if (asking.has(key)) { asking.get(key).push(done); return; }
    const waiting = [done], generation = memoReady;
    asking.set(key, waiting);
    const finish = (result) => { if (asking.get(key) === waiting) asking.delete(key); waiting.forEach((fn) => fn(result)); };
    send({ type: 'meaning.get', w: word }, (r) => {
      if (generation !== memoReady) return;
      const saved = r?.meanings?.find((x) => x.ctx === context && x.provider === provider());
      if (saved) { finish(saved); return; }
      sent?.();
      lookup([word], context, () => finish(meaningFor(word, context)));
    });
  }

  // 這個字出現過的影片（本機紀錄 DB，最近看的在前）
  function fetchWordVideos(word, done) {
    flushDb();
    send({ type: 'word.videos', w: word }, (res) => {
      const groups = res?.ok ? res.videos : [];
      groups.forEach((g) => { if (g.title) titles[g.videoId] ||= g.title; });
      done(groups.map((g) => ({ v: g.videoId, t: g.times[0], title: g.title, n: g.times.length, hits: g.hits || g.times.map((t) => ({ t, ctx: g.ctx })) })));
    });
  }

  // 「用到的影片」清單：點了開影片；是目前這部就直接跳到該時間點
  const HITS_SHOWN = 12;         // 一部影片先列幾個出現位置，其他的按一下才列
  function videoList(entry) {
    return h('ul', { class: 'ytt-videos' }, ...entry.src.map((x) => {
      const here = x.v === currentVideo;
      const a = h('a', { href: S.videoUrl(x.v, x.t), target: '_blank', rel: 'noopener noreferrer',
        text: titles[x.v] || x.title || ('影片 ' + x.v), title: here ? '跳到這個時間點' : '在新分頁開啟這部影片' });
      a.addEventListener('click', (e) => {
        if (x.t == null || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        replayAt(x.v, x.t, x.hits?.find((hit) => hit.t === x.t)?.end, 1);
      });
      const li = h('li', { class: here ? 'ytt-current' : '' }, a);
      const hits = (x.hits || [{ t: x.t }]).filter((hit) => hit.t != null && hit.t >= 0);
      const add = (list) => list.map((hit) => {
        const range = here && !(hit.end > hit.t) ? sentenceRange(hit.ctx, hit.t) : hit;
        const buttons = replayControls(x.v, range.t, range.end);
        buttons.title = hit.ctx || '';
        return buttons;
      });
      li.append(...add(hits.slice(0, HITS_SHOWN)));
      if (hits.length > HITS_SHOWN) {
        const more = button(`還有 ${hits.length - HITS_SHOWN} 次`, '列出這部影片裡其他的出現位置', () => more.replaceWith(...add(hits.slice(HITS_SHOWN))), { class: 'ytt-chipbtn' });
        li.append(more);
      }
      return li;
    }));
  }
})();
