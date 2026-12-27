// lib/learning-ops.js 的操作，用記憶體裡的假資料庫（介面同 lib/learning-store.js）驗證：
// 收藏、熟悉度、出處反查、整批寫入、匯出匯入（逐筆檢查、留較新的一筆）。
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../lib/learning');
const S = require('../lib/vocab-store');
const { baseOf: makeBase } = require('../lib/lemma');
Object.assign(globalThis, { YTTLemma: require('../lib/lemma'), YTTForms: require('../lib/forms'), YTTWordList: require('../lib/word-list') });
require('../lib/learning-ops');
const baseOf = makeBase(new Map(['valve', 'scrutinize', 'hazard', 'valves', 'scrutinized'].map((w, i) => [w, i])));
const level = (w, level, at) => M.term({ w, level, levelAt: at, updatedAt: at }); // 只說過級數、沒收藏

function fakeStore() {
  const tables = Object.fromEntries([...M.names, 'analysis', 'meta'].map((t) => [t, new Map()]));
  const id = (table, key) => JSON.stringify(key);
  const writes = [];
  const store = {
    tables, writes,
    saveAnalysis: async (row) => { tables.analysis.set(id('analysis', row.key), row); },
    dropAnalysis: async (keys) => keys.forEach((k) => tables.analysis.delete(id('analysis', k))),
    get: async (table, key) => structuredClone(tables[table].get(id(table, key))),
    getPrefixed: async (table, prefixes) => prefixes.flatMap((p) => [...tables[table].values()].filter((r) => p.every((v, i) => r[M.tables[table][0][i]] === v)).map((r) => structuredClone(r))),
    getMany: async (table, keys) => keys.map((k) => structuredClone(tables[table].get(id(table, k)))),
    all: async (table, index, value) => [...tables[table].values()].filter((r) => !index || r[index] === value).map((r) => structuredClone(r)),
    count: async (table) => tables[table].size,
    write: async (changes, meta = null) => {
      if (store.fail) throw Error('關掉了');
      changes.forEach((c) => M.check(c)); // 和真的資料庫一樣：任何一筆不對就整批不寫
      writes.push(changes);
      for (const c of changes) {
        const t = tables[c.table];
        if (c.op === 'clear') t.clear();
        else if (c.op === 'remove') t.delete(id(c.table, M.key(c.table, c.row)));
        else t.set(id(c.table, M.key(c.table, c.row)), structuredClone(c.row));
      }
      for (const [k, v] of Object.entries(meta || {})) tables.meta.set(id('meta', k), v);
    }
  };
  return store;
}

// 介面同 lib/bank-store.js
function fakeBank() {
  const index = new Map(), undo = new Map(), backups = new Map();
  let n = 0;
  const add = (map, row) => { map.set(++n, structuredClone({ ...row, id: n })); return n; };
  return { undo, backups, clearIndex: async () => index.clear(), index: async () => [...index.values()], indexOf: async (id) => index.get(id), saveIndex: async (row) => { index.set(row.id, row); },
    dropIndex: async (id) => { index.delete(id); }, addVideoUndo: async (video) => add(undo, { rows: [], video }),
    addUndo: async (rows) => add(undo, { rows }), takeUndo: async (id) => { const r = undo.get(id); undo.delete(id); return r || null; },
    addBackup: async (row) => add(backups, row), backup: async (id) => backups.get(id) || null };
}

function setup(readV1) {
  const store = fakeStore();
  if (readV1) store.readV1 = readV1;
  const bank = fakeBank();
  let notified = 0;
  const { ops, admin, update19 } = globalThis.learningOperations(store, S, M, () => notified++, baseOf, bank);
  const terms = () => structuredClone([...store.tables.terms.values()].sort((a, b) => (a.w < b.w ? -1 : 1)));
  return { store, bank, ops, admin, update19, terms, notified: () => notified };
}

test('terms.mark：多個字一次寫入、標成不懂、記下出現位置；levels.set 一次改多個，格式不對的略過', async () => {
  const { store, ops, notified } = setup();
  await store.write([level('valve', '3', 1)]);
  const r = await ops['terms.mark']({ id: 'abcDEF12345', title: 'T', level: '1', items: [
    { w: 'Hazard', m: '危險', ctx: 'The hazard.', t: 3 }, { w: 'mitigate', m: '減輕', ctx: 'c', t: 4 }, { w: '12' }, { w: 'hazard' }
  ] });
  assert.deepEqual([r.ok, r.added, r.marked], [true, 2, 2]);
  assert.equal(store.writes.length, 2); // 整批只寫一次
  const d = await ops['data.get']();
  assert.deepEqual(d.bank.map((e) => [e.w, e.m, e.src[0].v, e.src[0].t]).sort(), [['hazard', '危險', 'abcDEF12345', 3], ['mitigate', '減輕', 'abcDEF12345', 4]]);
  assert.deepEqual(d.levels, { valve: '3', hazard: '1', mitigate: '1' });
  assert.deepEqual(d.titles, { abcDEF12345: 'T' });
  assert.equal(store.tables.occurrences.size, 2);
  assert.equal(notified(), 1);
  await ops['levels.set']({ items: [{ w: 'hazard', level: 'known' }, { w: 'valves', level: '1' }, { w: 'x', level: 'bogus' }] });
  assert.deepEqual((await ops['data.get']()).levels, { valve: '1', hazard: 'known', mitigate: '1' });
});

test('level.set：格式不對回錯誤、不寫入', async () => {
  const { ops } = setup();
  await ops['level.set']({ w: 'Hazard', level: '2' });
  assert.deepEqual((await ops['data.get']()).levels, { hazard: '2' });
  await assert.rejects(ops['level.set']({ w: 'hazard', level: 'bogus' }));
  assert.deepEqual((await ops['data.get']()).levels, { hazard: '2' });
});

test('收藏時回頭找出以前出現過的影片；bank.touch 只改有收藏的字；terms.remove', async () => {
  const { ops, admin } = setup();
  await ops['db.video']({ id: 'vidAAAAAAAA', title: '影片 A' });
  await ops['occ.add']({ id: 'vidAAAAAAAA', items: [{ w: 'apt', t: 42, ctx: 'An apt remark', end: 44 }] });
  const add = await ops['bank.add']({ w: 'apt', m: '恰當的', ctx: 'x', src: { v: 'vidBBBBBBBB', t: 7 }, title: '影片 B' });
  assert.equal(add.added, true);
  assert.deepEqual(add.entry.src.map((s) => [s.v, s.t]).sort(), [['vidAAAAAAAA', 42], ['vidBBBBBBBB', 7]]);
  await ops['bank.touch']({ src: { v: 'vidCCCCCCCC' }, title: '影片 C', items: [{ w: 'apt', t: 99 }, { w: 'nothere', t: 1 }] });
  const data = await ops['data.get']();
  assert.deepEqual([data.bank.length, data.bank[0].src[0].v, data.bank[0].src[0].t], [1, 'vidCCCCCCCC', 99]);
  assert.deepEqual(data.titles, { vidAAAAAAAA: '影片 A', vidBBBBBBBB: '影片 B', vidCCCCCCCC: '影片 C' });
  await admin['terms.remove']({ words: ['apt'] });
  assert.deepEqual((await ops['data.get']()).bank, []);
});

test('word.videos 依影片整理（最近的在前、時間排序、重複時間只算一次）；history.videoWords 每字一筆', async () => {
  const { store, ops, admin } = setup();
  await store.write([
    M.put('videos', { id: 'vidAAAAAAAA', title: 'A', lang: '', firstAt: 1, lastAt: 10, views: 1 }),
    M.put('videos', { id: 'vidBBBBBBBB', title: 'B', lang: '', firstAt: 1, lastAt: 20, views: 1 }),
    M.occurrence('apt', 'vidAAAAAAAA', 30, 'c3', -1, 5), M.occurrence('apt', 'vidAAAAAAAA', 5, 'c1', -1, 5),
    M.occurrence('apt', 'vidBBBBBBBB', 8, '', -1, 5), M.occurrence('ok', 'vidAAAAAAAA', -1, 'x', -1, 5)
  ]);
  const { videos } = await ops['word.videos']({ w: 'APT' });
  assert.deepEqual(videos.map((g) => [g.videoId, g.title, g.times]), [['vidBBBBBBBB', 'B', [8]], ['vidAAAAAAAA', 'A', [5, 30]]]);
  assert.deepEqual(videos[1].hits.map((o) => o.ctx), ['c1', 'c3']);
  const words = (await admin['history.read']({ method: 'videoWords', arg: 'vidAAAAAAAA' })).value;
  assert.deepEqual(words.map((g) => [g.word, g.t, g.count]), [['apt', 5, 2], ['ok', -1, 1]]);
  await assert.rejects(admin['history.read']({ method: 'constructor' }), /未知查詢/);
});

test('db.video：30 分鐘內重開同一部影片只算一次觀看', async () => {
  const { ops } = setup();
  const a = (await ops['db.video']({ id: 'vidAAAAAAAA', title: 'A' })).video;
  const b = (await ops['db.video']({ id: 'vidAAAAAAAA', title: '' })).video;
  assert.deepEqual([a.views, b.views, b.title, b.firstAt], [1, 1, 'A', a.firstAt]);
});

test('整片單字表詞義：存進 meanings（ctx 為空），格式不對的略過，再讀回來', async () => {
  const { ops } = setup();
  const saved = await ops['wordlist.saveMeanings']({ items: [{ w: 'Algorithm', m: '演算法', provider: 'google' }, { w: 'x', m: '', provider: 'google' }, { w: 'y', m: 'y', provider: 'nope' }] });
  assert.equal(saved.saved, 1);
  assert.deepEqual(await ops['wordlist.meanings']({ words: ['algorithm', 'none'] }), { ok: true, cached: true, meanings: { algorithm: [{ m: '演算法', provider: 'google' }] } });
});

test('匯出再匯入到空的資料庫：每張表筆數一樣', async () => {
  const a = setup();
  await a.ops['terms.mark']({ level: '1', id: 'abcDEF12345', title: 'T', items: [{ w: 'apt', m: '恰當的', ctx: 'c', t: 1 }] });
  await a.ops['tr.save']({ id: 'abcDEF12345', provider: 'google', items: [{ src: 'Hello  there', zh: '你好', start: 1, end: 2 }] });
  const { data } = await a.admin['learning.export']();
  assert.deepEqual([data.format, data.version, data.schema], ['ytt-learning', 1, 2]);
  const b = setup();
  const r = await b.admin['learning.import']({ data: JSON.parse(JSON.stringify(data)) });
  const total = M.names.reduce((n, t) => n + data.tables[t].length, 0);
  assert.deepEqual(r, { ok: true, total, written: total, kept: 0 });
  for (const t of M.names) assert.equal(b.store.tables[t].size, a.store.tables[t].size, t);
  assert.deepEqual((await b.ops['tr.get']({ id: 'abcDEF12345', provider: 'google' })).lines.map((l) => l.src), ['Hello there']);
});

test('匯入：主鍵衝突時留較新的一筆，檔案裡重複的也取較新的；任何一筆格式不對就整份不匯入', async () => {
  const { store, admin } = setup();
  await store.write([level('apt', '3', 100), level('old', '2', 100)]);
  const file = (rows) => ({ data: { format: 'ytt-learning', version: 1, schema: 1, tables: { familiarity: rows } } });
  const r = await admin['learning.import'](file([
    { w: 'apt', level: '1', at: 50 },     // 比現有的舊 → 留現有的
    { w: 'old', level: '4', at: 150 },    // 比現有的新 → 換掉
    { w: 'new', level: '1', at: 10 }, { w: 'new', level: '2', at: 20 } // 檔案裡重複 → 取 at 20
  ]));
  assert.deepEqual(r, { ok: true, total: 4, written: 2, kept: 2 });
  assert.deepEqual([...store.tables.terms.values()].map((e) => [e.w, e.level]).sort(), [['apt', '3'], ['new', '2'], ['old', '4']]);
  const before = store.writes.length;
  await assert.rejects(admin['learning.import'](file([{ w: 'fine', level: '1', at: 1 }, { w: 'bad', level: 'bogus', at: 1 }])), /familiarity 第 2 筆格式不對/);
  await assert.rejects(admin['learning.import']({ data: { format: 'other', version: 1, tables: {} } }), /不是本插件/);
  await assert.rejects(admin['learning.import']({ data: { format: 'ytt-learning', version: 1, tables: { secrets: [] } } }), /不認得的資料表/);
  assert.equal(store.writes.length, before);
  assert.equal(store.tables.terms.has('["fine"]'), false);
});

test('移除一部影片：只拿掉那一部的紀錄，單字庫一筆不動；復原一筆不少，移除後又看過的不蓋掉', async () => {
  const { store, bank, ops, admin, terms } = setup(), A = 'video00001', B = 'video00002';
  for (const id of [A, B]) {
    await ops['db.video']({ id, title: 'T' + id });
    await ops['cues.save']({ id, items: [{ src: 'open the valve', start: 1, end: 3 }] });
    await ops['tr.save']({ id, provider: 'google', items: [{ src: 'open the valve', zh: '打開閥門', start: 1, end: 3 }] });
    await ops['occ.add']({ id, items: [{ w: 'valve', t: 1, ctx: 'open the valve', end: 3 }] });
    await ops['video.addWords']({ id, words: [{ w: 'hazard', m: '危險', t: 2 }] });
    await ops['index.save']({ id, cut: 1000, items: [['valve', 1, 1], ['hazard', 1, 2]] });
    await ops['analysis.save']({ key: id + '|m|zh-TW|1', chunk: 0, items: [] });
  }
  await ops['terms.mark']({ id: A, level: '1', items: [{ w: 'valve', ctx: 'open the valve', t: 1 }] });
  const dump = () => Object.fromEntries(Object.entries(store.tables).map(([t, rows]) => [t, [...rows.values()].map((r) => JSON.stringify(r)).sort()]));
  const before = dump(), words = terms();
  const r = await admin['video.remove']({ id: A, extra: { n: 1 } });
  assert.deepEqual(terms(), words);
  assert.equal(words[0].level, '1');
  for (const [t, rows] of Object.entries(dump())) if (t !== 'terms') assert.ok(!rows.some((x) => x.includes(A)), t);
  for (const t of ['videos', 'subtitles', 'translations', 'occurrences', 'videoWords', 'analysis']) assert.equal(dump()[t].length, 1, t + ' 另一部還在');
  assert.deepEqual((await bank.index()).map((x) => x.id), [B]);
  assert.equal((await admin['video.remove']({ id: A })).ok, false);
  assert.deepEqual(await admin['video.restore']({ id: r.undo }), { ok: true, extra: { n: 1 } });
  assert.deepEqual(dump(), before);
  assert.equal((await bank.index()).length, 2);
  assert.equal((await admin['video.restore']({ id: r.undo })).ok, false);
  const again = await admin['video.remove']({ id: A });
  await ops['db.video']({ id: A, title: '新的' });
  await admin['video.restore']({ id: again.undo });
  assert.equal((await store.get('videos', [A])).title, '新的');
  assert.equal((await store.all('subtitles', 'videoId', A)).length, 1);
});

test('清除：db.clear 只清影片紀錄，不動單字', async () => {
  const { store, admin } = setup();
  await store.write([level('a', 'known', 1), level('b', '1', 1),
    M.put('videos', { id: 'vidAAAAAAAA', title: 'A', lang: '', firstAt: 1, lastAt: 1, views: 1 })]);
  assert.deepEqual(await admin.stats(), { ok: true, bank: 0, known: 1, videos: 0 });
  await admin['db.clear']();
  assert.deepEqual([(await admin.stats()).known, store.tables.terms.get('["b"]').level, store.tables.videos.size], [1, '1', 0]);
  assert.deepEqual(await admin['db.stats'](), { ok: true, videos: 0, lines: 0, occurrences: 0 });
});

test('詞義：佔位文字存成空的；之後查到（單字表、逐句、本片單字）就補回單字庫，已有的詞義不蓋掉', async () => {
  const { store, ops, notified } = setup();
  const m = async (w) => (await ops['data.get']()).bank.find((e) => e.w === w).m;
  await ops['bank.add']({ w: 'another', m: '（查不到翻譯）', ctx: 'c' });
  await ops['terms.mark']({ level: '1', items: [{ w: 'nuance', m: '…', ctx: 'c' }, { w: 'treaty', ctx: 'c' }, { w: 'lamp', m: '檯燈', ctx: 'c' }] });
  assert.deepEqual([await m('another'), await m('nuance'), await m('treaty')], ['', '', '']);
  await ops['bank.update']({ w: 'lamp', m: '（查不到翻譯）' });
  await ops['meaning.save']({ w: 'another', ctx: '別的句子', m: '…', provider: 'google' });
  assert.deepEqual([await m('lamp'), await m('another'), store.tables.meanings.size], ['檯燈', '', 0]);
  const before = notified();
  await ops['meaning.save']({ w: 'another', ctx: '別的句子', m: '另一個', provider: 'google' });
  await ops['wordlist.saveMeanings']({ items: [{ w: 'nuance', m: '細微差別', provider: 'google' }, { w: 'lamp', m: '燈', provider: 'google' }, { w: 'x', m: '…', provider: 'google' }] });
  await ops['video.addWords']({ id: 'vidAAAAAAAA', title: 'A', words: [{ w: 'treaty', m: '條約', ctx: 'c', t: 1, provider: 'google' }] });
  assert.deepEqual([await m('another'), await m('nuance'), await m('treaty'), await m('lamp')], ['另一個', '細微差別', '條約', '檯燈']);
  assert.equal(notified() - before, 3); // 補回時分頁要重新讀取
  // 先查過、後來才收藏：直接用查過的
  await ops['wordlist.saveMeanings']({ items: [{ w: 'clause', m: '條款', provider: 'google' }] });
  assert.equal((await ops['bank.add']({ w: 'clause', m: '', ctx: 'c' })).entry.m, '條款');
});

test('匯入舊檔：佔位文字不當成詞義，也不蓋掉已有的詞義', async () => {
  const { store, admin } = setup();
  await store.write([M.term({ w: 'lamp', m: '檯燈', saved: 1, at: 1, updatedAt: 1 })]);
  const r = await admin['learning.import']({ data: { format: 'ytt-learning', version: 1, schema: 1, tables: {
    vocabulary: [['lamp', '…'], ['nuance', '（查不到翻譯）']].map(([w, m]) => ({ w, kind: 'word', m, ctx: '', at: 9, src: [] })),
    meanings: [{ w: 'nuance', ctx: '', provider: 'legacy', m: '…', at: 1 }]
  } } });
  assert.deepEqual([r.total, r.written, r.kept], [3, 2, 1]);
  assert.deepEqual([...store.tables.terms.values()].map((e) => [e.w, e.m, e.at]), [['lamp', '檯燈', 9], ['nuance', '', 9]]);
  assert.equal(store.tables.meanings.size, 0);
});

test('同一個字的詞形記在原形那一筆：級數、收藏、出處一起算', async () => {
  const { store, ops } = setup();
  await ops['occ.add']({ id: 'vidAAAAAAAA', items: [{ w: 'scrutinized', t: 4, ctx: 'a', end: 5 }] });
  await ops['level.set']({ w: 'scrutinized', level: '2' });
  await ops['bank.add']({ w: 'scrutinize', m: '仔細審查', ctx: 'c' });
  const d = await ops['data.get']();
  assert.deepEqual(d.levels, { scrutinize: '2' });
  assert.deepEqual(d.bank.map((e) => [e.w, e.m, e.forms, e.src.map((s) => s.v)]), [['scrutinize', '仔細審查', ['scrutinized'], ['vidAAAAAAAA']]]);
  assert.deepEqual((await ops['word.videos']({ w: 'scrutinize' })).videos.map((g) => g.times), [[4]]);
  assert.equal(store.tables.terms.size, 1);
});

test('標籤：新增、同名沿用、掛到字上就收進單字庫、刪除時連字上的一起拿掉', async () => {
  const { ops } = setup();
  const { id } = await ops['tag.add']({ name: ' 會議  常用 ' });
  assert.equal((await ops['tag.add']({ name: '會議 常用' })).id, id);
  assert.equal((await ops['tag.add']({ name: ' ' })).ok, false);
  await ops['tags.set']({ w: 'hazard', tags: [id, 'nope'], m: '危險', ctx: 'c' });
  let d = await ops['data.get']();
  assert.deepEqual([d.tags, d.tagged, d.bank[0].m], [[{ id, name: '會議 常用' }], { hazard: [id] }, '危險']);
  await ops['tag.remove']({ id });
  d = await ops['data.get']();
  assert.deepEqual([d.tags, d.tagged, d.bank.length], [[], {}, 1]);
});

test('匯入：兩邊都有的字逐欄合併（級數與其他欄位各看各的時間），移出過的不會被舊檔救回來', async () => {
  const { store, ops, admin } = setup();
  await store.write([M.term({ w: 'hazard', level: '3', levelAt: 50, saved: 1, m: '危險', at: 10, updatedAt: 50, src: [{ v: 'vidAAAAAAAA', t: 1, at: 1 }] }),
    M.term({ w: 'gone', saved: 0, m: '走了', updatedAt: 99 })]);
  const v = (w, at, v) => ({ w, kind: 'word', m: '', ctx: '新的', at, src: [{ v, t: 2, at: 2 }] });
  await admin['learning.import']({ data: { format: 'ytt-learning', version: 1, schema: 1, tables: {
    vocabulary: [v('hazard', 80, 'vidBBBBBBBB'), v('gone', 20, 'vidBBBBBBBB'), v('scrutinized', 5, 'vidBBBBBBBB')], familiarity: [{ w: 'hazard', level: '1', at: 30 }] } } });
  const d = await ops['data.get']();
  const e = d.bank.find((x) => x.w === 'hazard');
  assert.deepEqual([d.levels.hazard, e.m, e.ctx, e.src.map((s) => s.v)], ['3', '危險', '新的', ['vidBBBBBBBB', 'vidAAAAAAAA']]);
  assert.deepEqual(d.bank.map((x) => x.w).sort(), ['hazard', 'scrutinize']);
});

test('整片分析的快取：一段一段存，讀回來合在一起', async () => {
  const { ops } = setup();
  await ops['analysis.save']({ key: 'k', chunk: 0, items: [{ w: 'a b' }] });
  await ops['analysis.save']({ key: 'k', chunk: 2, items: [] });
  assert.deepEqual((await ops['analysis.get']({ key: 'k' })).chunks, { 0: [{ w: 'a b' }], 2: [] });
  assert.deepEqual((await ops['analysis.get']({ key: 'x' })).chunks, {});
});

// ---- 1.9 ----
const row = (w, o = {}) => M.term({ w, saved: 1, at: 5, updatedAt: 5, ...(o.level ? { levelAt: 5 } : {}), ...o }).row;

test('terms.mark：句子裡的寫法記進詞形；取消標記；復原後每個欄位和之前一樣', async () => {
  const { store, ops, terms } = setup();
  await store.write([M.put('terms', row('hazard', { level: '2', m: '危險', tags: ['work'], src: [{ v: 'vidAAAAAAAA', t: 1, at: 1 }] }))]);
  const before = terms();
  const r = await ops['terms.mark']({ id: 'vidBBBBBBBB', level: 'known', items: [{ w: 'hazard', form: 'Hazards', t: 9, ctx: 'x' }, { w: 'novel', t: 9, ctx: 'x' }] });
  assert.deepEqual(terms().map((t) => [t.w, t.level, t.forms, t.src[0].v]), [['hazard', 'known', ['hazards'], 'vidBBBBBBBB'], ['novel', 'known', [], 'vidBBBBBBBB']]);
  const off = await ops['terms.mark']({ level: 'new', items: [{ w: 'hazard' }] });
  assert.equal(terms()[0].level, 'new');
  await ops['terms.undo']({ id: off.undo });
  assert.equal(terms()[0].level, 'known');
  // 復原把時間也還原，所以前一次的復原記錄還認得出來
  assert.deepEqual(await ops['terms.undo']({ id: r.undo }), { ok: true, restored: 2, skipped: 0 });
  assert.deepEqual(terms(), before);
  assert.equal((await ops['terms.undo']({ id: r.undo })).ok, false);
});

test('terms.undo：之後又改過的字不還原', async () => {
  const { ops, terms } = setup();
  const r = await ops['terms.mark']({ level: '1', items: [{ w: 'apt' }, { w: 'lamp' }] });
  await ops['terms.mark']({ level: 'known', items: [{ w: 'apt' }] });
  assert.deepEqual(await ops['terms.undo']({ id: r.undo }), { ok: true, restored: 1, skipped: 1 });
  assert.deepEqual(terms().map((t) => [t.w, t.level]), [['apt', 'known']]);
});

test('彎引號與直引號是同一個字；移除的字再標一次就回來', async () => {
  const { store, ops, admin, terms } = setup();
  await store.write([M.put('terms', row('don’t mention it', { level: '1' }))]);
  await ops['terms.mark']({ level: '3', items: [{ w: "don't mention it" }] });
  assert.deepEqual(terms().map((t) => [t.w, t.level]), [['don’t mention it', '3']]);
  const gone = await admin['terms.remove']({ words: ['don’t mention it'] });
  assert.deepEqual((await admin['bank.list']()).terms, []);
  await ops['terms.undo']({ id: gone.undo });
  assert.equal((await admin['bank.list']()).terms[0].level, '3');
});

test('index.save：每部影片一份清單，同樣的內容不重寫；bank.list 一起給', async () => {
  const { ops, admin } = setup();
  const m = { id: 'vidAAAAAAAA', title: 'A', cut: 1000, items: [['hazard', 2, 3.5], ['x'.repeat(99), 1, 1], 'bad'] };
  assert.equal((await ops['index.save'](m)).saved, 1);
  assert.equal((await ops['index.save'](m)).saved, 0);
  assert.equal((await ops['index.save']({ ...m, id: 'bad' })).ok, false);
  const list = await admin['bank.list']();
  assert.deepEqual([list.index[0].items, list.index[0].cut, list.videos.map((v) => v.title)], [[['hazard', 2, 3.5]], 1000, ['A']]);
});

test('詞形整理：分開之後各自一筆、不會再被合併；合成一個取較不熟的狀態；都能復原', async () => {
  const { store, ops, admin, terms } = setup();
  await store.write([M.put('terms', row('scrutinize', { level: '1', m: '審查', forms: ['scrutinized'] })),
    M.put('terms', row('scrutinized', { m: '被審查的', deletedAt: 9, updatedAt: 9 }))]);
  const before = terms();
  const cut = await admin['forms.set']({ w: 'scrutinize', form: 'scrutinized', mode: 'split' });
  assert.deepEqual(terms().map((t) => [t.w, t.level, t.m, t.forms, t.deletedAt]), [['scrutinize', '1', '審查', [], -1], ['scrutinized', '1', '被審查的', ['scrutinized'], -1]]);
  assert.deepEqual(M.mergeForms(terms(), baseOf), []);
  await ops['terms.undo']({ id: cut.undo });
  assert.deepEqual(terms(), before);
  await admin['forms.set']({ w: 'scrutinize', form: 'scrutinized', mode: 'split' });
  await ops['terms.mark']({ level: 'known', items: [{ w: 'scrutinize' }] });
  await admin['forms.set']({ w: 'scrutinize', form: 'scrutinized', mode: 'join' });
  assert.deepEqual(terms().map((t) => [t.w, t.level, t.forms, t.deletedAt < 0]), [['scrutinize', '1', ['scrutinized'], true], ['scrutinized', '1', [], false]]);
});

// 1.7 合併過頭的樣子：refreshing 併進造出來的 refresh；valves 併進 valve（本來就該合）
const damaged = () => [
  row('refresh', { level: '1', m: '令人耳目一新的', ctx: 'so refreshing', forms: ['refreshing'], src: [{ v: 'vidAAAAAAAA', t: 1, at: 1 }], updatedAt: 9 }),
  row('refreshing', { level: '1', m: '令人耳目一新的', ctx: 'so refreshing', src: [{ v: 'vidAAAAAAAA', t: 1, at: 1 }], updatedAt: 9, deletedAt: 9 }),
  row('valve', { level: '2', m: '閥門', forms: ['valves'], updatedAt: 9 }),
  row('valves', { level: '2', m: '閥', updatedAt: 9, deletedAt: 9 }),
  row('to', { level: '1', m: '到' }), row('us', { level: '3', m: '我們' }), row('well', { level: 'known', m: '好' }), row('all', { level: '1', m: '全部' })
].map((t) => M.put('terms', t));
const V1 = async () => ({ vocabulary: [{ w: 'refreshing', m: '令人耳目一新的' }, { w: 'valve', m: '閥門' }, { w: 'valves', m: '閥' }] });

test('一次性更新：先備份，分回合併過頭的詞形，只有還在舊 1 級的基本字改成熟悉；只做一次，可以整批復原再重做', async () => {
  const { store, bank, admin, update19, terms } = setup(V1);
  await store.write(damaged());
  const before = terms();
  const r = await update19();
  assert.deepEqual([r.restored, r.removed, r.kept, r.basic], [['refreshing'], ['refresh'], 1, ['to', 'all']]);
  const now = Object.fromEntries(terms().filter((t) => t.deletedAt < 0).map((t) => [t.w, t.level]));
  assert.deepEqual(now, { all: 'known', refreshing: '1', to: 'known', us: '3', valve: '2', well: 'known' });
  assert.deepEqual(bank.backups.get(r.backup).terms.sort((a, b) => (a.w < b.w ? -1 : 1)), before);
  assert.equal(await update19(), null);
  assert.equal(store.writes.length, 2); // 整個更新只有一次寫入
  assert.deepEqual([(await admin['update.status']()).canUndo, (await admin['update.undo']()).restored], [true, 4]);
  assert.deepEqual(terms(), before);
  assert.equal(await update19(), null); // 復原之後不會自己又跑一次
  assert.equal((await admin['update.undo']()).ok, false);
  assert.deepEqual((await admin['update.run']()).done.basic, ['to', 'all']);
});

test('一次性更新：寫到一半失敗就什麼都沒改，下次整個重做', async () => {
  const { store, update19, terms } = setup(V1);
  await store.write(damaged());
  const before = terms();
  store.fail = true;
  await assert.rejects(update19());
  assert.deepEqual(terms(), before);
  store.fail = false;
  assert.deepEqual((await update19()).restored, ['refreshing']);
});

test('核對：少了任何一個標過的字就丟出錯誤', () => {
  const F = globalThis.YTTForms;
  const before = damaged().map((c) => c.row);
  const plan = F.planRepair(before, baseOf, null, 20);
  assert.equal(F.verify(before, plan.rows), true);
  assert.throws(() => F.verify(before, plan.rows.filter((r) => r.w !== 'refreshing')), /核對不符/);
});

test('mergeForms：意思不同或當形容詞用的詞形各自一筆，複數一律合併', () => {
  const at = (w, m) => row(w, { m, level: '1' });
  const merge = (...rows) => M.mergeForms(rows, (w) => w.replace(/(ing|ed|s)$/, ''), 10).filter((c) => c.row.deletedAt >= 0).map((c) => c.row.w);
  assert.deepEqual(merge(at('refresh', '重新整理'), at('refreshing', '令人耳目一新的')), []);
  assert.deepEqual(merge(at('walk', '走路'), at('walked', '走路了'), at('walks', '散步')), ['walked', 'walks']);
});

test('通知分頁：只動到幾個字時附上那幾筆，和整份重讀的內容一致；標籤、清空、一次很多字就整份重讀', async () => {
  const store = fakeStore(), sent = [];
  const { ops, admin } = globalThis.learningOperations(store, S, M, (d) => sent.push(d), baseOf);
  await ops['terms.mark']({ id: 'abcDEF12345', title: 'T', level: '2', items: [{ w: 'hazard', m: '危險', ctx: 'c', t: 3 }] });
  const data = await ops['data.get']();
  assert.deepEqual(sent.pop(), { terms: [{ w: 'hazard', level: '2', tags: [], entry: data.bank[0] }], titles: { abcDEF12345: 'T' } });
  await admin['terms.remove']({ words: ['hazard'] });
  assert.deepEqual(sent.pop().terms, [{ w: 'hazard', level: null, tags: [], entry: null }]);
  await ops['tag.add']({ name: '會議' });
  assert.equal(sent.pop(), undefined);
  await admin['db.clear']();
  assert.equal(sent.pop(), undefined);
  await ops['terms.mark']({ level: '1', items: Array.from({ length: 500 }, (_, i) => ({ w: 'many' + String.fromCharCode(97 + i % 26, 97 + Math.floor(i / 26)) })) });
  assert.equal(sent.pop().terms.length, 500);
});

test('cues.save：已經存過的字幕不再寫；時間變了才寫', async () => {
  const { store, ops } = setup();
  const items = [{ src: 'One.', start: 0, end: 2 }, { src: 'Two.', start: 2, end: 4 }];
  assert.equal((await ops['cues.save']({ id: 'abcDEF12345', items })).saved, 2);
  assert.equal((await ops['cues.save']({ id: 'abcDEF12345', items })).saved, 0);
  assert.equal((await ops['cues.save']({ id: 'abcDEF12345', items: [items[0], { ...items[1], end: 5 }] })).saved, 1);
  assert.equal(store.tables.subtitles.size, 2);
});

// 同一部影片換了斷句後重看：舊版一行一句，新版合併成整句
const OLD = [[0, 3, 'we planted a row of mint by the'], [4, 7, 'window and we water the seedlings'], [8, 11, 'every morning before noon.'], [12, 15, 'The mint looks fine.']];
const NEW = [[0, 9.1, 'we planted a row of mint by the window and we water the seedlings every morning'], [9.1, 12, 'before noon.'], [12, 15, 'The mint looks fine.']];
const occurrences = (cuts) => cuts.flatMap(([t, end, ctx]) => [...new Set(ctx.toLowerCase().match(/[a-z]+/g))].map((w) => ({ w, t, end, ctx })));

test('換了斷句後重看：出現紀錄不重複計算，舊紀錄原封不動', async () => {
  const { store, ops } = setup(), id = 'abcDEF12345';
  await ops['occ.add']({ id, items: occurrences(OLD) });
  const before = structuredClone([...store.tables.occurrences.values()]);
  assert.equal((await ops['occ.add']({ id, items: occurrences(NEW) })).saved, 0);
  assert.deepEqual([...store.tables.occurrences.values()], before);
  const times = async (w) => (await ops['word.videos']({ w })).videos[0].times;
  assert.deepEqual(await times('mint'), [0, 12]);
  assert.deepEqual(await times('seedlings'), [4]);
  // 真的又說了一次（時間不重疊），或時間重疊但是另一段話（上傳者字幕會重疊）：照樣記
  assert.equal((await ops['occ.add']({ id, items: [{ w: 'mint', t: 20, end: 23, ctx: 'we planted a row of mint by the' }] })).saved, 1);
  assert.equal((await ops['occ.add']({ id, items: [{ w: 'mint', t: 13, end: 16, ctx: 'Fresh mint for tea?' }] })).saved, 1);
});

test('換了斷句後重看：新舊字幕列都留著，video.cues 每段話只給一次', async () => {
  const { store, ops, admin } = setup(), id = 'abcDEF12345';
  const items = (cuts) => cuts.map(([start, end, src]) => ({ start, end, src }));
  await ops['cues.save']({ id, items: items(OLD) });
  assert.deepEqual((await admin['video.cues']({ id })).cues.map((c) => c.text), OLD.map((c) => c[2]));
  await ops['cues.save']({ id, items: items(NEW) });
  assert.equal(store.tables.subtitles.size, 6); // 4 列舊的＋2 列新的（最後一句兩版一樣）
  const said = async () => (await admin['video.cues']({ id })).cues.map((c) => c.text).join(' ');
  assert.equal(await said(), OLD.map((c) => c[2]).join(' '));
});
