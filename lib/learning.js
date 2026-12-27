// Shared wire schema (v2). Only these tables, columns and mutations cross the bridge.
// 結構 2：以前分開的「單字庫」（vocabulary）與「熟悉度」（familiarity）合成一張 terms，每個字一筆，加上標籤、看過的詞形、
// 修改時間（updatedAt）與刪除標記（deletedAt）。舊的兩張表只讀（v1），轉換後原封不動保留一版。
(function (root, factory) {
  const model = factory();
  if (typeof module === 'object') module.exports = model;
  else root.YTTLearning = model;
})(globalThis, () => {
  // 只有 1～4 級在字幕上有底線。new／known／ignore 是舊版的狀態，資料照樣保留，畫面上都視為「沒標註」。
  const levels = { new: '未標註', 1: '1 陌生', 2: '2 模糊', 3: '3 熟悉', 4: '4 掌握', known: '已會（不標註）', ignore: '忽略（不標註）' };
  const provider = ['google', 'browser', 'claude', 'claude_cli'];
  const tables = {
    videos: [['id'], { id: 'id', title: 300, lang: 32, firstAt: 'number', lastAt: 'number', views: 'number' }],
    subtitles: [['videoId', 'start', 'src'], { videoId: 'id', start: 'number', end: 'number', src: 2048 }],
    translations: [['videoId', 'provider', 'target', 'src'], { videoId: 'id', provider, target: 24, src: 2048, zh: 4096, start: 'number', at: 'number' }],
    // level／levelAt：熟悉度與它的修改時間（-1＝沒說過）；saved：有沒有收進單字庫，at 是收藏時間（-1＝沒收藏）
    terms: [['w'], { w: 'word', kind: ['word', 'phrase'], forms: 'words', level: Object.keys(levels), levelAt: 'number', saved: 'flag', tags: 'tags',
      m: 512, ctx: 2048, at: 'number', src: 'sources', updatedAt: 'number', deletedAt: 'number' }],
    tags: [['id'], { id: 'tag', name: 20, sort: 'number', updatedAt: 'number', deletedAt: 'number' }],
    meanings: [['w', 'ctx', 'provider'], { w: 'word', ctx: 2048, provider: [...provider, 'legacy'], m: 512, at: 'number' }],
    videoWords: [['videoId','w'], { videoId: 'id', w: 'word', m: 512, ctx: 2048, t: 'number', at: 'number' }],
    occurrences: [['word','videoId','t'], { word: 'word', videoId: 'id', t: 'number', end: 'number', ctx: 2048, at: 'number' }],
    // 1.10 加的句型。瀏覽器裡放在另一個資料庫（lib/pattern-store.js），SQLite 裡是多出來的一張表，結構版本不變，舊版兩邊都照樣打得開。
    // usage：什麼時候用；src：例句；history：練習紀錄；tasks：Claude 出過的題（空陣列＝還沒有）
    patterns: [['k'], { k: 200, frame: 120, purpose: 20, zh: 80, usage: 120, difficulty: 'number', origin: ['builtin', 'claude'], level: Object.keys(levels), levelAt: 'number',
      src: 'examples', history: 'practice', tasks: 'tasks', at: 'number', updatedAt: 'number', deletedAt: 'number' }],
    // 1.11 之後加的練習紀錄，一次一筆（跟讀錄了一次、句型練了一題）。和 patterns 一樣放在另一個資料庫（lib/practice-log.js）。
    // t＝影片裡的秒數（-1＝沒有）；移除影片時加刪除標記，同步時才不會又跑回來。
    // kind 'want'＝存進「想練」（at 是存的時間；title 只有它用，貼網址加入、還沒開過的影片是空的）
    practice: [['videoId','at','kind'], { videoId: 'id', at: 'number', kind: ['speak','pattern','want'], t: 'number', title: 200, updatedAt: 'number', deletedAt: 'number' }]
  };
  const v1 = { // 結構 1 才有的表：只用來讀舊資料與舊的匯出檔
    vocabulary: [['w'], { w: 'word', kind: ['word', 'phrase'], m: 512, ctx: 2048, at: 'number', src: 'sources' }],
    familiarity: [['w'], { w: 'word', level: Object.keys(levels), at: 'number' }]
  };
  const remote = Object.keys(tables);                        // SQLite 裡的表
  const side = ['patterns', 'practice'];                      // 各自放在另一個資料庫的表
  const names = remote.filter((t) => !side.includes(t));     // 主要資料庫 ytt-learning 裡的表
  const MAX_FORMS = 40, MAX_EXAMPLES = 5, MAX_PRACTICE = 30;
  const exact = (x, keys) => Boolean(x) && typeof x === 'object' && Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
  const id = (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{6,20}$/.test(v);
  const number = (v) => Number.isFinite(v) && v >= -1 && v <= Number.MAX_SAFE_INTEGER;
  function valid(type, v) {
    if (type === 'number') return number(v);
    if (type === 'id') return id(v);
    if (type === 'word') return typeof v === 'string' && v.length <= 80 && /[a-z]/.test(v) && v === word(v);
    if (type === 'sources') return Array.isArray(v) && v.length <= 20 && v.every(s => s && id(s.v) &&
      (s.t == null || number(s.t)) && number(s.at) && Object.keys(s).every(k => ['v','t','at'].includes(k)));
    if (type === 'flag') return v === 0 || v === 1;
    if (type === 'tag') return typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v);
    if (type === 'tags') return Array.isArray(v) && v.length <= 20 && v.every(x => valid('tag', x));
    if (type === 'examples') return Array.isArray(v) && v.length <= MAX_EXAMPLES && v.every((x) => exact(x, ['v', 't', 'end', 'text']) && id(x.v) && number(x.t) && number(x.end) && valid(600, x.text));
    if (type === 'practice') return Array.isArray(v) && v.length <= MAX_PRACTICE && v.every((x) => exact(x, ['type', 'result', 'at']) && ['swap', 'situation', 'own'].includes(x.type) && ['good', 'almost', 'retry', 'unsure'].includes(x.result) && number(x.at));
    if (type === 'tasks') return Array.isArray(v) && v.length <= 1 && v.every((x) => exact(x, ['base', 'swaps', 'situations']) && valid(500, x.base) &&
      [[x.swaps, ['kind', 'cue', 'answer']], [x.situations, ['zh', 'answer']]].every(([l, keys]) => Array.isArray(l) && l.length <= 3 && l.every((s) => exact(s, keys) && keys.every((k) => valid(500, s[k])))));
    if (type === 'words') return Array.isArray(v) && v.length <= MAX_FORMS && v.every(x => valid('word', x));
    if (Array.isArray(type)) return type.includes(v);
    return typeof v === 'string' && v.length <= type;
  }
  function check(change, importing = false, schema = tables) {
    if (!change || !Object.hasOwn(schema, change.table)) throw Error('未知資料類型');
    const { op, table, row } = change;
    const [keys, fields] = schema[table];
    if (!importing && op === 'clear' && Object.keys(change).length === 2) return;
    if (Object.keys(change).length !== 3) throw Error('未知欄位');
    const cols = op === 'put' ? Object.keys(fields) : !importing && op === 'remove' ? keys : [];
    if (!cols.length || !row || Object.keys(row).length !== cols.length ||
        !cols.every(k => Object.hasOwn(row,k) && valid(fields[k],row[k]))) throw Error('資料格式錯誤 ' + table);
  }
  const word = w => String(w || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const key = (table,row) => tables[table][0].map(k => row[k]);
  const put = (table,row) => ({ op: 'put', table, row });
  const newTerm = (w) => ({ w: word(w), kind: word(w).includes(' ') ? 'phrase' : 'word', forms: [], level: 'new', levelAt: -1, saved: 0, tags: [],
    m: '', ctx: '', at: -1, src: [], updatedAt: 0, deletedAt: -1 });
  const term = e => put('terms', { ...newTerm(e.w), ...e, w: word(e.w) });
  const time = v => typeof v === 'number' && number(v) ? v : -1;
  const occurrence = (w, videoId, t, ctx, end, at = Date.now()) =>
    put('occurrences', { word: word(w), videoId, t: time(t), end: time(end), ctx: ctx || '', at });
  const meaning = (e, via = 'legacy') => put('meanings', { w: word(e.w), m: e.m, ctx: e.ctx || '', provider: via, at: e.at || 0 });
  // 1.6 以前查不到或還沒查完時，會把畫面上的佔位文字存成詞義。沒有詞義一律存空字串，提示由畫面顯示。
  const PLACEHOLDERS = ['…', '（查不到翻譯）'];
  const gloss = (m) => (typeof m === 'string' && !PLACEHOLDERS.includes(m.trim()) ? m : '');
  // 一個單字庫項目的詞義：從 meanings 表的紀錄挑，同一句的優先，其次不綁句子的，再來是最近查到的
  function pickGloss(entry, rows) {
    const score = (r) => (entry.ctx && r.ctx.startsWith(entry.ctx) ? 2 : r.ctx ? 0 : 1);
    const best = rows.filter((r) => gloss(r.m)).sort((a, b) => score(b) - score(a) || b.at - a.at)[0];
    return best ? best.m : '';
  }
  // 清掉已經存下來的佔位文字：查得到真正的詞義就補上，否則改成空字串。其他欄位（加入時間、出處…）不動，真正的詞義不碰。
  function cleanPlaceholders({ terms, videoWords, meanings }) {
    const changes = [], counts = { filled: 0, emptied: 0, meanings: 0, videoWords: 0 };
    const byWord = new Map();
    for (const r of meanings) {
      if (gloss(r.m)) byWord.set(r.w, [...(byWord.get(r.w) || []), r]);
      else if (r.m) { changes.push({ op: 'remove', table: 'meanings', row: { w: r.w, ctx: r.ctx, provider: r.provider } }); counts.meanings++; }
    }
    for (const [table, rows] of [['terms', terms.filter((t) => t.saved)], ['videoWords', videoWords]]) {
      for (const row of rows) {
        if (gloss(row.m)) continue;
        const m = pickGloss(row, byWord.get(row.w) || []);
        if (m === row.m) continue;
        changes.push(put(table, { ...row, m }));
        counts[table === 'videoWords' ? 'videoWords' : m ? 'filled' : 'emptied']++;
      }
    }
    return { changes, counts };
  }
  const subtitle = (videoId, src, start, end) => put('subtitles', { videoId, src, start: time(start), end: time(end) });

  // 同一部影片換了斷句（插件更新後重看）時，同一段話會有新舊兩種切法。舊資料不刪不改，計算時同一段只算一次。
  // cue：{ start, end, text }。兩句時間重疊、文字也接得起來（一句包含另一句，或前句的結尾就是後句的開頭）才算同一段話
  const TOKENS = /[\p{L}\p{N}'’]+/gu;
  const tokens = (text) => String(text || '').toLowerCase().match(TOKENS) || [];
  // b 開頭有幾個字和 a 的某一段重複：b 整句在 a 裡面，或 a 的結尾就是 b 的開頭
  function repeated(a, b) {
    for (let i = 0; i < a.length; i++) {
      const n = Math.min(a.length - i, b.length);
      if (b.slice(0, n).every((w, k) => w === a[i + k])) return n;
    }
    return 0;
  }
  const overlaps = (a, b) => a.end >= 0 && b.end >= 0 && a.start < b.end && b.start < a.end;
  const sameSpeech = (a, b) => overlaps(a, b) && (repeated(tokens(a.text), tokens(b.text)) > 0 || repeated(tokens(b.text), tokens(a.text)) > 0);
  // 整部影片的字幕列整理成每段話只出現一次（只用來計算，不寫回）
  function oneCut(cues) {
    const out = [];
    for (const cue of [...cues].sort((a, b) => a.start - b.start || b.end - a.end)) {
      const found = [...String(cue.text).matchAll(TOKENS)];
      const before = out.slice(-8).filter((k) => overlaps(k, cue)).flatMap((k) => tokens(k.text));
      const n = repeated(before, found.map((m) => m[0].toLowerCase()));
      if (!n) out.push(cue);
      else if (n < found.length) out.push({ ...cue, text: cue.text.slice(found[n].index) });
    }
    return out;
  }

  // 同一個主鍵有兩筆時，留較新的那筆（匯入與第一次同步共用）。沒有時間欄位的表（字幕）留原有的。
  const STAMP = { videos: 'lastAt', translations: 'at', meanings: 'at', videoWords: 'at', occurrences: 'at', terms: 'updatedAt', tags: 'updatedAt' };
  const newer = (table, incoming, existing) => !existing || (STAMP[table] ? incoming[STAMP[table]] > existing[STAMP[table]] : false);
  // 兩邊都有同一個字：級數看 levelAt、其他欄位看 updatedAt，各留較新的；看過的詞形與出處影片取聯集，詞義不會被空的蓋掉。
  const union = (a, b) => [...new Set([...a, ...b])].slice(0, MAX_FORMS);
  function unionSources(...lists) {
    const byVideo = new Map();
    for (const s of lists.flat()) if (!byVideo.has(s.v)) byVideo.set(s.v, s);
    return [...byVideo.values()].sort((a, b) => b.at - a.at).slice(0, 20);
  }
  function mergeTerm(incoming, existing) {
    const [top, other] = incoming.updatedAt > existing.updatedAt ? [incoming, existing] : [existing, incoming];
    const lv = incoming.levelAt > existing.levelAt ? incoming : existing;
    return { ...top, level: lv.level, levelAt: lv.levelAt, m: gloss(top.m) || gloss(other.m), ctx: top.ctx || other.ctx,
      forms: union(top.forms, other.forms), src: unionSources(top.src, other.src) };
  }
  // 兩邊都有同一個句型：狀態看 levelAt，其他看 updatedAt；練習紀錄與例句取聯集，出過的題不會被空的蓋掉
  function mergePattern(incoming, existing) {
    if (!existing) return incoming;
    const [top, other] = incoming.updatedAt > existing.updatedAt ? [incoming, existing] : [existing, incoming];
    const lv = top.deletedAt >= 0 ? top : incoming.levelAt > existing.levelAt ? incoming : existing; // 移除以後狀態就是空的，不拿舊的回來
    const unique = (list, by) => [...new Map(list.map((x) => [by(x), x])).values()];
    return { ...top, level: lv.level, levelAt: lv.levelAt, tasks: top.tasks.length ? top.tasks : other.tasks,
      src: unique([...other.src, ...top.src], (x) => x.v + '|' + x.t).sort((a, b) => (a.v < b.v ? -1 : a.v > b.v ? 1 : a.t - b.t)).slice(0, MAX_EXAMPLES),
      history: unique([...other.history, ...top.history], (x) => x.at + x.type).sort((a, b) => a.at - b.at).slice(-MAX_PRACTICE) };
  }
  // 練習紀錄寫了就不改，只有刪除標記會變：兩邊都有時留較新的那一筆
  const mergePractice = (incoming, existing) => (!existing || incoming.updatedAt > existing.updatedAt ? incoming : existing);
  // 匯入與第一次同步：incoming 要不要寫進來。回傳要存的那一筆，不必寫就回傳 null
  function merge(table, incoming, existing) {
    if (table !== 'terms' || !existing) return newer(table, incoming, existing) ? incoming : null;
    const row = mergeTerm(incoming, existing);
    return JSON.stringify(row) === JSON.stringify(existing) ? null : row;
  }

  // ---- 結構 1 → 2 ----
  const DEFAULT_TAGS = [['work', '工作'], ['spoken', '口語']].map(([id, name], sort) => ({ id, name, sort, updatedAt: 0, deletedAt: -1 }));
  // 舊的單字庫與熟悉度 → terms：每個字一筆，一對一，不丟、不改任何內容（詞形合併另外做，見 mergeForms）
  const M0 = (at) => Math.max(0, at); // levelAt 的 -1 有別的意思（沒說過）
  function upgradeRows({ vocabulary = [], familiarity = [] }) {
    const rows = new Map();
    const at = (w) => { if (!rows.has(w)) rows.set(w, newTerm(w)); return rows.get(w); };
    for (const v of vocabulary) Object.assign(at(v.w), { saved: 1, m: v.m, ctx: v.ctx, at: v.at, src: v.src, updatedAt: v.at });
    for (const f of familiarity) {
      const row = at(f.w);
      Object.assign(row, { level: f.level, levelAt: M0(f.at), updatedAt: Math.max(row.updatedAt, f.at) });
    }
    return [...rows.values()];
  }
  // 反過來拆開，用來核對轉換前後的內容一模一樣
  const downgradeRows = (terms) => ({
    vocabulary: terms.filter((t) => t.saved).map(({ w, kind, m, ctx, at, src }) => ({ w, kind, m, ctx, at, src })),
    familiarity: terms.filter((t) => t.levelAt >= 0).map((t) => ({ w: t.w, level: t.level, at: t.levelAt }))
  });
  // 轉換一整份舊資料；少一筆、改一個字都丟出錯誤，呼叫端不會寫入
  function upgradeTables(old) {
    const terms = upgradeRows(old);
    const back = downgradeRows(terms);
    const given = { ...old, familiarity: (old.familiarity || []).map((f) => ({ ...f, at: M0(f.at) })) };
    const text = (rows) => rows.map((r) => JSON.stringify(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)))).sort().join('\n');
    for (const t of Object.keys(v1)) if (text(back[t]) !== text(given[t] || [])) throw Error('升版核對不符 ' + t);
    terms.forEach((row) => check(put('terms', row)));
    return terms;
  }

  // 同一個字的不同詞形合成一筆（scrutinized → scrutinize）：級數取最不熟的，出處取聯集。
  // 併掉的那幾筆留著原本的內容，只加上刪除標記，所以隨時還原得回來。base：lib/lemma.js 的 baseOf()。
  // 只合併意思相同的：複數與第三人稱一律合併；-ing、-ed 的意思和原形不同，或當形容詞用（refreshing）就各自一筆。
  // 自己的詞形裡有自己（forms 含 w）＝使用者或詞形修復指定要獨立，不再合併。
  const RANK = ['1', '2', '3', '4', 'known', 'ignore'];
  const parts = (m) => gloss(m).replace(/（[^）]*）/g, '').split(/[、；;，,／/\s]+/).filter(Boolean);
  const stem = (s) => s.replace(/^(已經|已|被|令人|使人)/, '').replace(/(的|了|過)$/, '');
  // 兩個中文意思是不是同一個意思：有一段互相包含，或至少兩個字相同。沒有意思可以比時當成相同
  function sameGloss(a, b) {
    if (!gloss(a) || !gloss(b) || a === b) return true;
    const A = parts(a).map(stem), B = parts(b).map(stem);
    if (A.some((x) => B.some((y) => x && y && (x.includes(y) || y.includes(x))))) return true;
    const other = new Set(B.join(''));
    return [...new Set(A.join(''))].filter((c) => other.has(c)).length >= 2;
  }
  const adjective = (m) => parts(m).length > 0 && parts(m).every((s) => /的$/.test(s) || /^令人/.test(s));
  const alone = (t) => t.forms.includes(t.w);
  // 這個詞形要不要和原形分開記
  const distinct = (form, m, baseMeaning) => !/s$/.test(form) && ((adjective(m) && !adjective(baseMeaning)) || !sameGloss(m, baseMeaning));

  function mergeForms(terms, base, now = Date.now()) {
    const live = new Map(terms.filter((t) => t.deletedAt < 0).map((t) => [t.w, t]));
    const groups = new Map();
    for (const t of live.values()) {
      const b = base(t.w);
      if (b === t.w || alone(t) || distinct(t.w, t.m, live.get(b)?.m)) continue;
      if (!groups.has(b)) groups.set(b, []);
      groups.get(b).push(t);
    }
    const changes = [];
    for (const [w, forms] of groups) {
      const all = [live.get(w), ...forms].filter(Boolean);
      const said = all.filter((t) => RANK.includes(t.level)).sort((a, b) => RANK.indexOf(a.level) - RANK.indexOf(b.level))[0];
      const saved = all.filter((t) => t.saved);
      const main = saved[0] || all[0];
      changes.push(term({ ...main, w, level: said ? said.level : main.level, levelAt: Math.max(...all.map((t) => t.levelAt)), saved: saved.length ? 1 : 0,
        m: all.map((t) => gloss(t.m)).find(Boolean) || '', at: Math.max(...all.map((t) => t.at)), src: unionSources(...all.map((t) => t.src)),
        tags: [...new Set(all.flatMap((t) => t.tags))].slice(0, 20), forms: union(all.flatMap((t) => t.forms), forms.map((t) => t.w)), updatedAt: now, deletedAt: -1 }));
      for (const t of forms) changes.push(put('terms', { ...t, updatedAt: now, deletedAt: now }));
    }
    return changes;
  }

  function batches(changes) {
    const out = [];
    let batch = [], size = 0;
    for (const item of changes) {
      check(item);
      const n = new TextEncoder().encode(JSON.stringify(item)).length + 1;
      if (n > 60000) throw Error('單筆資料超過傳輸上限');
      if (size + n > 60000 || batch.length >= 500) { out.push(batch); batch = []; size = 0; }
      batch.push(item);
      size += n;
    }
    if (batch.length) out.push(batch);
    return out;
  }
  return { levels, provider, tables, v1, names, remote, side, MAX_EXAMPLES, MAX_PRACTICE, mergePattern, mergePractice, check, newTerm, merge, mergeTerm, unionSources, DEFAULT_TAGS, upgradeRows, upgradeTables, mergeForms, sameGloss, adjective, alone, distinct, word, key, put, term, occurrence, meaning, subtitle, sameSpeech, oneCut, time, newer, batches, gloss, pickGloss, cleanPlaceholders };
});
