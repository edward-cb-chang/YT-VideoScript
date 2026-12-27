// 效能量測用的學習資料：合成的（預設，模擬長期使用的規模與分布），或從一份 learning.db 的複本讀（DB=路徑，只讀）。
// scale：影片、字幕、譯文、出現紀錄、字詞都放大成幾倍。
const fs = require('node:fs');
const path = require('node:path');
const M = require('../../lib/learning.js');
const WORDS = new Function(fs.readFileSync(path.join(__dirname, '../../words.js'), 'utf8') + ';return YTT_WORDS')();
const DAY = 86400000, T0 = Date.UTC(2026, 11, 1);

function random(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }
// 一句 8～18 個字：多半是常用字，偶爾一個罕見字，字頻照 Zipf 分布
function sentences(n, seed = 1) {
  const r = random(seed);
  const pick = () => WORDS[Math.floor(r() < 0.92 ? 1500 ** r() : 4000 + r() * 9000)];
  return Array.from({ length: n }, () => {
    const s = Array.from({ length: 8 + Math.floor(r() * 10) }, pick);
    if (r() < 0.25) s.splice(3, 0, ...['figure out', 'end up', 'deal with', 'turn off'][Math.floor(r() * 4)].split(' '));
    return s.join(' ') + '.';
  });
}

function synthetic({ savedCount = 700 } = {}) {
  const rows = Object.fromEntries(M.names.map((t) => [t, []]));
  const hard = WORDS.slice(4000).filter((w) => /^[a-z]{5,}$/.test(w));
  const saved = new Set(hard.slice(0, savedCount));
  for (let v = 0; v < 41; v++) {
    const id = 'perfvid' + String(v).padStart(4, '0'), at = T0 + v * 3600000;
    rows.videos.push({ id, title: 'Performance lesson ' + v, lang: 'en', firstAt: at, lastAt: at, views: 1 });
    sentences(380, 100 + v).forEach((src, i) => {
      rows.subtitles.push({ videoId: id, start: i * 4, end: i * 4 + 4, src });
      if (i % 3) rows.translations.push({ videoId: id, provider: 'google', target: 'zh-TW', src, zh: '這是第 ' + i + ' 句的中文翻譯', start: i * 4, at });
      if (i % 10 === 0) for (const w of new Set(src.toLowerCase().match(/[a-z]+/g))) rows.occurrences.push({ word: w, videoId: id, t: i * 4, end: i * 4 + 4, ctx: src, at });
    });
  }
  let i = 0;
  for (const w of saved) {
    const at = T0 + i * 60000, v = rows.videos[i++ % 41].id;
    rows.terms.push({ ...M.newTerm(w), level: String(1 + i % 4), levelAt: at, saved: 1, m: '意思 ' + i, ctx: 'An example with ' + w + '.', at, src: [{ v, t: 40, at }], updatedAt: at });
    rows.meanings.push({ w, ctx: '', provider: 'google', m: '意思 ' + i, at });
  }
  rows.tags = M.DEFAULT_TAGS;
  return rows;
}

function fromDb(file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  if (db.prepare('PRAGMA user_version').get().user_version !== 2) throw Error('DB 要是結構 2 的複本');
  const rows = Object.fromEntries(M.names.map((t) => [t, db.prepare('SELECT * FROM ' + t).all().map((r) => Object.fromEntries(Object.entries(M.tables[t][1])
    .map(([k, type]) => [k, ['sources', 'words', 'tags'].includes(type) ? JSON.parse(r[k]) : r[k]])))]));
  db.close();
  return rows;
}

// 放大：影片整部複製成新的；字詞換成常用字表裡還沒用過的字（詞形、詞義、單字庫都跟著換）
function grow(base, scale) {
  const out = Object.fromEntries(M.names.map((t) => [t, [...base[t]]]));
  const used = new Set([...base.terms.map((t) => t.w), ...base.occurrences.map((r) => r.word)]);
  const spare = WORDS.slice(4000).filter((w) => /^[a-z]{4,}$/.test(w) && !used.has(w));
  for (let c = 1; c < scale; c++) {
    // 不能直接截前九碼：perfvid0000～perfvid0040 會被合成同一部影片。
    const copies = new Map(base.videos.map(({ id }, i) => [id, 'copy' + c.toString(36).padStart(2, '0') + i.toString(36).padStart(5, '0')]));
    const vid = (id) => copies.get(id) || id;
    const map = new Map(base.terms.map((t) => [t.w, spare.shift()]));
    const word = (w) => map.get(w) || w;
    for (const t of base.terms) out.terms.push({ ...t, w: map.get(t.w), kind: 'word', forms: [], src: t.src.map((s) => ({ ...s, v: vid(s.v) })), at: t.at < 0 ? -1 : t.at - c * DAY });
    for (const r of base.videos) out.videos.push({ ...r, id: vid(r.id), lastAt: r.lastAt - c * DAY });
    for (const t of ['subtitles', 'translations']) for (const r of base[t]) out[t].push({ ...r, videoId: vid(r.videoId) });
    for (const r of base.occurrences) out.occurrences.push({ ...r, word: word(r.word), videoId: vid(r.videoId) });
    for (const r of base.meanings) if (map.has(r.w)) out.meanings.push({ ...r, w: map.get(r.w) });
    for (const r of base.videoWords) out.videoWords.push({ ...r, w: word(r.w), videoId: vid(r.videoId) });
  }
  // 鍵重複的只留一筆（兩個字換成同一個、同一句出現兩次）
  for (const t of M.names) out[t] = [...new Map(out[t].map((r) => [JSON.stringify(M.key(t, r)), r])).values()];
  return out;
}

// 沒看過的影片要用的字幕：真實資料就從最長的幾部影片取
function newVideo(rows, n) {
  const by = new Map();
  for (const s of rows.subtitles) if (/[a-z]{3}/i.test(s.src)) by.set(s.videoId, [...(by.get(s.videoId) || []), s]);
  const lines = [...by.values()].sort((a, b) => b.length - a.length).flatMap((list) => list.sort((a, b) => a.start - b.start).map((s) => s.src));
  while (lines.length < n) lines.push(...sentences(n, lines.length));
  return lines.slice(0, n);
}
module.exports = { synthetic, fromDb, grow, newVideo, sentences };
