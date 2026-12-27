// lib/pattern-ops.js：狀態、復原、移除、每部影片的索引、「也出現在」、匯出匯入。儲存用記憶體裡的假資料（介面同 lib/pattern-store.js）
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../lib/learning');
const S = require('../lib/vocab-store');
const P = require('../lib/pattern-core');
const L = require('../lib/pattern-list');
require('../lib/pattern-ops');
const V = ['abcDEF12345', 'abcDEF12346', 'abcDEF12347'];
const TURN = P.keyOf('It turns out that {clause}'), WHY = P.keyOf("That's why {clause}");

function setup() {
  const rows = new Map(), index = new Map(), found = new Map(), undo = new Map();
  const store = {
    writes: 0, rows, idx: index, asked: found,
    all: async () => structuredClone([...rows.values()]), get: async (k) => structuredClone(rows.get(k) || null),
    put: async (list) => { list.forEach((r) => M.check(M.put('patterns', r))); store.writes += list.length; for (const r of list) rows.set(r.k, structuredClone(r)); },
    index: async () => structuredClone([...index.values()]), saveIndex: async (r) => { index.set(r.id, r); }, dropIndex: async (ids) => ids.forEach((id) => index.delete(id)), clearIndex: async () => index.clear(),
    found: async (id) => found.get(id) || null, saveFound: async (r) => { found.set(r.id, r); }, dropFound: async (id) => { found.delete(id); },
    addUndo: async (r) => { undo.set(undo.size + 1, { rows: structuredClone(r) }); return undo.size; }, takeUndo: async (id) => { const r = undo.get(id); undo.delete(id); return r || null; }
  };
  const lines = { [V[0]]: ['It turns out that nobody was home.', "That's why we left early."], [V[1]]: ['it turns out', 'the server was down all night', 'okay so moving on'], [V[2]]: ['Hello and welcome.'] };
  const subs = (id) => (lines[id] || []).map((src, i) => ({ videoId: id, start: i * 4, end: i * 4 + 3.9, src }));
  const learning = { reads: [], all: async (t, i, id) => (t === 'videos' ? V.map((id, i) => ({ id, title: 'T' + i, lastAt: i })) : (learning.reads.push(id), subs(id))),
    countBy: async (t, i, id) => subs(id).length, getMany: async (t, keys) => keys.map(([id]) => ({ id, title: 'T' + V.indexOf(id), lastAt: V.indexOf(id) })) };
  let notified = 0;
  const x = globalThis.patternOperations(store, learning, { M, S, P, L, notify: () => notified++, prompt: 2, pause: async () => {} });
  return { store, learning, lines, notified: () => notified, ...x };
}
const ex = (v, t, text) => ({ v, t, end: t + 3, text });

test('掃過存過的字幕：每部影片一筆，沒變的不重算；換行切開的句子也找得到；只列別的影片的句子', async () => {
  const x = setup();
  assert.equal(await x.scan(), 3);
  assert.deepEqual((await x.seen(TURN)).map((g) => [g.v, g.n, g.title, g.hits[0][0]]), [[V[1], 1, 'T1', 0], [V[0], 1, 'T0', 0]]);
  assert.match((await x.seen(TURN))[0].hits[0][2], /^it turns out the server was down/);
  assert.equal(await x.scan(), 0);
  assert.equal(x.learning.reads.length, 3);
  x.lines[V[2]].push('It turns out this one counts too.');
  assert.equal(await x.scan(), 1);
  assert.equal((await x.seen(TURN)).length, 3);
  await x.clearIndex();
  assert.deepEqual(await x.seen(TURN), []);
});

test('標記內建句型才有一筆；復原回到原本；之後又改過的不動', async () => {
  const x = setup();
  const a = await x.ops['patterns.mark']({ items: [{ k: TURN, ex: ex(V[0], 0, 'It turns out that nobody was home.') }, { k: 'no such' }], level: '1' });
  assert.deepEqual([a.marked, x.store.rows.size], [1, 1]);
  const b = await x.ops['patterns.mark']({ items: [{ k: TURN }], level: 'known' });
  assert.deepEqual(await x.ops['patterns.undo']({ id: a.undo }), { ok: true, restored: 0, skipped: 1 });
  await x.ops['patterns.undo']({ id: b.undo });
  const row = await x.store.get(TURN);
  assert.deepEqual([row.level, row.src.length, row.origin], ['1', 1, 'builtin']);
  assert.equal((await x.ops['patterns.undo']({ id: b.undo })).ok, false);
  assert.equal((await x.ops['patterns.mark']({ items: [{ k: TURN }], level: 'bogus' })).ok, false);
});

test('Claude 找到的：存成未分類、記下例句，別的影片也找得到；移除後不再出現，也不會被下一次找回來', async () => {
  const x = setup(), frame = 'Moving on from {noun}, {clause}', p = { frame: 'We ended up {ving}', purpose: 'explain', zh: '我們最後…', when: '說結果', level: 2, examples: [ex(V[0], 9, 'We ended up waiting.')] };
  x.lines[V[1]].push('so we ended up rebooting the box');
  const r = await x.ops['patterns.found']({ id: V[0], patterns: [p, { ...p, frame: 'It is {adj}' }, { ...p, frame: 'It turns out that {clause}' }, { ...p, frame, purpose: 'x' }] });
  assert.equal((await x.ops['patterns.get']({ id: V[0] })).found, null); // 還沒全部找完
  await x.ops['patterns.found']({ id: V[0], patterns: [], done: true, n: 1 });
  assert.equal(r.saved, 1);
  const k = P.keyOf(p.frame), got = await x.ops['patterns.get']({ id: V[0] });
  assert.deepEqual([got.found.n, got.rows.map((q) => [q.k, q.level, q.origin, q.src.length])], [1, [[k, 'new', 'claude', 1]]]);
  await x.scan();
  assert.deepEqual((await x.seen(k)).map((g) => g.v), [V[1], V[0]]);
  const gone = await x.admin['patterns.remove']({ keys: [k, TURN] });
  await x.scan();
  assert.equal(Object.keys(x.store.idx.get(V[1]).hits).length, 0);
  assert.equal((await x.ops['patterns.found']({ id: V[0], patterns: [p] })).saved, 0);
  await x.ops['patterns.undo']({ id: gone.undo });
  assert.deepEqual((await x.ops['patterns.get']({ id: V[0] })).rows.map((q) => q.removed), [false, false]);
  await x.admin['patterns.remove']({ keys: [k] });
  assert.equal((await x.admin['patterns.restore']({ keys: [k] })).restored, 1);
});

test('請 Claude 找過：空的不記、舊版記下的空結果當成沒找過、再找一次往上加；移除影片時拿掉，句型留著', async () => {
  const x = setup(), found = async () => (await x.ops['patterns.get']({ id: V[0] })).found, done = (n) => x.ops['patterns.found']({ id: V[0], patterns: [], done: true, n });
  await done(0);
  assert.deepEqual([await found(), x.store.asked.size], [null, 0]);
  x.store.asked.set(V[0], { id: V[0], at: 1, prompt: 2, n: 0 }); // 1.10.0 存下來的
  assert.equal(await found(), null);
  await done(2);
  await done(0);
  assert.equal((await found()).n, 2);
  await done(1);
  assert.equal((await found()).n, 3);
  await x.ops['patterns.found']({ id: V[0], patterns: [{ frame: 'We ended up {ving}', purpose: 'explain', zh: '我們最後…', when: '說結果', level: 2, examples: [ex(V[0], 9, 'We ended up waiting.')] }] });
  await x.scan();
  const was = await x.foundIn(V[0]);
  await x.forgetVideo(V[0]);
  assert.deepEqual([await found(), x.store.idx.has(V[0]), x.store.rows.size], [null, false, 1]);
  await x.recallVideo(was);
  assert.equal((await found()).n, 3);
});

test('練習紀錄與題目跟句型一起存；匯出再匯入到空的瀏覽器一筆不少；壞的檔案整份不寫', async () => {
  const x = setup();
  await x.admin['patterns.log']({ k: WHY, step: 'situation', result: 'good' });
  assert.equal((await x.admin['patterns.log']({ k: WHY, step: 'own', result: 'unsure' })).history.length, 2);
  await assert.rejects(x.admin['patterns.log']({ k: WHY, step: 'own', result: 'great' }));
  await x.admin['patterns.saveTasks']({ k: WHY, tasks: { base: "That's why we left.", swaps: [], situations: [{ zh: '說明', answer: "That's why we left." }] } });
  const file = JSON.parse(JSON.stringify(await x.exportData())), y = setup();
  assert.deepEqual(await y.importRows(y.checkImport(file)), { total: 1, written: 1 });
  assert.deepEqual(await y.store.all(), await x.store.all());
  assert.deepEqual(await y.importRows(y.checkImport(file)), { total: 1, written: 0 });
  assert.deepEqual(y.checkImport(undefined), []);
  for (const bad of [{ format: 'x' }, { ...file, rows: [{ ...file.rows[0], k: 'other' }] }, { ...file, rows: [{}] }]) assert.throws(() => y.checkImport(bad), /沒有匯入任何資料/);
});

test('換了斷句的影片（新舊字幕列都在）：同一句的句型只算一次', async () => {
  const x = setup();
  const rows = [[0, 9, 'okay so moving on and then it turns out that nobody was home.'], [0, 3, 'okay so moving on and then'], [4, 8, 'it turns out that nobody was home.']]
    .map(([start, end, src]) => ({ videoId: V[0], start, end, src }));
  x.learning.all = async (t) => (t === 'videos' ? [{ id: V[0], title: 'T', lastAt: 1 }] : structuredClone(rows));
  x.learning.countBy = async () => rows.length;
  await x.scan();
  assert.equal((await x.ops['patterns.seen']({ k: TURN })).videos[0].n, 1);
});
