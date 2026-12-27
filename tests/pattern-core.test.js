const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/pattern-core.js');
const { PATTERNS } = require('../lib/pattern-list.js');
const cues = (...texts) => texts.map((text, i) => ({ text, start: i * 3, end: i * 3 + 3 }));
const find = (frame, ...texts) => P.find(P.parse(frame), P.stream(cues(...texts)));
const fills = (frame, ...texts) => find(frame, ...texts).map((h) => h.fills);

test('太普通、沒有空格、空格太多或切不開的框架不收', () => {
  for (const f of ['It is {adj}', 'There is {noun}', 'I think {clause}', 'I want to {verb}', '{noun} is {adj}']) assert.equal(P.parse(f).trivial, true, f);
  assert.equal(P.parse('at the end of the day').error, 'fixed');
  assert.equal(P.parse('{noun} {verb} because {clause} so {clause}').error, 'loose');
  assert.equal(P.parse('call {noun} {noun} today').error, 'loose');
  for (const f of ['The {thing} is ___', 'What if ...', 'and/or {noun}', '', null, '{verb', 'x'.repeat(130)]) assert.ok(P.parse(f).error, String(f));
});

test('動詞空格已包含受詞：後面多寫的空格併掉', () => {
  assert.equal(P.parse("We're much better off {ving} {noun}").frame, "We're much better off {ving}");
});

test('同一個句型有同一個鍵：人稱、縮寫、that、why、程度副詞、空格種類都不影響', () => {
  const same = (...fs) => assert.equal(new Set(fs.map(P.keyOf)).size, 1, fs.map(P.keyOf).join(' ｜ '));
  same('The reason we {verb} is that {clause}', 'The reason why {clause} is {clause}', 'The reason {clause} was that {clause}');
  same("I'm worried that {clause}", 'We are worried {clause}');
  same("It's much more important to {verb} than to {verb}", 'It is more important to {verb} than to {verb}');
  assert.notEqual(P.keyOf('What if we {verb}?'), P.keyOf('What if we {verb} instead of {ving}?'));
  assert.equal(P.tidy("I think we can't afford to {verb}").key, P.keyOf("We can't afford to {verb}"));
  assert.equal(P.tidy('And the result is that {clause}').key, P.keyOf('The result is that {clause}'));
});

test('自動字幕：沒有標點、跨行、um、重複字、時態和人稱變化都找得到', () => {
  assert.deepEqual(fills('The reason we {verb} is that {clause}', 'so um the reason that the the team', 'moved off redis was just that it', 'kept falling over'), [['the the team moved off redis', 'it kept falling over']]);
  assert.equal(find("I'd rather {verb} than {verb}", "I'd rather be in a zombie apocalypse then robot").length, 1);
  assert.equal(find("I'm not sure if {clause}", "we're not really sure if they need it").length, 1);
  const [h] = find('Do you mind {ving}?', 'okay do you mind', 'dropping this link in the agenda');
  assert.deepEqual([h.line, h.lastLine, h.text], [0, 1, 'do you mind dropping this link in the agenda']);
});

test('不跨句：句號、長停頓、音效標記都會斷開', () => {
  assert.equal(find('Do you mind {ving}?', 'Do you mind.', 'Dropping the ball is bad.').length, 0);
  const gap = [{ text: 'do you mind', start: 0, end: 2 }, { text: 'dropping this link', start: 9, end: 11 }];
  assert.equal(P.find(P.parse('Do you mind {ving}?'), P.stream(gap)).length, 0);
  assert.equal(find('Do you mind {ving}?', 'do you mind', '[Music]', 'dropping it').length, 1); // 標記只是一行沒有字
});

test('明顯不是同一個意思的不算', () => {
  assert.equal(find('The way {clause} is that {clause}', "the way that we're assessing maturity but not today").length, 0); // we're 的 're 不是主要動詞
  assert.equal(find('Do you mind {ving}?', 'do you mind if I sit here').length, 0);
  assert.equal(find('What if we {verb}?', 'what if').length, 0);
  assert.equal(find("I don't think we should {verb}", 'I think we should ship it').length, 0); // 少了否定
  assert.equal(find('What if we {verb} instead of {ving}?', 'what if we use this instead of the old one').length, 0);
});

test('兩個相連的子句：有標點看逗號，沒標點看下一個主詞', () => {
  assert.deepEqual(fills('As long as {clause}, {clause}', 'As long as you have access, any two issues work.'), [['you have access', 'any two issues work']]);
  assert.deepEqual(fills('As long as {clause}, {clause}', 'as long as you have access to both of those issues you can relate any two issues'), [['you have access to both of those issues', 'you can relate any two issues']]);
});

test('同一處對到好幾個句型時留最具體的', () => {
  const list = ['The way {clause} is that {clause}', 'The way I look at it is {clause}'].map((f) => ({ key: f, pattern: P.parse(f) }));
  assert.deepEqual(P.findMany(list, P.stream(cues('the way I look at it is we need one owner'))).map((h) => h.key), ['The way I look at it is {clause}']);
});

test('句型裡面的句型不重複算', () => {
  const list = ['I want to make sure that {clause}', 'It makes sense to {verb}', 'Just to make sure {clause}'].map((f) => ({ key: f, pattern: P.parse(f) }));
  assert.deepEqual(P.findMany(list, P.stream(cues('I just want to make sure that this works'))).map((h) => h.key), ['I want to make sure that {clause}']);
});

test('核對 Claude 的例句：照字找得到、句型對得上才收', () => {
  const st = P.stream(cues('okay so', 'I I want to put less emphasis on the', 'exact score', 'and more emphasis on the data'));
  const frame = 'I want to put less emphasis on {noun} and more emphasis on {noun}';
  const quote = 'I want to put less emphasis on the exact score and more emphasis on the data';
  const r = P.verify({ frame, quote }, st, 1);
  assert.equal(r.ok, true);
  assert.deepEqual(r.example.fills, ['the exact score', 'the data']);
  assert.equal(P.verify({ frame, quote: quote.replace('exact', 'final') }, st, 1).why, 'quote');              // 編的例句
  assert.equal(P.verify({ frame: 'I need to put {noun} on {noun}', quote }, st, 1).why, 'mismatch');        // 框架和例句不符
  assert.equal(P.verify({ frame, quote }, st, 30).why, 'quote');                                             // 行號差太遠
  assert.equal(P.verify({ frame: 'I want to {verb}', quote }, st, 1).why, 'trivial');
});

test('內建表：每一個都能用、不重複，換成最簡單的內容後找得到自己', () => {
  const sample = { verb: 'change the plan', ving: 'changing the plan', done: 'changed the plan', noun: 'the plan', adj: 'simple', clause: 'the team changed it' };
  const keys = new Set();
  for (const p of PATTERNS) {
    const q = P.parse(p.frame);
    assert.equal(q.error, undefined, p.frame);
    assert.ok(!keys.has(p.key), '重複：' + p.frame);
    keys.add(p.key);
    assert.ok(Object.hasOwn(P.PURPOSES, p.purpose) && p.zh.includes('…') && [1, 2, 3].includes(p.level), p.frame);
    const said = p.frame.replace(/\{([a-z]+)\}/g, (_, s) => sample[s]);
    assert.ok(P.matches(q, said), `${p.frame} ← ${said}`);
  }
});

test('一萬六千行、一百個句型在 3 秒內', () => {
  const lines = cues(...Array.from({ length: 16000 }, (_, i) => (i % 50 ? `we were talking about item ${i} and how the team is going to ship it` : 'the reason we moved is that it was slow')));
  const list = PATTERNS.map((p) => ({ key: p.key, pattern: P.parse(p.frame) }));
  const t = performance.now();
  assert.ok(P.findMany(list, P.stream(lines)).length >= 200); // 一個句型一部影片最多 200 處
  assert.ok(performance.now() - t < 3000);
});
