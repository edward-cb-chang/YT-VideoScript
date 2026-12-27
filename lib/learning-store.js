// 學習資料的主要儲存：擴充功能自己的 IndexedDB「ytt-learning」（結構 2，各表見 lib/learning.js）。
// 1.6 以前用的是「ytt-learning-cache」（結構 1）：第一次執行時整份讀出來轉換、逐筆核對後寫進新的，舊的那個原封不動，
// 所以轉換中途出錯可以重來，真的要退回舊版時資料也還在。
// 不需要本機橋接程式。只有擴充功能自己的頁面與背景程式讀得到；所有呼叫由 background.js 排隊執行。
//
// 選用：同步到本機 SQLite（learning.db，經 native messaging）。啟用後每次寫入在同一個 transaction 裡
// 也排進 outbox，sync() 依序送出；SQLite 的 revision 被別的地方改過時，整份讀回、只寫入不同的那幾筆。
// 每次呼叫本機程式都要啟動一個行程（約 0.3 秒），所以 sync() 不佔用背景程式的資料佇列，只有寫回來的那一步（exclusive）才排隊。
//
// meta：
//   primary   { source, at, sourceCounts, counts }  已經是主要儲存（第一次執行時轉換過舊資料）
//   active    true＝同步到 SQLite（1.5 版的 SQLite 模式也是這個鍵，所以升級後照樣同步）
//   report    { token, file, … }                     SQLite 端認得的 token 與備份檔名
//   revision  上次同步時 SQLite 的 revision
//   patternRevision  上次同步句型時的 revision（句型存在 lib/pattern-store.js，SQLite 端是 patterns 表；舊版橋接程式沒有這張表，句型就先留在瀏覽器）
//   practiceRevision 同上，練習紀錄（lib/practice-log.js，SQLite 端是 practice 表）
//   cleanup   { done, at, filled, emptied, meanings, videoWords, merged }  一次性整理：佔位文字（M.cleanPlaceholders）、詞形合併（M.mergeForms）
//   upgraded  { at, from, to }                       從結構 1 轉換過來時的筆數
// analysis：Claude 整片分析的結果，一部影片一筆。只在這個瀏覽器（重做得出來），不同步、不匯出。
globalThis.createLearningStore = function (native, M, S, legacy, baseOf, { exclusive = (fn) => fn(), pulled = () => {}, patterns = null, practice = null } = {}) {
  const OLD_BRIDGE = '本機橋接程式是舊版，請重新執行「安裝Claude橋接」。同步先暫停，資料都在這個瀏覽器，待送的變更會保留';
  let dbp, checked = false, error = '', running = null;
  // 放在別的資料庫、各自同步的表；舊版橋接程式沒有的那幾張記在 oldBridge，資料先留在瀏覽器
  const sides = [['patterns', patterns, 'patternRevision'], ['practice', practice, 'practiceRevision']].filter(([, s]) => s);
  const oldBridge = new Set();
  const request = (r) => new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  function open() {
    if (!dbp) {
      const req = indexedDB.open('ytt-learning', 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of M.names) {
          const [keyPath, fields] = M.tables[name];
          const store = db.createObjectStore(name, { keyPath });
          for (const k of ['word', 'videoId', 'w']) if (fields[k]) store.createIndex(k, k);
        }
        db.createObjectStore('outbox', { autoIncrement: true });
        db.createObjectStore('meta');
        db.createObjectStore('analysis', { keyPath: 'key' });
      };
      dbp = request(req).catch((e) => { dbp = null; throw e; });
    }
    return dbp;
  }
  async function transaction(names, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, 'readwrite', { durability: 'strict' });
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || Error('寫入中止'));
      try { fn((name) => tx.objectStore(name)); } catch (e) { tx.abort(); reject(e); }
    });
  }
  const store = async (name) => (await open()).transaction(name).objectStore(name);
  const get = async (name, key) => request((await store(name)).get(key));
  async function getMany(name, keys) {
    const s = await store(name);
    return Promise.all(keys.map((k) => request(s.get(k))));
  }
  // 主鍵以 prefix（陣列）開頭的每一筆；一個 prefix 只讀一次
  async function getPrefixed(name, prefixes) {
    const s = await store(name);
    return (await Promise.all(prefixes.map((p) => request(s.getAll(IDBKeyRange.bound(p, [...p, []])))))).flat();
  }
  const all = async (name, index, value) => {
    const s = await store(name);
    return request(index ? s.index(index).getAll(value) : s.getAll());
  };
  // 索引裡以 prefix 開頭的不同值，最多 limit 個（只走索引，不讀整張表）
  const startingWith = async (name, index, prefix, limit) => {
    const s = await store(name), out = [];
    return new Promise((resolve, reject) => {
      const r = s.index(index).openKeyCursor(IDBKeyRange.bound(prefix, prefix + '\uffff'), 'nextunique');
      r.onerror = () => reject(r.error);
      r.onsuccess = () => { if (!r.result || out.push(r.result.key) >= limit) resolve(out); else r.result.continue(); };
    });
  };
  const count = async (name) => request((await store(name)).count());
  const countBy = async (name, index, value) => request((await store(name)).index(index).count(value));
  const syncing = async () => !!await get('meta', 'active');
  const setMeta = (values) => transaction(['meta'], (s) => Object.entries(values).forEach(([k, v]) => s('meta').put(v, k)));
  const rowKey = (table, row) => JSON.stringify([table, ...M.key(table, row)]);
  const readTables = async () => Object.fromEntries(await Promise.all(M.names.map(async (t) => [t, await all(t)])));

  async function call(op, args = {}) {
    const r = await native({ type: 'learning', v: 2, op, ...args }, 15000);
    // 舊版橋接程式不認得 v2 的請求，會直接拒絕、什麼都不寫（它的回應也沒有 schema）
    if (r && !r.ok && r.schema === undefined && r.message === 'bad_request') throw Error(OLD_BRIDGE);
    if (!r?.ok || (op !== 'backup' && r.schema !== 2)) throw Error(r?.message || OLD_BRIDGE);
    return r;
  }

  // 寫入資料表；同步到 SQLite 時同一個 transaction 也排進 outbox（meta 有給的話也一起寫）
  async function write(changes, meta = null) {
    if (!changes.length) { if (meta) await setMeta(meta); return; }
    changes.forEach((c) => M.check(c)); // 格式不對的資料不寫進來，也就不會卡住 SQLite 同步
    const queue = await syncing() ? M.batches(changes) : [];
    await transaction([...(queue.length ? ['outbox'] : []), ...(meta ? ['meta'] : []), ...new Set(changes.map((c) => c.table))], (s) => {
      for (const { op, table, row } of changes) {
        if (op === 'clear') s(table).clear();
        else if (op === 'remove') s(table).delete(M.key(table, row));
        else s(table).put(row);
      }
      for (const batch of queue) s('outbox').add(batch);
      for (const [k, v] of Object.entries(meta || {})) s('meta').put(v, k);
    });
  }

  // 用 rows 整份取代資料表，再讀回比對：每個表的筆數與每一筆的內容都要一致
  async function replaceAll(rows, meta = {}, outbox = []) {
    await transaction([...M.names, 'meta'], (s) => {
      for (const table of M.names) {
        s(table).clear();
        for (const row of rows[table]) s(table).put(row);
      }
    });
    const back = await readTables();
    for (const table of M.names) {
      if (back[table].length !== rows[table].length) throw Error('寫入後筆數不符 ' + table);
      const stored = new Map(back[table].map((r) => [rowKey(table, r), JSON.stringify(r)]));
      for (const row of rows[table]) if (stored.get(rowKey(table, row)) !== JSON.stringify(row)) throw Error('寫入後內容不符 ' + table);
    }
    await transaction(['meta', 'outbox'], (s) => {
      for (const batch of outbox) s('outbox').add(batch);
      for (const [k, v] of Object.entries(meta)) s('meta').put(v, k);
    });
  }

  // 讀出結構 1 的資料庫（只讀）；沒有就回傳 null，也不建立它
  function readV1() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('ytt-learning-cache');
      req.onupgradeneeded = () => req.transaction.abort();
      req.onerror = () => (req.error?.name === 'AbortError' ? resolve(null) : reject(req.error));
      req.onsuccess = () => {
        const db = req.result;
        const names = [...M.names.filter((t) => t !== 'terms' && t !== 'tags'), ...Object.keys(M.v1), 'outbox'];
        let tx;
        try { tx = db.transaction([...names, 'meta']); } catch (e) { db.close(); reject(e); return; } // 少了某個資料表：回報，不要一直等
        const out = { meta: {} };
        for (const n of names) tx.objectStore(n).getAll().onsuccess = (e) => { out[n] = e.target.result; };
        for (const k of ['primary', 'active', 'report', 'revision', 'cleanup']) tx.objectStore('meta').get(k).onsuccess = (e) => { out.meta[k] = e.target.result; };
        tx.oncomplete = () => { db.close(); resolve(out); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  }
  // 還沒送到 SQLite 的舊變更 → 新格式。動到單字庫或熟悉度的，改送那個字現在的整筆資料；整張清空過的，先清空再送全部
  function upgradeOutbox(outbox, terms) {
    const old = outbox.flat().filter((c) => M.v1[c.table]);
    const byWord = new Map(terms.map((t) => [t.w, t]));
    const words = old.some((c) => c.op === 'clear') ? [...byWord.keys()] : [...new Set(old.map((c) => c.row.w))];
    return M.batches([
      ...outbox.flat().filter((c) => !M.v1[c.table]),
      ...(old.some((c) => c.op === 'clear') ? [{ op: 'clear', table: 'terms' }] : []),
      ...words.map((w) => M.put('terms', byWord.get(w) || M.newTerm(w)))
    ]);
  }
  async function upgradeV1(old) {
    const rows = Object.fromEntries(M.names.map((t) => [t, old[t] || []]));
    rows.terms = M.upgradeTables(old);
    rows.tags = M.DEFAULT_TAGS;
    const at = Date.now();
    const counts = (r, names) => Object.fromEntries(names.map((t) => [t, r[t].length]));
    const { primary, active, report, revision, cleanup } = old.meta;
    await replaceAll(rows, {
      ...(active ? { active, report, revision } : {}), ...(cleanup ? { cleanup: { ...cleanup, done: false } } : {}),
      upgraded: { at, from: counts(old, [...Object.keys(M.v1), ...M.names.filter((t) => old[t])]), to: counts(rows, M.names) },
      primary: primary || { source: 'sqlite', at }
    }, active ? upgradeOutbox(old.outbox, rows.terms) : []);
    return get('meta', 'primary');
  }

  // 第一次執行：把主要儲存準備好。
  //   有 1.5／1.6 版的 ytt-learning-cache：升版到結構 2。同步中的繼續同步，還沒送出的變更也帶過來。
  //   其他：把舊資料轉換進來並驗證；舊資料原封不動保留。
  // 只有第一次（剛建立主要儲存時）回傳 primary，之後回傳 null。
  async function ready() {
    if (await get('meta', 'primary')) return null;
    const old = await readV1();
    if (old && (old.meta.primary || old.meta.active)) return upgradeV1(old);
    const at = Date.now();
    const snapshot = await legacy.read(S);
    const skipped = []; // 格式不對、沒轉換的舊資料：原始資料還在，設定頁會列出來
    const changes = legacy.convert(snapshot, S, M, skipped);
    const rows = Object.fromEntries(M.names.map((t) => [t, []]));
    for (const c of changes) rows[c.table].push(c.row);
    rows.tags = M.DEFAULT_TAGS;
    const counts = Object.fromEntries(M.names.map((t) => [t, rows[t].length]));
    await replaceAll(rows, { primary: { source: changes.length ? 'legacy' : 'empty', at, sourceCounts: legacy.counts(snapshot, S), counts,
      skippedCount: skipped.length, skipped: skipped.slice(0, 200) } });
    return get('meta', 'primary');
  }

  // 一次性整理：清掉以前存成詞義的佔位文字，再把同一個字的不同詞形合成一筆。資料與「做過了」的記號在同一個 transaction，中途當掉就整個重做；
  // 同步中的話，同樣的變更也排進 outbox 送到 SQLite。從 SQLite 整份讀回後會再檢查一次（那邊可能還有舊的）。
  // 回傳改了幾筆。
  async function cleanup() {
    const last = await get('meta', 'cleanup');
    if (last?.done) return 0;
    const [terms, videoWords, meanings] = await Promise.all(['terms', 'videoWords', 'meanings'].map((t) => all(t)));
    const { changes, counts } = M.cleanPlaceholders({ terms, videoWords, meanings });
    const cleaned = new Map(terms.map((t) => [t.w, t]));
    for (const c of changes) if (c.table === 'terms') cleaned.set(c.row.w, c.row);
    const forms = M.mergeForms([...cleaned.values()], baseOf);
    const merged = forms.filter((c) => c.row.deletedAt >= 0).length;
    const at = Date.now();
    await write([...changes, ...forms], { cleanup: { ...last, ...(changes.length ? { at, ...counts } : {}), ...(merged ? { merged: (last?.merged || 0) + merged } : {}), done: true } });
    return changes.length + forms.length;
  }
  const recheck = async () => ({ ...await get('meta', 'cleanup'), done: false });

  // 讀回 SQLite 的整份資料（分頁），每一筆都檢查格式，筆數要和 info 一致
  async function readRemote(info, names = M.names) {
    const rows = {};
    for (const table of names) {
      rows[table] = [];
      let after = 0;
      while (info.counts[table]) {
        const page = await call('read', { table, after, revision: info.revision });
        for (const row of page.rows) { M.check(M.put(table, row)); rows[table].push(row); }
        if (!(after = page.next)) break;
      }
      if (rows[table].length !== info.counts[table]) throw Error('筆數不符 ' + table);
    }
    return rows;
  }

  // 把 SQLite 讀回來的內容換進來：只寫不同的那幾筆，全部在同一個 transaction。還沒送出去的變更（outbox）比較新，先蓋上去。
  async function adopt(rows, revision) {
    if (!await syncing()) return; // 讀取途中使用者停止同步了
    const [local, outbox, cleanup] = await Promise.all([readTables(), all('outbox'), recheck()]);
    const byKey = (list, t) => new Map(list.map((r) => [rowKey(t, r), r]));
    const want = Object.fromEntries(M.names.map((t) => [t, byKey(rows[t], t)]));
    for (const { op, table, row } of outbox.flat()) {
      if (op === 'clear') want[table].clear();
      else if (op === 'remove') want[table].delete(rowKey(table, row));
      else want[table].set(rowKey(table, row), row);
    }
    await transaction([...M.names, 'meta'], (s) => {
      for (const t of M.names) {
        const have = byKey(local[t], t);
        for (const [k, row] of want[t]) if (JSON.stringify(have.get(k)) !== JSON.stringify(row)) s(t).put(row);
        for (const [k, row] of have) if (!want[t].has(k)) s(t).delete(M.key(t, row));
      }
      s('meta').put(revision, 'revision');
      s('meta').put(cleanup, 'cleanup');
    });
  }

  // 同一時間只有一個。不帶 force：這次背景程式啟動後第一次才做
  function sync(force = false) {
    if (!running && (force || !checked)) {
      checked = true;
      running = push().finally(() => { running = null; });
    }
    return running || Promise.resolve();
  }
  // 等正在進行的同步做完，再把之後排進來的也送完
  // fresh：使用者自己按的，橋接程式可能剛更新過，重新問一次
  const syncNow = async (fresh = false) => { await running; if (fresh) oldBridge.clear(); await sync(true); };
  // 句型、練習紀錄：沒有新的、SQLite 也沒被別人改過，就不必開行程。否則先讀回合併（兩邊都留），再送 SQLite 沒有的
  async function syncSide([name, side, key], run) {
    if (oldBridge.has(name)) return;
    const { token } = await get('meta', 'report');
    const known = await get('meta', 'revision');
    let at = await get('meta', key), send = await side.dirty();
    if (!send.length && at && at === known) return;
    if (!at || at !== known) {
      const info = await call('info', { token });
      if (info.counts[name] === undefined) { oldBridge.add(name); return; }
      const { [name]: remote } = await readRemote(info, [name]);
      at = info.revision;
      send = await run(async () => (await syncing() ? side.mergeRemote(remote) : []));
      if (remote.length) pulled();
    }
    for (const changes of M.batches(send.map((row) => M.put(name, row)))) {
      const ack = await call('apply', { changes, token });
      at = ack.previous === at ? ack.revision : null; // 別人剛好也寫了：下次再讀回合併
      // 自己寫的：其他表記的版本跟著往前，不必為此整份重讀
      for (const k of ['revision', ...sides.map((x) => x[2]).filter((k) => k !== key)]) if (await get('meta', k) === ack.previous) await setMeta({ [k]: ack.revision });
      await run(() => side.clean(changes.map((c) => c.row)));
    }
    await setMeta({ [key]: at });
  }
  const syncSides = async (run = exclusive) => { for (const side of sides) await syncSide(side, run); };
  async function push() {
    try {
      if (!await syncing()) return;
      const { token } = await get('meta', 'report');
      const others = Object.fromEntries(await Promise.all(sides.map(async ([, , k]) => [k, await get('meta', k)])));
      const last = (await request((await store('outbox')).getAllKeys())).at(-1) ?? 0; // 只送現在已經排著的；送的途中新加的留給下一次一起送
      for (;;) {
        let revision = await get('meta', 'revision'), sent = 0;
        // 只有一個寫入者，先進先出。SQLite COMMIT 之後、刪掉 outbox 之前當掉的話，重送同樣的整筆資料也安全。
        for (;;) {
          const outbox = await store('outbox');
          const [keys, batches] = await Promise.all([request(outbox.getAllKeys(IDBKeyRange.upperBound(last), 32)), request(outbox.getAll(IDBKeyRange.upperBound(last), 32))]);
          if (!keys.length) break;
          // 小批次合併送出，但不拆開同一批的確認
          const changes = [];
          let n = 0, size = 0;
          for (const batch of batches) {
            const bytes = new TextEncoder().encode(JSON.stringify(batch)).length;
            if (n && (size + bytes > 60000 || changes.length + batch.length > 500)) break;
            size += bytes;
            changes.push(...batch);
            n++;
          }
          const ack = await call('apply', { changes, token });
          revision = ack.previous === revision ? ack.revision : null;
          for (const k in others) if (others[k] === ack.previous) others[k] = ack.revision; // 是自己寫的，那幾張表沒有變
          sent++;
          await transaction(['outbox', 'meta'], (s) => {
            for (const k of keys.slice(0, n)) s('outbox').delete(k);
            s('meta').put(revision, 'revision');
            for (const k in others) s('meta').put(others[k], k);
          });
        }
        if (sent && revision) break; // 剛寫進去、之前的版本也對得上：沒有別人改過，不必再開一個行程去問
        const info = await call('info', { token });
        if (info.revision === revision) break;
        const rows = await readRemote(info);
        await exclusive(() => adopt(rows, info.revision));
        pulled();
      }
      await syncSides();
      error = '';
    } catch (e) { error = e.message; }
  }

  // 開始同步到 SQLite：先備份 learning.db，兩邊同一主鍵留較新的一筆，把這裡較新或 SQLite 沒有的送過去，
  // 最後整份讀回，確認這裡的每一筆都在 SQLite 裡。
  async function enableSync() {
    if (await syncing()) return status();
    const { token, file } = await call('backup');
    const registered = await call('migrate', { token, parts: 0, count: 0 }); // 讓 SQLite 端認得這個 token
    const remote = await readRemote(registered);
    const local = await readTables();
    const changes = [];
    for (const table of M.names) {
      const theirs = new Map(remote[table].map((r) => [rowKey(table, r), r]));
      for (const row of local[table]) {
        const merged = M.merge(table, row, theirs.get(rowKey(table, row)));
        if (merged) changes.push(M.put(table, merged));
      }
    }
    for (const batch of M.batches(changes)) await call('apply', { changes: batch, token });
    const info = await call('info', { token });
    const merged = await readRemote(info);
    for (const table of M.names) {
      const there = new Set(merged[table].map((r) => rowKey(table, r)));
      if (local[table].some((r) => !there.has(rowKey(table, r)))) throw Error('SQLite 缺少這裡的資料 ' + table);
    }
    await replaceAll(merged, { revision: info.revision, active: true, patternRevision: null, practiceRevision: null, cleanup: await recheck(),
      report: { token, file, pushed: changes.length, counts: info.counts, at: Date.now() } });
    checked = true;
    error = '';
    oldBridge.clear();
    try { await syncSides((fn) => fn()); } catch (e) { error = e.message; } // 已經在資料佇列裡
    return status();
  }

  // 停止同步：資料留在這裡，outbox 清掉。之後再啟用會重新合併。
  async function disableSync() {
    await transaction(['outbox', 'meta'], (s) => { s('outbox').clear(); s('meta').put(false, 'active'); s('meta').put(null, 'patternRevision'); s('meta').put(null, 'practiceRevision'); });
    checked = false;
    error = '';
    return status();
  }

  async function status() {
    return { ok: true, primary: await get('meta', 'primary'), active: await syncing(), pending: await count('outbox'),
      report: await get('meta', 'report'), cleanup: await get('meta', 'cleanup'), upgraded: await get('meta', 'upgraded'), error,
      ...Object.fromEntries(await Promise.all(sides.map(async ([name, side]) => [name, { waiting: (await side.dirty()).length, oldBridge: oldBridge.has(name) }]))) };
  }
  // Claude 整片分析的快取：只留最近的 200 部影片
  async function saveAnalysis(row) {
    await transaction(['analysis'], (s) => s('analysis').put(row));
    if (await count('analysis') <= 200) return; // 每段都會存一次：沒超過就不必整份讀出來
    const rows = await all('analysis');
    await transaction(['analysis'], (s) => rows.sort((a, b) => b.at - a.at).slice(200).forEach((r) => s('analysis').delete(r.key)));
  }
  const dropAnalysis = (keys) => transaction(['analysis'], (s) => keys.forEach((k) => s('analysis').delete(k)));
  return { saveAnalysis, dropAnalysis, readV1, ready, cleanup, get, getMany, getPrefixed, all, startingWith, count, countBy, write, syncing, sync, syncNow, enableSync, disableSync, status, readTables };
};
