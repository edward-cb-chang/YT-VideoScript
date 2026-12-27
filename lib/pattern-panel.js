// 影片頁面板的「句型」分頁：這部影片有哪些句型（內建表與 Claude 找到過的，在本機比對）、狀態、展開的內容、請 Claude 再找。
// 面板外框、分頁、篩選在 content.js；這裡管資料與這一頁的內容。
// host：{ send, videoId, videoTitle, chineseOf, jump, speak, openAt, toast, changed }
globalThis.createPatternPanel = function (host) {
  const P = globalThis.YTTPattern, L = globalThis.YTTPatternList, Q = globalThis.YTTPatternClaude, W = globalThis.YTTWordList, S = globalThis.YTTStore;
  const { h, icon, states, pattern, sentence } = globalThis.YTTUi;
  const SLICE_MS = 8;                  // 一次最多佔用這麼久，影片和捲動才不會頓
  const BUILTIN = L.PATTERNS.map((p) => ({ k: p.key, frame: p.frame, purpose: p.purpose, zh: p.zh, when: p.when, difficulty: p.level }));
  const builtin = new Set(BUILTIN.map((p) => p.k)), parsed = new Map();
  const parse = (k, frame) => { if (!parsed.has(k)) parsed.set(k, P.parse(frame)); return parsed.get(k); };
  const idle = (fn) => (globalThis.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(() => fn(), 30));

  let rows = new Map();                // 存著的句型：鍵 → patterns.get 的那一筆
  let track = null;                    // { videoId, cues }
  let found = [];                      // 比對結果 [{ key, line, lastLine, text, fills }]
  let doneFor = null, setKey = '', busyFor = null; // 已經算完的 track、用哪一組句型算的、正在算哪一個
  let ask = { state: '' };             // 請 Claude 找：''｜busy｜done｜empty（問了兩次都沒有可用的）｜error
  let askEl = null, open = '', list = [], entriesCache = null, scanned = false;
  let epoch = 0;
  const pending = new Map(), seen = new Map(); // 還在送的狀態；「也出現在」查過的

  const known = () => [...BUILTIN, ...[...rows.values()].filter((r) => !builtin.has(r.k))].filter((p) => !rows.get(p.k)?.removed);
  const stateOf = (k) => pending.get(k) || W.stateOf(rows.get(k)?.level || 'new');

  // ---------- 比對：分成很多小段在空檔做 ----------
  function compute() {
    if (!track) return;
    const mine = track, all = known(), key = all.map((p) => p.k).join('\n');
    if (key === setKey && (doneFor === mine || busyFor === mine)) return;
    setKey = key;
    busyFor = mine;                    // 重算時先留著上一次的結果，清單才不會閃
    const run = ++epoch, hits = [];
    let st = null, i = 0, slice = 0;   // slice：最長的一段佔用幾毫秒（給效能測試看）
    const next = () => {
      if (run !== epoch || track !== mine) return;
      const t0 = performance.now();
      if (!st) st = mine.st ||= P.stream(mine.cues);
      else while (i < all.length && performance.now() - t0 < SLICE_MS) { const p = all[i++]; hits.push(...P.hits([{ key: p.k, pattern: parse(p.k, p.frame) }], st)); }
      const more = i < all.length;
      if (!more) found = P.resolve(hits);
      slice = Math.max(slice, Math.round(performance.now() - t0));
      if (more) { idle(next); return; }
      doneFor = mine;
      busyFor = null;
      entriesCache = null;
      performance.mark('ytt-patterns-ready', { detail: { slice } });
      host.changed();
    };
    idle(next);
  }
  // 這部影片的句型，依第一次出現的時間
  function entries() {
    if (entriesCache) return entriesCache;
    const videoId = host.videoId(), map = new Map();
    const info = new Map(known().map((p) => [p.k, p]));
    if (doneFor && doneFor.videoId === videoId) for (const x of found) {
      const p = info.get(x.key), { cues } = doneFor;
      if (!p) continue;
      if (!map.has(p.k)) map.set(p.k, { ...p, hits: [] });
      map.get(p.k).hits.push({ t: cues[x.line].start, end: cues[x.lastLine].end, text: x.text, fills: x.fills, lines: cues.slice(x.line, x.lastLine + 1) });
    }
    // Claude 找到時核對過的例句，本機比對不一定找得到同一句
    for (const r of rows.values()) if (!r.removed) for (const x of r.src || []) {
      if (x.v !== videoId) continue;
      if (!map.has(r.k)) map.set(r.k, { ...r, hits: [] });
      const e = map.get(r.k);
      if (!e.hits.some((o) => Math.abs(o.t - x.t) < 1)) e.hits.push({ t: x.t, end: x.end, text: x.text, fills: P.matches(parse(r.k, r.frame), x.text)?.fills || [], lines: [] });
    }
    for (const e of map.values()) e.hits.sort((a, b) => a.t - b.t);
    return entriesCache = [...map.values()].sort((a, b) => a.hits[0].t - b.hits[0].t);
  }
  const shown = (filter, q) => entries().filter((e) => (q ? (e.frame + e.zh + e.when + P.PURPOSES[e.purpose]).toLowerCase().includes(q) : filter === 'all' || stateOf(e.k) === filter));
  function counts() {
    const n = { all: 0, new: 0, no: 0, mid: 0, ok: 0 };
    for (const e of entries()) { n.all++; n[stateOf(e.k)]++; }
    return n;
  }

  // ---------- 資料 ----------
  let loadSeq = 0;
  function load() {
    const videoId = host.videoId(), seq = ++loadSeq;
    if (!S.isVideoId(videoId)) return;
    host.send({ type: 'patterns.get', id: videoId }, (r) => {
      if (seq !== loadSeq || videoId !== host.videoId() || !r?.ok) return;
      rows = new Map(r.rows.map((x) => [x.k, x]));
      entriesCache = null;
      compute();
      host.changed();
    });
  }
  function reset() { // 換影片
    epoch++;
    track = doneFor = busyFor = entriesCache = null;
    found = []; setKey = ''; open = ''; scanned = false; // 剛看完的那一部也要補算
    ask = { state: '' };
    pending.clear(); seen.clear();
    load();
  }
  function setCues(videoId, cues) {
    if (track?.videoId === videoId && track.cues === cues) return;
    track = { videoId, cues };
    doneFor = busyFor = entriesCache = null;
    compute();
  }

  // ---------- 標記 ----------
  function mark(k, st) {
    const e = entries().find((x) => x.k === k), was = rows.get(k), x = e?.hits[0];
    if (!e || stateOf(k) === st) return;
    pending.set(k, st);
    host.changed();
    const saved = new Promise((resolve) => host.send({ type: 'patterns.mark', items: [{ k, ex: { v: host.videoId(), t: x.t, end: x.end, text: x.text } }], level: W.LEVEL[st] }, (r) => {
      if (pending.get(k) === st) pending.delete(k);
      if (r?.ok) rows.set(k, { ...(rows.get(k) || { ...e, hits: undefined, src: [], origin: 'builtin', removed: false }), level: W.LEVEL[st] }); else host.toast('沒有存成功，請再試一次');
      entriesCache = null;
      host.changed();
      resolve(r?.ok ? r.undo : null);
    }));
    host.toast(`「${plain(e.frame)}」` + (st === 'new' ? '取消標記，回到未分類' : `標為${W.NAMES[st]}`), async () => {
      const id = await saved;
      if (id == null) return;
      if (was) rows.set(k, was); else rows.delete(k);
      entriesCache = null;
      host.changed();
      host.send({ type: 'patterns.undo', id }, (r) => { host.toast(r?.ok ? '已復原' : r?.error || '沒有復原成功'); load(); });
    });
  }
  const plain = (frame) => frame.replace(/ ?\{[a-z]+\}/g, ' …').trim();

  // ---------- 請 Claude 再找：只有按了才送 ----------
  // 20 分鐘一段，同時最多四段。每段回來先對字幕核對，馬上存起來；中途失敗，前面找到的還在
  async function askClaude() {
    if (!track || ask.state === 'busy') return;
    const { videoId, cues } = track, here = entries();
    const st = track.st ||= P.stream(cues), parts = Q.chunks(cues), total = parts.length;
    const run = ask = { state: 'busy', done: 0, total, n: 0 };
    host.changed();
    const names = [...new Set([...here.map((e) => e.frame), ...[...rows.values()].filter((r) => !builtin.has(r.k)).map((r) => r.frame)])].slice(0, Q.LIMITS.known);
    const tell = (msg) => new Promise((resolve) => host.send(msg, resolve));
    const keys = new Set();
    let error = '', got = 0;
    // Claude 偶爾一個都不給，再問一次通常就有：這一段沒有可用的就自動多問一次
    const find = async (lines) => {
      for (let again = false; ; again = true) {
        const r = await tell({ type: 'patterns.find', lines, known: names, punctuated: Q.punctuated(cues) });
        if (!r?.ok) return { error: r?.error || '背景程式沒有回應，請重新整理這一頁' };
        const { patterns } = Q.collect(r.data, cues, { videoId, st, known: builtin });
        if (patterns.length || again) return { patterns };
      }
    };
    const worker = async () => {
      for (let lines; !error && (lines = parts.shift());) {
        const { patterns, error: why } = await find(lines);
        if (why) { error = why; return; }
        got += patterns.length;
        const saved = await tell({ type: 'patterns.found', id: videoId, patterns: patterns.map(({ key, slots, useful, ...p }) => p) });
        if (!saved?.ok) { error = '找到了，但沒有存成功，請再試一次'; return; }
        for (const p of patterns) if (!rows.has(p.key)) keys.add(p.key);
        run.done++; run.n = keys.size;
        if (ask === run) host.changed();
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    if (!error) await tell({ type: 'patterns.found', id: videoId, patterns: [], done: true, n: keys.size });
    if (ask !== run) return;             // 已經換影片：找到的都存了
    ask = error ? { state: 'error', error, n: keys.size } : { state: got ? 'done' : 'empty', n: keys.size };
    scanned = false;                    // 新找到的，也去其他影片裡找
    if (!error && !askEl?.checkVisibility()) host.toast(resultText()); // 看得到這一頁時，結果就在按鈕上面
    load();
    host.changed();
  }

  const resultText = () => (ask.n ? `Claude 多找到 ${ask.n} 個句型` : '沒有找到新的句型');

  // ---------- 也出現在：先用存好的索引；每部影片第一次展開時，順便把還沒算過的影片補算完 ----------
  function also(k, box) {
    const show = (videos) => {
      const others = videos.filter((g) => g.v !== host.videoId());
      box.replaceChildren(...(others.length ? [h('ul', { class: 'ytt-also', 'aria-label': `也出現在 ${others.length} 部看過的影片` }, ...others.slice(0, 5).map((g) => {
        const [t, end, text] = g.hits[0];
        return h('li', {}, h('button', { type: 'button', 'data-f': 'also-' + g.v, title: '在新分頁播放', onclick: () => host.openAt(g.v, t, end) },
          icon('play'), h('span', { class: 'ytt-v', text: g.title || '影片 ' + g.v }), h('span', { class: 'ytt-tm', text: S.formatTime(t) }), h('span', { class: 'ytt-e', text })));
      }))] : []));
    };
    if (seen.has(k)) { show(seen.get(k)); return; }
    const fetch = (busy, then) => host.send({ type: 'patterns.seen', k }, (r) => {
      if (!r?.ok) { box.replaceChildren(h('div', { class: 'ytt-lab', text: '讀不到其他影片的句子，請重新整理這一頁。' })); return; }
      if (!busy) seen.set(k, r.videos);
      if (box.isConnected) show(r.videos);
      then?.();
    });
    if (scanned) fetch(false); else fetch(true, () => host.send({ type: 'patterns.scan' }, (r) => { scanned = Boolean(r?.ok); fetch(false); }));
  }

  // ---------- 畫面 ----------
  const covers = (e, t) => e.hits.some((x) => t >= x.t && t < x.end);
  function rowEl(e, now) {
    const st = stateOf(e.k), isOpen = open === e.k, x = e.hits[0];
    const toggle = () => { open = isOpen ? '' : e.k; host.changed(); };
    const li = h('li', { class: 'ytt-row ytt-prow' + (covers(e, now) ? ' ytt-now' : ''), 'data-k': e.k, 'data-st': st },
      h('div', { class: 'ytt-r1', onclick: toggle }, h('button', { type: 'button', class: 'ytt-main', 'data-f': 'open', 'aria-expanded': String(isOpen), 'aria-label': `${plain(e.frame)}，${W.NAMES[st]}，${e.zh}` },
        icon(st), h('span', { class: 'ytt-words' }, pattern(e.frame), h('span', { class: 'ytt-meaning', text: e.zh })),
        h('span', { class: 'ytt-tm', text: (e.hits.length > 1 ? '×' + e.hits.length + ' ' : '') + S.formatTime(x.t) }))));
    if (!isOpen) return li;
    const zh = [...new Set(x.lines.map((c) => host.chineseOf(c.text, c.start)).filter(Boolean))].join('');
    const box = h('div', { class: 'ytt-alsobox' });
    li.append(h('div', { class: 'ytt-open' }, h('p', {}, sentence(x.text, x.fills), h('small', { text: zh })), h('p', { class: 'ytt-when', text: e.when }), states(plain(e.frame), st, (to) => mark(e.k, to)),
      h('div', { class: 'ytt-acts' }, h('button', { type: 'button', 'data-f': 'jump', onclick: () => host.jump(e.hits.map((o) => o.t)) }, icon('play'), '聽這句'),
        h('button', { type: 'button', 'data-f': 'drill', onclick: () => practise(e.k) }, icon('rev'), '練習'),
        h('button', { type: 'button', 'data-f': 'speak', onclick: () => host.speak({ ctx: x.lines[0]?.text || x.text, t: x.t, end: x.end }) }, icon('mic'), '跟讀')),
      box));
    also(e.k, box);
    return li;
  }
  const practise = (k) => host.send({ type: 'bank.open', nav: 'pp', p: k, from: host.videoId() });
  // 「練習」：先練不懂的，沒有就練第一個
  const practiseFirst = () => { const all = entries(), e = all.find((x) => stateOf(x.k) === 'no') || all[0]; if (e) practise(e.k); else host.toast('這部影片還沒有可以練的句型'); };

  function render(ul, askBox, { filter, q, now }) {
    const active = ul.contains(document.activeElement) ? document.activeElement : null;
    const focus = active && { k: active.closest('.ytt-row')?.dataset.k, f: active.dataset.f, at: list.findIndex((e) => e.k === active.closest('.ytt-row')?.dataset.k) };
    const scroll = ul.scrollTop;
    list = shown(filter, q);
    const all = entries();
    if (open && !list.some((e) => e.k === open)) open = '';
    ul.dataset.empty = q ? '沒有符合的句型' : !track ? '還沒有字幕' : !doneFor ? '正在找句型…' : all.length ? '沒有句型' : '沒有常見的句型';
    ul.replaceChildren(...list.map((e) => rowEl(e, now)));
    ul.scrollTop = scroll;
    if (focus?.k) {
      const row = [...ul.children].find((li) => li.dataset.k === focus.k) || ul.children[Math.min(focus.at, list.length - 1)];
      (row?.querySelector(`[data-f="${focus.f}"]`) || row?.querySelector('[data-f="open"]'))?.focus({ preventScroll: true });
    }
    askEl = askBox;
    askBox.dataset.state = ask.state || 'idle';
    const busy = ask.state === 'busy';
    askBox.hidden = !track;
    const text = ask.state === 'error' ? 'Claude 沒有完成：' + ask.error + (ask.n ? `（已存 ${ask.n} 個）` : '') : ['done', 'empty'].includes(ask.state) ? resultText() : '';
    askBox.replaceChildren(text ? h('p', { role: ask.state === 'error' ? 'alert' : 'status', text }) : '',
      h('button', { type: 'button', class: 'ytt-btn', 'data-act': 'ask', disabled: busy, title: '把這份字幕送給 Claude', text: busy ? 'Claude 正在找…' + (ask.total > 1 ? ` ${ask.done}/${ask.total}` : '') : ask.state === 'error' ? '再試一次' : '請 Claude 再找', onclick: askClaude }));
  }
  function paintNow(ul, now) {
    for (const li of ul.children) { const e = list.find((x) => x.k === li.dataset.k); if (e) li.classList.toggle('ytt-now', covers(e, now)); }
  }
  // 標記快捷鍵用：焦點在哪一列
  const press = (k, st) => mark(k, stateOf(k) === st ? 'new' : st);
  return { reset, load: () => { seen.clear(); load(); }, setCues, counts, render, paintNow, press, practiseFirst, openLibrary: () => host.send({ type: 'bank.open', nav: 'p-all' }), collapse: () => { open = ''; } };
};
