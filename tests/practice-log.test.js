// 練習紀錄：哪些算練過（lib/practice-log.js）、格式與合併、SQLite 加 practice 表的升級。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const M = require('../lib/learning');
const P = require('../lib/practice-log');
const { run } = require('../native-host/learning-db');

const A = 'videoAAAA01', B = 'videoBBBB02';
const videos = [{ id: A, title: 'A', lastAt: 100 }, { id: B, title: '', lastAt: 200 }];
const event = (o = {}) => ({ videoId: A, at: 1000, kind: 'speak', t: 8, title: '', updatedAt: 1000, deletedAt: -1, ...o });
const term = (o) => M.term({ w: 'lamp', saved: 1, level: '1', at: 5000, levelAt: 5000, updatedAt: 5000, ...o }).row;
const logOf = (terms, events = []) => Object.fromEntries(P.summarize(videos, terms, events).map((v) => [v.id, v.log]));

test('只看過：沒有任何紀錄；跟讀與句型照時間排，刪掉的和沒有這部影片的不算', () => {
  assert.deepEqual(logOf([]), { [A]: [], [B]: [] });
  const events = [event({ at: 3000, kind: 'pattern', t: -1 }), event(), event({ at: 4000, deletedAt: 4000 }), event({ videoId: 'videoGONE03' })];
  assert.deepEqual(logOf([], events), { [A]: [[1000, 'speak', 8], [3000, 'pattern', -1]], [B]: [] });
});

test('標字：收藏或改熟悉度時所在的影片才算；字後來又出現在別部影片、取消標記、移除、沒收藏都不算', () => {
  const src = [{ v: A, t: 2, at: 5000 }, { v: B, t: 9, at: 90000 }]; // B 是後來自動加上的出處
  assert.deepEqual(logOf([term({ src })]), { [A]: [[5000, 'word', 2]], [B]: [] });
  // 之後在 B 改熟悉度：出處時間等於修改熟悉度的時間
  assert.deepEqual(logOf([term({ src, levelAt: 90000 })]), { [A]: [[5000, 'word', 2]], [B]: [[90000, 'word', 9]] });
  for (const o of [{ level: 'new' }, { deletedAt: 6000 }, { saved: 0 }, { levelAt: -1 }]) assert.deepEqual(logOf([term({ src, ...o })]), { [A]: [], [B]: [] }, JSON.stringify(o));
  // 沒有影片位置
  assert.deepEqual(logOf([term({ src: [{ v: A, at: 5003 }] })])[A], [[5003, 'word', -1]]);
});

test('格式檢查；合併留修改時間較新的，刪除標記不會被舊的蓋回來', () => {
  M.check(M.put('practice', event()));
  for (const bad of [{ kind: 'listen' }, { videoId: 'x' }, { at: '1' }, { extra: 1 }]) assert.throws(() => M.check(M.put('practice', event(bad))), JSON.stringify(bad));
  const gone = event({ updatedAt: 2000, deletedAt: 2000 });
  assert.equal(M.mergePractice(event(), gone), gone);
  assert.equal(M.mergePractice(gone, event()), gone);
  assert.deepEqual(M.key('practice', event()), [A, 1000, 'speak']);
  assert.equal(M.names.includes('practice'), false); // 不在主要資料庫裡
});

test('SQLite：沒有 practice 表的資料庫先備份再建表，其他資料一筆不變；之後可以寫入讀回', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytt-practice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const msg = (op, data) => ({ type: 'learning', v: 2, op, ...data });
  run(dir, msg('apply', { changes: [M.term({ w: 'lamp', saved: 1, m: '檯燈' }), M.subtitle(A, 'A line.', 1, 2)] }));
  const file = path.join(dir, 'learning.db');
  let db = new DatabaseSync(file);
  db.exec('DROP TABLE practice');
  db.close();
  const dump = (f) => {
    const d = new DatabaseSync(f, { readOnly: true });
    const out = Object.fromEntries(d.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name<>'practice'").all().map(({ name }) => [name, d.prepare('SELECT * FROM ' + name).all().map((r) => ({ ...r }))]));
    d.close();
    return out;
  };
  const before = dump(file);
  const info = run(dir, msg('info'));
  assert.deepEqual([info.schema, info.counts.practice, info.counts.terms], [2, 0, 1]);
  const backups = fs.readdirSync(dir).filter((f) => f.startsWith('before-practice-'));
  assert.equal(backups.length, 1);
  assert.deepEqual(dump(path.join(dir, backups[0])), before);
  assert.deepEqual(dump(file), before);
  const after = run(dir, msg('apply', { changes: [M.put('practice', event())] }));
  assert.deepEqual(run(dir, msg('read', { table: 'practice', after: 0, revision: after.revision })).rows, [event()]);
  run(dir, msg('info')); // 只升一次
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('before-practice-')).length, 1);
});

test('YouTube 網址：各種格式認成同一部影片，不是影片網址的不收', () => {
  const id = 'dQw4w9WgXcQ';
  for (const url of [`https://www.youtube.com/watch?v=${id}`, `youtube.com/watch?list=PL1&v=${id}&t=30s`, ` https://youtu.be/${id}?si=abc `, `https://m.youtube.com/watch?v=${id}#x`,
    `https://music.youtube.com/watch?v=${id}`, `https://www.youtube.com/shorts/${id}`, `youtube.com/live/${id}?feature=share`, `https://www.youtube-nocookie.com/embed/${id}`]) assert.equal(P.videoIdOf(url), id, url);
  for (const url of ['', id, 'https://example.com/watch?v=' + id, 'https://youtube.com.evil.test/watch?v=' + id, 'https://www.youtube.com/', 'https://www.youtube.com/watch?v=short', 'https://www.youtube.com/@name', 'not a url']) assert.equal(P.videoIdOf(url), '', url);
});

test('想練：只開過仍留著；存了之後練過（任何一種）才離開；重複的只算一部；沒開過的影片也列得出來', () => {
  const want = (o = {}) => event({ kind: 'want', t: -1, at: 2000, updatedAt: 2000, ...o });
  const of = (events, terms = []) => Object.fromEntries(P.summarize(videos, terms, events).map((v) => [v.id, v]));
  assert.equal(of([want()])[A].want, 2000);
  assert.equal(of([event(), want()])[A].want, 2000); // 以前練過、現在又存起來：之後再練一次才離開
  for (const kind of ['speak', 'pattern']) assert.equal(of([want(), event({ kind, at: 3000 })])[A].want, 0, kind);
  assert.equal(of([want()], [term({ src: [{ v: A, t: 2, at: 5000 }] })])[A].want, 0);
  assert.equal(of([want(), want({ at: 2500 })])[A].want, 2500);
  assert.equal(P.summarize(videos, [], [want(), want({ at: 2500 })]).filter((v) => v.want).length, 1);
  assert.equal(of([want({ deletedAt: 2100 })])[A].want, 0);
  const pasted = of([want({ videoId: 'dQw4w9WgXcQ', title: '' })]).dQw4w9WgXcQ;
  assert.deepEqual([pasted.opened, pasted.want, pasted.log], [false, 2000, []]);
});

const item = (w, st, o = {}) => ({ w, st, kind: w.includes(' ') ? 'phrase' : 'word', v: '', where: new Map(), ...o });
const inBoth = () => new Map([[A, 1], [B, 2]]);

test('完成比例：熟悉 ÷ 這部影片的單字加片語；理解中與未標記分開算；一個字在一部影片只算一次', () => {
  const items = [
    item('lamp', 'ok', { v: A, where: new Map([[A, 3]]) }),     // 清單有、又是在這部存的：只算一次
    item('paradigm', 'mid', { where: new Map([[A, 4]]) }),
    item('turbulence', 'no', { v: A }),                         // 清單沒有（常見字）但在這部存的：算
    item('supply', 'new', { where: inBoth() }),
    item('pick up', 'ok', { where: new Map([[A, 5]]) }),
    item('turn out', 'new', { where: new Map([[A, 6]]) })
  ];
  const s = P.videoStats(items, new Set([A, B])).get(A);
  assert.deepEqual(s.word, { new: 1, no: 1, mid: 1, ok: 1 });
  assert.deepEqual(s.phrase, { new: 1, no: 0, mid: 0, ok: 1 });
  assert.deepEqual([s.total, s.ratio, s.percent], [6, 2 / 6, 33]);
});

test('完成比例：沒有任何字詞時沒有百分比；無條件捨去，全部熟悉才是 100%', () => {
  const empty = P.videoStats([], new Set([A])).get(A);
  assert.deepEqual([empty.total, empty.ratio, empty.percent], [0, -1, null]);
  const many = (ok, n) => P.videoStats(Array.from({ length: n }, (_, i) => item('w' + i, i < ok ? 'ok' : 'no', { v: A })), new Set([A])).get(A).percent;
  assert.deepEqual([many(199, 200), many(200, 200), many(0, 3)], [99, 100, 0]);
});

test('完成比例：沒有字詞清單的影片不估算；改一個字的狀態，所有含它的影片一起變', () => {
  const shared = item('lamp', 'new', { where: inBoth() });
  const items = [shared, item('paradigm', 'ok', { v: 'videoNOIX03' }), item('supply', 'no', { where: new Map([[B, 1]]) })];
  const indexed = new Set([A, B]);
  assert.equal(P.videoStats(items, indexed).has('videoNOIX03'), false);
  assert.deepEqual([...P.videoStats(items, indexed).values()].map((s) => s.percent), [0, 0]);
  shared.st = 'ok';
  assert.deepEqual([...P.videoStats(items, indexed).values()].map((s) => s.percent), [100, 50]);
});

test('語助詞的舊標記不算「標記單字」，也不讓影片離開想練；資料本身不動', () => {
  const filler = term({ w: 'uh', level: 'known', src: [{ v: A, t: 2, at: 5000 }] });
  assert.deepEqual(logOf([filler])[A], []);
  const want = event({ kind: 'want', t: -1, at: 2000, updatedAt: 2000 });
  assert.equal(P.summarize(videos, [filler], [want]).find((v) => v.id === A).want, 2000);
  assert.equal(filler.level, 'known');
  assert.equal(logOf([term({ w: 'uh', level: '1', src: [{ v: A, t: 2, at: 5000 }] })])[A].length, 1);
});
