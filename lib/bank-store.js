// 單字庫頁面用的輔助資料，放在另一個 IndexedDB「ytt-bank」：
//   index    每部影片的字詞清單 { id, at, cut, items: [[字, 次數, 秒]] }，可以從已存的字幕重做
//   undo     最近幾次改動之前的樣子 { id, at, rows: [{ w, before, stamp }] }；移除影片的那一筆是 { id, at, rows: [], video }，video 是拿掉的全部資料
//   backups  一次性更新之前的整張單字表 { id, at, reason, terms, undo }；undo 同上，讓整個更新可以復原
// 不同步到 SQLite、不匯出。和主要的 ytt-learning 分開，所以那邊的版本不變，退回舊版插件時照樣打得開。
globalThis.createBankStore = function () {
  const UNDO_MAX = 30, BACKUP_MAX = 3;
  let dbp;
  const request = (r) => new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  function open() {
    if (!dbp) {
      const req = indexedDB.open('ytt-bank', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('index', { keyPath: 'id' });
        req.result.createObjectStore('undo', { keyPath: 'id', autoIncrement: true });
        req.result.createObjectStore('backups', { keyPath: 'id', autoIncrement: true });
      };
      dbp = request(req).catch((e) => { dbp = null; throw e; });
    }
    return dbp;
  }
  const at = async (name, mode) => (await open()).transaction(name, mode).objectStore(name);
  // 寫入後只留最新的 max 筆
  async function add(name, row, max) {
    const s = await at(name, 'readwrite');
    const id = await request(s.add(row));
    const keys = await request(s.getAllKeys());
    for (const k of keys.slice(0, Math.max(0, keys.length - max))) s.delete(k);
    return id;
  }
  return {
    index: async () => request((await at('index')).getAll()),
    indexOf: async (id) => request((await at('index')).get(id)),
    saveIndex: async (row) => request((await at('index', 'readwrite')).put(row)),
    clearIndex: async () => request((await at('index', 'readwrite')).clear()),
    dropIndex: async (id) => request((await at('index', 'readwrite')).delete(id)),
    addVideoUndo: (video) => add('undo', { at: Date.now(), rows: [], video }, UNDO_MAX),
    addUndo: (rows) => add('undo', { at: Date.now(), rows }, UNDO_MAX),
    takeUndo: async (id) => {
      const s = await at('undo', 'readwrite');
      const row = await request(s.get(id));
      if (row) await request(s.delete(id));
      return row || null;
    },
    addBackup: (row) => add('backups', { at: Date.now(), ...row }, BACKUP_MAX),
    backup: async (id) => (id == null ? null : request((await at('backups')).get(id)))
  };
};
