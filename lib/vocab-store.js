// 單字庫項目的純邏輯（收藏、出處影片、1.5 版以前的格式正規化）與影片網址／時間格式。
// 背景程式、內容腳本與 Node 測試都直接載入它。
//
// 單字庫項目：{ w, m, ctx, at, src: [{ v, t, at }] }；src = 用到這個字的影片（新到舊，最多 MAX_SOURCES 筆）。
// VIDEO_PREFIX 是 1.5 版以前每部影片「本片單字」在 chrome.storage.local 的鍵（vw:<影片>），只有轉換舊資料時會讀。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTTStore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const MAX_WORDS_PER_VIDEO = 80;  // 和面板上「本片單字」的上限一致
  const MAX_SOURCES = 20;          // 每個單字最多記幾部影片
  const MAX_CTX = 300;
  const VIDEO_PREFIX = 'vw:';

  const isVideoId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(id);
  const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
  const toTime = (t) => (Number.isFinite(Number(t)) && Number(t) >= 0 ? Math.floor(Number(t)) : null);

  function normalizeSource(s) {
    if (!s || !isVideoId(s.v)) return null;
    const out = { v: s.v, at: Number(s.at) || 0 };
    const t = toTime(s.t);
    if (t != null) out.t = t;
    return out;
  }

  // 舊版（1.2.x）的項目只有 { w, m, ctx, at }，補上 src
  function normalizeEntry(e) {
    if (!e || typeof e.w !== 'string' || !e.w) return null;
    const src = (Array.isArray(e.src) ? e.src : []).map(normalizeSource).filter(Boolean).slice(0, MAX_SOURCES);
    return { w: e.w, m: typeof e.m === 'string' ? e.m : '', ctx: clip(e.ctx, MAX_CTX), at: Number(e.at) || 0, src };
  }

  // 回傳 { bank }；壞掉的項目丟掉，重複的字合併
  function migrateBank(bank) {
    const seen = new Map();
    for (const raw of Array.isArray(bank) ? bank : []) {
      const e = normalizeEntry(raw);
      if (!e) continue;
      if (seen.has(e.w)) e.src.forEach((s) => addSource(seen.get(e.w), s));
      else seen.set(e.w, e);
    }
    return { bank: [...seen.values()] };
  }

  // 把一部影片加到單字的 src：同一部影片只留一筆（保留第一次記到的時間點），最新的放前面
  function addSource(entry, src) {
    const s = normalizeSource(src);
    if (!s) return false;
    if (!s.at) s.at = Date.now();
    const i = entry.src.findIndex((x) => x.v === s.v);
    if (i === 0 && (entry.src[0].t != null || s.t == null)) return false;
    if (i >= 0) {
      const old = entry.src.splice(i, 1)[0];
      if (old.t != null) s.t = old.t;
    }
    entry.src.unshift(s);
    if (entry.src.length > MAX_SOURCES) entry.src.length = MAX_SOURCES;
    return true;
  }

  function videoUrl(id, t) {
    return 'https://www.youtube.com/watch?v=' + encodeURIComponent(id) + (t != null && t > 0 ? '&t=' + Math.floor(t) + 's' : '');
  }

  function formatTime(t) {
    if (t == null) return '';
    const s = Math.floor(t);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
  }

  return { MAX_WORDS_PER_VIDEO, MAX_SOURCES, VIDEO_PREFIX, isVideoId, normalizeEntry, migrateBank, addSource, videoUrl, formatTime };
});
