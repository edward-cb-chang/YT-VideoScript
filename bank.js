// 單字庫整頁（句型庫與練習在 bank-patterns.js）：收件匣（開影片時自動放進來、還沒分類的）、三種狀態、複習、詞形整理、影片與字幕、標籤。「練習紀錄」（nav=videos）列出練過和只看過的影片。
// 一次讀進全部字詞的精簡資料（bank.list），搜尋、篩選、排序都在這一頁做；例句、出處點開才讀。清單只畫看得到的那幾列。
(() => {
  const S = globalThis.YTTStore, M = globalThis.YTTLearning, W = globalThis.YTTWordList, L = globalThis.YTTLemma, P = globalThis.YTTPhrases, T = globalThis.YTTTranslate;
  const { h, icon, states, quick, term } = globalThis.YTTUi;
  const $ = (id) => document.getElementById(id);
  const ROW = 52, ROUND = 10, NAV_VIDEOS = 6, MARK_BATCH = 2000, FORMS_SHOWN = 200;
  const APP = chrome.runtime.getManifest().name;
  document.title = '單字庫 - ' + APP;
  const HEAD = { inbox: '收件匣', ...W.NAMES };
  const SORTS = [['at', '最近加入'], ['time', '影片時間'], ['n', '出現次數'], ['az', '字母順序']];

  async function call(type, args = {}) {
    const r = await chrome.runtime.sendMessage({ type, ...args }).catch(() => null);
    if (!r?.ok) throw Error(r?.error || '背景程式沒有回應，請重新整理這一頁');
    return r;
  }
  const guard = (fn) => async (...args) => { try { return await fn(...args); } catch (e) { toast(e.message); } };

  // ---------- 資料 ----------
  let items = new Map();     // 字 → { w, kind, st, m, at, tags, forms, v, t, n, saved, term, where: Map 影片 → 秒數 }
  let videos = new Map(), indexed = new Set(), tags = [], alias = new Map(), removed = new Map(), cfg = { ...T.SETTINGS_DEFAULTS };
  const learned = new Map(); // 還沒標過的字查過的意思
  const isMine = (it) => Boolean(it.saved || it.st !== 'new' || it.where.size || it.tags.length);
  function build(res) {
    items = new Map(); alias = new Map();
    removed = new Map(res.removed.map(([w, at, m]) => [w, { at, m }]));
    tags = res.tags;
    videos = new Map(res.videos.map((v) => [v.id, v]));
    for (const t of res.terms) {
      items.set(t.w, { w: t.w, kind: t.w.includes(' ') ? 'phrase' : 'word', st: W.stateOf(t.level), m: t.m, at: t.at, tags: t.tags, forms: t.forms, v: t.v, t: t.t, n: t.n, saved: t.s, term: true, where: new Map() });
      for (const f of t.forms) if (f !== t.w && !alias.has(f)) alias.set(f, t.w);
    }
    indexed = new Set();
    for (const row of [...res.index].sort((a, b) => a.at - b.at)) {
      indexed.add(row.id);
      for (const [raw, n, t] of row.items) {
        const w = items.has(raw) ? raw : alias.get(raw) || raw;
        let it = items.get(w);
        if (!it) {
          if (W.isFiller(w)) continue; // 語助詞：舊的字詞清單裡有也不列（特地標過的已經在 terms 裡）
          if (removed.get(w)?.at > row.at) continue; // 自己移除的，那之前看的影片不再帶回來
          items.set(w, it = { w, kind: w.includes(' ') ? 'phrase' : 'word', st: 'new', m: learned.get(w) || '', at: row.at, tags: [], forms: [], v: row.id, t, n: 0, saved: 0, term: false, where: new Map() });
        }
        if (it.auto === undefined) { it.auto = 0; }
        it.auto += n;
        if (!it.where.has(row.id)) it.where.set(row.id, t);
      }
    }
    for (const it of items.values()) { it.n = Math.max(it.n, it.auto || 0); if (!isMine(it)) items.delete(it.w); }
  }
  const load = async () => {
    const [res, saved] = await Promise.all([call('bank.list'), chrome.storage.sync.get(T.SETTINGS_DEFAULTS)]);
    cfg = saved;
    build(res);
  };
  // 還沒標過的字，意思存在詞義快取裡：畫面先出來，再補上
  async function loadMeanings() {
    const words = [...items.values()].filter((it) => !it.m).map((it) => it.w);
    if (!words.length) return;
    const { meanings } = await call('bank.meanings', { words, provider: cfg.provider });
    for (const [w, m] of Object.entries(meanings)) if (m) { learned.set(w, m); const it = items.get(w); if (it && !it.m) it.m = m; }
    refresh();
  }
  let reloadTimer = null;
  const reload = async () => { await load(); refresh(); loadMeanings().catch(() => {}); };
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type !== 'data.changed') return;
    // 自己剛改的，畫面上已經是了
    if (msg.delta && msg.delta.terms.every((x) => {
      const it = items.get(x.w);
      return it ? it.st === W.stateOf(x.level || 'new') && it.tags.join() === x.tags.join() && (!x.entry || (it.term && it.m === x.entry.m)) : !x.entry && !x.level;
    })) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(guard(reload), 500);
  });

  const patterns = globalThis.createBankPatterns({ call, guard, toast, setNav: (...a) => setNav(...a), renderNav: () => renderNav() });

  // ---------- 畫面狀態 ----------
  const ui = { nav: '', q: '', kind: '', vid: '', sort: 'at', cur: '', p: '', origin: '', chk: new Set(), menu: false, rev: null, list: [], last: '' };
  const isList = () => !['review', 'family', 'videos'].includes(ui.nav) && ui.nav[0] !== 'l' && !patterns.on(ui.nav);
  const videoOf = (id) => videos.get(id) || { id, title: '' };
  const titleOf = (id) => videoOf(id).title || '影片 ' + id;
  const inVideo = (it, id) => it.where.has(id) || it.v === id;
  const secondsIn = (it, id) => it.where.get(id) ?? (it.v === id ? it.t : -1);
  function select() {
    const n = ui.nav, q = L.plain(ui.q.trim()), id = n[0] === 'v' ? n.slice(1) : ui.vid;
    const out = [];
    for (const it of items.values()) {
      if (n === 'inbox' ? it.st !== 'new' : W.STATES.includes(n) ? it.st !== n : n[0] === 't' && !it.tags.includes(n.slice(1))) continue;
      if (id && !inVideo(it, id)) continue;
      if (ui.kind && it.kind !== ui.kind) continue;
      if (q && !it.w.includes(q) && !it.m.includes(q) && !it.forms.some((f) => f.includes(q))) continue;
      out.push(it);
    }
    const az = (a, b) => (a.w < b.w ? -1 : 1), last = (it) => videoOf(id || it.v).lastAt || 0, at = (it) => { const t = id ? secondsIn(it, id) : it.t; return t < 0 ? 1e9 : t; };
    return out.sort({ at: (a, b) => b.at - a.at || at(a) - at(b), az, n: (a, b) => b.n - a.n || az(a, b), time: (a, b) => (id ? 0 : last(b) - last(a) || (a.v < b.v ? -1 : a.v > b.v ? 1 : 0)) || at(a) - at(b) }[ui.sort]);
  }

  // ---------- 左邊 ----------
  function renderNav() {
    const count = { new: 0, no: 0, mid: 0, ok: 0 }, byVideo = new Map(), byTag = new Map();
    for (const it of items.values()) {
      count[it.st]++;
      for (const t of it.tags) byTag.set(t, (byTag.get(t) || 0) + 1);
      for (const id of it.where.keys()) byVideo.set(id, (byVideo.get(id) || 0) + 1);
      if (it.v && !it.where.has(it.v)) byVideo.set(it.v, (byVideo.get(it.v) || 0) + 1);
    }
    ui.count = count; ui.byVideo = byVideo;
    const go = (nav, ic, text, n) => h('button', { type: 'button', 'data-nav': nav, 'aria-current': String(ui.nav === nav || (nav[0] === 'v' && ui.nav === 'l' + nav.slice(1))), title: text, onclick: () => setNav(nav) },
      icon(ic), h('span', { class: 'l', text }), n == null ? '' : h('span', { class: 'n', text: n.toLocaleString() }));
    const recent = [...videos.values()].slice(0, NAV_VIDEOS);
    const input = h('input', { type: 'text', maxLength: 20, placeholder: '新增標籤', 'aria-label': '新增標籤', id: 'newtag', value: $('newtag')?.value || '' });
    input.onkeydown = guard(async (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      const name = input.value.trim();
      input.value = '';
      await call('tag.add', { name });
      await reload();
    });
    const nav = $('nav'), at = nav.scrollTop, left = nav.scrollLeft, focus = nav.contains(document.activeElement) ? document.activeElement.dataset.nav || document.activeElement.id : '';
    nav.replaceChildren(h('div', { class: 'brand' }, h('img', { src: 'icons/icon48.png', alt: '' }), APP),
      go('inbox', 'new', '收件匣', count.new),
      h('h2', { text: '我的字詞' }), ...W.STATES.map((s) => go(s, s, W.NAMES[s], count[s])),
      ...patterns.navItems(go, ui.nav),
      h('h2', { text: '練習與整理' }), go('review', 'rev', '複習', count.no + count.mid), go('family', 'fam', '詞形整理', pairs?.length),
      h('h2', { text: '影片' }), ...recent.map((v) => go('v' + v.id, 'vid', titleOf(v.id), byVideo.get(v.id) || 0)), go('videos', 'vid', '練習紀錄', hist.rows?.filter((v) => v.log.length).length),
      h('h2', { text: '標籤' }), ...tags.map((t) => go('t' + t.id, 'tag', t.name, byTag.get(t.id) || 0)), input);
    nav.scrollTop = at; nav.scrollLeft = left;
    if (focus) (focus === 'newtag' ? input : nav.querySelector(`[data-nav="${CSS.escape(focus)}"]`))?.focus({ preventScroll: true });
  }
  function setNav(nav, more = {}) {
    if (!patterns.on(nav)) patterns.leave();
    if (ui.nav === 'videos') hist.top = $('work').querySelector('.hist')?.scrollTop || 0;
    if (ui.borrowed) Object.assign(ui, { kind: '', borrowed: false }); // 從練習紀錄點數量帶過來的種類，離開就還原
    Object.assign(ui, { nav, q: '', vid: '', cur: '', p: '', origin: '', menu: false, rev: null, last: '', ...more });
    ui.chk.clear();
    const hash = '#' + new URLSearchParams({ nav, ...(ui.cur ? { w: ui.cur } : {}), ...(ui.p ? { p: ui.p } : {}) });
    history.replaceState(null, '', hash);
    renderNav();
    renderMain();
  }
  // bank.html#nav=no、#v=影片、#w=字
  function fromHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    const w = p.get('w') || '', it = items.get(w) || items.get(alias.get(w)), v = p.get('v');
    let nav = v ? 'v' + v : p.get('nav') || (it ? (it.st === 'new' ? 'inbox' : it.st) : ui.count?.new || !items.size ? 'inbox' : 'no');
    if (patterns.on(nav)) { setNav(nav, { p: p.get('p') || '', origin: p.get('from') || '' }); return; }
    if (!/^(inbox|no|mid|ok|review|family|videos|[vl][\w-]{6,20}|t.+)$/.test(nav) || (nav[0] === 't' && !tags.some((t) => 't' + t.id === nav))) nav = 'inbox';
    setNav(nav, { cur: it ? it.w : '' });
    if (it) toRow(it.w);
  }

  // ---------- 右邊 ----------
  function refresh() { // 資料變了：數量、清單、開著的詳細都更新；搜尋框、捲動位置不動
    renderNav();
    if (patterns.on(ui.nav)) return; // 句型自己更新
    if (!isList()) { if (ui.nav !== 'review') renderMain(); return; }
    renderList();
    if (ui.cur && !items.has(ui.cur)) ui.cur = '';
    renderDetail();
  }
  function renderMain() {
    const work = $('work');
    work.className = 'work ' + (isList() ? ui.nav : '');
    document.title = (ui.nav === 'videos' ? '練習紀錄' : '單字庫') + ' - ' + APP;
    if (patterns.on(ui.nav)) return patterns.show(ui.nav, ui.p, ui.origin);
    if (ui.nav === 'review') return renderReview();
    if (ui.nav === 'family') return renderFamily();
    if (ui.nav === 'videos') return guard(renderVideos)();
    if (ui.nav[0] === 'l') return renderLines(ui.nav.slice(1));
    const id = ui.nav[0] === 'v' ? ui.nav.slice(1) : '', tag = ui.nav[0] === 't' ? tags.find((t) => 't' + t.id === ui.nav) : null;
    const title = HEAD[ui.nav] || (id ? titleOf(id) : tag?.name || '');
    ui.total = h('span', { class: 'n' });
    const search = h('input', { type: 'search', id: 'q', placeholder: '找英文或中文', value: ui.q, 'aria-label': '搜尋單字庫' });
    search.oninput = () => { ui.q = search.value; ui.chk.clear(); renderList(true); };
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '種類' }, ...[['', '全部'], ['word', '單字'], ['phrase', '片語']].map(([v, text]) =>
      h('button', { type: 'button', 'data-kind': v || 'all', 'aria-pressed': String(ui.kind === v), text, onclick: (e) => {
        ui.kind = v; ui.chk.clear();
        seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.target)));
        renderList(true);
      } })));
    const pick = (label, value, list, set) => h('select', { 'aria-label': label, onchange: (e) => set(e.target.value) }, ...list.map(([v, text]) => h('option', { value: v, text, selected: v === value })));
    ui.batch = h('div', { class: 'batch', hidden: true });
    ui.all = h('input', { type: 'checkbox', id: 'all', 'aria-label': '全選目前列出的', onchange: () => { ui.chk = new Set(ui.all.checked ? ui.list.map((it) => it.w) : []); paint(true); renderBatch(); } });
    ui.menuBox = h('div', { class: 'menu' });
    ui.vp = h('div', { class: 'vp', id: 'vp', tabIndex: 0, role: 'region', 'aria-label': '字詞清單' }, ui.sp = h('div', { class: 'sp' }));
    ui.vp.addEventListener('scroll', () => paint(), { passive: true });
    ui.empty = h('div', { class: 'empty', hidden: true });
    ui.vp.append(ui.empty);
    ui.detail = null;
    work.replaceChildren(
      h('div', { class: 'head' }, h('div', {}, h('h1', {}, tag ? icon('tag') : '', title + ' ', ui.total)),
        id ? h('a', { class: 'btn', href: S.videoUrl(id), target: '_blank', rel: 'noopener noreferrer' }, icon('play'), '開影片') : '', id ? h('button', { type: 'button', class: 'btn', text: '看字幕', onclick: () => setNav('l' + id) }) : '',
        tag ? h('button', { type: 'button', class: 'btn', 'data-act': 'untag', text: '刪除標籤', onclick: guard(async () => {
          if (!confirm(`刪除標籤「${tag.name}」？字詞本身不會刪掉。`)) return;
          await call('tag.remove', { id: tag.id });
          await load();
          setNav('no');
        }) }) : ''),
      id && !indexed.has(id) ? h('div', { class: 'notice' }, h('span', { text: '目前只有標過的字詞' }), backfillButton(id)) : '',
      h('div', { class: 'top' }, search, seg,
        id ? '' : pick('影片', ui.vid, [['', '所有影片'], ...[...videos.values()].map((v) => [v.id, titleOf(v.id).slice(0, 60)])], (v) => { ui.vid = v; ui.chk.clear(); renderList(true); }),
        pick('排序', ui.sort, SORTS, (v) => { ui.sort = v; renderList(true); }), ui.menuBox),
      ui.batch, h('div', { class: 'cols' }, ui.all, h('span'), h('span', { text: '字詞' }), h('span', { text: '意思' }), h('span', { class: 'hv', text: '出處' }), h('span', { text: '標記' })), ui.vp);
    renderMenu();
    renderList(true);
    renderDetail();
  }

  // 還沒看過影片：下一步就是去開影片
  const openYouTube = () => h('p', {}, h('a', { class: 'btn main', href: 'https://www.youtube.com/', target: '_blank', rel: 'noopener noreferrer' }, icon('play'), '開 YouTube'));
  function renderList(top = false) {
    ui.list = select();
    for (const w of ui.chk) if (!items.has(w)) ui.chk.delete(w);
    ui.total.textContent = ui.list.length.toLocaleString();
    ui.sp.style.height = ui.list.length * ROW + 'px';
    ui.empty.hidden = ui.list.length > 0;
    ui.empty.replaceChildren(ui.q ? '沒有符合的字詞' : ui.nav === 'inbox' && videos.size ? '收件匣清空了' : '還沒有字詞', videos.size ? '' : openYouTube());
    if (top) ui.vp.scrollTop = 0;
    paint(true);
    renderBatch();
  }
  // 只畫看得到的列
  function paint(force = false) {
    const { vp, sp, list } = ui, from = Math.max(0, Math.floor(vp.scrollTop / ROW) - 6), to = Math.min(list.length, from + Math.ceil((vp.clientHeight || 800) / ROW) + 12);
    if (!force && from === ui.from && to === ui.to) return;
    Object.assign(ui, { from, to });
    const f = sp.contains(document.activeElement) ? document.activeElement : null, focus = f && [f.closest('.br')?.dataset.w, f.dataset.f];
    sp.replaceChildren(...list.slice(from, to).map((it, i) => rowEl(it, from + i)));
    if (focus) (sp.querySelector(`[data-w="${CSS.escape(focus[0])}"] [data-f="${focus[1]}"]`) || vp).focus({ preventScroll: true });
  }
  function rowEl(it, i) {
    const id = ui.nav[0] === 'v' ? ui.nav.slice(1) : ui.vid || it.v, t = secondsIn(it, id);
    const box = h('input', { type: 'checkbox', 'data-f': 'chk', checked: ui.chk.has(it.w), 'aria-label': '選取 ' + it.w, onclick: (e) => {
      e.stopPropagation();
      const a = ui.list.findIndex((x) => x.w === ui.last), on = box.checked;
      for (const x of e.shiftKey && a >= 0 ? ui.list.slice(Math.min(a, i), Math.max(a, i) + 1) : [it]) if (on) ui.chk.add(x.w); else ui.chk.delete(x.w);
      ui.last = it.w;
      paint(true);
      renderBatch();
    } });
    const names = it.tags.map((x) => tags.find((g) => g.id === x)?.name).filter(Boolean).join('、');
    const open = () => { ui.cur = ui.cur === it.w ? '' : it.w; paint(true); renderDetail(); };
    return h('div', { class: 'br' + (ui.cur === it.w ? ' cur' : ''), 'data-w': it.w, 'data-st': it.st, style: `top:${i * ROW}px`, onclick: open },
      box, icon(it.st), h('button', { type: 'button', class: 'c', style: 'text-align:left', 'data-f': 'open', 'aria-expanded': String(ui.cur === it.w), 'aria-label': `${it.w}，${W.NAMES[it.st]}`, onclick: (e) => { e.stopPropagation(); open(); } }, term(it.w, it.st), names ? h('small', { text: names }) : ''),
      h('span', { class: 'c m', text: it.m || '—' }), h('span', { class: 'c v', title: id ? titleOf(id) : '' }, id ? h('span', { class: 'vt', text: titleOf(id) }) : '', id && t >= 0 ? h('span', { class: 'tm', text: ' ' + S.formatTime(t) }) : ''), quick(it.w, it.st, (st) => mark([it], st)));
  }
  function toRow(w) {
    const i = ui.list.findIndex((it) => it.w === w);
    if (i < 0 || !ui.vp) return;
    const y = i * ROW, { scrollTop, clientHeight } = ui.vp;
    if (y < scrollTop) ui.vp.scrollTop = y; else if (y + ROW > scrollTop + clientHeight) ui.vp.scrollTop = y + ROW - clientHeight;
    paint(true);
  }
  function renderBatch() {
    const n = ui.chk.size, chosen = () => [...ui.chk].map((w) => items.get(w)).filter(Boolean);
    ui.all.checked = n > 0 && n >= ui.list.length;
    ui.all.indeterminate = n > 0 && n < ui.list.length;
    ui.batch.hidden = !n;
    if (!n) { ui.batch.replaceChildren(); return; }
    const clear = () => { ui.chk.clear(); paint(true); renderBatch(); };
    const act = (text, name, fn) => h('button', { type: 'button', 'data-act': name, text, onclick: () => { const list = chosen(); ui.chk.clear(); fn(list); } });
    const tag = h('select', { 'aria-label': '加標籤', onchange: () => { const list = chosen(), id = tag.value; ui.chk.clear(); setTag(list, id, true); } }, h('option', { value: '', text: '加標籤…' }), ...tags.map((t) => h('option', { value: t.id, text: t.name })));
    ui.batch.replaceChildren(h('b', { text: `已選 ${n.toLocaleString()} 個` }), ...W.STATES.map((s) => act(W.NAMES[s], s, (list) => mark(list, s))),
      ui.nav === 'inbox' ? '' : act('取消標記', 'new', (list) => mark(list, 'new')), tags.length ? tag : '', act('移除', 'remove', remove),
      h('button', { type: 'button', 'data-act': 'clear', text: '取消選取', style: 'margin-left:auto', onclick: clear }));
  }
  function renderMenu() {
    const toggle = () => { ui.menu = !ui.menu; renderMenu(); };
    const run = (fn) => guard(async () => { ui.menu = false; renderMenu(); await fn(); });
    ui.menuBox.replaceChildren(h('button', { type: 'button', class: 'btn', 'data-act': 'export', 'aria-expanded': String(ui.menu), text: '匯出', onclick: toggle }),
      ui.menu ? h('div', {}, h('button', { type: 'button', 'data-act': 'csv', text: `CSV（${ui.list.length.toLocaleString()} 個）`, onclick: run(exportCsv) }),
        h('button', { type: 'button', 'data-act': 'copy', text: '複製文字', onclick: run(async () => { await navigator.clipboard.writeText(ui.list.map((it) => it.w + '\t' + it.m).join('\n')); toast(`已複製 ${ui.list.length} 個字詞`); }) }),
        h('button', { type: 'button', 'data-act': 'backup', text: '備份全部學習資料', onclick: run(async () => save(JSON.stringify((await call('learning.export')).data), 'application/json', '字幕學習資料.json')) })) : '');
  }
  function save(text, type, name) {
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function exportCsv() {
    const list = [...ui.list], full = new Map((await call('bank.full', { words: list.map((it) => it.w) })).rows.map((r) => [r.w, r]));
    const cell = (v) => '"' + String(v ?? '').replace(/^(?=[=+\-@])/, "'").replace(/"/g, '""') + '"'; // 開頭是 = 的不要被試算表當成公式
    const src = (it) => (full.get(it.w)?.src || (it.v ? [{ v: it.v, t: it.t }] : [])).map((x) => titleOf(x.v) + ' ' + S.videoUrl(x.v, x.t >= 0 ? x.t : undefined)).join('\n');
    const rows = list.map((it) => [it.w, W.NAMES[it.st], it.m, full.get(it.w)?.ctx || '', it.tags.map((x) => tags.find((t) => t.id === x)?.name).filter(Boolean).join('、'), new Date(it.at).toLocaleString(), src(it)].map(cell).join(','));
    save('\uFEFF字詞,狀態,中文,例句,標籤,加入或標記時間,影片\n' + rows.join('\n'), 'text/csv;charset=utf-8', '單字庫.csv');
    toast(`已匯出 ${list.length.toLocaleString()} 個字詞`);
  }

  // ---------- 標記、標籤、移除：先改畫面，失敗再改回來 ----------
  const keep = (list) => list.map((it) => ({ it, was: { ...it, tags: [...it.tags] } }));
  const putBack = (saved) => { for (const { it, was } of saved) { Object.assign(it, was); items.set(it.w, it); } };
  async function change(list, apply, run, text) {
    const saved = keep(list), next = nextRow(list);
    list.forEach(apply);
    if (ui.cur && list.some((it) => it.w === ui.cur)) { const now = select(); if (isList() && !now.some((it) => it.w === ui.cur)) ui.cur = next; }
    refresh();
    if (ui.cur) toRow(ui.cur);
    const done = (async () => {
      try { return await run(); } catch (e) { putBack(saved); refresh(); toast('沒有存成功：' + e.message); return null; }
    })();
    toast(text, async () => {
      const ids = await done;
      if (!ids) return;
      let skipped = 0;
      for (const id of [...ids].reverse()) skipped += (await call('terms.undo', { id })).skipped;
      putBack(saved);
      refresh();
      toast(skipped ? `已復原，${skipped} 個之後又改過的沒有動` : '已復原');
    });
    return done;
  }
  // 標完離開清單的話，接著看哪一個
  function nextRow(list) {
    const gone = new Set(list.map((it) => it.w)), i = ui.list.findIndex((it) => it.w === ui.cur);
    return i < 0 ? '' : (ui.list.slice(i + 1).find((it) => !gone.has(it.w)) || ui.list.slice(0, i).reverse().find((it) => !gone.has(it.w)))?.w || '';
  }
  const label = (list) => (list.length > 1 ? `${list.length.toLocaleString()} 個字詞` : `「${list[0].w}」`);
  function mark(list, st, again = false) {
    list = again ? list : list.filter((it) => it.st !== st);
    if (!list.length) { refresh(); return; }
    const payload = list.map((it) => ({ w: it.w, m: it.m, ...(it.saved ? {} : { v: it.v || undefined, t: it.t }) }));
    return change(list, (it) => Object.assign(it, { st, at: Date.now(), saved: st === 'new' ? it.saved : 1, term: true }), async () => {
      const ids = [];
      for (const items of W.chunks(payload, MARK_BATCH)) ids.push((await call('terms.mark', { level: W.LEVEL[st], items })).undo);
      return ids.filter((x) => x != null);
    }, label(list) + (st === 'new' ? '取消標記' : '標為' + W.NAMES[st]));
  }
  function setTag(list, id, on) {
    list = list.filter((it) => it.tags.includes(id) !== on);
    if (!list.length) { refresh(); return; }
    return change(list, (it) => { it.tags = on ? [...it.tags, id] : it.tags.filter((x) => x !== id); it.saved = it.saved || Number(on); it.term = true; },
      async () => [(await call('terms.tag', { words: list.map((it) => it.w), tag: id, on })).undo], label(list) + (on ? '加上' : '拿掉') + `「${tags.find((t) => t.id === id)?.name}」`);
  }
  function remove(list) {
    return change(list, (it) => items.delete(it.w), async () => [(await call('terms.remove', { words: list.map((it) => it.w) })).undo], label(list) + '已從單字庫移除');
  }

  let toastTimer = null, undoLast = null;
  const toastEl = h('div', { class: 'ytt-toast ytt-ui', role: 'status', hidden: true });
  document.body.append(toastEl);
  function toast(text, undo = null) {
    undoLast = undo && guard(async () => { undoLast = null; toastEl.hidden = true; await undo(); });
    toastEl.replaceChildren(h('span', { text }), undo ? h('button', { type: 'button', text: '復原', onclick: undoLast }) : '');
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; undoLast = null; }, undo ? 7000 : 3000);
  }

  // ---------- 一個字的詳細 ----------
  const details = new Map(); // 字 → Promise；複習時先讀下一個。連同字典一起等，例句才標得出整個詞形
  function detailOf(it) {
    const key = it.w + '|' + it.v + '|' + it.term;
    if (!details.has(key)) { if (details.size > 60) details.clear(); details.set(key, Promise.all([call('bank.detail', { w: it.w, v: it.v || undefined, t: it.t }), loadWords().catch(() => {})]).then(([d]) => d).catch((e) => { details.delete(key); throw e; })); }
    return details.get(key);
  }
  function highlight(ctx, it) {
    const low = ctx.toLowerCase();
    const forms = [...it.forms, it.w].sort((a, b) => b.length - a.length);
    if (it.kind === 'word') for (const m of low.matchAll(/[a-z]+(?:['’-][a-z]+)*/g)) {
      if (forms.includes(m[0]) || (base && base(m[0]) === it.w)) return [ctx.slice(0, m.index), h('mark', { text: ctx.slice(m.index, m.index + m[0].length) }), ctx.slice(m.index + m[0].length)];
    }
    for (const f of forms) { const i = low.indexOf(f); if (i >= 0) return [ctx.slice(0, i), h('mark', { text: ctx.slice(i, i + f.length) }), ctx.slice(i + f.length)]; }
    return [ctx];
  }
  const say = (text) => { const s = window.speechSynthesis; if (!s) return toast('這個瀏覽器沒有英文語音'); s.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'en-US'; u.rate = 0.9; s.speak(u); };
  const practice = (line) => guard(async () => {
    if (!line?.v || !(line.t >= 0)) { toast('這個字沒有影片裡的位置，不能跟讀'); return; }
    await call('replay.open', { id: line.v, t: line.t, end: line.end, rate: 1, practice: true, ctx: line.ctx });
  });
  // 查一個字的意思；和看影片時同樣的規則：關掉「失敗時改用 Google」就不送給 Google
  const lookup = guard(async (it) => {
    let m = '', via = cfg.provider;
    if (cfg.provider === 'browser') {
      const pair = { sourceLanguage: 'en', targetLanguage: T.browserLangCode(cfg.target) };
      if (typeof Translator !== 'undefined' && await Translator.availability(pair) === 'available') m = await (await Translator.create(pair)).translate(it.w);
      else if (cfg.fallback) via = 'google';
      else { toast('瀏覽器翻譯還沒準備好。請到影片頁下載翻譯模型，或在設定改用別的來源。'); return; }
    }
    if (!m) { const r = await call('lookup', { words: [it.w], provider: via }); m = r.items[0]; via = r.vias?.[0] || r.via; }
    m = M.gloss(m).trim();
    if (!m) { toast('查不到翻譯'); return; }
    await call('wordlist.saveMeanings', { items: [{ w: it.w, m, provider: via }] });
    learned.set(it.w, m);
    it.m = m;
    refresh();
  });
  async function renderDetail() {
    const it = items.get(ui.cur);
    if (!it) { ui.detail?.remove(); ui.detail = null; return; }
    const old = ui.detail, scroll = old?.dataset.w === it.w ? old.scrollTop : 0, focus = old?.contains(document.activeElement) ? document.activeElement.dataset.f : '';
    const more = h('div', { 'aria-busy': 'true' }), acts = h('div', { class: 'acts' });
    const close = h('button', { type: 'button', class: 'x', 'data-f': 'close', 'aria-label': '關閉（Esc）', onclick: () => { ui.cur = ''; paint(true); renderDetail(); } }, icon('x'));
    const el = h('aside', { class: 'detail', 'data-w': it.w, 'aria-label': it.w + ' 詳細' }, close, h('h2', { text: it.w }),
      h('div', { class: 'mean' }, it.m || h('button', { type: 'button', 'data-f': 'lookup', text: '查意思', onclick: () => lookup(it) })), states(it.w, it.st, (st) => mark([it], st)), acts, more,
      h('div', { class: 'tags', role: 'group', 'aria-label': '標籤' }, ...tags.map((t) => h('button', { type: 'button', 'data-f': 'tag-' + t.id, 'aria-pressed': String(it.tags.includes(t.id)), text: t.name, onclick: () => setTag([it], t.id, !it.tags.includes(t.id)) }))),
      h('button', { type: 'button', class: 'btn', style: 'margin-top:22px', 'data-f': 'remove', text: '從單字庫移除', onclick: () => remove([it]) }));
    const speak = h('button', { type: 'button', 'data-f': 'say', onclick: () => say(it.w) }, icon('say'), '發音');
    acts.append(speak);
    if (old) old.replaceWith(el); else $('work').append(el);
    ui.detail = el;
    const fill = (d) => {
      const { line } = d;
      more.removeAttribute('aria-busy');
      if (line.ctx) acts.append(h('button', { type: 'button', 'data-f': 'practice', onclick: practice(line) }, icon('mic'), '跟讀例句'));
      more.replaceChildren(
        ...(line.ctx ? [h('div', { class: 'ex' }, h('span', { class: 'e' }, ...highlight(line.ctx, it)), line.zh ? h('small', { style: 'font-size:14px', text: line.zh }) : '', line.v ? h('small', {}, h('a', { href: S.videoUrl(line.v, line.t >= 0 ? line.t : undefined), target: '_blank', rel: 'noopener noreferrer', text: titleOf(line.v) + (line.t >= 0 ? ' ' + S.formatTime(line.t) : '') })) : '')] : []),
        ...(d.videos.length > 1 || (d.videos[0] && d.videos[0].v !== line.v) ? [h('h3', { text: `${d.videos.length} 部影片` }), h('ul', { class: 'plain' }, ...d.videos.slice(0, 12).map((g) => h('li', {}, h('a', { href: S.videoUrl(g.v, g.t >= 0 ? g.t : undefined), target: '_blank', rel: 'noopener noreferrer', text: g.title || titleOf(g.v) }), h('span', { class: 'n', text: g.n + ' 次' }))))] : []),
        ...(d.forms.length ? [h('h3', { text: '詞形' }), h('ul', { class: 'plain' }, ...d.forms.map((f) => h('li', {}, h('span', { text: f.w + (f.m ? '　' + f.m : '') }), h('button', { type: 'button', 'data-f': 'split-' + f.w, class: 'sub', style: 'text-decoration:underline', text: '分開記', onclick: () => setForm(it.w, f.w, 'split') }))))] : []));
      if (focus) el.querySelector(`[data-f="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
      el.scrollTop = scroll;
    };
    if (focus) el.querySelector(`[data-f="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
    try { const d = await detailOf(it); if (ui.detail === el) fill(d); } catch (e) { more.replaceChildren(h('p', { class: 'sub', text: e.message })); }
  }

  // ---------- 複習：一輪 10 個，不懂的先，太久沒看的先 ----------
  function newRound() {
    const pool = (s) => [...items.values()].filter((it) => it.st === s).sort((a, b) => a.at - b.at);
    return { list: [...pool('no'), ...pool('mid')].slice(0, ROUND), i: 0, show: false };
  }
  async function renderReview() {
    const r = ui.rev ||= newRound(), it = r.list[r.i], work = $('work');
    if (!it) {
      work.replaceChildren(h('div', { class: 'rev' }, h('h1', { style: 'margin:0', text: r.list.length ? '這一輪複習完了' : '沒有要複習的字詞' }),
        r.list.length ? h('p', { class: 'sub', text: `${r.list.length} 個字詞` }) : '',
        r.list.length ? h('button', { type: 'button', class: 'btn main', 'data-act': 'again', text: '再練一輪', onclick: () => { ui.rev = null; renderReview(); } }) : ''));
      return;
    }
    const q = h('div', { class: 'q', text: it.w }), a = h('div', { class: 'a' });
    const next = () => { r.i++; r.show = false; renderReview(); };
    r.pick = (st) => { st = st === 'new' ? it.st : st; next(); mark([it], st, true); };
    work.replaceChildren(h('div', { class: 'head' }, h('div', {}, h('h1', {}, '複習 ', h('span', { class: 'n', text: `${r.i + 1} / ${r.list.length}` }))), h('button', { type: 'button', class: 'btn', text: '跳過', onclick: next })),
      h('div', { class: 'bar' }, h('i', { style: `width:${(r.i / r.list.length) * 100}%` })),
      h('div', { class: 'rev' }, q, a, r.show ? states(it.w, it.st, r.pick) : h('button', { type: 'button', class: 'btn main', 'data-act': 'show', title: '看意思（空白鍵）', text: '看意思', onclick: () => { r.show = true; renderReview(); } })));
    if (r.list[r.i + 1]) detailOf(r.list[r.i + 1]).catch(() => {});
    const d = await detailOf(it).catch(() => null);
    if (ui.nav !== 'review' || ui.rev !== r || r.list[r.i] !== it || !q.isConnected) return;
    if (d?.line.ctx) q.replaceChildren(...highlight(d.line.ctx, it));
    if (r.show) a.replaceChildren(h('b', { text: d?.line.ctx ? `${it.w}　${it.m || '—'}` : it.m || '—' }), h('div', { class: 'sub', text: d?.line.zh || '' }),
      h('div', { class: 'acts' }, h('button', { type: 'button', onclick: () => say(it.w) }, icon('say'), '發音'), d?.line.ctx ? h('button', { type: 'button', 'data-act': 'practice', onclick: practice(d.line) }, icon('mic'), '跟讀') : ''));
  }

  // ---------- 詞形整理 ----------
  let base = null, pairs = null, familyAll = false;
  const script = (src) => new Promise((ok, no) => { document.head.append(h('script', { src, onload: ok, onerror: () => no(Error('讀不到 ' + src)) })); });
  let wordsReady = null;
  const loadWords = () => (wordsReady ||= script('words.js').then(() => { rank = new Map(YTT_WORDS.map((w, i) => [w, i])); base = L.baseOf(rank); }));
  let rank = null;
  // 兩種：分開記的兩筆其實是同一個字的詞形（可以合成一個）；已經合成一個、但那個詞形以前自己存過（可以分開）
  function findPairs() {
    const out = [];
    for (const it of items.values()) {
      if (it.kind !== 'word' || !it.term) continue;
      const b = base(it.w);
      if (b !== it.w && items.get(b)?.term) out.push({ w: b, form: it.w, joined: false });
      for (const f of it.forms) if (f !== it.w && !items.has(f) && removed.get(f)?.m) out.push({ w: it.w, form: f, joined: true });
    }
    return out.sort((a, b) => a.joined - b.joined || (a.w < b.w ? -1 : 1));
  }
  const setForm = guard(async (w, form, mode) => {
    const r = await call('forms.set', { w, form, mode });
    details.clear();
    await reload();
    toast(mode === 'split' ? `「${form}」分開了` : `「${form}」併進「${w}」`, async () => { await call('terms.undo', { id: r.undo }); details.clear(); await reload(); toast('已復原'); });
  });
  async function renderFamily() {
    const work = $('work'), box = h('div', { class: 'scroll' });
    const head = h('div', { class: 'head' }, h('div', {}, h('h1', { text: '詞形整理' })));
    const note = h('div', { class: 'notice', hidden: true }), scroll = work.querySelector('.scroll')?.scrollTop || 0;
    if (!work.querySelector('.scroll')) work.replaceChildren(head, h('p', { class: 'empty', text: '讀取中…' }));
    const [, up] = await Promise.all([loadWords(), call('update.status')]);
    if (ui.nav !== 'family') return;
    pairs = findPairs();
    const done = up.done;
    if (done && (done.restored.length || done.basic?.length || done.removed.length)) {
      const names = [...done.restored, ...(done.basic || [])];
      note.hidden = false;
      note.replaceChildren(h('span', { text: done.undone ? '1.9 更新的整理已復原' : '1.9 更新整理過' + (names.length ? '：' + names.slice(0, 6).join('、') + (names.length > 6 ? `…等 ${names.length} 個` : '') : '') }),
        done.undone ? h('button', { type: 'button', class: 'btn', 'data-act': 'update-run', text: '再整理一次', onclick: guard(async () => { await call('update.run'); await reload(); toast('整理好了'); }) })
          : up.canUndo ? h('button', { type: 'button', class: 'btn', 'data-act': 'update-undo', text: '復原', onclick: guard(async () => { const r = await call('update.undo'); await reload(); toast(`已復原 ${r.restored} 筆` + (r.skipped ? `，${r.skipped} 筆之後又改過，沒有動` : '')); }) }) : '');
    }
    const say = (it) => (it ? it.m || '—' : '');
    const shown = familyAll ? pairs : pairs.slice(0, FORMS_SHOWN);
    box.append(...shown.map(({ w, form, joined }) => h('div', { class: 'g', 'data-w': w, 'data-form': form },
      h('div', {}, h('b', { text: w }), h('div', { class: 'sub', text: say(items.get(w)) })), h('div', {}, h('b', { text: form }), h('div', { class: 'sub', text: joined ? removed.get(form).m : say(items.get(form)) })),
      h('div', {}, h('div', { class: 'seg', role: 'group', 'aria-label': `${w} 和 ${form}` },
        h('button', { type: 'button', 'data-mode': 'join', 'aria-pressed': String(joined), text: '合成一個', onclick: () => { if (!joined) setForm(w, form, 'join'); } }),
        h('button', { type: 'button', 'data-mode': 'split', 'aria-pressed': String(!joined), text: '分開', onclick: () => { if (joined) setForm(w, form, 'split'); } })),
      h('div', { class: 'n', text: joined ? W.NAMES[items.get(w).st] : `${W.NAMES[items.get(w).st]}／${W.NAMES[items.get(form).st]}` })))));
    if (pairs.length > shown.length) box.append(h('p', { class: 'empty' }, h('button', { type: 'button', class: 'btn', text: `其他 ${pairs.length - shown.length} 組`, onclick: () => { familyAll = true; renderFamily(); } })));
    if (!pairs.length) box.append(h('p', { class: 'empty', text: '沒有要整理的詞形' }));
    work.replaceChildren(head, note, box);
    box.scrollTop = scroll;
    renderNav();
  }

  // ---------- 影片 ----------
  // 用存過的字幕補出這部影片的字詞清單，挑字的規則和看影片時一樣
  function backfillButton(id) {
    return h('button', { type: 'button', class: 'btn', 'data-act': 'backfill', text: '補出全部字詞', onclick: guard(async (e) => {
      e.target.disabled = true;
      const { cues } = await call('video.cues', { id });
      await Promise.all([loadWords(), typeof YTT_PHRASE_LIST === 'undefined' ? script('phrases.js') : null]);
      if (!cues.length) { toast('沒有存過這部影片的字幕，再看一次就會列出來'); return; }
      const keyOf = (word) => {
        const { keys, fallback } = L.lookupKeys(L.plain(word), base);
        for (const k of keys) { const w = items.get(k)?.term ? k : alias.get(k); if (w) return w; }
        return fallback;
      };
      const mine = [...items.values()].filter((it) => it.term && it.kind === 'phrase').map((it) => ({ w: it.w, kind: 'verb' }));
      const rules = P.compile([...new Map([...mine, ...YTT_PHRASE_LIST].map((x) => [x.w, x])).values()]);
      const noise = (w) => W.isFiller(w) && !items.get(w)?.term; // items 裡的語助詞只有特地標過的
      const entries = W.compile(cues, { candidate: W.createPicker({ rank, base, cut: cfg.skipCommon, keyOf, keep: (w) => Boolean(items.get(w)?.term), exclude: noise }), base: keyOf, phrases: (text) => P.match(P.tokenize(text), rules), exclude: noise });
      const before = ui.count.new;
      await call('index.save', { id, title: videoOf(id).title, cut: cfg.skipCommon, items: W.pack(entries) });
      await load();
      setNav('v' + id);
      loadMeanings().catch(() => {});
      toast(`列出 ${entries.length} 個字詞，收件匣多了 ${ui.count.new - before} 個`);
    }) });
  }
  const removeVideo = (id) => guard(async () => {
    if (!confirm(`移除「${titleOf(id)}」？\n\n會拿掉：觀看紀錄、練習紀錄、字幕、譯文、還沒標過的字。\n會留著：你標過的字詞，還有 Claude 找到的句型。`)) return;
    const { undo } = await call('video.remove', { id });
    await reload();
    toast('影片已移除', async () => { await call('video.restore', { id: undo }); await reload(); toast('已復原'); });
  });

  // ---------- 練習紀錄（全部影片） ----------
  // 彙整在背景程式做（lib/practice-log.js）；這裡只分練過／只看過、依標題搜尋、或按日期排。
  // 各影片的字詞數量不另外存：每次從這一頁已經併好的字詞（items）現算，在哪裡改標記，所有影片都跟著變。
  const DID = [['speak', 'mic', '跟讀'], ['pattern', 'pat', '句型練習'], ['word', 'book', '標記單字']];
  const hist = { rows: null, stats: new Map(), tab: 'done', days: false, sort: 'date', q: '', top: 0 };
  const SHOWN = [['ok', '熟悉'], ['mid', '理解中'], ['no', '不懂'], ['new', '未標記']];
  const count = () => { hist.stats = globalThis.YTTPractice.videoStats(items.values(), indexed); };
  const titles = new Map(); // 只貼網址加入、還沒開過的影片：向 YouTube 問到的片名（只留在這一頁，不寫進資料）
  const nameOf = (v) => v.title || titles.get(v.id) || '影片 ' + v.id;
  async function findTitle(id) {
    if (titles.has(id)) return;
    titles.set(id, '');
    try {
      const url = 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(S.videoUrl(id));
      const res = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
      const { title } = res.ok ? await res.json() : {};
      if (typeof title !== 'string' || !title) return;
      titles.set(id, title.slice(0, 200));
      if (ui.nav === 'videos') drawHistory();
    } catch (e) { /* 連不上或影片不公開：照樣顯示 ID */ }
  }
  const lastAt = (v) => (v.log.length ? v.log[v.log.length - 1][0] : v.openedAt);
  // 開影片：有練到的位置就從那裡開始
  const watch = (v, log, attrs, ...kids) => {
    const t = log.findLast((x) => x[2] >= 0)?.[2];
    return h('a', { ...attrs, href: S.videoUrl(v.id, t), target: '_blank', rel: 'noopener noreferrer' }, ...kids);
  };
  function thumb(id) {
    const img = h('img', { src: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, alt: '', loading: 'lazy' });
    const none = () => img.replaceWith(h('span', { class: 'noimg', role: 'img', title: '沒有縮圖', 'aria-label': '沒有縮圖' }, icon('vid')));
    img.onerror = none;
    img.onload = () => { if (img.naturalWidth <= 120) none(); }; // 影片下架時 YouTube 給 120×90 的灰圖
    return img;
  }
  const did = (log) => h('span', { class: 'did' }, ...DID.map(([kind, ic, name]) => {
    const n = log.filter((x) => x[1] === kind).length;
    return n ? h('span', { 'data-did': kind, role: 'img', title: name, 'aria-label': `${name} ${n}` }, icon(ic), String(n)) : '';
  }));
  const matching = () => { const q = hist.q.trim().toLowerCase(); return hist.rows.filter((v) => nameOf(v).toLowerCase().includes(q)); };
  // 點數量：用單字庫原本的清單，篩這部影片、這個狀態、這個種類
  const openWords = (id, st, kind) => setNav(st === 'new' ? 'inbox' : st, { vid: id, kind, borrowed: true });
  function statsOf(v) {
    const s = hist.stats.get(v.id);
    if (!s) return h('div', { class: 'stats' }, h('span', { class: 'sub', role: 'img', title: '沒有字詞清單', 'aria-label': '沒有字詞清單', text: '—' }));
    const sum = (st) => s.word[st] + s.phrase[st];
    return h('div', { class: 'stats' },
      s.total ? h('div', { class: 'meter', role: 'group', 'aria-label': `完成比例 ${s.percent}%` },
        h('span', { class: 'track' }, ...SHOWN.filter(([st]) => sum(st)).map(([st, name]) => h('i', { 'data-s': st, role: 'img', 'aria-label': `${name} ${sum(st)}`, style: `flex-grow:${sum(st)}` }))),
        h('b', { text: s.percent + '%' })) : '',
      h('div', { class: 'counts' }, ...[['word', '單字'], ['phrase', '片語']].map(([kind, label]) => h('span', { role: 'group', 'aria-label': label, 'data-kind': kind }, h('small', { text: label }),
        ...SHOWN.map(([st, name]) => h('button', { type: 'button', 'data-st': st, disabled: !s[kind][st], title: name + label, 'aria-label': `${name}${label} ${s[kind][st]} 個`, onclick: () => openWords(v.id, st, kind) }, icon(st), s[kind][st].toLocaleString()))))));
  }
  function videoRow(v) {
    const at = lastAt(v);
    return h('div', { class: 'vid', 'data-id': v.id },
      watch(v, v.log, { class: 'go' }, thumb(v.id), h('span', {}, h('b', { text: nameOf(v) }), h('small', {}, h('span', { text: new Date(at).toLocaleDateString('zh-TW') }), did(v.log)))),
      h('div', { class: 'acts' }, h('button', { type: 'button', 'data-act': 'words', text: '字詞', onclick: () => setNav('v' + v.id) }),
        h('button', { type: 'button', 'data-act': 'lines', text: '字幕', onclick: () => setNav('l' + v.id) }), indexed.has(v.id) ? '' : backfillButton(v.id),
        h('button', { type: 'button', 'data-act': 'remove-video', 'aria-label': '移除這部影片：' + nameOf(v), text: '移除', onclick: removeVideo(v.id) })),
      statsOf(v));
  }
  // 想練：點一列開影片；書籤按掉就移出，可以復原
  function wantRow(v) {
    if (!v.title) findTitle(v.id);
    const remove = guard(async () => {
      const { keys } = await call('want.set', { id: v.id, on: false });
      await renderVideos();
      toast('已移出想練', async () => { await call('want.restore', { keys }); await renderVideos(); toast('已復原'); });
    });
    return h('div', { class: 'vid', 'data-id': v.id },
      watch(v, [], { class: 'go' }, thumb(v.id), h('span', {}, h('b', { text: nameOf(v) }), h('small', {}, h('span', { text: new Date(v.want).toLocaleDateString('zh-TW') }), did(v.log)))),
      h('div', { class: 'acts' }, h('button', { type: 'button', class: 'ytt-icon', 'data-act': 'want', 'aria-pressed': 'true', title: '移出想練', 'aria-label': '移出想練：' + nameOf(v), onclick: remove }, icon('want'))),
      v.opened ? statsOf(v) : '');
  }
  // 貼網址加入想練
  function wantForm() {
    const input = h('input', { type: 'text', id: 'wurl', placeholder: '貼上 YouTube 網址', 'aria-label': 'YouTube 網址', oninput: () => input.removeAttribute('aria-invalid') });
    return h('form', { class: 'add', novalidate: true, onsubmit: guard(async (e) => {
      e.preventDefault();
      const id = globalThis.YTTPractice.videoIdOf(input.value);
      if (!id) { input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
      const { added } = await call('want.set', { id, on: true });
      input.value = '';
      hist.q = $('hq').value = '';
      await renderVideos();
      if (!added) toast('已經在想練裡');
    }) }, input, h('button', { type: 'submit', class: 'btn', text: '加入' }));
  }
  // 按日：一天一段，列出那天練過的影片和各做了幾次
  function dayRows() {
    const days = new Map();
    for (const v of matching()) for (const x of v.log) {
      const day = new Date(x[0]).setHours(0, 0, 0, 0);
      if (!days.has(day)) days.set(day, new Map());
      const of = days.get(day);
      if (!of.has(v)) of.set(v, []);
      of.get(v).push(x);
    }
    const thisYear = new Date().getFullYear();
    return [...days].sort((a, b) => b[0] - a[0]).map(([day, of]) => h('section', { class: 'day' },
      h('h2', { text: new Date(day).toLocaleDateString('zh-TW', { ...(new Date(day).getFullYear() === thisYear ? {} : { year: 'numeric' }), month: 'numeric', day: 'numeric', weekday: 'short' }) }),
      h('div', {}, ...[...of].sort((a, b) => b[1].at(-1)[0] - a[1].at(-1)[0]).map(([v, log]) => watch(v, log, { class: 'go', 'data-id': v.id }, thumb(v.id), h('b', { text: nameOf(v) }), did(log))))));
  }
  function drawHistory() {
    const work = $('work'), box = work.querySelector('.hist');
    if (!box || !hist.rows) return;
    const list = matching(), of = { done: list.filter((v) => v.log.length), seen: list.filter((v) => !v.log.length && v.opened), want: list.filter((v) => v.want) };
    const press = (sel, on) => work.querySelectorAll(sel).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === on)));
    press('[data-seg="filter"] button', hist.tab);
    press('[data-seg="mode"] button', hist.days ? 'days' : 'list');
    work.querySelector('[data-seg="filter"]').hidden = hist.days;
    work.querySelector('.top select').hidden = hist.days;
    work.querySelector('.add').hidden = hist.days || hist.tab !== 'want';
    for (const [tab, rows] of Object.entries(of)) work.querySelector(`[data-v="${tab}"] .n`).textContent = rows.length.toLocaleString();
    // 依完成比例時，沒有比例的排最後；同樣的再看日期
    const ratio = (v) => hist.stats.get(v.id)?.ratio ?? -1;
    const order = (date) => (a, b) => (hist.sort === 'ratio' ? ratio(b) - ratio(a) : 0) || date(b) - date(a);
    const shown = hist.days ? dayRows() : hist.tab === 'want' ? of.want.sort(order((v) => v.want)).map(wantRow) : of[hist.tab].sort(order(lastAt)).map(videoRow);
    const tab = hist.days ? 'done' : hist.tab;
    const none = hist.q ? '沒有符合的影片' : tab === 'want' ? '還沒有想練的影片' : !hist.rows.length ? '還沒有看過的影片' : tab === 'seen' ? '沒有只看過的影片' : '還沒有練習紀錄';
    box.replaceChildren(...(shown.length ? shown : [h('div', { class: 'empty' }, none, hist.rows.length || tab === 'want' ? '' : openYouTube())]));
  }
  async function renderVideos() {
    const work = $('work');
    count();
    if (!work.querySelector('.hist')) {
      const seg = (name, label, set, ...options) => h('div', { class: 'seg', role: 'group', 'aria-label': label, 'data-seg': name }, ...options.map(([v, text, count]) =>
        h('button', { type: 'button', 'data-v': v, onclick: () => { set(v); drawHistory(); work.querySelector('.hist').scrollTop = 0; } }, text, count ? h('span', { class: 'n' }) : '')));
      const search = h('input', { type: 'search', id: 'hq', placeholder: '找影片標題', 'aria-label': '搜尋影片標題', value: hist.q, oninput: () => { hist.q = search.value; drawHistory(); } });
      const sort = h('select', { 'aria-label': '排序', onchange: () => { hist.sort = sort.value; drawHistory(); work.querySelector('.hist').scrollTop = 0; } },
        ...[['date', '最近日期'], ['ratio', '完成比例']].map(([v, text]) => h('option', { value: v, text, selected: hist.sort === v })));
      work.replaceChildren(h('div', { class: 'head' }, h('div', {}, h('h1', { text: '練習紀錄' }))),
        h('div', { class: 'top' }, search, seg('filter', '影片', (v) => { hist.tab = v; }, ['done', '練過', true], ['seen', '只看過', true], ['want', '想練', true]),
          seg('mode', '排列', (v) => { hist.days = v === 'days'; }, ['list', '清單'], ['days', '按日']), sort),
        wantForm(), h('div', { class: 'scroll hist' }));
      drawHistory();
      work.querySelector('.hist').scrollTop = hist.top; // 看完字詞清單回來，停在原處
    }
    const first = !hist.rows;
    hist.rows = (await call('practice.list')).videos;
    if (ui.nav !== 'videos') return;
    count();
    drawHistory();
    if (first) work.querySelector('.hist').scrollTop = hist.top;
    renderNav();
  }
  // 練習在別的分頁做：切回來就更新
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ui.nav === 'videos') guard(reload)(); });
  async function renderLines(id) {
    const work = $('work');
    if (work.dataset.lines === id && work.querySelector('.line')) return; // 資料變了不必重讀字幕
    const box = h('div', { class: 'scroll' }, h('p', { class: 'empty', text: '讀取字幕…' }));
    work.dataset.lines = id;
    work.replaceChildren(h('div', { class: 'head' }, h('div', {}, h('h1', { text: titleOf(id) })), h('button', { type: 'button', class: 'btn', text: '看字詞', onclick: () => setNav('v' + id) })), box);
    const { value } = await call('history.read', { method: 'getLines', arg: id }), best = new Map();
    for (const l of value) { const key = l.start + '|' + l.src, old = best.get(key); if (!old || l.at > old.at) best.set(key, l); } // 同一句換過來源的只留最新
    const list = [...best.values()].sort((a, b) => (a.start < 0) - (b.start < 0) || a.start - b.start);
    box.replaceChildren(...(list.length ? list.map((l) => h('div', { class: 'line' }, l.start >= 0 ? h('a', { href: S.videoUrl(id, l.start), target: '_blank', rel: 'noopener noreferrer', text: S.formatTime(l.start) }) : h('span'), h('span', { class: 'e', text: l.src }), h('span', { text: l.zh })))
      : [h('p', { class: 'empty', text: '沒有存過字幕' })]));
  }

  // ---------- 鍵盤 ----------
  document.addEventListener('keydown', (e) => {
    const t = e.target, typing = t.matches('input:not([type=checkbox]), select, textarea');
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { if (undoLast) { e.preventDefault(); undoLast(); } return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (patterns.on(ui.nav)) { patterns.key(e); return; }
    if (typing) { if (e.key === 'Escape') t.blur(); if (e.key === 'ArrowDown' && t.id === 'q') { e.preventDefault(); move(1); } return; }
    const st = W.STATES['123'.indexOf(e.key)];
    if (ui.nav === 'review') {
      const r = ui.rev;
      if (e.key === ' ' && r?.list[r.i] && !r.show) { e.preventDefault(); r.show = true; renderReview(); }
      else if (st && r?.show) r.pick(st);
      return;
    }
    if (!isList()) return;
    if (e.key === '/') { e.preventDefault(); $('q').focus(); }
    else if (e.key === 'Escape') { if (ui.menu) { ui.menu = false; renderMenu(); } else if (ui.cur) { ui.cur = ''; paint(true); renderDetail(); } else if (ui.chk.size) { ui.chk.clear(); paint(true); renderBatch(); } }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
    else if (st) {
      const it = items.get(ui.cur) || items.get(t.closest?.('.br')?.dataset.w);
      if (it) { e.preventDefault(); mark([it], it.st === st ? 'new' : st); }
    }
  });
  function move(by) {
    const i = ui.list.findIndex((it) => it.w === ui.cur), it = ui.list[i < 0 ? 0 : Math.max(0, Math.min(ui.list.length - 1, i + by))];
    if (!it) return;
    ui.cur = it.w;
    if (document.activeElement?.id === 'q') document.activeElement.blur();
    toRow(it.w);
    renderDetail();
  }
  document.addEventListener('click', (e) => { if (ui.menu && !e.composedPath().includes(ui.menuBox)) { ui.menu = false; renderMenu(); } });
  window.addEventListener('hashchange', fromHash);
  window.addEventListener('resize', () => { if (isList() && ui.vp) paint(true); });

  const dark = matchMedia('(prefers-color-scheme: dark)');
  const theme = () => { document.body.classList.toggle('ytt-dark', dark.matches); toastEl.classList.toggle('ytt-dark', dark.matches); };
  dark.addEventListener('change', theme);
  theme();

  guard(async () => {
    try { await load(); } catch (e) { $('work').replaceChildren(h('p', { class: 'empty', text: '讀不到單字庫：' + e.message })); return; }
    renderNav();
    fromHash();
    performance.mark('bank-ready');
    if (!patterns.on(ui.nav)) requestIdleCallback(() => patterns.load().catch(() => {}));
    await loadMeanings();
    requestIdleCallback(guard(async () => { await loadWords(); pairs = findPairs(); renderNav(); }));
  })();
})();
