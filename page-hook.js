// 在 YouTube 頁面本身的環境（MAIN world）執行：
// 1. 播放器開啟字幕時會下載整份字幕軌（/api/timedtext），這裡只「旁聽」那個回應，轉交給內容腳本。
// 2. 影片只有自動產生的字幕、又拿不到字幕軌時（timedtext 需要播放器的 pot token，有時回應是空的），
//    內容腳本會請這裡讀一次 YouTube「字幕記錄」面板用的資料（/youtubei/v1/get_panel），不必打開面板。
//    只送這一個同網域請求、只回傳每段的開始時間與文字。不碰擴充功能的資料，也拿不到 API key。
(() => {
  if (window.__yttHooked) return;
  window.__yttHooked = true;
  const MAX = 5 * 1024 * 1024;
  const isTimedText = (url) => typeof url === 'string' && url.includes('/api/timedtext');
  let last = null;
  const post = (url, body) => {
    if (typeof body !== 'string' || !body || body.length > MAX) return;
    last = { url, body };
    window.postMessage({ source: 'ytt-hook', type: 'timedtext', url, body }, location.origin);
  };
  // 內容腳本比這裡晚載入（document_idle），啟動後會要求重送最後一份字幕
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'ytt-content') return;
    if (e.data.type === 'replay') {
      if (last) window.postMessage({ source: 'ytt-hook', type: 'timedtext', url: last.url, body: last.body }, location.origin);
      if (lastTranscript) window.postMessage(lastTranscript, location.origin);
    }
    if (e.data.type === 'transcript') fetchTranscript(e.data.videoId);
    if (e.data.type === 'player') reportPlayer();
  });

  // 等譯文要不要暫停影片，得知道是不是直播、有沒有英文字幕：讀播放器自己的資料
  function reportPlayer() {
    let r = null;
    try { r = document.getElementById('movie_player')?.getPlayerResponse?.(); } catch (e) { /* 拿不到就不回 */ }
    const videoId = r?.videoDetails?.videoId;
    if (typeof videoId !== 'string') return;
    const tracks = r.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    window.postMessage({ source: 'ytt-hook', type: 'player', videoId, live: r.videoDetails.isLive === true,
      english: Array.isArray(tracks) && tracks.some((t) => /^en/i.test(t?.languageCode || '')) }, location.origin);
  }

  // ---------- 字幕記錄（轉錄稿） ----------
  const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
  const RETRY_MS = [1000, 3000]; // 沒拿到（請求失敗、內容是空的）就再試兩次
  const CFG_WAIT_MS = 10000;     // document_start 時頁面設定（ytcfg）還沒好，最多等這麼久
  const asked = new Set();       // 正在要的影片
  let lastTranscript = null;     // 最後一份拿到的字幕記錄：內容腳本晚載入或換回來時直接重送
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function pageConfig() {
    for (const end = Date.now() + CFG_WAIT_MS; Date.now() < end; await sleep(50)) {
      if (window.ytcfg?.get?.('INNERTUBE_CONTEXT')) return window.ytcfg;
    }
    throw new Error('no ytcfg');
  }
  async function fetchTranscript(videoId, attempt = 0) {
    const pageVideo = new URLSearchParams(location.search).get('v');
    if (typeof videoId !== 'string' || !VIDEO_ID.test(videoId) || videoId !== pageVideo || (!attempt && asked.has(videoId))) return;
    if (lastTranscript?.videoId === videoId) { window.postMessage(lastTranscript, location.origin); return; }
    asked.add(videoId);
    let segments = [];
    try {
      const cfg = await pageConfig();
      // params：{ 149: { 1: videoId, 3: 1 } }（和面板自己送的一樣）
      const inner = [0x0a, videoId.length, ...[...videoId].map((c) => c.charCodeAt(0)), 0x18, 0x01];
      const params = btoa(String.fromCharCode(0xaa, 0x09, inner.length, ...inner));
      const res = await origFetch.call(window, '/youtubei/v1/get_panel?prettyPrint=false', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Youtube-Client-Name': String(cfg.get('INNERTUBE_CONTEXT_CLIENT_NAME') || '1'),
          'X-Youtube-Client-Version': String(cfg.get('INNERTUBE_CLIENT_VERSION') || ''),
          'X-Goog-Visitor-Id': String(cfg.get('VISITOR_DATA') || '')
        },
        body: JSON.stringify({ context: cfg.get('INNERTUBE_CONTEXT'), panelId: 'PAmodern_transcript_view', params })
      });
      if (res.ok) segments = extractSegments(await res.json(), videoId);
    } catch (e) { /* 拿不到就回傳空的，內容腳本會改用畫面上的字幕 */ }
    if (!segments.length && attempt < RETRY_MS.length) {
      setTimeout(() => fetchTranscript(videoId, attempt + 1), RETRY_MS[attempt]);
      return;
    }
    asked.delete(videoId);
    const message = { source: 'ytt-hook', type: 'transcript', videoId, segments };
    if (segments.length) lastTranscript = message;
    window.postMessage(message, location.origin);
  }
  // 面板資料裡每段是 macroMarkersPanelItemViewModel：文字在 transcriptSegmentViewModel，開始時間在 watchEndpoint
  function extractSegments(data, videoId) {
    const out = [];
    const stack = [data];
    while (stack.length && out.length < 5000) {
      const o = stack.pop();
      if (!o || typeof o !== 'object') continue;
      const m = o.macroMarkersPanelItemViewModel;
      if (m) {
        const items = (m.item && m.item.timelineItemViewModel && m.item.timelineItemViewModel.contentItems) || [];
        const text = items.map((c) => (c && c.transcriptSegmentViewModel && c.transcriptSegmentViewModel.simpleText) || '')
          .join(' ').trim();
        const ep = m.onTap && m.onTap.innertubeCommand && m.onTap.innertubeCommand.watchEndpoint;
        const start = ep && Number(ep.startTimeSeconds);
        if (text && ep && ep.videoId === videoId && Number.isFinite(start)) out.push({ start, text: text.slice(0, 2000) });
        continue;
      }
      for (const v of Array.isArray(o) ? o : Object.values(o)) if (v && typeof v === 'object') stack.push(v);
    }
    return out.sort((a, b) => a.start - b.start);
  }

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      const u = String(url);
      if (isTimedText(u)) {
        this.addEventListener('load', () => {
          try {
            if (this.status === 200 && (this.responseType === '' || this.responseType === 'text')) post(u, this.responseText);
          } catch (e) { /* 忽略 */ }
        });
      }
    } catch (e) { /* 忽略 */ }
    return origOpen.apply(this, arguments);
  };

  const origFetch = window.fetch;
  window.fetch = function (input) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : input && input.url;
      if (isTimedText(url)) {
        p.then((r) => { if (r.ok) r.clone().text().then((t) => post(url, t), () => {}); }, () => {});
      }
    } catch (e) { /* 忽略 */ }
    return p;
  };
})();
