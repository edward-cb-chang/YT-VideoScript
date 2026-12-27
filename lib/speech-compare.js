// 跟讀比對：把「辨識出的文字」和原句逐字對照（純邏輯，跟讀頁面與 Node 測試共用；不連網、不需要 Claude）。
// 縮寫（I'm／I am）、數字（25／twenty five）、大小寫、標點、連字號、分開或合寫（every day／everyday）都不算錯。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTTCompare = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const ONES = Object.fromEntries('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').map((w, i) => [w, i]));
  const TENS = Object.fromEntries('twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((w, i) => [w, (i + 2) * 10]));
  const SCALE = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12 };
  const ORDINAL = Object.fromEntries('zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth'.split(' ').map((w, i) => [w, i]));
  Object.keys(TENS).forEach((w) => { ORDINAL[w.replace(/y$/, 'ieth')] = TENS[w]; });
  const DECADE = Object.fromEntries(Object.keys(TENS).map((w) => [w.replace(/y$/, 'ies'), TENS[w] + 's']));
  const CURRENCY = { $: ['dollar', 'dollars'], '£': ['pound', 'pounds'], '€': ['euro', 'euros'], '¥': ['yen'] };
  // 整個字換成幾個字
  const WHOLE = {
    "won't": ['will', 'not'], "can't": ['can', 'not'], cannot: ['can', 'not'], "shan't": ['shall', 'not'], "ain't": ['is', 'not'],
    "let's": ['let', 'us'], "y'all": ['you', 'all'], "ma'am": ['madam'], gonna: ['going', 'to'], wanna: ['want', 'to'], gotta: ['got', 'to'], gimme: ['give', 'me'],
    lemme: ['let', 'me'], kinda: ['kind', 'of'], sorta: ['sort', 'of'], outta: ['out', 'of'], dunno: ['do', 'not', 'know'], "'cause": ['because'], cuz: ['because'], "'em": ['them'],
    ok: ['okay'], 'o.k.': ['okay'], alright: ['all', 'right'], mr: ['mister'], 'mr.': ['mister'], 'dr.': ['doctor'], 'vs.': ['versus'], vs: ['versus'], 'etc.': ['et', 'cetera'], etc: ['et', 'cetera'], '&': ['and'], '%': ['percent'], '+': ['plus'], '=': ['equals']
  };
  const TAILS = { "'m": ['am'], "'re": ['are'], "'ve": ['have'], "'ll": ['will'], "'d": ['would', 'had', 'did'] };
  const SUBJECTS = /^(it|he|she|that|this|there|here|what|who|where|when|how|why|everyone|everybody|everything|someone|somebody|something|nobody|nothing)$/; // 後面的 's 是 is／has；其他名詞可能是所有格
  const FILLER = /^(um+|uh+|uhm+|er+|erm|hm+|mm+|mhm|ah)$/;

  // 一個寫法 → 幾個比對單位 [{ alts, optional? }]。alts 的第一個是標準寫法
  const unit = (...alts) => ({ alts });
  function expand(raw) {
    const w = raw.toLowerCase();
    if (Object.hasOwn(WHOLE, w)) return WHOLE[w].map((x) => unit(x));
    let m = /^([$£€¥])(.+)$/.exec(w);
    if (m) return [...expand(m[2]), { alts: CURRENCY[m[1]], money: true }];
    m = /^(.+)%$/.exec(w);
    if (m) return [...expand(m[1]), unit('percent')];
    if (/^\d[\d,]*(\.\d+)?$/.test(w)) return [unit(w.replace(/,/g, ''))];
    m = /^(\d[\d,]*)(st|nd|rd|th)$/.exec(w);
    if (m) return [unit(m[1].replace(/,/g, '') + 'th')];
    m = /^(\d+)'?s$/.exec(w);
    if (m) return [unit(m[1] + 's')];
    m = /^(\d+(?:\.\d+)?)([kmb])$/.exec(w);
    if (m) return [unit(String(Number((m[1] * { k: 1e3, m: 1e6, b: 1e9 }[m[2]]).toPrecision(12))))];
    if (/^\d+[:/]\d+$/.test(w)) return w.split(/[:/]/).map((x) => unit(String(Number(x))));
    if (/\d/.test(w)) return (w.match(/\d+|[a-z']+/g) || []).map((x) => unit(x)); // 4k、mp3
    m = /^(.+)n't$/.exec(w);
    if (m) return [unit(m[1]), unit('not')];
    m = /^(.+)('m|'re|'ve|'ll|'d)$/.exec(w);
    if (m) return [...expand(m[1]), unit(...TAILS[m[2]])];
    m = /^(.+)'s$/.exec(w);
    if (m) return [unit(m[1]), { alts: ['is', 'has', 's'], optional: !SUBJECTS.test(m[1]) }];
    const plain = w.replace(/'/g, '');
    if (plain === 'oh') return [unit('oh', '0')]; // nineteen oh five
    return plain ? [FILLER.test(plain) ? { alts: [plain], optional: true } : unit(plain)] : [];
  }

  // 相鄰的數字詞合成一個數字：twenty five → 25、two thousand and five → 2005、2.5 million → 2500000。
  // 年份這類分開念的（nineteen ninety）留成 19、90，比對時再合起來
  function mergeNumbers(units) {
    const out = [];
    const word = (i) => (i < units.length && !units[i].optional && units[i].alts.length === 1 ? units[i].alts[0] : '');
    const digits = (s) => /^\d+(\.\d+)?$/.test(s);
    for (let i = 0; i < units.length;) {
      let k = i, total = 0, part = null, suffix = '';
      const has = (t, w) => Object.hasOwn(t, w);
      if (word(k) === 'a' && has(SCALE, word(k + 1))) { part = 1; k++; }
      for (; k < units.length; k++) {
        const w = word(k);
        const low = part == null ? 0 : part % 100;
        const tensOpen = part != null && low >= 20 && low % 10 === 0 && Number.isInteger(part); // twenty ＿
        const open = part == null || (part >= 100 && part % 100 === 0);                           // two hundred ＿
        if (has(ONES, w) && (open || (tensOpen && ONES[w] > 0 && ONES[w] < 10 && !units[k - 1].typed))) part = (part || 0) + ONES[w];
        else if (has(TENS, w) && open) part = (part || 0) + TENS[w];
        else if (digits(w) && part == null) part = Number(w);
        else if (w === 'hundred' && part > 0 && part < 100) part *= 100;
        else if (has(SCALE, w) && w !== 'hundred' && part != null) { total += part * SCALE[w]; part = null; }
        else if (w === 'and' && k > i && (part == null || (part >= 100 && part % 100 === 0)) && (has(ONES, word(k + 1)) || has(TENS, word(k + 1)))) continue;
        else if (w === 'point' && part != null && (has(ONES, word(k + 1)) || digits(word(k + 1)))) {
          let frac = '';
          while (has(ONES, word(k + 1)) || digits(word(k + 1))) { k++; frac += has(ONES, word(k)) ? ONES[word(k)] : word(k); }
          part = Number(part + '.' + frac);
        } else if (has(ORDINAL, w) && (open || (tensOpen && ORDINAL[w] < 10))) { part = (part || 0) + ORDINAL[w]; suffix = 'th'; k++; break; }
        else if (has(DECADE, w) && part == null) { part = DECADE[w]; k++; break; }
        else break;
      }
      if (k === i || (part == null && !total)) { out.push(units[i++]); continue; }
      const value = typeof part === 'string' ? part : String(Number((total + (part || 0)).toPrecision(15))) + suffix;
      const from = units.slice(i, k);
      out.push({ alts: [value], words: [...new Set(from.flatMap((u) => u.words))], number: true });
      i = k;
    }
    // $2.5 million：金額單位移到整個數字後面
    for (let i = 0; i < out.length - 1; i++) {
      if (!out[i].money || !out[i + 1].alts[0] || !Object.hasOwn(SCALE, out[i + 1].alts[0]) || !out[i - 1]?.number) continue;
      const n = out[i - 1], s = out[i + 1];
      out.splice(i - 1, 3, { ...n, alts: [String(Number((n.alts[0] * SCALE[s.alts[0]]).toPrecision(15)))], words: [...new Set([...n.words, ...s.words])] }, out[i]);
    }
    return out;
  }

  // 原文切成 [{ text, word }]：word＝要比對的字，其他是空白、標點、[Music] 這類標記
  const WORD = /\[[^\][]{1,40}\]|[$£€¥]?\d[\d,]*(?:\.\d+)?(?:[:/]\d+)?(?:%|'?[A-Za-z]+)?|'?[A-Za-z\u00C0-\u024F]+(?:'[A-Za-z]+)*'?|[&%+=]/g;
  function split(text) {
    const s = String(text || '').replace(/[’‘ʼ]/g, "'");
    const out = [];
    let at = 0;
    for (const m of s.matchAll(WORD)) {
      let w = m[0], start = m.index;
      if (w[0] !== '[') {
        if (/^'/.test(w) && !Object.hasOwn(WHOLE, w.toLowerCase())) { w = w.slice(1); start++; }   // 引號不是字的一部分
        if (/'$/.test(w)) w = w.slice(0, -1);
        if (/^\d[\d,]*,$/.test(w)) w = w.replace(/,+$/, '');
        if (/^(mr|dr|vs|etc|o\.k)$/i.test(w) && s[start + w.length] === '.') w += '.';
      }
      if (start > at) out.push({ text: s.slice(at, start), word: false });
      out.push({ text: w, word: w[0] !== '[' });
      at = start + w.length;
    }
    if (at < s.length) out.push({ text: s.slice(at), word: false });
    return out;
  }
  function unitsOf(tokens) {
    const words = tokens.filter((t) => t.word);
    return mergeNumbers(words.flatMap((t, i) => expand(t.text).map((u) => ({ ...u, words: [i], typed: /\d/.test(t.text) }))));
  }

  // 兩個字像不像（0～1）：只用來決定「聽成別的字」要配給誰
  function similar(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) row[j] = Math.min(row[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1]));
      prev = row;
    }
    return 1 - prev[b.length] / Math.max(a.length, b.length, 1);
  }
  const joins = (list) => list.reduce((acc, u) => acc.flatMap((s) => [...u.alts, ...(u.optional ? [''] : [])].map((x) => s + x)), ['']);
  const sameWord = (a, b) => a.alts.some((x) => b.alts.includes(x));

  // 原句 text、辨識文字 heard → { tokens: [{ text, word, status?, heard? }], extra: [{ after, text }], ok, total }
  // status：'ok' 聽出來了；'missing' 沒聽到；'diff' 聽成別的字（heard）。after：多出來的字接在第幾個字後面（-1＝最前面）
  function compare(text, heard) {
    const tokens = split(text);
    const said = split(String(heard || '')).filter((t) => t.word);
    const A = unitsOf(tokens), B = unitsOf(said);
    const n = A.length, m = B.length;
    const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity));
    const step = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
    cost[0][0] = 0;
    const relax = (i, j, c, s) => { if (c < cost[i][j] - 1e-9) { cost[i][j] = c; step[i][j] = s; } };
    for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
      const c = cost[i][j];
      if (i < n && j < m) {
        if (sameWord(A[i], B[j])) relax(i + 1, j + 1, c, ['ok', 1, 1]);
        else {
          const s = similar(A[i].alts[0], B[j].alts[0]);
          relax(i + 1, j + 1, c + (s >= 0.5 ? 1.1 : s >= 0.25 ? 1.5 : 1.9), ['diff', 1, 1]);
        }
        // 分開或合寫：every day／everyday、John's／Johns、nineteen ninety／1990
        for (let x = 1; x <= 3 && i + x <= n; x++) for (let y = 1; y <= 3 && j + y <= m; y++) {
          if (x * y === 1 || (x > 1 && y > 1)) continue;
          const right = new Set(joins(B.slice(j, j + y)));
          if (joins(A.slice(i, i + x)).some((s) => s && right.has(s))) relax(i + x, j + y, c + 0.01, ['ok', x, y]);
        }
      }
      if (i < n) relax(i + 1, j, c + (A[i].optional ? 0.02 : 1), [A[i].optional ? 'ok' : 'missing', 1, 0]);
      if (j < m) relax(i, j + 1, c + (B[j].optional ? 0.02 : 1), ['extra', 0, 1]);
    }
    const words = tokens.filter((t) => t.word).map(() => ({ bad: false, hits: 0, heard: [] }));
    const spoken = (units) => [...new Set(units.flatMap((u) => u.words))].map((k) => said[k].text);
    const extra = [];
    for (let i = n, j = m; i || j;) {
      const [kind, x, y] = step[i][j];
      i -= x; j -= y;
      const mine = A.slice(i, i + x).flatMap((u) => u.words);
      if (kind === 'extra') { if (!B[j].optional) extra.unshift({ after: i ? A[i - 1].words.at(-1) : -1, text: spoken([B[j]]).join(' ') }); continue; }
      for (const k of new Set(mine)) {
        const w = words[k];
        if (kind === 'missing') w.bad = true; else if (kind === 'ok') w.hits++;
        else { w.bad = true; w.heard.unshift(...spoken(B.slice(j, j + y))); }
      }
    }
    let k = 0, ok = 0;
    for (const t of tokens) {
      if (!t.word) continue;
      const w = words[k++];
      t.status = !w.bad ? 'ok' : w.heard.length ? 'diff' : 'missing';
      if (t.status === 'diff') t.heard = [...new Set(w.heard)].join(' ');
      if (t.status === 'missing' && w.hits) { t.status = 'diff'; t.heard = '只聽到一部分'; }
      if (t.status === 'ok') ok++;
    }
    return { tokens, extra, ok, total: words.length };
  }

  return { split, compare };
});
