// 片語比對：一句字幕 → 哪幾個字組成片語。純邏輯，內容腳本與 Node 測試共用。
// 片語：{ w: 原形, kind }
//   sep  動詞片語，動詞可變化，中間可夾 1～3 個字（pick it up、turn the model off）
//   pron 同上，但中間只能夾一個代名詞
//   verb 第一個字可變化，要連在一起（end up）
//   fix  照原樣連在一起（at the end of the day）
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./lemma.js') : root.YTTLemma);
  if (node) module.exports = api;
  else root.YTTPhrases = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, ({ lemmas }) => {
  const TOKEN = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;
  const SOUND_CUE = /\[[^\]\[]{1,40}\]/g;
  const POSSESSIVE = new Set(['my', 'your', 'his', 'her', 'its', 'our', 'their', "one's"]);
  const PRONOUN = new Set(['it', 'them', 'this', 'that', 'him', 'her', 'me', 'us', 'you']);
  // 夾在中間的字不會是這些：碰到就不是同一個片語
  const STOP = new Set(['and', 'or', 'but', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'is', 'are', 'was', 'were', 'which', 'because', 'so',
    'if', 'when', 'i', 'we', 'he', 'she', 'they', 'um', 'uh']);
  const lower = (t) => t.toLowerCase().replace(/’/g, "'");

  // brk：和前一個字之間有標點（片語不跨標點）。音效標記不是字，和畫面上可以點的字一一對應。
  function tokenize(text) {
    const s = String(text || '').replace(SOUND_CUE, (m) => '.'.repeat(m.length));
    let end = 0;
    return [...s.matchAll(TOKEN)].map((m, i) => {
      const tok = { t: lower(m[0]), brk: i > 0 && /[.!?;:,]/.test(s.slice(end, m.index)), L: lemmas(m[0]) };
      end = m.index + m[0].length;
      return tok;
    });
  }

  function compile(list) {
    const byFirst = new Map();
    for (const p of list) {
      const words = p.w.split(' ');
      // 自選片語可能以變化形開頭（mitigates the risk）：用它的原形也找得到，mitigated the risk 才對得上
      for (const first of p.kind === 'verb' ? lemmas(words[0]) : [words[0]]) {
        if (!byFirst.has(first)) byFirst.set(first, []);
        byFirst.get(first).push({ ...p, words });
      }
    }
    return byFirst;
  }

  const exact = (tok, w) => tok.t === w || (w === "one's" && (POSSESSIVE.has(tok.t) || tok.t.endsWith("'s")));
  function matchOne(tokens, s, p) {
    if (p.kind === 'fix' && !exact(tokens[s], p.words[0])) return null;
    const idx = [s];
    for (let k = 1; k < p.words.length; k++) {
      const from = idx[k - 1] + 1;
      const gap = k > 1 ? 0 : p.kind === 'sep' ? 3 : p.kind === 'pron' ? 1 : 0;
      let hit = -1;
      for (let j = from; j <= from + gap && j < tokens.length; j++) {
        if (tokens[j].brk) break;
        if (exact(tokens[j], p.words[k])) { hit = j; break; }
        if (STOP.has(tokens[j].t) || (p.kind === 'pron' && !PRONOUN.has(tokens[j].t))) break;
      }
      if (hit < 0) return null;
      idx.push(hit);
    }
    return idx;
  }

  // 回傳 [{ w, kind, idx }]（依出現順序，互不重疊；重疊時留字數多的）
  function match(tokens, byFirst) {
    const found = [];
    tokens.forEach((tok, s) => {
      const seen = new Set();
      for (const l of [...tok.L, ...(POSSESSIVE.has(tok.t) ? ["one's"] : [])]) {
        for (const p of byFirst.get(l) || []) {
          if (seen.has(p.w)) continue;
          const idx = matchOne(tokens, s, p);
          if (idx) { seen.add(p.w); found.push({ ...p, idx }); }
        }
      }
    });
    found.sort((a, b) => b.idx.length - a.idx.length || (a.idx.at(-1) - a.idx[0]) - (b.idx.at(-1) - b.idx[0]) || a.idx[0] - b.idx[0]);
    const used = new Set();
    const out = [];
    for (const { words, ...f } of found) {
      const span = Array.from({ length: f.idx.at(-1) - f.idx[0] + 1 }, (_, i) => f.idx[0] + i); // 夾在中間的字也算這個片語的範圍
      if (span.some((i) => used.has(i))) continue;
      span.forEach((i) => used.add(i));
      out.push(f);
    }
    return out.sort((a, b) => a.idx[0] - b.idx[0]);
  }

  // Claude 回的一項 { base, quote, line } → 字幕裡真的有嗎？lines：[{ id, text }]。
  // 先看指定的行，再看前後三行；quote 要照抄得到，base 的每個字都要對得上 quote 裡的某個詞形。
  function locate(item, lines) {
    const quote = tokenize(item.quote).map((x) => x.t);
    const at = lines.findIndex((l) => l.id === item.line);
    if (!quote.length || quote.length > 7 || at < 0) return null;
    const base = lower(item.base).split(' ');
    for (const d of [0, -1, 1, -2, 2, -3, 3]) {
      const line = lines[at + d];
      if (!line) continue;
      const toks = tokenize(line.text);
      for (let s = 0; s + quote.length <= toks.length; s++) {
        if (!quote.every((w, k) => toks[s + k].t === w)) continue;
        const idx = [];
        let j = s;
        for (const b of base) {
          while (j < s + quote.length && !toks[j].L.has(b) && !exact(toks[j], b)) j++;
          if (j >= s + quote.length) return null;
          idx.push(j++);
        }
        return { line: line.id, idx };
      }
    }
    return null;
  }
  return { tokenize, compile, match, locate };
});
