// 整片單字表：一次整理、次數、第一次出現、排序、音效標記、熟悉度顯示模型，以及 SQLite 詞義快取的操作。
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../lib/word-list');
const M = require('../lib/learning');
const P = require('../lib/phrase-match');
Object.assign(globalThis, { YTTLemma: require('../lib/lemma'), YTTForms: require('../lib/forms'), YTTWordList: W });
require('../lib/learning-ops');

const cues = [
  { start: 1, end: 3, text: '[Music]', marker: true },
  { start: 3, end: 6, text: 'We need to figure out the algorithm.' },
  { start: 6, end: 9, text: '[Applause] The algorithm keeps improving. Algorithm!' },
  { start: 9, end: 12, text: 'They figured it out with Applause software.' },
  { start: 12, end: 14, text: '[Laughter]' }
];
const rank = new Map(['the', 'we', 'need', 'to', 'keeps', 'they', 'it', 'out', 'with', 'software', 'improving', 'algorithm', 'figure']
  .map((w, i) => [w, i]));
const hard = new Set(['algorithm', 'improving', 'software']);
const rules = P.compile([{ w: 'figure out', kind: 'sep' }]);
const opts = {
  candidate: (token) => /^[a-z]{4,}$/.test(token) && hard.has(token),
  phrases: (text) => P.match(P.tokenize(text), rules)
};

test('compile：整份字幕一次整理，算次數、記第一次出現的時間與句子，照出現時間排', () => {
  const list = W.compile(cues, opts);
  assert.deepEqual(list.map((e) => [e.w, e.kind, e.count, e.t, e.end]), [
    ['algorithm', 'word', 3, 3, 6],      // 句首大寫的 The／Algorithm! 也算次數
    ['figure out', 'phrase', 2, 3, 6],
    ['improving', 'word', 1, 6, 9],
    ['software', 'word', 1, 9, 12]
  ]);
  assert.equal(list.find((e) => e.w === 'algorithm').ctx, 'We need to figure out the algorithm.');
  assert.equal(list.find((e) => e.w === 'improving').ctx, '[Applause] The algorithm keeps improving. Algorithm!');
});

test('compile：[Applause]、[Music] 這類音效標記永遠不是單字（包含句中的標記）', () => {
  const list = W.compile(cues, { ...opts, candidate: () => true });
  const words = list.map((e) => e.w);
  assert.ok(!words.includes('music'));
  assert.ok(!words.includes('laughter'));
  // 句中的 [Applause] 不算；只有句子裡正常出現的 Applause software 算一次
  assert.equal(list.find((e) => e.w === 'applause').count, 1);
  assert.equal(list.find((e) => e.w === 'applause').t, 9);
  assert.equal(W.isSoundCue(' [Music] '), true);
  assert.equal(W.isSoundCue('[Music] then words'), false);
  assert.equal(W.stripSoundCues('[Applause] Hi [Music]').trim(), 'Hi');
});

test('compile：上限與壞資料', () => {
  assert.deepEqual(W.compile(null, opts), []);
  assert.deepEqual(W.compile([{ start: 1 }, null, { text: 5 }], opts), []);
  // 超過上限時留先出現的
  assert.deepEqual(W.compile(cues, { ...opts, limit: 1 }).length, 1);
  const noTime = W.compile([{ text: 'algorithm' }], opts);
  assert.equal(noTime[0].t, -1);
});

test('compile：同一個字的不同詞形合成一項，次數加在一起', () => {
  const list = W.compile([{ start: 1, end: 2, text: 'The valves leak.' }, { start: 5, end: 6, text: 'A valve closed.' }],
    { candidate: (t) => /^valves?$/.test(t), base: (w) => w.replace(/s$/, '') });
  assert.deepEqual(list.map((e) => [e.w, e.count, e.t, e.times]), [['valve', 2, 1, [1, 5]]]);
});

test('三種狀態由存著的級數換算，舊資料的每一種級數都認得', () => {
  assert.deepEqual(['1', '2', '3', '4', 'known', 'ignore', 'new', undefined, '5'].map(W.stateOf), ['no', 'no', 'mid', 'mid', 'ok', 'ok', 'new', 'new', 'new']);
  for (const s of W.STATES) assert.equal(W.stateOf(W.LEVEL[s]), s);
  for (const level of ['new', 'known', 'ignore', '1', '4']) M.check(M.term({ w: 'lights', level, levelAt: 1 }));
});

test('createPicker：略過最常用的字、縮寫與句中大寫；標過的一定列', () => {
  const pick = (cut, keep) => W.createPicker({ rank, base: (w) => w.replace(/s$/, ''), cut, keep });
  const list = (p, words, o) => words.filter((w) => p(w, o));
  assert.deepEqual(list(pick(5), ['the', 'keeps', 'algorithm', 'zygote', "don't", 'Kubernetes', 'x']), ['algorithm', 'zygote']);
  assert.deepEqual(list(pick(0), ['the', 'keeps', 'x']), ['the', 'keeps']); // 0＝全部都列
  assert.deepEqual(list(pick(5), ['Algorithm', 'Kubernetes'], { initial: true }), ['Algorithm']); // 句首大寫：字表裡有才算
  assert.deepEqual(list(pick(5, (w) => w === 'the'), ['the', 'we']), ['the']);
});

test('sortEntries：時間、次數、字母；不改到原陣列', () => {
  const list = [{ w: 'c', t: 30, count: 1 }, { w: 'b', t: 10, count: 1 }, { w: 'a', t: 20, count: 5 }, { w: 'z', t: -1, count: 1 }];
  const names = (mode) => W.sortEntries(list, mode).map((e) => e.w).join(' ');
  assert.deepEqual([names('time'), names('count'), names('az'), names('bogus')], ['b a c z', 'a b c z', 'a b c z', 'b a c z']);
  assert.equal(list[0].w, 'c');
});

test('pickMeaning 與 chunks', () => {
  const rows = [{ m: '演算法', provider: 'google' }, { m: '算法', provider: 'claude' }];
  assert.equal(W.pickMeaning(rows, 'claude', true).m, '算法');
  assert.equal(W.pickMeaning(rows, 'claude_cli', true).m, '演算法');
  assert.equal(W.pickMeaning(rows, 'claude_cli', false), null);
  assert.equal(W.pickMeaning([{ m: '', provider: 'claude' }], 'claude', true), null);
  assert.deepEqual(W.chunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.equal(W.chunks(Array.from({ length: 81 })).length, 3); // 預設每批 40 個
});

// 學習資料啟用時：詞義快取讀寫走 learning-ops（背後就是同步到 SQLite 的 IndexedDB 投影）
function fakeCache() {
  const tables = Object.fromEntries(M.names.map((t) => [t, new Map()]));
  const k = (table, key) => JSON.stringify(key);
  const writes = [];
  return {
    tables, writes,
    async all(table) { return [...tables[table].values()]; },
    async get(table, key) { return tables[table].get(k(table, key)); },
    async getPrefixed(table, prefixes) { return prefixes.flatMap((p) => [...tables[table].values()].filter((r) => p.every((v, i) => r[M.tables[table][0][i]] === v))); },
    async getMany(table, keys) { return keys.map((key) => tables[table].get(k(table, key))); },
    async count(table) { return tables[table].size; },
    async write(changes) {
      changes.forEach((c) => M.check(c));
      writes.push(changes);
      for (const { table, row } of changes) tables[table].set(k(table, M.key(table, row)), row);
    }
  };
}

test('wordlist.saveMeanings／wordlist.meanings：存成不綁句子的詞義，再開影片一次讀回、不合法的略過', async () => {
  const cache = fakeCache();
  const { ops } = globalThis.learningOperations(cache, {}, M, () => {});
  const saved = await ops['wordlist.saveMeanings']({ items: [
    { w: 'Algorithm', m: '演算法', provider: 'claude' },
    { w: 'figure out', m: '弄清楚', provider: 'google' },
    { w: 'bad', m: '壞', provider: 'evil' },        // 不認得的來源
    { w: '1234', m: '數字', provider: 'google' },   // 不是英文字
    { w: 'empty', m: '', provider: 'google' }
  ] });
  assert.equal(saved.saved, 2);
  assert.deepEqual(cache.writes[0].map((c) => [c.table, c.row.w, c.row.ctx, c.row.provider]),
    [['meanings', 'algorithm', '', 'claude'], ['meanings', 'figure out', '', 'google']]);
  const r = await ops['wordlist.meanings']({ words: ['algorithm', 'FIGURE OUT', 'missing', 'algorithm'] });
  assert.equal(r.cached, true);
  assert.deepEqual(r.meanings, { algorithm: [{ m: '演算法', provider: 'claude' }], 'figure out': [{ m: '弄清楚', provider: 'google' }] });
  assert.equal(cache.writes.length, 1); // 讀取不寫入
});

test('compile：句首大寫交給 candidate 判斷（initial），句中大寫不算句首', () => {
  const seen = [];
  W.compile([{ start: 0, end: 1, text: 'Throughput rises. Then Kubernetes helps! "Latency" drops' }], {
    candidate: (token, info) => { seen.push([token, info.initial]); return false; }
  });
  assert.deepEqual(seen, [['Throughput', true], ['rises', false], ['Then', true], ['Kubernetes', false], ['helps', false], ['Latency', true], ['drops', false]]);
});

test('語助詞與感嘆聲：大小寫、標點、拉長、連字號、整個片語都認得', () => {
  for (const w of ['uh', 'um', 'uhm', 'er', 'erm', 'ah', 'oh', 'eh', 'hmm', 'hm', 'mm', 'mhm', 'uh-huh', 'huh', 'ooh', 'aah',
    'Uh', 'Um,', '"oh!"', 'uhh', 'ummm', 'ohhh', 'ahh', 'hmmm', 'mmm', 'oooh', 'errr', 'uhhuh', 'mm-hmm', 'uh-oh', 'uh-uh', 'uh huh', 'oh oh', 'haha', 'ha-ha', 'aww', 'ugh']) {
    assert.equal(W.isFiller(w), true, w);
  }
});

test('語助詞：有意思的字、含 er 的字、縮寫、片語都不誤判', () => {
  for (const w of ['wow', 'well', 'like', 'right', 'okay', 'ok', 'yeah', 'oops', 'whoa', 'ouch', 'yay', 'aha', 'err', 'her', 'error', 'worker', 'teacher', 'umbrella', 'ahead', 'ohm', 'hum', 'ham', 'he', 'her-self',
    'ER', 'UM', 'AH', 'OH', 'you know', 'kind of', 'I mean', 'oh my god', 'uh well', '', '123']) {
    assert.equal(W.isFiller(w), false, w);
  }
});

test('舊資料只在顯示時濾掉：熟悉、沒分類的不列；自己標不懂、理解中、加標籤的照列；縮寫與名字保留', () => {
  for (const level of ['known', 'ignore', 'new', undefined]) assert.equal(W.hidden('oh', { level }), true, String(level));
  for (const level of ['1', '2', '3', '4']) assert.equal(W.hidden('oh', { level }), false, level);
  assert.equal(W.hidden('oh', { level: 'known', tags: ['t-work'] }), false);
  assert.equal(W.hidden('er', { level: 'known', ctx: 'She works in the ER at night.' }), false);
  assert.equal(W.hidden('er', { level: 'known', ctx: 'We asked Dr. Er about it, and Er agreed.' }), true); // 句首分不出來
  assert.equal(W.hidden('um', { level: 'known', ctx: 'She studied at UM for a year.' }), false);
  assert.equal(W.hidden('er', { level: 'known', ctx: 'I met professor Er yesterday.' }), false);
  assert.equal(W.hidden('um', { level: 'known', ctx: 'Um, I think so.' }), true);
  assert.equal(W.hidden('uh', { level: 'known', ctx: 'UH I THINK SO' }), true);
  assert.equal(W.hidden('lamp', { level: 'known' }), false);
});

test('整片單字表：語助詞不列，原文不動；使用者特地要學的可以放回來', () => {
  const cues = [{ start: 0, end: 2, text: 'Uh, um, ohhh, the turbulence was, hmm, severe.' }];
  const before = cues[0].text;
  const list = W.compile(cues, { phrases: () => [{ w: 'uh huh' }, { w: 'you know' }] });
  assert.deepEqual(list.map((e) => e.w).sort(), ['severe', 'the', 'turbulence', 'was', 'you know']);
  assert.equal(cues[0].text, before);
  assert.ok(W.compile(cues, { exclude: (w) => W.hidden(w, { level: w === 'um' ? '1' : 'new' }) }).some((e) => e.w === 'um'));
  const pick = W.createPicker({ rank: new Map(), base: (w) => w.toLowerCase(), keep: () => true });
  assert.deepEqual(['uhh', 'turbulence'].map((w) => pick(w)), [false, true]);
});
