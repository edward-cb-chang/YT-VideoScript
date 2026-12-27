const test = require('node:test');
const assert = require('node:assert/strict');
const { synthetic, grow } = require('./perf/data');

test('效能資料放大後，影片 ID 前九碼相同也不合併，不掉出現紀錄', () => {
  const base = synthetic({ savedCount: 770 });
  const scaled = grow(base, 3);
  for (const table of ['videos', 'subtitles', 'translations', 'terms', 'occurrences']) {
    assert.equal(scaled[table].length, base[table].length * 3, table);
  }
  const ids = new Set(scaled.videos.map((v) => v.id));
  assert.equal(ids.size, 3 * 41);
  for (const table of ['subtitles', 'translations', 'occurrences']) {
    assert.ok(scaled[table].every((r) => ids.has(r.videoId)), table);
  }
  assert.ok(scaled.terms.every((t) => t.src.every((s) => ids.has(s.v))));
});
