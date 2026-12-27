// 練習紀錄與「想練」清單：跟讀錄音、句型練習、存一次想練各一筆，欄位見 lib/learning.js 的 practice；「練習紀錄」頁面要的彙整也在這裡。
// 放在另一個 IndexedDB「ytt-practice」（rows：{ k, dirty, row }），主要的 ytt-learning 結構不變，退回舊版照樣打得開。
// dirty＝還沒送到 SQLite（沒有開同步，或橋接程式是舊版時就一直留著）。背景程式與 Node 測試都直接載入。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTTPractice = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const FORMAT = 'ytt-practice';
  const SAME_MS = 100;  // 標記時單字和出處是同一次寫入、時間相同（舊版兩邊各取一次，差幾毫秒）
  const keyOf = (r) => r.videoId + '|' + r.at + '|' + r.kind;

  // YouTube 網址 → 影片 id；watch、youtu.be、shorts、live、embed，有沒有 https、後面的參數都可以。不是影片網址回傳空字串
  function videoIdOf(text) {
    let u;
    try { const s = String(text || '').trim(); u = new URL(/^[a-z]+:\/\//i.test(s) ? s : 'https://' + s); } catch { return ''; }
    const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, ''), parts = u.pathname.split('/').filter(Boolean);
    const id = host === 'youtu.be' ? parts[0] : host !== 'youtube.com' && host !== 'youtube-nocookie.com' ? ''
      : parts[0] === 'watch' ? u.searchParams.get('v') : ['shorts', 'live', 'embed', 'v'].includes(parts[0]) ? parts[1] : '';
    return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : '';
  }

  // 每部影片：{ id, title, openedAt, opened, want, log: [[時間, 'speak'｜'pattern'｜'word', 影片秒數]] }（log 舊到新；空的＝沒練過）
  // want：在「想練」裡的話是存的時間，否則 0。存了之後有練過（任何一種）就離開想練；只開過影片不算。
  // 標字沒有另外記：單字的出處時間和收藏時間（或最後一次改熟悉度的時間）相同，才算是在那部影片標的。
  // 之後自動加上的出處（字又出現在別部影片）時間對不上，不算。
  function summarize(videos, terms, events) {
    const byId = new Map(videos.map((v) => [v.id, { id: v.id, title: v.title, openedAt: v.lastAt, opened: true, want: 0, log: [] }]));
    const live = events.filter((e) => e.deletedAt < 0);
    for (const e of live) {
      if (e.kind !== 'want') continue;
      if (!byId.has(e.videoId)) byId.set(e.videoId, { id: e.videoId, title: '', openedAt: 0, opened: false, want: 0, log: [] });
      const v = byId.get(e.videoId);
      v.want = Math.max(v.want, e.at);
      v.title ||= e.title;
    }
    for (const e of live) if (e.kind !== 'want') byId.get(e.videoId)?.log.push([e.at, e.kind, e.t]);
    // 語助詞不算標過單字（和單字庫、數量同一個判斷）
    const W = (typeof globalThis !== 'undefined' && globalThis.YTTWordList) || require('./word-list');
    for (const w of terms) {
      if (!(w.deletedAt < 0) || !w.saved || !(w.levelAt >= 0) || w.level === 'new' || W.hidden(w.w, w)) continue;
      for (const s of w.src) {
        if (Math.abs(s.at - w.at) <= SAME_MS || Math.abs(s.at - w.levelAt) <= SAME_MS) byId.get(s.v)?.log.push([s.at, 'word', s.t ?? -1]);
      }
    }
    const out = [...byId.values()];
    for (const v of out) {
      v.log.sort((a, b) => a[0] - b[0]);
      if (v.log.length && v.log[v.log.length - 1][0] >= v.want) v.want = 0;
    }
    return out;
  }

  // 每部有字詞清單的影片：單字、片語各狀態有幾個，和完成比例（熟悉 ÷ 全部）。
  // items 是單字庫頁面併好詞形的字詞（where＝出現在哪些影片的清單、v＝第一次存的影片），一個字在一部影片只算一次。
  // 沒有清單的影片不在結果裡：只拿標過的字算比例會失真。total 是 0 時 percent 是 null。
  function videoStats(items, indexed) {
    const none = () => ({ new: 0, no: 0, mid: 0, ok: 0 });
    const out = new Map([...indexed].map((id) => [id, { word: none(), phrase: none(), total: 0 }]));
    const add = (id, it) => { const s = out.get(id); if (s) { s[it.kind][it.st]++; s.total++; } };
    for (const it of items) {
      for (const id of it.where.keys()) add(id, it);
      if (it.v && !it.where.has(it.v)) add(it.v, it);
    }
    for (const s of out.values()) {
      const ok = s.word.ok + s.phrase.ok;
      s.ratio = s.total ? ok / s.total : -1;
      s.percent = s.total ? Math.floor((ok * 100) / s.total) : null; // 無條件捨去：全部熟悉才會是 100%
    }
    return out;
  }

  function createStore(M) {
    let dbp;
    const request = (r) => new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    function open() {
      if (!dbp) {
        const req = indexedDB.open('ytt-practice', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('rows', { keyPath: 'k' });
        dbp = request(req).catch((e) => { dbp = null; throw e; });
      }
      return dbp;
    }
    const records = async () => request((await open()).transaction('rows').objectStore('rows').getAll());
    const all = async () => (await records()).map((r) => r.row);
    async function put(list, dirty = 1) {
      list.forEach((row) => M.check(M.put('practice', row))); // 格式不對的不寫進來，也就不會卡住同步
      if (!list.length) return;
      const db = await open();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('rows', 'readwrite', { durability: 'strict' });
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || Error('寫入中止'));
        for (const row of list) tx.objectStore('rows').put({ k: keyOf(row), dirty, row });
      });
    }
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const stored = async () => new Map((await records()).map((r) => [r.k, r.row]));
    async function importRows(rows) {
      const have = await stored(), next = new Map();
      for (const row of rows) next.set(keyOf(row), M.mergePractice(row, next.get(keyOf(row))));
      const changed = [...next].flatMap(([k, row]) => (M.mergePractice(row, have.get(k)) === row && !same(row, have.get(k)) ? [row] : []));
      await put(changed);
      return { total: rows.length, written: changed.length };
    }
    return {
      all,
      add: (row) => put([row]),
      // 影片的紀錄（id 是 null＝全部）裡還沒刪掉的鍵；pick 再挑一次
      keysOf: async (id, pick = () => true) => (await records()).filter((r) => r.row.deletedAt < 0 && (id === null || r.row.videoId === id) && pick(r.row)).map((r) => r.k),
      // 加上或拿掉刪除標記；修改時間一定比原本的新，同步時才蓋得過去
      async setDeleted(keys, deleted) {
        const want = new Set(keys), now = Date.now();
        await put((await records()).filter((r) => want.has(r.k)).map(({ row }) => ({ ...row, deletedAt: deleted ? now : -1, updatedAt: Math.max(now, row.updatedAt + 1) })));
      },
      dirty: async () => (await records()).filter((r) => r.dirty).map((r) => r.row),
      // 送出去的那幾筆：之後沒再改過的才算送完
      async clean(sent) {
        const now = await stored();
        await put(sent.filter((row) => same(now.get(keyOf(row)), row)), 0);
      },
      // 和 SQLite 讀回來的合併，兩邊都不會少；回傳還要送過去的
      async mergeRemote(remote) {
        const local = await stored(), theirs = new Map(remote.map((r) => [keyOf(r), r]));
        const merged = [...new Set([...local.keys(), ...theirs.keys()])].map((k) => (local.has(k) && theirs.has(k) ? M.mergePractice(local.get(k), theirs.get(k)) : local.get(k) || theirs.get(k)));
        const send = merged.filter((row) => !same(row, theirs.get(keyOf(row))));
        await put(merged.filter((row) => same(row, theirs.get(keyOf(row))) && !same(row, local.get(keyOf(row)))), 0);
        await put(send, 1);
        return send;
      },
      // 匯出、匯入：放在學習資料檔案裡自己的欄位，舊版匯入時會略過
      exportData: async () => ({ format: FORMAT, version: 1, rows: await all() }),
      // 任何一筆格式不對就整份不匯入（在寫入任何東西之前呼叫）
      checkImport(data) {
        if (data === undefined) return [];
        if (data?.format !== FORMAT || data.version !== 1 || !Array.isArray(data.rows)) throw Error('練習紀錄的格式不對，沒有匯入任何資料');
        data.rows.forEach((row, i) => {
          try { M.check(M.put('practice', row)); } catch { throw Error(`practice 第 ${i + 1} 筆格式不對，沒有匯入任何資料`); }
        });
        return data.rows;
      },
      importRows
    };
  }

  return { videoIdOf, summarize, videoStats, createStore };
});
