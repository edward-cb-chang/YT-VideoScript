// 學習資料的所有操作（背景程式依序執行，畫面拿不到資料庫本身）。
// ops 給內容腳本與擴充功能頁面；admin 只給擴充功能自己的頁面（統計、清除、紀錄查詢、匯出匯入）。
globalThis.learningOperations = function (store, S, M, notify, baseOf = (w) => w, bankStore = null) {
  const { lookupKeys, plain } = globalThis.YTTLemma;
  const F = globalThis.YTTForms;
  const W = globalThis.YTTWordList;
  const { all, get, getMany, count, write } = store;
  const { put, occurrence, word, time } = M;
  const FORMAT = 'ytt-learning';
  const VIEW_GAP_MS = 30 * 60 * 1000; // 30 分鐘內重複開同一部影片只算一次觀看
  const normLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  function nextVideo(prev, { id, title, lang }, t = Date.now()) {
    if (!prev) return { id, title: String(title || '').slice(0, 200), lang: String(lang || '').slice(0, 20), firstAt: t, lastAt: t, views: 1 };
    return { ...prev, title: String(title || prev.title).slice(0, 200), lang: String(lang || prev.lang).slice(0, 20), lastAt: t,
      views: (prev.views || 0) + (t - (prev.lastAt || 0) > VIEW_GAP_MS ? 1 : 0) };
  }
  // 一個字的出現紀錄 → 依影片整理（最近看過的影片在前），每部影片附上各次出現的時間與句子
  function groupByVideo(occs, videosById) {
    const map = new Map();
    for (const o of occs) {
      if (!map.has(o.videoId)) {
        const v = videosById[o.videoId] || {};
        map.set(o.videoId, { videoId: o.videoId, title: v.title || '', lastAt: v.lastAt || o.at || 0, times: [], ctx: o.ctx || '', hits: [] });
      }
      const g = map.get(o.videoId);
      if (o.t >= 0 && !g.times.includes(o.t)) g.times.push(o.t);
      if (!g.ctx && o.ctx) g.ctx = o.ctx;
      g.hits.push(o);
    }
    for (const g of map.values()) { g.times.sort((a, b) => a - b); g.hits.sort((a, b) => a.t - b.t); }
    return [...map.values()].sort((a, b) => b.lastAt - a.lastAt);
  }
  // 一部影片的單字：同一個字只留一筆，記第一次出現的時間與次數
  function groupByWord(occs) {
    const map = new Map();
    for (const o of occs) {
      const g = map.get(o.word);
      if (!g) map.set(o.word, { word: o.word, t: o.t, ctx: o.ctx, count: 1 });
      else { g.count++; if (o.t >= 0 && (g.t < 0 || o.t < g.t)) g.t = o.t; }
    }
    const at = (t) => (t < 0 ? 1e9 : t);
    return [...map.values()].sort((a, b) => at(a.t) - at(b.t));
  }
  const video = async (id,title,lang) => put('videos',nextVideo(await get('videos',[id]),{id,title,lang}));
  const rows = (id) => all('videoWords','videoId',id);
  // ---- terms：每個字一筆（級數、收藏、標籤、詞義、出處） ----
  const live = (e) => (e && e.deletedAt < 0 ? e : null);
  const terms = async () => (await all('terms')).filter(live);
  // 傳進來的字 → 存在哪一筆：已經有這個字就用它，否則去掉所有格、用原形（scrutinized 記在 scrutinize）
  async function lookupTerm(raw) {
    const w = word(plain(raw));
    const { keys, fallback } = lookupKeys(w,baseOf);
    let e = null;
    for (const k of keys) if ((e = live(await get('terms',[k])) || (k.includes("'") && live(await get('terms',[k.replace(/'/g,'’')]))) || null)) break; // 以前存成彎引號的也找得到
    return seenAs(e || M.newTerm(fallback),w);
  }
  // 記下看過的寫法
  const seenAs = (e,form) => {
    if (form && form !== e.w && !e.w.includes(' ') && !e.forms.includes(form) && e.forms.length < 40) e.forms = [...e.forms,form];
    return e;
  };
  const save1 = (e,now = Date.now()) => put('terms',{...e,updatedAt:now});
  const setLevelOf = (e,level,now = Date.now()) => Object.assign(e,{level,levelAt:now});
  // 給畫面用的一筆：單字庫項目的樣子。data.get 與 delta 共用
  const entryOf = ({w,kind,m,ctx,at,src,forms}) => ({w,kind,m,ctx,at,src,forms});
  // 這批變更影響到的字與影片標題，讓分頁直接套用。動到標籤、整張清空、或一次很多字時回傳 undefined：分頁整份重讀
  const DELTA_MAX = 500;
  function deltaOf(changes) {
    const rows = changes.filter(c => c.table === 'terms');
    if (rows.length > DELTA_MAX || changes.some(c => c.table === 'tags' || (c.op !== 'put' && ['terms','videos'].includes(c.table)))) return undefined;
    return { terms: rows.map(({row}) => ({w:row.w, level:live(row) && row.levelAt >= 0 ? row.level : null, tags:live(row) ? row.tags : [], entry:live(row) && row.saved ? entryOf(row) : null})),
      titles: Object.fromEntries(changes.filter(c => c.table === 'videos').map(({row}) => [row.id,row.title])) };
  }
  async function save(changes, refresh = false) {
    await write(changes);
    if (refresh) notify(deltaOf(changes));
    return { ok: true, saved: changes.length };
  }
  // 出現過的影片：連同這個字的其他詞形一起找
  async function sources(w, e = null) {
    e ||= await lookupTerm(w);
    const occs = (await Promise.all([...new Set([word(w),e.w,...e.forms])].map(x => all('occurrences','word',x)))).flat();
    const ids = [...new Set(occs.map(o => o.videoId))]; // 只讀用得到的影片
    return groupByVideo(occs,Object.fromEntries((await getMany('videos',ids.map(id => [id]))).filter(Boolean).map(v => [v.id,v])));
  }
  // 收進單字庫；第一次收的字回頭補上以前出現過的影片。改的是傳進來的那一筆，回傳是不是新收的
  // look＝false：一次很多字時不回頭找以前的影片，開單字詳細時本來就會查
  async function collect(e,{ m,ctx,src },now = Date.now(),look = true) {
    const added = !e.saved;
    if (added) {
      Object.assign(e,{saved:1,at:now,ctx:String(ctx || e.ctx || '').slice(0,300)});
      e.src = [];
    }
    if (src) S.addSource(e,src);
    if (added && look) {
      for (const g of await sources(e.w,e)) {
        if (e.src.length >= S.MAX_SOURCES) break;
        if (!e.src.some(s => s.v === g.videoId)) e.src.push({v:g.videoId,t:g.times[0],at:g.lastAt});
      }
    }
    // 還沒有詞義：用這次帶來的，或以前查過的；都沒有就存空的
    if (!M.gloss(e.m)) e.m = M.gloss(m) || (look ? M.pickGloss(e,(await Promise.all([e.w,...e.forms].map(x => all('meanings','w',x)))).flat()) : '');
    return added;
  }
  // 查到詞義時，補回單字庫裡還沒有詞義的同一個字。items：[{ w, m }]
  async function backfill(items) {
    const found = new Map();
    for (const x of items) {
      if (!M.gloss(x.m)) continue;
      const e = await lookupTerm(x.w);
      if (e.saved && !M.gloss(e.m) && !found.has(e.w)) found.set(e.w,save1({...e,m:x.m}));
    }
    return [...found.values()];
  }
  // 整批寫入：每項轉成一筆變更，格式不對（或 make 回傳 null）的略過
  const valid = (items,max,make) => (Array.isArray(items) ? items : []).slice(0,max).flatMap(x => {
    const change = make(x);
    if (!change) return [];
    try { M.check(change); return [change]; } catch { return []; }
  });
  const history = {
    stats: async () => ({ videos: await count('videos'), lines: await count('translations'), occurrences: await count('occurrences') }),
    listVideos: async () => (await all('videos')).sort((a,b) => b.lastAt-a.lastAt).slice(0,500),
    getLines: id => all('translations','videoId',id),
    videoWords: async id => groupByWord(await all('occurrences','videoId',id)),
    wordVideos: sources,
    searchWords: q => store.startingWith('occurrences','word',word(q),50),
    exportAll: async () => Object.fromEntries(await Promise.all(M.names.map(async t => [t,await all(t)])))
  };
  // ---- 改動前先記下原本的樣子，之後可以整批復原 ----
  // rows：要寫的整筆資料。回傳 undo 編號；復原時只還原之後沒再被改過的那幾筆
  async function change(rows,extra = [],now = Date.now()) {
    const { stamped, undo } = await stamp(rows,now);
    const id = bankStore ? await bankStore.addUndo(undo) : null;
    await save([...extra,...stamped.map(r => put('terms',r))],true);
    return id;
  }
  // 寫入時的修改時間一定比原本的新，復原時才認得出「之後又被改過」的
  async function stamp(rows,now) {
    const before = await getMany('terms',rows.map(r => [r.w]));
    const stamped = rows.map((r,i) => ({...r,updatedAt:Math.max(now,(before[i]?.updatedAt ?? 0) + 1)}));
    return { stamped, undo:stamped.map((r,i) => ({w:r.w,before:before[i] || null,stamp:r.updatedAt})) };
  }
  async function restore(rows,meta = null) {
    const now = await getMany('terms',rows.map(r => [r.w]));
    const back = rows.filter((r,i) => now[i]?.updatedAt === r.stamp);
    await write(back.map(r => (r.before ? put('terms',r.before) : {op:'remove',table:'terms',row:{w:r.w}})),meta);
    notify();
    return { restored:back.length, skipped:rows.length - back.length };
  }
  // ---- 1.9 的一次性更新：先備份整張單字表，再把合併過頭的詞形分回來、把六個最基本的字從不懂改成熟悉 ----
  // 核對通過才寫，全部在同一個交易，連同「做過了」的記號；中途關掉就整個重來。之後可以整批復原（update.undo）。
  const BASIC = ['to','of','all','as','us','well'];
  async function update19(again = false) {
    const done = await get('meta','update19');
    if (!bankStore || (done && !(again && done.undone))) return null;
    const now = Date.now(), before = await all('terms');
    const byWord = new Map(before.map(t => [t.w,t]));
    const plan = F.planRepair(before,baseOf,await original(),now);
    F.verify(before,plan.rows);
    const planned = new Map(plan.rows.map(r => [r.w,r]));
    const basic = BASIC.filter(w => live(planned.get(w) || byWord.get(w))?.level === '1');
    for (const w of basic) planned.set(w,setLevelOf({...(planned.get(w) || byWord.get(w))},'known',now));
    const { stamped, undo } = await stamp([...planned.values()],now);
    const backup = stamped.length ? await bankStore.addBackup({reason:'update19',terms:before,undo}) : null;
    const result = {at:now,backup,restored:plan.restored,removed:plan.removed,kept:plan.kept,basic};
    await write(stamped.map(r => put('terms',r)),{update19:result});
    if (stamped.length) notify();
    return result;
  }
  const names = (list,max = W.LIMIT) => [...new Set((Array.isArray(list) ? list : []).slice(0,max).map(word))].filter(w => /[a-z]/.test(w) && w.length <= 80);
  const existing = async (list) => (await getMany('terms',names(list,20000).map(w => [w]))).filter(live);
  // 單字庫的一列：頁面一次拿全部，只給清單需要的欄位；例句、出處點開才讀
  const brief = (e) => ({w:e.w,m:M.gloss(e.m),level:e.level,at:Math.max(e.at,e.levelAt),tags:e.tags,forms:e.forms,v:e.src[0]?.v || '',t:e.src[0]?.t ?? -1,n:e.src.length,s:e.saved});
  // 某部影片某個時間的那一句字幕；同一部影片只讀一次
  function lineFinder() {
    const read = new Map();
    return async (videoId,t) => {
      if (!S.isVideoId(videoId) || !(t >= 0)) return null;
      if (!read.has(videoId)) read.set(videoId,new Map((await all('subtitles','videoId',videoId)).map(l => [l.start,l])));
      return read.get(videoId).get(t) || null;
    };
  }
  // 一句英文在這部影片裡已經有的中文
  async function chinese(videoId,ctx) {
    const lines = videoId && ctx ? await all('translations','videoId',videoId) : [];
    const src = normLine(ctx);
    const hit = lines.filter(l => l.src === src).sort((a,b) => b.at-a.at)[0] || lines.find(l => src && l.src.startsWith(src));
    return hit ? hit.zh : '';
  }

  const clear = (...tables) => save(tables.map(table => ({op:'clear',table})),true);
  const ops = {
    'data.get': async () => {
      const list = await terms();
      const levels = Object.fromEntries(list.filter(e => e.levelAt >= 0).map(e => [e.w,e.level]));
      const bank = list.filter(e => e.saved).sort((a,b) => b.at-a.at).map(entryOf);
      const tagged = Object.fromEntries(list.filter(e => e.tags.length).map(e => [e.w,e.tags]));
      const tags = (await all('tags')).filter(live).sort((a,b) => a.sort-b.sort).map(({id,name}) => ({id,name}));
      const titles = Object.fromEntries((await all('videos')).map(v => [v.id,v.title]));
      return { ok:true, bank, levels, tagged, tags, titles };
    },
    'db.video': async m => {
      const change = await video(m.id,m.title,m.lang);
      await write([change]);
      return { ok:true, video:change.row };
    },
    'tr.get': async m => ({ ok:true, lines: (await history.getLines(m.id)).filter(l => l.provider === m.provider && l.target === (m.target || 'zh-TW')) }),
    'tr.save': m => save(m.items.slice(0,200).filter(l => l.src && l.zh).flatMap(l => [
      M.subtitle(m.id,l.src,l.start,l.end),
      put('translations',{ videoId:m.id, provider:m.provider, target:m.target || 'zh-TW', src:normLine(l.src), zh:l.zh, start:time(l.start), at:Date.now() })
    ])),
    // 每次開影片都會送整份字幕：已經存過、內容一樣的不再寫（同步時也就不必再送一次）
    'cues.save': async m => {
      const changes = m.items.slice(0,200).map(l => M.subtitle(m.id,l.src,l.start,l.end));
      const existing = await getMany('subtitles',changes.map(c => M.key(c.table,c.row)));
      return save(changes.filter((c,i) => existing[i]?.end !== c.row.end));
    },
    'occ.add': async m => {
      const changes = m.items.slice(0,200).map(x => occurrence(x.w,m.id,x.t,x.ctx,x.end));
      const existing = await getMany('occurrences',changes.map(c => M.key(c.table,c.row)));
      // 換了斷句後重看：這個字在同一段話已經記過（時間不同的另一筆），就不再記，次數才不會變兩倍
      const fresh = changes.filter((c,i) => !existing[i]).map(c => c.row.word);
      const said = fresh.length ? await store.getPrefixed('occurrences',[...new Set(fresh)].map(w => [w,m.id])) : [];
      const cue = (o) => ({ start: o.t, end: o.end, text: o.ctx });
      return save(changes.filter((c,i) => {
        const old = existing[i];
        if (old) return (old.end < 0 && c.row.end >= 0) || (!old.ctx && c.row.ctx);
        return !said.some(o => o.word === c.row.word && o.videoId === c.row.videoId && M.sameSpeech(cue(o),cue(c.row)));
      }));
    },
    'word.videos': async m => ({ ok:true, videos:await sources(m.w) }),
    'level.set': async m => save([save1(setLevelOf(await lookupTerm(m.w),m.level))],true),
    'meaning.save': async m => {
      if (!M.gloss(m.m)) return {ok:true,saved:0};
      const filled = await backfill([m]);
      return save([M.meaning({w:m.w,ctx:m.ctx,m:m.m,at:Date.now()},m.provider),...filled],filled.length > 0);
    },
    'meaning.get': async m => ({ ok:true, meanings:await all('meanings','w',word(m.w)) }),
    // 整片單字表：詞義不綁句子（ctx 為空字串），每個字每個來源一筆。再開同一部影片時全部從這裡拿，不再查。
    'wordlist.meanings': async m => {
      const words = [...new Set((Array.isArray(m.words) ? m.words : []).slice(0,1000).map(word))].filter(w => /[a-z]/.test(w) && w.length <= 80);
      const rows = await store.getPrefixed('meanings',words.map(w => [w,'']));
      const meanings = {};
      for (const r of rows) if (r.m && M.provider.includes(r.provider)) (meanings[r.w] ||= []).push({m:r.m,provider:r.provider});
      return { ok:true, cached:true, meanings };
    },
    'wordlist.saveMeanings': async m => {
      const changes = valid(m.items,500,x => {
        const change = M.meaning({w:x?.w,ctx:'',m:String(x?.m || '').slice(0,512),at:Date.now()},x?.provider);
        return M.gloss(change.row.m) ? change : null;
      });
      const filled = await backfill(changes.map(c => c.row));
      return save([...changes,...filled],filled.length > 0);
    },
    'bank.add': async m => {
      if (!/[a-z]/.test(word(m.w)) || word(m.w).length > 80) return { ok:false };
      const entry = await lookupTerm(m.w);
      const added = await collect(entry,m);
      const changes = [];
      if (m.src) {
        if (time(m.src.t) >= 0 && entry.src[0]?.v === m.src.v) entry.src[0].t = m.src.t;
        changes.push(await video(m.src.v,m.title));
      }
      await save([...changes,save1(entry)],true);
      return { ok:true, added, entry };
    },
    // 標記一個或多個字：收進單字庫、寫上級數、記下本片出現位置，全部放進同一筆寫入（同一個 SQLite 同步批次）。
    // items：[{ w, form, m, ctx, t, end }]；w 是畫面上已經決定好的那一筆，form 是句子裡的寫法。level：'1'／'3'／'known'，'new'＝取消標記。
    // 回傳 undo 編號，terms.undo 可以整批復原
    'terms.mark': async m => {
      const now = Date.now(), level = ['1','2','3','4','known','new'].includes(m.level) ? m.level : '1';
      const id = S.isVideoId(m.id) ? m.id : null;
      const items = (Array.isArray(m.items) ? m.items : []).slice(0,W.LIMIT);
      const look = items.length <= 40, rows = new Map(), occ = [], line = lineFinder();
      let added = 0;
      for (const x of items) {
        const w = word(plain(x?.w));
        if (!/[a-z]/.test(w) || w.length > 80 || rows.has(w)) continue;
        const e = seenAs(live(await get('terms',[w])) || (w.includes("'") && live(await get('terms',[w.replace(/'/g,'’')]))) || M.newTerm(w),x.form ? word(plain(x.form)) : '');
        const t = time(x.t);
        const video1 = S.isVideoId(x.v) ? x.v : id;
        const ctx = x.ctx || (!e.saved && level !== 'new' && x.v ? (await line(video1,t))?.src : ''); // 單字庫頁面標的：例句從那部影片的字幕拿
        if (level !== 'new' && await collect(e,{m:String(x.m || '').slice(0,512),ctx,src:video1 ? {v:video1,t:t >= 0 ? t : undefined,at:now} : null},now,look)) added++;
        rows.set(e.w,setLevelOf(e,level,now));
        if (id && t >= 0 && level !== 'new') occ.push(occurrence(x.form || w,id,t,String(x.ctx || '').slice(0,2048),x.end));
      }
      if (!rows.size) return { ok:true, marked:0, added:0, undo:null };
      const undo = await change([...rows.values()],[...(id ? [await video(id,m.title)] : []),...occ],now);
      return { ok:true, added, marked:rows.size, undo };
    },
    'terms.undo': async m => {
      const last = bankStore && await bankStore.takeUndo(Number(m.id));
      return last ? { ok:true, ...await restore(last.rows) } : { ok:false, error:'已經不能復原了' };
    },
    // 每部影片的字詞清單（只存在這個瀏覽器，見 lib/bank-store.js）
    'index.save': async m => {
      if (!S.isVideoId(m.id) || !Array.isArray(m.items) || !bankStore) return { ok:false };
      const items = m.items.slice(0,W.LIMIT).filter(x => Array.isArray(x) && typeof x[0] === 'string' && x[0].length <= 80).map(([w,n,t]) => [w,Number(n) || 1,time(t)]);
      const old = await bankStore.indexOf(m.id);
      if (old && old.cut === m.cut && JSON.stringify(old.items) === JSON.stringify(items)) return { ok:true, saved:0 };
      await bankStore.saveIndex({id:m.id,at:old?.at || Date.now(),cut:Number(m.cut) || 0,items});
      if (!await get('videos',[m.id])) await write([await video(m.id,m.title)]);
      return { ok:true, saved:items.length };
    },
    'bank.open': async m => {
      const hash = new URLSearchParams(Object.entries({v:m.video,w:m.w,nav:m.nav,p:m.p,from:m.from}).filter(([,v]) => typeof v === 'string' && v)).toString();
      await chrome.tabs.create({url:chrome.runtime.getURL('bank.html') + (hash ? '#' + hash : '')});
      return { ok:true };
    },
    // 一次改多個熟悉度（標記模式連點好幾個字）
    'levels.set': async m => {
      const now = Date.now();
      const found = new Map();
      for (const x of (Array.isArray(m.items) ? m.items : []).slice(0,500)) {
        if (!Object.hasOwn(M.levels,String(x?.level)) || !/[a-z]/.test(word(x.w)) || word(x.w).length > 80) continue;
        const e = await lookupTerm(x.w);
        found.set(e.w,setLevelOf(e,String(x.level),now));
      }
      return save([...found.values()].map(e => save1(e,now)),true);
    },
    // 標籤：一個字有哪些；新增一個標籤（同名的直接沿用）；刪掉一個標籤（連同每個字上的）
    'tags.set': async m => {
      const ids = new Set((await all('tags')).filter(live).map(t => t.id));
      const e = await lookupTerm(m.w);
      e.tags = [...new Set(m.tags)].filter(t => ids.has(t)).slice(0,20);
      if (e.tags.length) await collect(e,m);
      return save([save1(e)],true);
    },
    'tag.add': async m => {
      const name = normLine(m.name).slice(0,20);
      if (!name) return {ok:false,error:'標籤要有名稱'};
      const list = (await all('tags')).filter(live);
      const same = list.find(t => t.name === name);
      if (same) return {ok:true,id:same.id};
      if (list.length >= 20) return {ok:false,error:'標籤最多 20 個'};
      const id = 't-' + crypto.randomUUID().slice(0,8);
      await save([put('tags',{id,name,sort:Math.max(-1,...list.map(t => t.sort)) + 1,updatedAt:Date.now(),deletedAt:-1})],true);
      return {ok:true,id};
    },
    'tag.remove': async m => {
      const t = live(await get('tags',[String(m.id)]));
      if (!t) return {ok:false,error:'沒有這個標籤'};
      const now = Date.now();
      const used = (await terms()).filter(e => e.tags.includes(t.id)).map(e => save1({...e,tags:e.tags.filter(x => x !== t.id)},now));
      return save([put('tags',{...t,updatedAt:now,deletedAt:now}),...used],true);
    },
    'analysis.get': async m => ({ok:true,chunks:(await get('analysis',m.key))?.chunks || {}}),
    'analysis.save': async m => {
      const old = await get('analysis',m.key);
      await store.saveAnalysis({key:m.key,at:Date.now(),chunks:{...old?.chunks,[m.chunk]:m.items}});
      return {ok:true};
    },
    'bank.update': async m => {
      const e = await lookupTerm(m.w);
      if (!e.saved) return {ok:false};
      if (!M.gloss(m.m)) return {ok:true,saved:0};
      return save([save1({...e,m:m.m.slice(0,512)})],true);
    },
    'bank.touch': async m => {
      const changes = [];
      for (const x of m.items.slice(0,200)) {
        const e = await lookupTerm(x.w);
        if (e.saved && S.addSource(e,{v:m.src.v,t:x.t})) changes.push(save1(e));
      }
      if (changes.length) changes.push(await video(m.src.v,m.title));
      return save(changes,changes.length > 0);
    },
    'video.get': async m => ({ok:true,words:(await rows(m.id)).sort((a,b) => b.at-a.at).slice(0,S.MAX_WORDS_PER_VIDEO)}),
    'video.addWords': async m => {
      const changes = [await video(m.id,m.title)];
      for (const x of m.words.slice(0,200)) {
        const e = {videoId:m.id,w:word(x.w),m:M.gloss(x.m),ctx:x.ctx || '',t:time(x.t),at:Date.now()};
        changes.push(put('videoWords',e));
        if (e.m) changes.push(M.meaning(e,x.provider));
      }
      const filled = await backfill(m.words.slice(0,200));
      return save([...changes,...filled],filled.length > 0);
    },
  };
  // 匯入：先檢查每一筆，任何一筆格式不對就整份不匯入。檔案裡同一主鍵重複時取較新的；
  // 和這裡已有的資料衝突時，也留較新的一筆（見 M.newer）。以前匯出的檔案裡的佔位文字不當成詞義，也不蓋掉已有的詞義。
  async function importData(data) {
    if (data?.format !== FORMAT || data.version !== 1 || !data.tables || typeof data.tables !== 'object') throw Error('這不是本插件匯出的學習資料');
    const known = {...Object.fromEntries(M.names.map(t => [t,M.tables[t]])),...M.v1};
    const unknown = Object.keys(data.tables).filter(t => !Object.hasOwn(known,t));
    if (unknown.length) throw Error('不認得的資料表：' + unknown.join('、'));
    let total = 0, written = 0;
    const files = {};
    for (const table of Object.keys(known)) {
      const rows = data.tables[table] || [];
      if (!Array.isArray(rows)) throw Error(table + ' 不是清單');
      rows.forEach((row,i) => {
        try { M.check(put(table,row),false,known); } catch { throw Error(`${table} 第 ${i + 1} 筆格式不對，沒有匯入任何資料`); }
      });
      total += rows.length;
      files[table] = rows;
    }
    // 1.6 以前匯出的檔案：單字庫與熟悉度分開兩張表，先各自取較新的，再合成 terms
    const newest = (rows) => [...rows.reduce((map,r) => (map.get(r.w)?.at >= r.at ? map : map.set(r.w,r)),new Map()).values()];
    files.terms = [...files.terms,...M.upgradeRows({vocabulary:newest(files.vocabulary),familiarity:newest(files.familiarity)})];
    const changes = [];
    for (const table of M.names) {
      const latest = new Map();
      for (const row of files[table]) {
        const key = JSON.stringify(M.key(table,row));
        const kept = M.merge(table,row,latest.get(key));
        if (kept) latest.set(key,kept);
      }
      const incoming = [...latest.values()];
      const existing = await getMany(table,incoming.map(r => M.key(table,r)));
      incoming.forEach((row,i) => {
        row = M.merge(table,row,existing[i]);
        if (!row) return;
        if ('m' in row && !M.gloss(row.m)) {
          if (table === 'meanings') return;
          row = {...row,m:M.gloss(existing[i]?.m)};
        }
        changes.push(put(table,row));
      });
    }
    written = changes.length;
    await save(changes,true);
    await save(M.mergeForms(await all('terms'),baseOf),true); // 檔案裡的 scrutinized 併到 scrutinize
    return { ok:true, total, written, kept: Math.max(0,total - written) };
  }
  const gone = (e) => ({...e,saved:0,level:'new',levelAt:-1,tags:[],deletedAt:Date.now()});
  // 1.6 的單字庫（還在瀏覽器裡的話）：知道原形是自己存過的，還是合併時造出來的
  async function original() {
    const old = store.readV1 ? await store.readV1().catch(() => null) : null;
    return old?.vocabulary?.length ? new Map(old.vocabulary.map(v => [v.w,v])) : null;
  }
  const admin = {
    'learning.export': async () => ({ ok:true, data: { format: FORMAT, version: 1, schema: 2, exportedAt: Date.now(), tables: await history.exportAll() } }),
    'learning.import': m => importData(m.data),
    'db.stats': async () => ({ok:true,...await history.stats()}),
    'stats': async () => ({ok:true,bank:(await terms()).filter(e => e.saved && !W.hidden(e.w,e)).length,known:(await terms()).filter(e => e.level === 'known' && !W.hidden(e.w,e)).length,
      videos:new Set([...(await all('videoWords')).map(x => x.videoId),...(bankStore ? await bankStore.index() : []).map(x => x.id)]).size}),
    'db.clear': async () => { await bankStore?.clearIndex(); return clear('videos','translations','subtitles','occurrences'); },
    'bank.clear': async () => ({ok:true,undo:await change((await terms()).map(gone))}),
    // 移除一部影片：觀看紀錄、字幕、譯文、出現紀錄、字詞清單、分析結果。單字庫（terms）完全不動，標過的字連同例句都留著。
    // extra 是背景程式要一起記下、復原時還回去的（句型那邊的）
    'video.remove': async ({id,extra = null}) => {
      if (!S.isVideoId(id) || !await get('videos',[id])) return { ok:false, error:'找不到這部影片，可能已經移除了' };
      const tables = {videos:[await get('videos',[id])]};
      for (const t of ['subtitles','translations','occurrences','videoWords']) tables[t] = await all(t,'videoId',id);
      const analysis = (await all('analysis')).filter(r => r.key.startsWith(id + '|')), index = await bankStore.indexOf(id) || null;
      const undo = await bankStore.addVideoUndo({id,tables,analysis,index,extra}); // 先存好才刪
      await write(Object.entries(tables).flatMap(([table,rows]) => rows.map(r => ({op:'remove',table,row:Object.fromEntries(M.tables[table][0].map(k => [k,r[k]]))}))));
      await bankStore.dropIndex(id);
      if (analysis.length) await store.dropAnalysis(analysis.map(r => r.key));
      notify();
      return { ok:true, undo };
    },
    // 復原：放回去；移除之後又看過這部影片的話，新的那幾筆不蓋掉
    'video.restore': async m => {
      const { video:v } = await bankStore.takeUndo(Number(m.id)) || {};
      if (!v) return { ok:false, error:'已經不能復原了' };
      const changes = [];
      for (const [table,rows] of Object.entries(v.tables)) {
        const now = await getMany(table,rows.map(r => M.key(table,r)));
        rows.forEach((r,i) => { if (!now[i]) changes.push(put(table,r)); });
      }
      await write(changes);
      if (v.index && !await bankStore.indexOf(v.id)) await bankStore.saveIndex(v.index);
      for (const r of v.analysis) if (!await get('analysis',r.key)) await store.saveAnalysis(r);
      notify();
      return { ok:true, extra:v.extra };
    },
    'videos.clear': async () => { await bankStore?.clearIndex(); return clear('videoWords'); },
    // ---- 單字庫頁面 ----
    'bank.list': async () => {
      const [rows,index,tags,videos] = await Promise.all([all('terms'),bankStore ? bankStore.index() : [],all('tags'),all('videos')]);
      // 語助詞的舊資料留著，只是不列（lib/word-list.js 的 hidden）
      return { ok:true, terms:rows.filter(e => live(e) && !W.hidden(e.w,e)).map(brief), removed:rows.filter(e => e.deletedAt >= 0).map(e => [e.w,e.deletedAt,M.gloss(e.m)]), index,
        tags:tags.filter(live).sort((a,b) => a.sort-b.sort).map(({id,name}) => ({id,name})), videos:videos.sort((a,b) => b.lastAt-a.lastAt).map(({id,title,lastAt,views}) => ({id,title,lastAt,views})) };
    },
    // 還沒標過的字已經查過的意思（字 → 意思）
    'bank.meanings': async m => {
      const want = new Set(names(m.words,50000)), out = {}, rows = {};
      for (const r of await all('meanings')) if (r.ctx === '' && want.has(r.w)) (rows[r.w] ||= []).push(r);
      for (const [w,list] of Object.entries(rows)) out[w] = (W.pickMeaning(list,m.provider,true) || list.find(r => M.gloss(r.m)) || {m:''}).m;
      return { ok:true, meanings:out };
    },
    // 一個字的詳細：完整內容、出現過的影片、併進來的詞形各自的意思、一句例句與中文。
    // 還沒標過的字沒有自己的例句，用 v、t（清單記下的影片與時間）去字幕裡找
    'bank.detail': async m => {
      const w = word(m.w), e = live(await get('terms',[w]));
      const others = e ? e.forms.filter(f => f !== w) : [];
      const old = await getMany('terms',others.map(f => [f]));
      const forms = others.map((f,i) => ({w:f,m:old[i] ? M.gloss(old[i].m) : ''}));
      const videos = await sources(w);
      const seen = await lineFinder()(m.v,time(m.t));
      const group = videos.find(g => e?.ctx && g.hits.some(h => normLine(h.ctx) === normLine(e.ctx))) || (!e?.ctx && !seen && videos.find(g => g.hits.some(h => h.ctx))) || null;
      const hit = group?.hits.find(h => (e?.ctx ? normLine(h.ctx) === normLine(e.ctx) : h.ctx));
      const line = hit ? {v:group.videoId,t:hit.t,end:hit.end,ctx:hit.ctx} : !e?.ctx && seen ? {v:m.v,t:seen.start,end:seen.end,ctx:seen.src}
        : {v:e?.src[0]?.v || '',t:e?.src[0]?.t ?? -1,end:-1,ctx:e?.ctx || ''};
      return { ok:true, forms, videos:videos.slice(0,50).map(g => ({v:g.videoId,title:g.title,t:g.times[0] ?? -1,n:g.hits.length})), line:{...line,zh:await chinese(line.v,line.ctx)} };
    },
    // 匯出 CSV 用：這些字的例句與出處
    'bank.full': async m => {
      const want = new Set(names(m.words,50000));
      return { ok:true, rows:(await terms()).filter(e => want.has(e.w)).map(({w,ctx,src}) => ({w,ctx,src})) };
    },
    // 一部影片存過的字幕：補出這部影片的字詞清單
    'video.cues': async m => ({ ok:true, cues:M.oneCut((await all('subtitles','videoId',String(m.id))).map(({start,end,src}) => ({start,end,text:src}))) }),
    'terms.tag': async m => {
      const id = String(m.tag);
      if (!live(await get('tags',[id]))) return { ok:false, error:'沒有這個標籤' };
      const list = await existing(m.words), have = new Set(list.map(e => e.w));
      // 自動放進來、還沒標過的字：加標籤就收進單字庫
      if (m.on) for (const w of names(m.words,20000)) if (!have.has(w)) { const e = M.newTerm(w); await collect(e,{},Date.now(),m.words.length <= 40); list.push(e); }
      const rows = list.filter(e => e.tags.includes(id) !== Boolean(m.on)).map(e => ({...e,tags:m.on ? [...e.tags,id].slice(0,20) : e.tags.filter(t => t !== id)}));
      return { ok:true, changed:rows.length, undo:rows.length ? await change(rows) : null };
    },
    // 從單字庫移除：狀態、標籤一起拿掉，這一筆留著內容、加上刪除標記，同步或匯入時不會又跑回來
    'terms.remove': async m => {
      const list = await existing(m.words), have = new Set(list.map(e => e.w));
      const rows = [...list,...names(m.words,20000).filter(w => !have.has(w)).map(M.newTerm)].map(gone); // 還沒標過的字也留一筆刪除標記，收件匣才不會又出現
      return { ok:true, removed:rows.length, undo:rows.length ? await change(rows) : null };
    },
    // 詞形整理：mode＝'split' 把 form 從 w 分出來；'join' 把 form 併進 w
    'forms.set': async m => {
      const w = word(m.w), form = word(m.form);
      const [main,old] = await getMany('terms',[[w],[form]]);
      if (!live(main) || w === form) return { ok:false, error:'找不到「' + w + '」' };
      if (m.mode === 'split') {
        if (!main.forms.includes(form)) return { ok:false, error:'已經分開了' };
        const meaning = M.gloss(old?.m) || M.pickGloss({ctx:''},await all('meanings','w',form));
        return { ok:true, undo:await change(F.split(main,form,old,meaning)) };
      }
      if (!live(old)) return { ok:false, error:'找不到「' + form + '」' };
      return { ok:true, undo:await change(F.join(main,old)) };
    },
    // 1.9 的一次性更新：狀態、復原、再做一次
    'update.status': async () => {
      const done = await get('meta','update19');
      return { ok:true, done:done || null, canUndo:Boolean(done && !done.undone && bankStore && await bankStore.backup(done.backup)) };
    },
    'update.run': async () => ({ ok:true, done:await update19(true) }),
    'update.undo': async () => {
      const done = await get('meta','update19');
      const saved = done && !done.undone && bankStore ? await bankStore.backup(done.backup) : null;
      if (!saved) return { ok:false, error:'已經不能復原了' };
      const r = await restore(saved.undo,{update19:{...done,undone:Date.now()}});
      return { ok:true, ...r };
    },
    'history.read': async m => {
      if (!Object.hasOwn(history,m.method)) throw Error('未知查詢');
      return {ok:true, value:await history[m.method](m.arg)};
    }
  };
  return { ops, admin, update19 };
};
