// 句型（可以換字的句子框架）：定義、鍵、過濾、在字幕裡比對。純邏輯，不連網、不需要 AI；內容腳本、背景程式與 Node 測試共用。
//
// 句型框架寫成 "The reason {clause} is that {clause}"：大括號是空格，其他是固定字。
// 空格種類：verb 原形動詞開頭、ving 動名詞開頭、done 過去分詞開頭、noun 名詞、adj 形容詞、clause 完整子句（主詞＋動詞）。
// 比對時：人稱（I／we／they）、be 動詞、時態變化、縮寫（we're／we are）、句中的 um／just／重複字都不影響；
// 自動字幕一句話常拆成好幾行，所以是把相連的行接起來比，遇到句號、問號或長停頓才斷開。
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./lemma.js') : root.YTTLemma);
  if (node) module.exports = api;
  else root.YTTPattern = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, ({ lemmas: lemmasOf }) => {
  const known = new Map(); // 同一個字不重算
  const lemmas = (w) => { let x = known.get(w); if (!x) { if (known.size > 60000) known.clear(); known.set(w, x = lemmasOf(w)); } return x; };
  const set = (s) => new Set(s.split(' '));
  const SLOTS = {
    verb: { zh: '動詞', hint: '原形動詞開頭', min: 1, max: 12 },
    ving: { zh: '動詞-ing', hint: '動名詞開頭', min: 1, max: 12 },
    done: { zh: '過去分詞', hint: '過去分詞開頭', min: 1, max: 12 },
    noun: { zh: '名詞', hint: '人、事、物', min: 1, max: 9 },
    adj: { zh: '形容詞', hint: '形容詞', min: 1, max: 4 },
    clause: { zh: '子句', hint: '主詞＋動詞', min: 2, max: 18 }
  };
  const PURPOSES = {
    suggest: '提出建議', cause: '說明原因', compare: '比較', disagree: '委婉反對', clarify: '確認與釐清', explain: '解釋做法',
    opinion: '表達看法', condition: '假設與條件', request: '提出需求', risk: '提醒風險', plan: '說明計畫', summary: '歸納重點'
  };

  // ---------- 字 ----------
  const SUBJ = set('i we you he she they'), OBJ = set('me us you him her them'), POSS = set('my our your his her their');
  const BE = set("am is are was were 's 're 'm"), WILL = set("will would 'll 'd"), CAN = set('can could'), DO = set('do does did'), HAVE = set("have has had 've");
  const CLASSES = [['be', BE], ['will', WILL], ['can', CAN], ['do', DO], ['have', HAVE]];
  const WHOLE = { gonna: 'going to', wanna: 'want to', gotta: 'got to', cannot: 'can not', "can't": 'can not', "won't": 'will not', "ain't": 'is not', kinda: 'kind of', sorta: 'sort of', "let's": "let's" };
  const FILLER = /^(um+|uh+|uhm+|er+|erm|hm+|mm+|mhm|ah)$/;
  const SKIP = set('just really actually also like probably maybe basically definitely still even simply quite much');  // 夾在固定字之間、空格前面都可以略過
  const LOOSE = set('just really actually basically definitely quite much');  // 框架裡有這些字也不算在鍵裡：It's much more important ＝ It's more important
  const DET = set('the a an this that these those some any every each no my our your his her its their');
  const PREP = set('of in on at for with from by about into over under between through than as');
  const CONJ = set('and or but because so if when while which who whom whose what where why how though although unless whether');
  const MODAL = new Set([...WILL, ...CAN, 'should', 'might', 'may', 'must', 'shall']);
  const isPron = (t) => SUBJ.has(t) || OBJ.has(t) || t === 'it';

  // 字幕文字 → [{ t, s, e }]；縮寫拆成兩個字（we're → we ＋ 're），音效標記不算字
  const RAW = /[A-Za-z0-9]+(?:['’.\-/][A-Za-z0-9]+)*(?:['’](?=\s|$))?|\{[a-z]+\}/g;
  function words(text) {
    const src = String(text || '');
    const s = src.replace(/\[[^\][]{1,40}\]/g, (m) => ' '.repeat(m.length));
    const out = [];
    let end = 0;
    for (const m of s.matchAll(RAW)) {
      const w = m[0].toLowerCase().replace(/’/g, "'").replace(/'$/, '');
      const pos = { s: m.index, e: m.index + m[0].length, comma: /,/.test(s.slice(end, m.index)), brk: out.length > 0 && /[.?!;](?:["'”’)\]]*\s|$)/.test(s.slice(end, m.index)) };
      end = pos.e;
      let parts = Object.hasOwn(WHOLE, w) ? WHOLE[w].split(' ') : null;
      if (!parts) {
        const c = /^(.+)n't$/.exec(w) || /^(.+)('m|'re|'ve|'ll|'d|'s)$/.exec(w);
        parts = !c ? [w] : [c[1], c[2] || 'not'];
      }
      parts.forEach((t, i) => out.push({ t, ...pos, brk: i === 0 && pos.brk, comma: i === 0 && pos.comma }));
    }
    return out;
  }

  // ---------- 句型框架 ----------
  // 每個固定字的份量：太普通的字湊不成值得練的句型（It is ___、I think ___、I want to ___）
  const FUNC = set("i we you he she they it me us him her them my our your his their the a an this that these those there here be am is are was were 's 're 'm been being to of in on at for with from by about and or do does did have has had 've will 'll 'd let's");
  const COMMON = set('think want need know go going get got make say see look like thing things way one lot kind sort try put take come use well good just really very all up out what if how why when where who which would can could should might not no but so because than more less as any some other people time');
  const weight = (t) => (FUNC.has(t) ? 0.15 : COMMON.has(t) ? 0.55 : 1);
  const MIN_WEIGHT = 1.1;
  const VERBS = set('make want need think know go get say see look try put take come use mean work feel find keep turn wonder worry worried depend talk focus figure happen end start run help seem suggest recommend propose agree disagree believe understand assume hope love');

  const canon = (t) => {
    if (SUBJ.has(t)) return 'PRO';
    if (POSS.has(t)) return 'POSS';
    if (OBJ.has(t)) return 'OBJ';
    for (const [name, c] of CLASSES) if (c.has(t)) return name;
    if (VERBS.has(t)) return t;
    for (const l of lemmas(t)) if (VERBS.has(l)) return l;
    return t;
  };
  const GROUPS = [SUBJ, POSS, OBJ, ...CLASSES.map((x) => x[1])];
  const accepts = (t) => { // 固定字 → 判斷字幕裡的字算不算同一個
    if (t === 'than') return (w) => w === 'than' || w === 'then'; // 自動字幕常聽成 then
    for (const c of GROUPS) if (c.has(t)) return (w) => c.has(w);
    const own = lemmas(t);
    return (w) => w === t || (/^[a-z]/.test(w) && [...lemmas(w)].some((x) => own.has(x) && x.length > 2));
  };

  // 框架文字 → { frame, parts, slots, key } 或 { error }。parts 是比對用的步驟
  function parse(frame) {
    // {verb} {noun} 相鄰時沒有字隔開；動詞開頭的空格本來就包含受詞，併成一個
    const text = String(frame || '').replace(/\s+/g, ' ').trim().replace(/(\{(?:verb|ving|done)\})(?: \{(?:noun|adj|clause)\})+/g, '$1');
    if (!text || text.length > 120) return { error: 'format' };
    if (/\{(?![a-z]+\})|\{[a-z]+\}[A-Za-z]|_{2,}|\.{3}|…|\/|\(|\[/.test(text)) return { error: 'format' };
    const all = words(text).map((x) => x.t), toks = all.filter((t, i) => i === 0 || !LOOSE.has(t));
    const slotOf = (t) => (t[0] === '{' ? t.slice(1, -1) : null);
    const slots = toks.map(slotOf).filter(Boolean);
    if (slots.some((x) => !Object.hasOwn(SLOTS, x))) return { error: 'format' };
    if (!slots.length) return { error: 'fixed' };           // 沒有空格：固定片語，另有功能處理
    if (slots.length > 3) return { error: 'loose' };
    const fixed = toks.filter((t) => !slotOf(t));
    if (!fixed.length) return { error: 'trivial' };
    const total = fixed.reduce((n, t) => n + weight(t), 0);
    const trivial = fixed.length < 2 || total < MIN_WEIGHT; // Claude 給的這種不收；內建表人工看過，可以有
    const parts = [], key = [];
    let loose = false;
    toks.forEach((t, i) => {
      const slot = slotOf(t), prev = parts.at(-1);
      if (slot) {
        // 「we {verb}」前面還有固定字時，主詞可以是任何人：比對時當成子句
        const subject = slot === 'verb' && prev?.subject && parts.length > 1 && !prev.first;
        if (subject) { parts.pop(); key.pop(); }
        if (parts.at(-1)?.slot) { // 兩個空格相鄰：只接受「…, 子句」，用逗號或下一個主詞切開
          if (slot !== 'clause' && !subject) { loose = true; return; }
          parts.push({ joint: true });
          key.push(',');
        }
        // the reason (that) the team …：子句前面的 that 可有可無
        if ((subject || slot === 'clause') && parts.length && !parts.at(-1).joint && parts.at(-1).word !== 'that') parts.push({ word: 'that', test: (w) => w === 'that', optional: true });
        parts.push({ slot, as: subject ? 'clause' : slot });
        key.push('_');
      } else {
        if (t === 'that' && slotOf(toks[i + 1] || '') === 'clause') return;
        if (t === 'why' && toks[i - 1] === 'reason') return;
        const be = BE.has(t) && parts.at(-1)?.slot; // 空格後面的 is 不會是 we're 的 're
        parts.push({ word: t, test: be ? (w) => BE.has(w) && w[0] !== "'" : accepts(t), subject: SUBJ.has(t), first: i === 0 });
        if (t === 'reason') parts.push({ word: 'why', test: (w) => w === 'why', optional: true }); // the reason (why)
        key.push(canon(t));
      }
    });
    if (loose) return { error: 'loose' };                   // 不知道在哪裡切
    const n = parts.length;
    if (parts.some((p, i) => p.slot && parts[i + 1]?.slot)) return { error: 'loose' };
    return { frame: text[0].toUpperCase() + text.slice(1), slots, trivial, weight: total, parts, key: key.join(' '), needs: parts.filter((p) => p.word && !p.optional && weight(p.word) >= 0.5), first: parts.findIndex((p) => p.word && !p.optional), n };
  }
  // Claude 常在前面多帶開場白（So…、And…、I think…）：拿掉以後仍然是句型就拿掉，同一個句型才會是同一個鍵
  function tidy(frame) {
    const short = String(frame || '').trim().replace(/^(?:(?:and|but|so|well|okay|now|I think|I mean),? )+/i, '');
    if (short === frame) return parse(frame);
    const p = parse(short[0]?.toUpperCase() + short.slice(1));
    return p.error || p.trivial ? parse(frame) : p;
  }
  const keyOf = (frame) => parse(frame).key || null;

  // ---------- 字幕 → 可以比對的字流 ----------
  // lines：[{ text, start?, end?, id? }]。拿掉 um、立刻重複的字（the the、I I）；行與行之間沒有句號、停頓不長就接起來
  const PAUSE = 1.5;
  function stream(lines) {
    const toks = [];
    let pending = false; // 斷點剛好在被拿掉的 um 上：留給下一個字
    lines.forEach((line, i) => {
      const prev = lines[i - 1];
      const cut = !prev || line.marker || prev.marker || /[.?!。？！]["'”’)\]]*\s*$/.test(prev.text) || (line.start - prev.end > PAUSE);
      words(line.text).forEach((w, k) => {
        const brk = w.brk || (k === 0 && cut);
        const last = toks.at(-1);
        if (FILLER.test(w.t)) { if (brk) pending = true; return; }
        const x = { t: w.t, line: i, s: w.s, e: w.e, brk: brk || pending, comma: w.comma || (k === 0 && Boolean(prev) && /,\s*$/.test(prev.text)) };
        pending = false;
        if (!x.brk && last) {
          if (last.t === x.t && /^[a-z']/.test(x.t)) return;
          const n = toks.length; // to see to see、it 's it 's
          if (n >= 3 && toks[n - 2].t === x.t && toks[n - 3].t === last.t && !toks[n - 1].brk && !toks[n - 2].brk) { toks.splice(n - 1, 1); return; }
        }
        toks.push(x);
      });
    });
    const at = new Map();
    toks.forEach((x, i) => { if (!at.has(x.t)) at.set(x.t, []); at.get(x.t).push(i); });
    const all = lines.map((l) => l.text).join(' ');
    return { lines, toks, at, punct: (all.match(/[.?!,]/g) || []).length * 20 > toks.length };
  }

  // 空格的內容像不像那一種（沒有詞性標註，只擋掉明顯不對的）
  function fits(kind, list) {
    let i = 0;
    while (i < list.length && SKIP.has(list[i])) i++;
    let a = list[i];
    if (a === undefined) return false;
    const last = list.at(-1);
    if (/^(the|a|an|of|to|and|or|but|my|our|your|their|is|are|was|were|'s)$/.test(last)) return false; // 話沒說完
    switch (kind) {
      case 'verb':
        if (a === 'not') a = list[++i];
        return a !== undefined && !isPron(a) && !DET.has(a) && !PREP.has(a) && !CONJ.has(a) && !BE.has(a) && !MODAL.has(a) && !/ing$/.test(a.length > 5 ? a : '') && a !== 'to' && a !== 'there';
      case 'ving': return (a === 'not' ? list[i + 1] || '' : a).length > 4 && /ing$/.test(a === 'not' ? list[i + 1] : a) && !/^(thing|something|anything|everything|nothing|during|morning|evening)$/.test(a);
      case 'done': return /(?:ed|en|wn|ne|ght|lt|pt|ld|ut|et|nt|me|un|de)$/.test(a) && !isPron(a) && !DET.has(a);
      case 'noun': return !SUBJ.has(a) && !BE.has(a) && !MODAL.has(a) && !(CONJ.has(a) && !/^(what|how|who)$/.test(a)) && !PREP.has(a) && a !== 'to' && a !== 'not';
      case 'adj': return !isPron(a) && !DET.has(a) && !PREP.has(a) && !CONJ.has(a) && !BE.has(a) && !MODAL.has(a) && a !== 'to' && a !== 'not';
      default: { // clause：主詞開頭、後面至少還有一個字
        if (a === 'if' || a === 'when') return list.length - i >= 4;
        return list.length - i >= 2 && !BE.has(a) && !MODAL.has(a) && !OBJ_ONLY.has(a) && a !== 'to' && a !== 'of' && a !== 'not' && a !== 'so' && a !== 'or' && a !== 'and' && a !== 'but' && a !== 'than';
      }
    }
  }
  const OBJ_ONLY = set('me us him them');

  // 從第 i 個字開始比第 k 個步驟；回傳 { end, fills: [[from, to]] }（to 不含）
  const RESTART = set('i we you he she they it then the this that there');
  // 沒有標點時，最後一個空格在哪裡停：說了幾個字以後碰到另起一句的字，或一行字幕結束
  const NEW_CLAUSE = set('and but so because which or if when look well okay yeah then i we you he she they');
  function step(st, parts, k, i, limit, whole) {
    const { toks } = st;
    if (k === parts.length) return { end: i, fills: [] };
    const p = parts[k];
    if (p.word) {
      for (let j = i, skipped = 0; j < limit && skipped <= 2; j++, skipped++) {
        if (j > i && toks[j].brk) break;
        if (p.test(toks[j].t)) {
          const r = (k === 0 || !toks[j].brk) && step(st, parts, k + 1, j + 1, limit, whole);
          if (r) return r;
        }
        if (k === 0 || !(SKIP.has(toks[j].t) || (toks[j].t === 'been' && parts[k - 1].word))) break;
      }
      return p.optional ? step(st, parts, k + 1, i, limit, whole) : null;
    }
    if (p.joint) return (st.punct ? toks[i]?.comma : toks[i] && !toks[i].brk && RESTART.has(toks[i].t)) && !(toks[i].t === 'and' && i + 1 >= limit) ? step(st, parts, k + 1, toks[i].t === 'then' ? i + 1 : i, limit, whole) : null;
    const { min, max } = SLOTS[p.as];
    let stop = i;
    while (stop < limit && stop - i < max && (stop === i ? k === 0 || !toks[stop].brk : !toks[stop].brk)) stop++;
    const text = (to) => toks.slice(i, to).map((x) => x.t);
    if (k === parts.length - 1) { // 最後一個空格：拿到句子結束（或上限）；whole：範圍就是整句，拿到底
      let to = whole ? limit : stop;
      if (!whole && !st.punct) for (let j = i + 4; j < to; j++) if (NEW_CLAUSE.has(toks[j].t) || (toks[j].line !== toks[j - 1].line && j >= i + 6)) { to = j; break; }
      while (to - i >= min && !fits(p.as, text(to))) to--;
      return to - i >= min ? { end: to, fills: [[i, to]] } : null;
    }
    for (let to = i + min; to <= stop; to++) {
      if (parts[k + 1].joint ? to - i < 3 : false) continue;
      if (!fits(p.as, text(to))) continue;
      const r = step(st, parts, k + 1, to, limit, whole);
      if (r) return { end: r.end, fills: [[i, to], ...r.fills] };
    }
    return null;
  }

  const shape = (st, from, r, lead) => {
    const { toks, lines } = st;
    const a = lead ? lead[0] : from, fills = lead ? [lead, ...r.fills] : r.fills;
    const said = ([x, y]) => { // 原文（保留大小寫、標點、um）
      let out = '';
      for (let n = toks[x].line; n <= toks[y - 1].line; n++) out += (out ? ' ' : '') + lines[n].text.slice(n === toks[x].line ? toks[x].s : 0, n === toks[y - 1].line ? toks[y - 1].e : undefined);
      return out;
    };
    return { line: toks[a].line, lastLine: toks[r.end - 1].line, from: a, to: r.end, body: fills[0][0] === a ? r.end : fills[0][0], text: said([a, r.end]), fills: fills.map(said) };
  };

  // 這部影片裡有哪些字算是固定字 p：先用原形索引縮小範圍，不必掃過每個字
  function formsOf(st, p) {
    const memo = (st.memo ||= new Map());
    if (memo.has(p.word)) return memo.get(p.word);
    if (!st.byLemma) {
      st.byLemma = new Map();
      for (const w of st.at.keys()) for (const l of lemmas(w)) { if (!st.byLemma.has(l)) st.byLemma.set(l, []); st.byLemma.get(l).push(w); }
    }
    const group = GROUPS.find((c) => c.has(p.word));
    const maybe = p.word === 'than' ? ['than', 'then'] : group ? [...group] : [...new Set([...lemmas(p.word)].flatMap((l) => st.byLemma.get(l) || []))];
    const forms = maybe.filter((w) => st.at.has(w) && p.test(w));
    memo.set(p.word, forms);
    return forms;
  }

  // 在字流裡找句型：[{ line, lastLine, text, fills }]，依出現順序、互不重疊
  function find(pat, st, { from = 0, to = st.toks.length, max = 200, whole = false } = {}) {
    const { toks, at } = st;
    const out = [];
    if (pat.error) return out;
    // 先看每個有份量的字有沒有出現過：大部分影片在這裡就排除
    if (!pat.needs.every((p) => formsOf(st, p).length)) return out;
    const head = pat.parts[pat.first];
    const heads = (st.heads ||= new Map());
    if (!heads.has(head.word)) heads.set(head.word, formsOf(st, head).flatMap((w) => at.get(w)).sort((a, b) => a - b));
    const rest = pat.parts.slice(pat.first);
    let done = from;
    for (const i of heads.get(head.word)) {
      if (i < done || i >= to) continue;
      let lead = null;
      if (pat.first > 0) { // 句型以空格開頭：往前拿到句子開頭（或上限）
        const p = pat.parts[0], { min, max: most } = SLOTS[p.as];
        if (toks[i].brk) continue;
        let a = i;
        while (a > done && i - a < most && !toks[a].brk) a--;
        while (i - a >= min && !fits(p.as, toks.slice(a, i).map((x) => x.t))) a++;
        if (i - a < min) continue;
        lead = [a, i];
      }
      const r = step(st, rest, 0, i, Math.min(to, i + 60), whole);
      if (!r || toks[r.end - 1].line - toks[i].line > 6) continue;
      out.push(shape(st, i, r, lead));
      done = r.end;
      if (out.length >= max) break;
    }
    return out;
  }
  // 一部影片找很多個句型：同一個地方對到好幾個時，留固定字最多的（The way I look at it is ___ 勝過 The way ___ is ___）
  // list：[{ key, pattern }]（pattern 是 parse 的結果）→ [{ key, line, text, fills }]，依出現順序
  function findMany(list, st) {
    return resolve(hits(list, st));
  }
  // 分兩步，畫面才能把 hits 拆成好幾小段做、最後一次 resolve
  const hits = (list, st) => list.flatMap(({ key, pattern }) => find(pattern, st).map((h) => ({ key, weight: pattern.weight, ...h })));
  function resolve(found) {
    const best = new Map();
    for (const h of found) if (!best.has(h.from) || h.weight > best.get(h.from).weight) best.set(h.from, h);
    // I want to make sure ___ 裡面的 to make sure ___ 不另外算
    const all = [...best.values()].sort((a, b) => a.from - b.from);
    return all.filter((h, i) => !all.slice(Math.max(0, i - 4), i).some((o) => h.from < o.body && h.weight <= o.weight));
  }
  const matches = (pat, text) => find(pat, stream([{ text }]))[0] || null;

  // 多部影片：videos [{ id, stream }] → [{ v, line, text, fills }]
  function findAll(pat, videos, { except } = {}) {
    return videos.flatMap((v) => (v.id === except ? [] : find(pat, v.stream).map((h) => ({ v: v.id, ...h }))));
  }

  // ---------- 核對 Claude 給的例句 ----------
  // item：{ frame, quote, line }。quote 要在那一行附近照字找得到（um、重複字不計），而且句型要對得上那一段。
  // 回傳 { ok: true, pattern, example } 或 { ok: false, why }
  const NEAR = 4;
  function verify(item, st, lineIndex) {
    const pattern = tidy(item.frame);
    if (pattern.error || pattern.trivial) return { ok: false, why: pattern.error || 'trivial' };
    const q = stream([{ text: String(item.quote || '').replace(/[.?!;]+(?=\s)/g, '') }]).toks.map((x) => x.t);
    if (q.length < 3 || q.length > 60) return { ok: false, why: 'quote' };
    const { toks, at } = st;
    let best = -1;
    for (const i of at.get(q[0]) || []) {
      if (Math.abs(toks[i].line - lineIndex) > NEAR || !q.every((w, k) => toks[i + k]?.t === w)) continue;
      if (best < 0 || Math.abs(toks[i].line - lineIndex) < Math.abs(toks[best].line - lineIndex)) best = i;
    }
    if (best < 0) return { ok: false, why: 'quote' };
    const hit = find(pattern, st, { from: best, to: best + q.length, max: 1, whole: true })[0];
    return hit ? { ok: true, pattern, example: hit } : { ok: false, why: 'mismatch' };
  }

  return { SLOTS, PURPOSES, MIN_WEIGHT, words, parse, tidy, keyOf, stream, find, findMany, hits, resolve, findAll, matches, verify };
});
