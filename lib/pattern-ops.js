// 句型的資料操作（背景程式執行）。ops 給影片頁與擴充功能頁面；admin 只給擴充功能自己的頁面；scan 不排隊，在旁邊慢慢算。
// 找句型一律在本機：內建表加上 Claude 找到過的，對每部影片存過的字幕比一次，結果記在 index，字幕行數或句型表變了才重算。
globalThis.patternOperations = function (store, learning, { M, S, P, L, notify = () => {}, prompt = 0, pause = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const RULES = 2;               // 比對規則（pattern-core.js）改到會影響結果時加 1，每部影片重算一次
  const EXAMPLES = 5;            // 每部影片每個句型記幾句
  const FORMAT = 'ytt-patterns';
  const builtin = new Map(L.PATTERNS.map((p) => [p.key, p]));
  const live = (r) => r && r.deletedAt < 0;
  const clip = (s, n) => String(s || '').trim().slice(0, n);
  const fresh = (p, origin, now) => ({ k: p.key, frame: p.frame, purpose: p.purpose, zh: clip(p.zh, 80), usage: clip(p.when, 120), difficulty: p.level, origin, level: 'new', levelAt: -1,
    src: [], history: [], tasks: [], at: now, updatedAt: now, deletedAt: -1 });
  const example = (x) => (S.isVideoId(x?.v) && Number(x.t) >= 0 && clip(x.text, 600) ? { v: x.v, t: Number(x.t), end: Number(x.end) >= 0 ? Number(x.end) : -1, text: clip(x.text, 600) } : null);
  function addExamples(row, list) {
    for (const x of list.map(example)) if (x && row.src.length < M.MAX_EXAMPLES && !row.src.some((o) => o.v === x.v && Math.abs(o.t - x.t) < 1)) row.src = [...row.src, x];
    return row;
  }
  // 一個句型的那一筆；還沒有就用內建表的內容開一筆
  async function rowOf(k, now) {
    const row = await store.get(String(k));
    if (row) return { ...row };
    return builtin.has(k) ? fresh(builtin.get(k), 'builtin', now) : null;
  }
  // 先記下原本的樣子再改，之後可以整批復原。修改時間一定比原本的新，才看得出之後有沒有又改過
  async function change(rows, now = Date.now()) {
    const before = await Promise.all(rows.map((r) => store.get(r.k)));
    const next = rows.map((r, i) => ({ ...r, updatedAt: Math.max(now, (before[i]?.updatedAt ?? 0) + 1) }));
    const undo = await store.addUndo(next.map((r, i) => ({ k: r.k, before: before[i], stamp: r.updatedAt })));
    await store.put(next);
    notify();
    return undo;
  }

  // ---------- 每部影片有哪些句型 ----------
  const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
  // 內建表＋Claude 找到的；移除過的不再比
  async function patternSet() {
    const rows = await store.all(), gone = new Set(rows.filter((r) => !live(r)).map((r) => r.k));
    const list = [...L.PATTERNS.map((p) => [p.key, p.frame]), ...rows.filter((r) => live(r) && !builtin.has(r.k)).map((r) => [r.k, r.frame])].filter(([k]) => !gone.has(k)).sort(([a], [b]) => (a < b ? -1 : 1));
    return { sig: RULES + '.' + hash(list.map(([k]) => k).join('\n')), list: list.map(([key, frame]) => ({ key, pattern: P.parse(frame) })) };
  }
  function hitsOf(list, lines) {
    const cues = M.oneCut(lines.map(({ start, end, src }) => ({ start, end, text: src }))); // 換過斷句的影片只比一次
    const out = {};
    for (const h of P.findMany(list, P.stream(cues))) {
      const x = [cues[h.line].start, cues[h.lastLine].end, clip(h.text, 600)], o = (out[h.key] ||= [0, []]);
      if (o[1].some(([t]) => Math.abs(t - x[0]) < 1)) continue; // 同一句重新斷過句，存了兩種寫法
      o[0]++;
      if (o[1].length < EXAMPLES) o[1].push(x);
    }
    return out;
  }
  let running = null, epoch = 0;
  // 一部影片算完就存、讓出時間；中途背景程式關掉，下次從沒算過的接著算。回傳重算了幾部
  function scan() {
    running ||= (async () => {
      const mine = epoch, { sig, list } = await patternSet();
      const videos = (await learning.all('videos')).sort((a, b) => b.lastAt - a.lastAt);
      const old = new Map((await store.index()).map((r) => [r.id, r]));
      let done = 0;
      for (const { id } of videos) {
        const n = await learning.countBy('subtitles', 'videoId', id), have = old.get(id);
        old.delete(id);
        if (have && have.n === n && have.sig === sig) continue;
        if (!n && !have) continue;
        const hits = n ? hitsOf(list, await learning.all('subtitles', 'videoId', id)) : {};
        if (mine !== epoch) return done; // 途中清除了字幕
        await store.saveIndex({ id, n, sig, hits });
        done++;
        await pause(0);
      }
      if (old.size) await store.dropIndex([...old.keys()]);
      if (done) notify();
      return done;
    })().finally(() => { running = null; });
    return running;
  }
  // 一個句型出現過的影片，最近看過的在前。Claude 找到時記下的例句也算
  async function seen(k) {
    const row = await store.get(k), byVideo = new Map();
    for (const r of await store.index()) if (r.hits[k]) byVideo.set(r.id, { v: r.id, n: r.hits[k][0], hits: [...r.hits[k][1]] });
    for (const x of row?.src || []) {
      const g = byVideo.get(x.v) || byVideo.set(x.v, { v: x.v, n: 0, hits: [] }).get(x.v);
      if (!g.hits.some(([t, end]) => Math.abs(t - x.t) < 1 || (x.t >= t && x.t <= end))) { g.hits.push([x.t, x.end, x.text]); g.n++; }
    }
    const list = [...byVideo.values()], videos = await learning.getMany('videos', list.map((g) => [g.v]));
    return list.map((g, i) => ({ ...g, hits: g.hits.sort((a, b) => a[0] - b[0]), title: videos[i]?.title || '', lastAt: videos[i]?.lastAt || 0 })).sort((a, b) => b.lastAt - a.lastAt);
  }

  const LEVELS = ['1', '3', 'known', 'new'];
  const brief = (r) => ({ k: r.k, frame: r.frame, purpose: r.purpose, zh: r.zh, when: r.usage, difficulty: r.difficulty, origin: r.origin, level: r.level, at: r.at, removed: !live(r) });
  const ops = {
    // 影片頁：每個句型的狀態、Claude 找到過的句型、這部影片請 Claude 找到過幾個。1.10.0 把空的回應也記成找過了（n 是 0），當成沒找過
    'patterns.get': async ({ id }) => {
      const rows = await store.all(), found = S.isVideoId(id) ? await store.found(id) : null;
      return { ok: true, found: found?.n && found.prompt === prompt ? { at: found.at, n: found.n } : null,
        rows: rows.map((r) => ({ ...brief(r), src: r.src.filter((x) => x.v === id) })) };
    },
    'patterns.seen': async ({ k }) => ({ ok: true, videos: await seen(String(k)) }),
    // items：[{ k, ex }]，ex 是畫面上那一句 { v, t, end, text }
    'patterns.mark': async ({ items, level }) => {
      if (!LEVELS.includes(level)) return { ok: false, error: '不認得的狀態' };
      const now = Date.now(), rows = new Map();
      for (const x of (Array.isArray(items) ? items : []).slice(0, 500)) {
        const row = await rowOf(x?.k, now);
        if (row) rows.set(row.k, addExamples({ ...row, level, levelAt: now, deletedAt: -1 }, x.ex ? [x.ex] : []));
      }
      return { ok: true, marked: rows.size, undo: rows.size ? await change([...rows.values()], now) : null };
    },
    'patterns.undo': async ({ id }) => {
      const last = await store.takeUndo(Number(id));
      if (!last) return { ok: false, error: '已經不能復原了' };
      const now = Date.now(), current = await Promise.all(last.rows.map((r) => store.get(r.k)));
      const back = last.rows.filter((r, i) => current[i]?.updatedAt === r.stamp);
      // 復原也是一次新的改動，修改時間要更新，同步時才不會又被剛才那一版蓋掉。原本沒有這一筆：內建的回到沒標過，Claude 找到的加上刪除標記
      await store.put(back.map((r) => {
        const row = current.find((x) => x.k === r.k), stamp = Math.max(now, r.stamp + 1);
        return r.before ? { ...r.before, levelAt: Math.max(now, r.before.levelAt), updatedAt: stamp } : { ...row, level: 'new', levelAt: now, updatedAt: stamp, deletedAt: builtin.has(r.k) ? -1 : now };
      }));
      notify();
      return { ok: true, restored: back.length, skipped: last.rows.length - back.length };
    },
    // Claude 在這部影片找到、已經對字幕核對過的句型。patterns：[{ frame, purpose, zh, when, level, examples }]。done：整部影片都找完了，n 是這次新的有幾個（再找一次時往上加）；一個都沒有就不記，之後還能再找
    'patterns.found': async ({ id, patterns, done, n }) => {
      if (!S.isVideoId(id) || !Array.isArray(patterns)) return { ok: false };
      const now = Date.now(), rows = [];
      for (const p of patterns.slice(0, 60)) {
        const parsed = P.parse(p?.frame);
        if (parsed.error || parsed.trivial || builtin.has(parsed.key) || !Object.hasOwn(P.PURPOSES, p.purpose) || ![1, 2, 3].includes(p.level)) continue;
        const old = await store.get(parsed.key);
        if (old && !live(old)) continue; // 移除過的不要又跑出來
        const row = addExamples(old ? { ...old } : fresh({ ...p, key: parsed.key, frame: parsed.frame }, 'claude', now), Array.isArray(p.examples) ? p.examples : []);
        if (row.src.length) rows.push({ ...row, updatedAt: Math.max(now, (old?.updatedAt ?? 0) + 1) });
      }
      await store.put(rows);
      const total = done === true ? Math.max(0, Math.round(n) || 0) + ((await store.found(id))?.n || 0) : 0;
      if (total) await store.saveFound({ id, at: now, prompt, n: total });
      if (rows.length || done) notify();
      return { ok: true, saved: rows.length };
    }
  };
  const admin = {
    // 句型庫頁面：全部的那幾筆，加上每部影片出現哪些（句子點開才讀）
    'patterns.list': async () => ({ ok: true, rows: (await store.all()).map((r) => ({ ...brief(r), history: r.history, tasks: r.tasks[0] || null, src: r.src })),
      index: (await store.index()).map((r) => [r.id, Object.entries(r.hits).map(([k, [n]]) => [k, n])]) }),
    'patterns.remove': async ({ keys }) => {
      const now = Date.now(), rows = (await Promise.all((Array.isArray(keys) ? keys : []).slice(0, 500).map((k) => rowOf(k, now)))).filter(Boolean);
      return { ok: true, removed: rows.length, undo: rows.length ? await change(rows.map((r) => ({ ...r, level: 'new', levelAt: now, deletedAt: now })), now) : null };
    },
    'patterns.restore': async ({ keys }) => {
      const now = Date.now(), rows = (await Promise.all((Array.isArray(keys) ? keys : []).slice(0, 500).map((k) => store.get(k)))).filter((r) => r && !live(r));
      return { ok: true, restored: rows.length, undo: rows.length ? await change(rows.map((r) => ({ ...r, levelAt: now, deletedAt: -1 })), now) : null };
    },
    // 練了一題：記下結果。step：swap｜situation｜own（不能叫 type，那是訊息本身的名稱）。狀態不會自己變
    'patterns.log': async ({ k, step, result }) => {
      const now = Date.now(), row = await rowOf(k, now);
      if (!row) return { ok: false, error: '找不到這個句型' };
      const next = { ...row, history: [...row.history, { type: step, result, at: now }].slice(-M.MAX_PRACTICE), updatedAt: Math.max(now, row.updatedAt + 1) };
      await store.put([next]);
      return { ok: true, history: next.history };
    },
    // Claude 出的題跟句型一起存，下次不用再出
    'patterns.saveTasks': async ({ k, tasks, ex }) => {
      const now = Date.now(), row = await rowOf(k, now);
      if (!row) return { ok: false, error: '找不到這個句型' };
      await store.put([addExamples({ ...row, tasks: [tasks], updatedAt: Math.max(now, row.updatedAt + 1) }, ex ? [ex] : [])]);
      return { ok: true };
    }
  };

  // ---------- 匯出、匯入：放在學習資料檔案裡自己的欄位，1.9 匯入時會略過 ----------
  const exportData = async () => ({ format: FORMAT, version: 1, rows: await store.all() });
  // 先檢查：任何一筆格式不對就整份不匯入（在寫入任何東西之前呼叫）
  function checkImport(data) {
    if (data === undefined) return [];
    if (data?.format !== FORMAT || data.version !== 1 || !Array.isArray(data.rows)) throw Error('句型資料的格式不對，沒有匯入任何資料');
    data.rows.forEach((row, i) => {
      let ok = false;
      try { M.check(M.put('patterns', row)); const p = P.parse(row.frame); ok = !p.error && p.key === row.k; } catch { /* 下面回報 */ }
      if (!ok) throw Error(`patterns 第 ${i + 1} 筆格式不對，沒有匯入任何資料`);
    });
    return data.rows;
  }
  async function importRows(rows) {
    const next = new Map();
    for (const row of rows) next.set(row.k, M.mergePattern(row, next.get(row.k) || await store.get(row.k)));
    const changed = [];
    for (const row of next.values()) if (JSON.stringify(row) !== JSON.stringify(await store.get(row.k))) changed.push(row);
    await store.put(changed);
    if (changed.length) notify();
    return { total: rows.length, written: changed.length };
  }
  return { ops, admin, scan, seen, exportData, checkImport, importRows, clearIndex: () => { epoch++; return store.clearIndex(); },
    // 移除一部影片：這部影片的索引和「請 Claude 找過」拿掉，句型本身留著。復原時放回「找過」，索引之後重算
    foundIn: (id) => store.found(id),
    forgetVideo: async (id) => { epoch++; await store.dropIndex([id]); await store.dropFound(id); notify(); },
    recallVideo: async (found) => { if (found) await store.saveFound(found); notify(); } };
};
