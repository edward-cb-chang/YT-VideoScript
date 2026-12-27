// 句型庫與三段練習（單字庫頁面的一部分，由 bank.js 建立）：清單只有影片裡遇過的句型，還沒標過的是未分類。
// 導覽值：p-all、p-new、p-no、p-mid、p-ok、p-multi、p-removed、p-<用途>；練習是 pp，練哪一個在網址的 p=
// host：{ call, guard, toast, say, setNav, renderNav }
globalThis.createBankPatterns = function ({ call, guard, toast, setNav, renderNav }) {
  const S = globalThis.YTTStore, W = globalThis.YTTWordList, P = globalThis.YTTPattern, L = globalThis.YTTPatternList, X = globalThis.YTTPatternPractice;
  const { h, icon, states, pattern, sentence } = globalThis.YTTUi;
  const $ = (id) => document.getElementById(id);
  const STEPS = [['swap', '換一換'], ['situation', '看情境說'], ['own', '自己造句']], PER_VIDEO = 3, TYPED = { good: '對了', almost: '差一點', retry: '再改一下', unsure: '不確定' };
  const plain = (frame) => frame.replace(/ ?\{[a-z]+\}/g, ' …').trim();

  let items = new Map(), loaded = false, scanned = 0;
  const ui = { nav: 'p-all', q: '', cur: '', list: [], side: null };
  let run = null;                       // 練習中的那一輪
  const parsed = new Map(), parse = (it) => { if (!parsed.has(it.k)) parsed.set(it.k, P.parse(it.frame)); return parsed.get(it.k); };

  // ---------- 資料 ----------
  function build({ rows, index }) {
    const old = items;
    items = new Map();
    for (const r of rows) items.set(r.k, { ...r, st: W.stateOf(r.level), videos: new Set(r.src.map((x) => x.v)), n: r.src.length });
    const builtin = new Map(L.PATTERNS.map((p) => [p.key, p])), total = new Map();
    for (const [id, hits] of index) for (const [k, n] of hits) {
      if (!items.has(k)) {
        const p = builtin.get(k);
        if (!p) continue;
        items.set(k, { k, frame: p.frame, purpose: p.purpose, zh: p.zh, when: p.when, difficulty: p.level, origin: 'builtin', st: 'new', at: 0, removed: false, history: [], tasks: null, src: [], videos: new Set(), n: 0 });
      }
      items.get(k).videos.add(id);
      total.set(k, (total.get(k) || 0) + n);
    }
    for (const [k, n] of total) items.get(k).n = Math.max(n, items.get(k).n);
    for (const it of items.values()) if (run?.k === it.k && old.get(it.k)) it.history = old.get(it.k).history.length > it.history.length ? old.get(it.k).history : it.history;
    loaded = true;
  }
  const load = async () => { build(await call('patterns.list')); };
  // 看過的影片裡還沒找過句型的，補找一次（在本機，算過的不重算）
  async function scan() {
    if (Date.now() - scanned < 20000) return;
    scanned = Date.now();
    try { if ((await call('patterns.scan')).scanned) { await load(); refresh(); } } catch (e) { scanned = 0; }
  }
  let timer = null;
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type !== 'patterns.changed' || !loaded) return;
    clearTimeout(timer);
    timer = setTimeout(guard(async () => { await load(); refresh(); }), 300);
  });
  const all = () => [...items.values()].filter((it) => !it.removed);
  const belongs = (it, nav) => {
    const v = nav.slice(2);
    if (v === 'removed') return it.removed;
    return !it.removed && (v === 'all' || (v === 'multi' ? it.videos.size > 1 : v === 'new' || W.STATES.includes(v) ? it.st === v : it.purpose === v));
  };
  const select = () => {
    const q = ui.q.trim().toLowerCase();
    return [...items.values()].filter((it) => belongs(it, ui.nav) && (!q || (it.frame.replace(/\{[a-z]+\}/g, '') + ' ' + it.zh + it.when + P.PURPOSES[it.purpose]).toLowerCase().includes(q)))
      .sort((a, b) => b.videos.size - a.videos.size || b.n - a.n || (a.frame < b.frame ? -1 : 1));
  };

  // ---------- 左邊 ----------
  function navItems(go, nav) {
    const list = all(), n = (v) => list.filter((it) => belongs(it, 'p-' + v)).length;
    const out = [h('h2', { text: '句型' }), go('p-all', 'book', '句型庫', loaded ? list.length : null)];
    if (!/^p/.test(nav)) return out;    // 在看單字的時候只留一個入口，左邊才不會太長
    const removed = [...items.values()].filter((it) => it.removed).length;
    const filters = [go('p-new', 'new', '未分類', n('new')), ...W.STATES.map((s) => go('p-' + s, s, W.NAMES[s], n(s))), go('p-multi', 'vid', '多部影片出現', n('multi')),
      ...(removed ? [go('p-removed', 'x', '已移除', removed)] : [])];
    filters.forEach((b) => b.classList.add('sub-nav')); // 句型庫底下的篩選：縮排，和左上「我的字詞」分得開
    return [...out, ...filters,
      h('h2', { text: '句型的用途' }), ...Object.entries(P.PURPOSES).filter(([k]) => n(k)).map(([k, name]) => go('p-' + k, 'tag', name, n(k)))];
  }

  // ---------- 清單 ----------
  // from：從哪部影片的面板按「練習」進來的
  async function show(nav, key, from) {
    leave();
    Object.assign(ui, { nav, q: '', side: null });
    if (!loaded) {
      $('work').replaceChildren(h('p', { class: 'empty', text: '讀取句型…' }));
      await load();
      renderNav();
      if (ui.nav !== nav) return;
    }
    if (nav === 'pp') { start(key, from); return; }
    ui.cur = items.has(key) ? key : '';
    renderMain();
    scan();
  }
  const HEAD = { all: '句型庫', new: '未分類的句型', multi: '多部影片出現的句型', removed: '已移除的句型' };
  function renderMain() {
    const v = ui.nav.slice(2), title = HEAD[v] || (W.STATES.includes(v) ? W.NAMES[v] + '的句型' : P.PURPOSES[v] || '句型庫');
    const todo = all().filter((it) => it.st === 'no');
    const search = h('input', { type: 'search', id: 'pq', placeholder: '找句型、中文或用途', value: ui.q, 'aria-label': '搜尋句型庫', oninput: () => { ui.q = search.value; renderList(); } });
    ui.total = h('span', { class: 'n' });
    ui.go = h('button', { type: 'button', class: 'btn main', 'data-act': 'todo', onclick: () => { const it = nextOf(''); if (it) practise(it.k); } });
    ui.box = h('div', { class: 'prows', role: 'region', 'aria-label': '句型清單', tabIndex: 0 });
    $('work').className = 'work';
    $('work').replaceChildren(h('div', { class: 'head' }, h('div', {}, h('h1', {}, title + ' ', ui.total))), h('div', { class: 'top' }, search, ui.go), ui.box);
    ui.side = null;
    ui.go.hidden = !todo.length || v === 'removed';
    renderList();
    renderSide();
  }
  function renderList() {
    const focus = ui.box.contains(document.activeElement) ? document.activeElement.dataset.k : '', scroll = ui.box.scrollTop;
    ui.list = select();
    ui.total.textContent = ui.list.length.toLocaleString();
    const todo = all().filter((it) => it.st === 'no').length;
    ui.go.hidden = !todo || ui.nav === 'p-removed';
    ui.go.textContent = `練習不懂的 ${todo} 個`;
    ui.box.replaceChildren(...(ui.list.length ? ui.list.map((it) => h('button', { type: 'button', class: 'prow', 'data-k': it.k, 'data-st': it.st, 'aria-current': String(it.k === ui.cur), 'aria-label': `${plain(it.frame)}，${W.NAMES[it.st]}，${it.zh}`, onclick: () => choose(it.k === ui.cur ? '' : it.k) },
      icon(it.st), pattern(it.frame), h('span', { class: 'z', text: it.zh }), h('span', { class: 'c' }, P.PURPOSES[it.purpose], h('br'), it.videos.size ? it.videos.size + ' 部影片' : '')))
      : [h('p', { class: 'empty', text: ui.q ? '沒有符合的句型' : ui.nav === 'p-all' ? '還沒有句型' : '沒有句型' })]));
    ui.box.scrollTop = scroll;
    if (focus) ui.box.querySelector(`[data-k="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }
  function choose(k) {
    ui.cur = k;
    for (const el of ui.box.querySelectorAll('.prow')) el.setAttribute('aria-current', String(el.dataset.k === k));
    if (k) ui.box.querySelector(`[data-k="${CSS.escape(k)}"]`)?.scrollIntoView({ block: 'nearest' });
    renderSide();
  }

  // ---------- 一個句型的詳細 ----------
  const open = (v, t, end, more = {}) => guard(async () => { await call('replay.open', { id: v, t, end: end >= 0 ? end : undefined, rate: 1, ...more }); });
  let sideSeq = 0;
  async function renderSide() {
    const it = items.get(ui.cur), seq = ++sideSeq;
    if (!it || !ui.list.includes(it)) { ui.side?.remove(); ui.side = null; ui.cur = ''; return; }
    const old = ui.side, scroll = old?.dataset.k === it.k ? old.scrollTop : 0, focus = old?.contains(document.activeElement) ? document.activeElement.dataset.f || document.activeElement.dataset.s : '';
    const box = h('div', { style: 'margin-top:18px' }), acts = h('div', { class: 'pgo' });
    const done = it.history.filter((x) => x.result === 'good').length;
    const el = h('aside', { class: 'detail', 'data-k': it.k, 'aria-label': plain(it.frame) + ' 詳細' },
      h('button', { type: 'button', class: 'x', 'data-f': 'close', 'aria-label': '關閉（Esc）', onclick: () => choose('') }, icon('x')),
      h('div', { class: 'big' }, pattern(it.frame)), h('div', { class: 'mean', text: it.zh }), h('p', { class: 'sub', text: it.when }),
      it.removed ? h('button', { type: 'button', class: 'btn main', 'data-f': 'restore', text: '放回句型庫', onclick: guard(() => restore(it)) }) : states(plain(it.frame), it.st, (st) => mark(it, st)), acts,
      box,
      it.history.length ? h('p', { class: 'sub', text: `練過 ${it.history.length} 題，對了 ${done} 題　${new Date(it.history.at(-1).at).toLocaleDateString()}` }) : '',
      it.removed ? '' : h('button', { type: 'button', class: 'btn', 'data-f': 'remove', style: 'margin-top:18px', text: '移除', onclick: guard(() => remove(it)) }));
    if (!it.removed) acts.append(h('button', { type: 'button', class: 'btn main', 'data-f': 'drill', text: '練習', onclick: () => practise(it.k) }));
    if (old) old.replaceWith(el); else $('work').append(el);
    ui.side = el;
    el.scrollTop = scroll;
    const back = () => focus && (el.querySelector(`[data-f="${CSS.escape(focus)}"]`) || el.querySelector(`[data-s="${CSS.escape(focus)}"]`))?.focus({ preventScroll: true });
    back();
    try {
      const { videos } = await call('patterns.seen', { k: it.k });
      if (seq !== sideSeq) return;
      const first = videos[0]?.hits[0];
      if (first && !it.removed) acts.append(h('button', { type: 'button', class: 'btn', 'data-f': 'speak', onclick: open(videos[0].v, first[0], first[1], { practice: true, ctx: first[2] }) }, icon('mic'), '跟讀'));
      box.replaceChildren(videos.length ? h('ul', { class: 'ytt-also' }, ...videos.slice(0, 12).flatMap((g) => g.hits.slice(0, PER_VIDEO).map(([t, end, text]) => h('li', {}, h('button', { type: 'button', 'data-f': `at-${g.v}-${t}`, title: '在新分頁播放', onclick: open(g.v, t, end) },
        icon('play'), h('span', { class: 'ytt-v sub', text: g.title || '影片 ' + g.v }), h('span', { class: 'n', text: S.formatTime(t) }), h('span', { class: 'ytt-e' }, sentence(text, P.matches(parse(it), text)?.fills))))))) : '');
      el.scrollTop = scroll;
      back();
    } catch (e) { if (seq === sideSeq) box.replaceChildren(h('p', { class: 'sub', text: e.message })); }
  }

  // ---------- 標記、移除 ----------
  // 這一列離開清單的話，接著看下一個
  function moveOn(it) {
    if (ui.nav === 'pp' || ui.cur !== it.k || belongs(it, ui.nav)) return;
    const i = ui.list.indexOf(it);
    ui.cur = (ui.list[i + 1] || ui.list[i - 1])?.k || '';
  }
  async function change(it, apply, send, text) {
    const was = { ...it };
    apply();
    moveOn(it);
    refresh();
    try {
      const { undo } = await send();
      toast(text, async () => { const r = await call('patterns.undo', { id: undo }); await load(); refresh(); toast(r.restored ? '已復原' : '之後又改過，沒有動'); });
    } catch (e) { Object.assign(it, was); refresh(); toast('沒有存成功：' + e.message); }
  }
  function mark(it, st) {
    if (it.st === st) return;
    return change(it, () => { it.st = st; }, () => call('patterns.mark', { items: [{ k: it.k }], level: W.LEVEL[st] }), `「${plain(it.frame)}」` + (st === 'new' ? '取消標記' : '標為' + W.NAMES[st]));
  }
  const remove = (it) => change(it, () => { it.removed = true; it.st = 'new'; }, () => call('patterns.remove', { keys: [it.k] }), `「${plain(it.frame)}」已移除`);
  const restore = (it) => change(it, () => { it.removed = false; }, () => call('patterns.restore', { keys: [it.k] }), `「${plain(it.frame)}」放回來了`);

  // ---------- 練習：換一換 → 看情境說 → 自己造句 ----------
  const practise = (k) => setNav('pp', { p: k });
  // 接著練哪一個：不懂的先，再來理解中；很久沒練的先
  const nextOf = (k) => { const last = (it) => it.history.at(-1)?.at || 0; return all().filter((it) => it.k !== k && ['no', 'mid'].includes(it.st)).sort((a, b) => (a.st === 'mid') - (b.st === 'mid') || last(a) - last(b))[0]; };
  function leave() { speakOff(); run = null; }
  const page = (...kids) => { $('work').className = 'work'; $('work').replaceChildren(h('div', { class: 'scroll prac' }, ...kids)); };
  async function start(k, from) {
    const it = items.get(k);
    if (!it || it.removed) { page(h('p', { class: 'empty', text: '找不到這個句型' }), h('p', { class: 'empty' }, h('button', { type: 'button', class: 'btn', text: '回句型庫', onclick: () => setNav('p-all') }))); return; }
    const me = run = { k, it, from, i: 0, list: null, note: '', first: 0, asked: 0, txt: '', res: null, ref: false, peeked: false, tried: false, busy: false };
    let tasks = it.tasks, error = '';
    if (!tasks) {
      waiting(me);
      const seen = await call('patterns.seen', { k }).catch(() => ({ videos: [] })), x = seen.videos[0]?.hits[0];
      if (run !== me) return;
      me.source = it.src[0]?.text || x?.[2] || '';
      me.ex = !it.src.length && x ? { v: seen.videos[0].v, t: x[0], end: x[1], text: x[2] } : null;
      if (!me.source) error = '沒有影片裡的例句可以出題';
      else try { tasks = await ask(me); } catch (e) { error = e.message; }
      if (run !== me || me.list) return; // 已經離開，或不等了、先用簡單的題目
    } else me.source = it.src[0]?.text || '';
    begin(me, tasks, error);
  }
  async function ask(me) {
    const r = await call('patterns.tasks', { frame: me.it.frame, zh: me.it.zh, source: me.source.slice(0, 600) });
    me.it.tasks = r.data;
    await call('patterns.saveTasks', { k: me.k, tasks: r.data, ex: me.ex || undefined }).catch(() => {}); // 沒存到只是下次要再出一次
    return r.data;
  }
  function begin(me, tasks, error = '') {
    me.list = X.session({ ...me.it, slots: parse(me.it).slots, examples: me.source ? [{ text: me.source }] : [] }, tasks);
    me.local = !tasks;
    me.note = error;
    draw();
  }
  function waiting(me) {
    page(steps(me), h('div', { class: 'pbox' }, h('div', { class: 'big' }, pattern(me.it.frame)), h('p', { class: 'sub', text: me.it.zh }), h('p', { role: 'status', text: 'Claude 正在出題…' }),
      h('button', { type: 'button', class: 'btn', 'data-act': 'local', text: '先用簡單的題目', onclick: () => { if (run === me && !me.list) begin(me, null); } })));
  }
  // 這一題記在哪部影片：從影片面板進來的就是那一部，否則是出題例句所在的影片；都沒有就不記影片
  async function where(me) {
    const v = me.from || me.it.src[0]?.v || me.ex?.v;
    if (!v) return {};
    let t = me.it.src.find((x) => x.v === v)?.t ?? (me.ex?.v === v ? me.ex.t : undefined);
    if (t === undefined) t = (await call('patterns.seen', { k: me.k }).catch(() => null))?.videos.find((g) => g.v === v)?.hits[0]?.[0];
    return { v, t: t ?? -1 };
  }
  function steps(me) {
    const now = me.list?.[me.i]?.type, order = STEPS.map(([t]) => t), over = me.list && me.i >= me.list.length;
    return h('div', { class: 'steps' }, ...STEPS.filter(([t]) => !me.list || me.list.some((x) => x.type === t)).map(([t, name], i) => {
      const same = me.list?.filter((x) => x.type === t) || [], past = over || (now && order.indexOf(t) < order.indexOf(now));
      return h('span', { class: t === now ? 'on' : '', 'aria-current': t === now ? 'step' : null, text: `${past ? '✓' : i + 1} ${name}` + (t === now && same.length > 1 ? ` ${same.indexOf(me.list[me.i]) + 1}/${same.length}` : '') });
    }), h('button', { type: 'button', class: 'btn', 'data-act': 'end', text: '結束', onclick: () => setNav('p-all', { p: me.k }) }));
  }
  const question = (t) => (t.type === 'swap' ? t.cue : t.type === 'situation' ? t.zh : '寫一句你工作上會說的話');
  function draw(focus = true) {
    const me = run;
    speakOff();
    if (me.i >= me.list.length) return finish(me);
    const t = me.list[me.i], { it } = me;
    const area = h('textarea', { id: 'ans', lang: 'en', 'aria-label': '你的英文句子', value: me.txt, oninput: () => { me.txt = area.value; } });
    area.spellcheck = false;        // 拼字提示會先洩漏答案
    area.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); check(); } };
    me.area = area;
    me.go = h('button', { type: 'button', class: 'btn main', 'data-act': 'check', title: /Mac/.test(navigator.userAgent) ? '檢查（⌘Enter）' : '檢查（Ctrl+Enter）', text: '檢查', onclick: () => check() });
    me.next = h('button', { type: 'button', class: 'btn', 'data-act': 'next', onclick: () => { Object.assign(me, { i: me.i + 1, txt: '', res: null, ref: false, peeked: false, tried: false, busy: false }); draw(); } });
    me.out = h('div', { 'aria-live': 'polite' });
    const refBox = h('p', { class: 'ref', hidden: !me.ref }, h('span', { class: 'ytt-sen', text: t.answer || '' }));
    const refBtn = h('button', { type: 'button', class: 'btn', 'data-act': 'ref', 'aria-expanded': String(me.ref), text: me.ref ? '收起參考' : '看參考答案', onclick: () => {
      me.ref = !me.ref;
      if (me.ref && me.res?.result !== 'good') me.peeked = true;
      refBox.hidden = !me.ref; refBtn.textContent = me.ref ? '收起參考' : '看參考答案'; refBtn.setAttribute('aria-expanded', String(me.ref));
    } });
    page(steps(me), me.note ? h('div', { class: 'notice', style: 'margin:0 0 14px' }, h('span', { text: me.note + '。' }), me.source && !it.tasks ? h('button', { type: 'button', class: 'btn', 'data-act': 'retry-tasks', text: '請 Claude 出題', onclick: () => start(me.k, me.from) }) : '') : '',
      h('div', { class: 'pbox' }, h('div', { class: 'big' }, pattern(it.frame)), h('div', { class: 'sub', text: it.zh }), h('div', { class: 'ask', text: question(t) }), t.type === 'swap' ? h('p', { class: 'src sub ytt-sen', text: t.source }) : '', area,
        h('div', { class: 'prow2' }, me.go, t.answer ? refBtn : '', h('span', { class: 'gap' }), me.next), refBox, me.out));
    result();
    if (focus) area.focus();
  }
  // 改正的句子裡，和自己寫的不同的字畫底線
  function changed(from, to) {
    const a = P.words(from).map((x) => x.t), b = to.split(/(\s+)/), key = (s) => P.words(s).map((x) => x.t).join(' '), words = b.map((s, i) => [key(s), i]).filter(([k]) => k);
    const mine = a.join(' ').split(' '), n = mine.length, m = words.length, lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = mine[i] === words[j][0] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    const same = new Set();
    for (let i = 0, j = 0; i < n && j < m;) if (mine[i] === words[j][0]) { same.add(words[j][1]); i++; j++; } else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++; else j++;
    return b.map((s, i) => (s.trim() && !same.has(i) ? h('mark', { text: s }) : s));
  }
  function result() {
    const me = run, r = me.res, t = me.list[me.i];
    me.next.textContent = r && ['good', 'almost', 'unsure'].includes(r.result) ? '下一題' : '跳過';
    me.next.classList.toggle('main', r?.result === 'good');
    me.go.classList.toggle('main', r?.result !== 'good');
    me.go.disabled = me.busy;
    me.go.textContent = me.busy ? '檢查中…' : '檢查';
    if (!r) { me.out.replaceChildren(); return; }
    if (r.message) { me.out.replaceChildren(h('div', { class: 'res', 'data-result': r.error ? 'error' : 'pre' }, r.error ? h('h4', { text: '沒有檢查成功' }) : '', h('p', { text: r.message }))); return; }
    const unsure = r.result === 'unsure';
    me.out.replaceChildren(h('div', { class: 'res', 'data-result': r.result }, h('h4', {}, TYPED[r.result], r.tags.length && !unsure ? h('span', { class: 'sub', text: ' · ' + r.tags.join('、') }) : ''),
      r.fixed ? h('p', { class: 'fix ytt-sen' }, ...changed(r.answer, r.fixed)) : '', r.note ? h('p', { text: r.note }) : '',
      me.peeked ? h('p', { class: 'sub', text: '看過答案，不計入紀錄' }) : '',
      h('div', { class: 'prow2' }, h('button', { type: 'button', class: 'btn', 'data-act': 'sayit', onclick: (e) => speak(e.currentTarget, X.speakingItem(t, r.answer, r)) }, icon('mic'), '跟讀'))));
  }
  async function check() {
    const me = run, at = me.i, t = me.list[at], answer = me.txt.trim();
    if (me.busy) return;
    speakOff();
    const stop = X.precheck(answer, t);
    if (stop) { me.res = { message: stop }; result(); return; }
    me.busy = true; me.res = null;
    result();
    const task = t.type === 'swap' ? { type: 'swap', source: t.source.slice(0, 600), cue: t.cue } : t.type === 'situation' ? { type: 'situation', zh: t.zh } : { type: 'own' };
    let res;
    try { const r = await call('patterns.check', { frame: me.it.frame, zh: me.it.zh, task, answer }); res = { ...X.verdict(r.data, { answer, frame: me.it.frame }), answer }; } catch (e) { res = { message: e.message, error: true }; }
    if (run !== me || me.i !== at) return;
    me.busy = false;
    me.res = res;
    result();
    if (res.error) return;
    if (!me.tried) { me.asked++; if (res.result === 'good' && !me.peeked) me.first++; }
    me.tried = true;
    me.out.firstChild?.scrollIntoView({ block: 'nearest' });
    if (!me.peeked) { const r = await call('patterns.log', { k: me.k, step: t.type, result: res.result, ...await where(me) }).catch(() => null); if (r) me.it.history = r.history; else toast('這一題的結果沒有存到，不影響繼續練習'); }
  }
  function finish(me) {
    const it = me.it = items.get(me.k) || me.it, to = X.suggestState(it.st, it.history), next = nextOf(me.k);
    const score = me.asked ? `${me.asked} 題，${me.first} 題一次就對` : '';
    page(steps(me), h('div', { class: 'pbox', 'data-end': '' }, h('h1', { text: '這個句型練完了' }), score ? h('p', { text: score }) : '', h('div', { class: 'big' }, pattern(it.frame)), h('div', { class: 'sub', text: it.zh }),
      h('div', { style: 'margin:14px 0' }, to ? h('p', { 'data-suggest': to, text: `改成「${W.NAMES[to]}」？` }) : '', states(plain(it.frame), it.st, (st) => mark(it, st))),
      h('div', { class: 'prow2' }, h('button', { type: 'button', class: 'btn', 'data-act': 'again', text: '再練一次', onclick: () => start(me.k, me.from) }), h('button', { type: 'button', class: 'btn', 'data-act': 'library', text: '回句型庫', onclick: () => setNav('p-all', { p: me.k }) }),
        h('span', { class: 'gap' }), next ? h('button', { type: 'button', class: 'btn main', 'data-act': 'next-pattern', text: '下一個句型', onclick: () => practise(next.k) }) : '')));
  }

  // ---------- 念出來：用現成的跟讀頁面（practice.html），原句改由電腦語音唸 ----------
  let frame = null, tabId = null, voice = 0;
  function speakOff() { voice++; window.speechSynthesis?.cancel(); frame?.el.remove(); frame = null; }
  async function speak(button, item) {
    if (frame) { speakOff(); return; }
    tabId ??= (await chrome.tabs.getCurrent())?.id;
    if (!button.isConnected) return;
    const el = h('iframe', { class: 'speak', title: '跟讀練習', src: chrome.runtime.getURL('practice.html'), allow: 'microphone; autoplay' });
    frame = { el, item, button };
    button.closest('.res').after(el);
  }
  const tell = (type, data) => chrome.tabs.sendMessage(tabId, { type: 'practice.' + type, ...data }, () => void chrome.runtime.lastError);
  function playVoice({ rate = 1, count = 1 }) {
    const s = window.speechSynthesis, mine = ++voice;
    s?.cancel();
    if (!s) { tell('played', { error: '這個瀏覽器沒有英文語音。' }); return; }
    const once = (left) => {
      const u = new SpeechSynthesisUtterance(frame.item.text);
      Object.assign(u, { lang: 'en-US', rate: rate === 0.75 ? 0.7 : 0.95 });
      u.onend = () => { if (mine !== voice) return; if (left > 1) once(left - 1); else tell('played', { done: true }); };
      u.onerror = () => { if (mine === voice) tell('played', { error: '電腦語音沒有唸出來，請再按一次。' }); };
      s.speak(u);
    };
    once(count);
  }
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!frame || !String(msg?.type).startsWith('practice.') || sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('practice.html'))) return;
    if (msg.type === 'practice.ready') tell('show', frame.item);
    else if (msg.type === 'practice.height') { frame.el.style.height = Math.min(560, Math.max(120, msg.h)) + 'px'; frame.el.scrollIntoView({ block: 'nearest' }); }
    else if (msg.type === 'practice.play') playVoice(msg);
    else if (msg.type === 'practice.stop') { voice++; window.speechSynthesis?.cancel(); }
    else if (msg.type === 'practice.exit') { const b = frame.button; speakOff(); b.focus(); }
  });

  // ---------- 更新、鍵盤 ----------
  function refresh() {
    renderNav();
    if (!ui.box?.isConnected && !run) return;
    if (run) { const it = items.get(run.k); if (it) { run.it = it; if (run.list && run.i >= run.list.length) finish(run); } return; } // 正在寫的句子不要動
    renderList();
    renderSide();
  }
  function key(e) {
    const t = e.target, typing = t.matches('textarea, select, input');
    if (typing) { if (e.key === 'Escape') t.blur(); if (e.key === 'ArrowDown' && t.id === 'pq') { e.preventDefault(); t.blur(); move(1); } return; }
    const st = W.STATES['123'.indexOf(e.key)];
    if (run) { if (st && run.list && run.i >= run.list.length) mark(run.it, st); return; }
    if (e.key === '/') { e.preventDefault(); $('pq')?.focus(); }
    else if (e.key === 'Escape' && ui.cur) choose('');
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
    else if (st) { const it = items.get(ui.cur) || items.get(t.closest?.('.prow')?.dataset.k); if (it && !it.removed) { e.preventDefault(); mark(it, it.st === st ? 'new' : st); } }
  }
  function move(by) {
    const i = ui.list.findIndex((it) => it.k === ui.cur), it = ui.list[i < 0 ? 0 : Math.max(0, Math.min(ui.list.length - 1, i + by))];
    if (!it) return;
    choose(it.k);
    ui.box.querySelector(`[data-k="${CSS.escape(it.k)}"]`)?.focus({ preventScroll: true });
  }
  const NAV = new RegExp('^(pp|p-(all|new|no|mid|ok|multi|removed|' + Object.keys(P.PURPOSES).join('|') + '))$');
  return { on: (nav) => NAV.test(nav), show: guard(show), navItems, key, leave, load: async () => { await load(); renderNav(); await scan(); } };
};
