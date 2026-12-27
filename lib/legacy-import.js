// 1.5 版以前的資料，只讀：chrome.storage.local 的 bank／known／levels／videos／vw:<影片>，
// 加上 IndexedDB「ytt-history」（看過的影片、翻過的字幕、單字出現位置）。
// 第一次執行新版時轉成學習資料庫的格式一次；原始資料保留不動，也不會再寫入。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTTLegacy = api;
})(globalThis, () => {
  const LOCAL_KEYS = ['videos', 'bank', 'known', 'levels', 'schema'];
  const isLegacyKey = (k, S) => LOCAL_KEYS.includes(k) || k.startsWith(S.VIDEO_PREFIX);

  // 讀 ytt-history 的三個表。這個 DB 不存在時不建立它（中止升級），當成空的。
  function readHistory() {
    const empty = { videos: [], lines: [], occurrences: [] };
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('ytt-history');
      req.onupgradeneeded = () => req.transaction.abort();
      req.onerror = () => (req.error?.name === 'AbortError' ? resolve(empty) : reject(req.error));
      req.onsuccess = () => {
        const db = req.result;
        const names = Object.keys(empty).filter((n) => db.objectStoreNames.contains(n));
        if (!names.length) { db.close(); resolve(empty); return; }
        const tx = db.transaction(names);
        const out = { ...empty };
        for (const n of names) tx.objectStore(n).getAll().onsuccess = (e) => { out[n] = e.target.result; };
        tx.oncomplete = () => { db.close(); resolve(out); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  }

  async function read(S) {
    const area = chrome.storage.local;
    const all = area.getKeys ? await area.getKeys() : Object.keys(await area.get(null)); // getKeys 要 Chrome 130
    const keys = all.filter((k) => isLegacyKey(k, S));
    return { local: keys.length ? await area.get(keys) : {}, history: await readHistory() };
  }

  const list = (v) => (Array.isArray(v) ? v : []);
  const entries = (v) => Object.entries(v && typeof v === 'object' ? v : {});

  // 每個主鍵只留一筆（同一筆資料在多處出現時，以後面、較完整的為準）。
  // 格式不對的那一筆略過、記進 skipped（{ from, raw }），其餘照常轉換；原始資料本來就保留不動。
  function convert({ history, local }, S, M, skipped = []) {
    const { put, meaning, occurrence, subtitle, word, time, key, check, gloss } = M;
    const rows = new Map();
    const v1 = { vocabulary: new Map(), familiarity: new Map() }; // 舊的兩張表，最後合成 terms
    const addV1 = (table, row) => { check(put(table, row), true, M.v1); v1[table].set(row.w, row); };
    function add(change) {
      check(change, true);
      rows.set(JSON.stringify([change.table, ...key(change.table, change.row)]), change);
    }
    const each = (from, items, fn) => {
      for (const item of items) {
        try { fn(item); } catch { skipped.push({ from, raw: String(JSON.stringify(item)).slice(0, 300) }); }
      }
    };
    each('videos', entries(local.videos), ([id, v]) =>
      add(put('videos', { id, title: v.title || '', lang: '', firstAt: v.at || 0, lastAt: v.at || 0, views: 0 })));
    each('ytt-history videos', history.videos, (v) => add(put('videos', v)));
    each('ytt-history lines', history.lines, (l) => {
      add(subtitle(l.videoId, l.src, l.start));
      add(put('translations', { ...l, target: 'zh-TW' }));
    });
    each('bank', list(local.bank).filter((e) => !S.normalizeEntry(e)), () => { throw Error('不是單字庫項目'); });
    each('bank', S.migrateBank(local.bank).bank, (e) => {
      const m = gloss(e.m);
      addV1('vocabulary', { ...e, w: word(e.w), kind: word(e.w).includes(' ') ? 'phrase' : 'word', m });
      if (m) add(meaning(e));
      for (const s of e.src) add(occurrence(e.w, s.v, s.t, e.ctx, -1, s.at));
    });
    each('known', list(local.known), (w) => addV1('familiarity', { w: word(w), level: 'known', at: 0 }));
    each('levels', entries(local.levels), ([w, level]) => addV1('familiarity', { w: word(w), level, at: 0 }));
    for (const [k, rec] of Object.entries(local)) {
      if (!k.startsWith(S.VIDEO_PREFIX)) continue;
      const videoId = k.slice(S.VIDEO_PREFIX.length);
      if (!Array.isArray(rec?.words)) { skipped.push({ from: k, raw: String(JSON.stringify(rec)).slice(0, 300) }); continue; }
      let at = local.videos?.[videoId]?.at || rec.words.length;
      each(k, rec.words, (x) => {
        const m = gloss(x.m);
        const e = { videoId, w: word(x.w), m: m || (x.m ? '' : x.m), ctx: x.ctx || '', t: time(x.t), at: Math.max(0, at--) };
        add(put('videoWords', e));
        if (m) add(meaning(e));
        add(occurrence(e.w, videoId, e.t, e.ctx, -1, e.at));
      });
    }
    each('ytt-history occurrences', history.occurrences, (o) => add(occurrence(o.word, o.videoId, o.t, o.ctx, o.end, o.at)));
    const terms = M.upgradeRows({ vocabulary: [...v1.vocabulary.values()], familiarity: [...v1.familiarity.values()] });
    return [...terms.map((row) => put('terms', row)), ...rows.values()];
  }

  // 原始資料各有幾筆（顯示在設定頁的轉換報告）
  function counts({ history, local }, S) {
    const out = Object.fromEntries(Object.entries(history).map(([k, v]) => [k, v.length]));
    out.bank = list(local.bank).length;
    out.known = list(local.known).length;
    out.vw = Object.entries(local).filter(([k]) => k.startsWith(S.VIDEO_PREFIX)).reduce((n, [, v]) => n + list(v?.words).length, 0);
    return out;
  }

  return { read, convert, counts };
});
