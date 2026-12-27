// 句型的儲存：另一個 IndexedDB「ytt-patterns」，主要的 ytt-learning 結構不變，退回 1.9 時照樣打得開（句型留著，回到 1.10 還在）。
//   rows   句型 { k, dirty, row }；row 的欄位見 lib/learning.js 的 patterns。只有 Claude 找到的、標過的、練過的、移除的才有一筆，
//          內建句型沒碰過的由 index 推出來。dirty＝還沒送到 SQLite（沒有開同步，或橋接程式是舊版時就一直留著）
//   index  每部影片出現哪些句型 { id, n, sig, hits: { 鍵: [次數, [[秒, 結束, 原句]…]] } }，從存過的字幕在本機算，可以重做
//   found  請 Claude 找過的影片 { id, at, prompt, n }
//   undo   最近幾次改動之前的樣子 { id, rows: [{ k, before, stamp }] }
globalThis.createPatternStore = function (M) {
  const UNDO_MAX = 30;
  let dbp;
  const request = (r) => new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  function open() {
    if (!dbp) {
      const req = indexedDB.open('ytt-patterns', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('rows', { keyPath: 'k' });
        db.createObjectStore('index', { keyPath: 'id' });
        db.createObjectStore('found', { keyPath: 'id' });
        db.createObjectStore('undo', { keyPath: 'id', autoIncrement: true });
      };
      dbp = request(req).catch((e) => { dbp = null; throw e; });
    }
    return dbp;
  }
  const at = async (name, mode) => (await open()).transaction(name, mode).objectStore(name);
  async function write(name, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(name, 'readwrite', { durability: 'strict' });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || Error('寫入中止'));
      try { fn(tx.objectStore(name)); } catch (e) { tx.abort(); reject(e); }
    });
  }
  const put = (list, dirty = 1) => {
    list.forEach((row) => M.check(M.put('patterns', row))); // 格式不對的不寫進來，也就不會卡住同步
    return write('rows', (s) => { for (const row of list) s.put({ k: row.k, dirty, row }); });
  };
  const records = async () => request((await at('rows')).getAll());
  return {
    all: async () => (await records()).map((r) => r.row),
    get: async (k) => (await request((await at('rows')).get(k)))?.row || null,
    put,
    dirty: async () => (await records()).filter((r) => r.dirty).map((r) => r.row),
    // 送出去的那幾筆：之後沒再改過的才算送完
    clean: async (sent) => {
      const now = new Map((await records()).map((r) => [r.k, r]));
      await put(sent.filter((row) => JSON.stringify(now.get(row.k)?.row) === JSON.stringify(row)), 0);
    },
    // 和 SQLite 讀回來的合併（見 M.mergePattern），兩邊都不會少；回傳還要送過去的
    async mergeRemote(remote) {
      const local = new Map((await records()).map((r) => [r.k, r.row])), theirs = new Map(remote.map((r) => [r.k, r]));
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const merged = [...new Set([...local.keys(), ...theirs.keys()])].map((k) => {
        const a = local.get(k), b = theirs.get(k);
        return a && b ? M.mergePattern(a, b) : a || b;
      });
      const send = merged.filter((row) => !same(row, theirs.get(row.k)));
      await put(merged.filter((row) => same(row, theirs.get(row.k)) && !same(row, local.get(row.k))), 0);
      await put(send, 1);
      return send;
    },
    index: async () => request((await at('index')).getAll()),
    saveIndex: (row) => write('index', (s) => s.put(row)),
    dropIndex: (ids) => write('index', (s) => ids.forEach((id) => s.delete(id))),
    clearIndex: () => write('index', (s) => s.clear()),
    found: async (id) => (await request((await at('found')).get(id))) || null,
    dropFound: (id) => write('found', (s) => s.delete(id)),
    saveFound: (row) => write('found', (s) => s.put(row)),
    async addUndo(rows) {
      const s = await at('undo', 'readwrite');
      const id = await request(s.add({ rows }));
      const keys = await request(s.getAllKeys());
      for (const k of keys.slice(0, Math.max(0, keys.length - UNDO_MAX))) s.delete(k);
      return id;
    },
    async takeUndo(id) {
      const s = await at('undo', 'readwrite');
      const row = await request(s.get(id));
      if (row) await request(s.delete(id));
      return row || null;
    }
  };
};
