// 詞形還原、片語比對與把 Claude 的結果對回字幕。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../lib/lemma');
const P = require('../lib/phrase-match');

const page = {};
vm.createContext(page);
for (const f of ['words.js', 'phrases.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), page);
const LIST = JSON.parse(vm.runInContext('JSON.stringify(YTT_PHRASE_LIST)', page));
const WORDS = vm.runInContext('YTT_WORDS', page);
const rules = P.compile(LIST);
const find = (text, r = rules) => P.match(P.tokenize(text), r).map((x) => [x.w, ...x.idx]);

test('原形：詞形合併到常用字表裡的原形；自成一字、有疑問的不動；片語不拆', () => {
  const base = L.baseOf(new Map([...WORDS].map((w, i) => [w, i])));
  const same = { scrutinized: 'scrutinize', scrutinizing: 'scrutinize', valves: 'valve', latencies: 'latency', elaborated: 'elaborate', hopped: 'hop', hoping: 'hope', dictated: 'dictate' };
  for (const [w, b] of Object.entries(same)) assert.equal(base(w), b, w);
  for (const w of ['compelling', 'daunting', 'staggering', 'leaves', 'glasses', 'lens', 'species', 'interesting', 'news', 'this', 'seasoned', 'zzzyx', 'raised money']) assert.equal(base(w), w, w);
  assert.equal(base(base('scrutinizing')), base('scrutinizing'));
});

const base = L.baseOf(new Map([...WORDS].map((w, i) => [w, i])));
test('原形：去掉字尾後不像字的不還原；短的不規則變化、挑錯的例外', () => {
  for (const w of ['thing', 'seed', 'feed', 'evening', 'shed', 'herring', 'willing', 'bore', 'during', 'refreshing', 'intimidating', 'confusing', 'mars', 'odds', 'was', 'its', 'has', 'bed', 'red']) assert.equal(base(w), w, w);
  const same = { noted: 'note', ran: 'run', fed: 'feed', ate: 'eat', lapsed: 'lapse', docking: 'dock', corpses: 'corpse', dying: 'die', used: 'use', planning: 'plan', carried: 'carry', panicked: 'panic', breathing: 'breathe', mitigates: 'mitigate', resolves: 'resolve', assigned: 'assign', hypotheses: 'hypothesis', crises: 'crisis', wolves: 'wolf', mice: 'mouse' };
  for (const [w, b] of Object.entries(same)) if (base(w) !== w) assert.equal(base(w), b, w);
  for (const w of ['noted', 'ran', 'fed', 'docking', 'corpses', 'dying']) assert.notEqual(base(w), w, w);
});

test('原形：最常用的 20,000 字，還原後一定像個字，再還原一次不變', () => {
  let n = 0;
  for (const w of [...WORDS].slice(0, 20000)) {
    const b = base(w);
    if (b === w) continue;
    n++;
    if (!w.endsWith('s')) assert.match(b, /[aeiouy]/, w + '→' + b);
    assert.ok(b.length > 2 && !['the', 'her', 'she', 'not', 'his', 'fee'].includes(b) || w === 'fees', w + '→' + b);
    assert.equal(b[0] === w[0] || ['eat', 'awake'].includes(b), true, w + '→' + b);
  }
  assert.ok(n > 5000, String(n));
});

test('lookupKeys：所有格、彎引號、連字號；縮寫不是所有格', () => {
  const keys = (w) => L.lookupKeys(w, base);
  assert.deepEqual(keys("Algorithm’s").keys, ["algorithm's", 'algorithm']);
  assert.equal(keys("Algorithm's").fallback, 'algorithm');
  assert.equal(keys("companies'").fallback, 'company');
  assert.deepEqual(keys('shouldn’t').keys, ["shouldn't"]);
  assert.equal(keys("it's").fallback, "it's");
  assert.deepEqual(keys('mitigation-first'), { keys: ['mitigation-first'], parts: ['mitigation', 'first'], fallback: 'mitigation-first' });
  assert.equal(keys('raise money').fallback, 'raise money');
});

test('自選片語以變化形開頭：其他時態也對得上', () => {
  const r = P.compile([{ w: 'mitigates the risk', kind: 'verb' }]);
  for (const t of ['It mitigated the risk', 'to mitigate the risk', 'mitigating the risk', 'mitigates the risk']) assert.equal(find(t, r)[0]?.[0], 'mitigates the risk', t);
});

test('片語：時態、被隔開的動詞片語、所有格、標點與音效標記', () => {
  assert.deepEqual(find('We picked it up and turned the model off, then raised money.'), [['pick up', 1, 3], ['turn off', 5, 8], ['raise money', 10, 11]]);
  assert.deepEqual(find('He figured out, they figure it out.'), [['figure out', 1, 2], ['figure out', 4, 6]]);
  assert.deepEqual(find('Turn it. On it'), []); // 不跨標點
  assert.deepEqual(find('turn left and on'), []);
  assert.deepEqual(find('over [Music] time'), []);
  assert.deepEqual(find("At the end of the day it makes sense"), [['at the end of the day', 0, 1, 2, 3, 4, 5], ['make sense', 7, 8]]);
  assert.deepEqual(find('We raise the money', P.compile([{ w: 'raise money', kind: 'sep' }])), [['raise money', 1, 3]]);
  assert.deepEqual(find('change my mind', P.compile([{ w: "change one's mind", kind: 'verb' }])), [["change one's mind", 0, 1, 2]]);
});

test('片語清單：格式一致、不重複，舊清單的片語一個不少', () => {
  assert.ok(LIST.length > 700, String(LIST.length));
  assert.equal(new Set(LIST.map((p) => p.w)).size, LIST.length);
  for (const p of LIST) assert.match(p.w, /^[a-z'-]+( [a-z'-]+)+$/);
  const all = new Set(LIST.map((p) => p.w));
  for (const w of [...vm.runInContext('YTT_PHRASAL', page), ...vm.runInContext('YTT_IDIOMS', page)]) assert.ok(all.has(w), w);
  for (const w of ['open source', 'over time', 'make sense', 'have access to', 'raise money']) assert.ok(all.has(w), w);
});

test('locate：Claude 的 quote 要在字幕裡找得到、原形對得上，行號差幾行也找得到', () => {
  const lines = [{ id: 7, text: 'First we picked it up quickly.' }, { id: 8, text: 'Nothing here.' }];
  assert.deepEqual(P.locate({ base: 'pick up', quote: 'picked it up', line: 7 }, lines), { line: 7, idx: [2, 4] });
  assert.deepEqual(P.locate({ base: 'pick up', quote: 'Picked it up', line: 8 }, lines), { line: 7, idx: [2, 4] });
  assert.equal(P.locate({ base: 'run', quote: 'picked it up', line: 7 }, lines), null);
  assert.equal(P.locate({ base: 'pick up', quote: 'not in there', line: 7 }, lines), null);
  assert.equal(P.locate({ base: 'pick up', quote: 'picked it up', line: 99 }, lines), null);
});
