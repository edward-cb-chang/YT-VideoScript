const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/vocab-store.js');

test('migrateBank：1.2.x 的舊項目補上 src，內容不變', () => {
  const old = [
    { w: 'ubiquitous', m: '無所不在的', ctx: 'It is ubiquitous.', at: 1700000000000 },
    { w: 'take off', m: '起飛', ctx: '', at: 1700000000001 }
  ];
  const { bank } = S.migrateBank(old);
  assert.deepEqual(bank[0], { w: 'ubiquitous', m: '無所不在的', ctx: 'It is ubiquitous.', at: 1700000000000, src: [] });
  assert.equal(bank[1].w, 'take off');
  assert.deepEqual(bank[1].src, []);
});

test('migrateBank：丟掉壞資料、合併重複的字、再轉一次結果一樣', () => {
  const { bank } = S.migrateBank([
    null, { m: 'x' }, { w: 'abc', m: '1', src: [{ v: 'aaaaaaaaaaa', t: 5, at: 2 }] },
    { w: 'abc', m: '2', src: [{ v: 'bbbbbbbbbbb', t: 9, at: 3 }] }
  ]);
  assert.equal(bank.length, 1);
  assert.deepEqual(bank[0].src.map((s) => s.v), ['bbbbbbbbbbb', 'aaaaaaaaaaa']);
  assert.deepEqual(S.migrateBank(bank).bank, bank);
  assert.deepEqual(S.migrateBank(undefined), { bank: [] });
});

test('addSource：同一部影片只留一筆、保留第一次的時間點、最多 MAX_SOURCES 筆', () => {
  const e = { w: 'x', src: [] };
  assert.equal(S.addSource(e, { v: 'vid000000001', t: 30.7, at: 1 }), true);
  assert.equal(S.addSource(e, { v: 'vid000000001', t: 99, at: 2 }), false);
  assert.equal(e.src[0].t, 30);
  S.addSource(e, { v: 'vid000000002', at: 3 });
  S.addSource(e, { v: 'vid000000001', t: 99, at: 4 }); // 再次出現 → 移到最前面，時間點不變
  assert.deepEqual(e.src.map((s) => [s.v, s.t]), [['vid000000001', 30], ['vid000000002', undefined]]);
  assert.equal(S.addSource(e, { v: 'bad id!' }), false);
  for (let i = 0; i < 40; i++) S.addSource(e, { v: 'vid' + String(i).padStart(9, '0'), at: 10 + i });
  assert.equal(e.src.length, S.MAX_SOURCES);
});

test('videoUrl / formatTime', () => {
  assert.equal(S.videoUrl('abcDEF12345', 75.9), 'https://www.youtube.com/watch?v=abcDEF12345&t=75s');
  assert.equal(S.videoUrl('abcDEF12345'), 'https://www.youtube.com/watch?v=abcDEF12345');
  assert.equal(S.formatTime(75), '1:15');
  assert.equal(S.formatTime(3725), '1:02:05');
  assert.equal(S.formatTime(null), '');
});
