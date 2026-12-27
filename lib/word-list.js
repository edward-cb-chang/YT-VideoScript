// 整片單字表的純邏輯（不碰 chrome.* 或 DOM），內容腳本、單字庫頁面、背景程式與 Node 測試共用。
// 三種狀態由存著的級數換算（1、2＝不懂；3、4＝理解中；已會、忽略＝熟悉），級數本身不改寫；新標的只寫 1、3、known。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTTWordList = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const STATES = ['no', 'mid', 'ok'];
  const NAMES = { new: '未分類', no: '不懂', mid: '理解中', ok: '熟悉' };
  const LEVEL = { new: 'new', no: '1', mid: '3', ok: 'known' };
  const STATE = { 1: 'no', 2: 'no', 3: 'mid', 4: 'mid', known: 'ok', ignore: 'ok' };
  const LIMIT = 4000;         // 一部影片最多列幾項（防呆：正常最多一千多項）
  const LOOKUP_BATCH = 40;    // 一次查義送幾個字（背景程式與 native host 的上限也是 40）
  const LOOKUP_MAX = 10;      // 一部影片最多自動查幾批；再多的點開那一列才查
  const MAX_TIMES = 200;      // 每項最多記幾個出現時間
  const CUTS = [500, 1000, 2000, 0]; // 略過最常用的幾個字；0＝全部都列
  const SOUND_CUE = /\[[^\]\[]{1,40}\]/g; // [Applause]、[Music] 這類音效標記：不是單字，也不上色
  const TOKEN = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;

  // 純語助詞與感嘆聲（含拉長寫法 uhh、ummm、ohhh）。集中在這裡：自動收字、清單、數量都用同一個判斷。
  // wow、well、like、right、okay、oops、whoa、ouch、yay、aha、phew 這類有意思或用法的不在內；err 是動詞，也不在內
  const SOUND = /^(?:(?:u+h+)+|u+h*m+|er|e{2,}r+|er{3,}|e+r+m+|a+h+|a+w+|o+h+|e+h+|h+m+|m{2,}|m+h+m+|h+u+h+|u+g+h+|(?:h+a+)+h*|h+e+h+|(?:he){2,}h?)$/;
  // 整個詞（片語、uh-huh 這種就是每一段）都是聲音才算。全大寫（ER、UM）可能是縮寫，分不出來就保留
  function isFiller(text) {
    const parts = String(text || '').split(/[\s\-–—]+/).map((p) => p.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '')).filter(Boolean);
    return parts.length > 0 && parts.every((p) => !(p.length > 1 && p === p.toUpperCase()) && SOUND.test(p.toLowerCase()));
  }
  // 使用者特地要學的：自己標成不懂、理解中，或加了標籤。「熟悉」不算（以前「其餘都熟悉」會整批寫上）
  const studying = (level, tags) => ['no', 'mid'].includes(STATE[level]) || Boolean(tags?.length);
  // 句子裡其實是縮寫（the ER）或名字（Dr. Er）。整句大寫看不出來
  function namedIn(w, ctx) {
    if (!ctx || !/[a-z]/.test(ctx) || !/^[a-z]+$/.test(w)) return false;
    return new RegExp(`\\b${w.toUpperCase()}\\b|[a-z.] ${w[0].toUpperCase()}${w.slice(1)}\\b`).test(ctx) && !new RegExp(`\\. ${w[0].toUpperCase()}${w.slice(1)}\\b`).test(ctx);
  }
  // 要不要從清單和數量裡拿掉。資料本身不動，改掉這裡的規則就全部回來
  const hidden = (w, { level, tags, ctx } = {}) => isFiller(w) && !studying(level, tags) && !namedIn(w, ctx);

  const isSoundCue = (text) => /^\s*\[[^\]\[]{1,40}\]\s*$/.test(String(text || ''));
  const stripSoundCues = (text) => String(text || '').replace(SOUND_CUE, ' ');
  const stateOf = (level) => STATE[level] || 'new';

  // 哪些字自動列進本片字詞：略過最常用的 cut 個字、縮寫、疑似專有名詞（句中大寫；句首大寫要在字表裡才算）
  // rank：字 → 頻率排名；base：原形；keep(w)：一定要列的（標過的、Claude 建議的）；keyOf：字 → 記在哪一筆
  // exclude(字)：一律不列（語助詞），連 keep 也不看
  function createPicker({ rank, base, cut = 1000, keep = () => false, keyOf = base, exclude = isFiller }) {
    const common = (w) => Math.min(rank.get(w) ?? Infinity, rank.get(base(w)) ?? Infinity) < cut;
    return (token, { initial = false } = {}) => {
      const key = keyOf(token);
      if (exclude(key)) return false;
      if (keep(key)) return true;
      const w = token.toLowerCase();
      if (w.length < 2 || /['’]/.test(w)) return false;
      if (token !== w && !(initial && /^[A-Z][a-z]+$/.test(token) && rank.has(w))) return false;
      return !common(w);
    };
  }

  // cues：[{ start, end, text, marker? }]（lib/captions.js 的格式）
  // opts.candidate(token, { initial })：這個字（保留原本大小寫）要不要列出；任一次出現符合就列。
  //   initial：在句首（句子開頭或 . ! ? 之後），大寫可能只是句首、不一定是專有名詞
  // opts.base(w)：不同詞形算哪一個字（scrutinized → scrutinize），次數合在一起算
  // opts.phrases(text)：這一句裡的片語 [{ w }]
  // opts.exclude(字)：從結果拿掉（預設是語助詞）
  // 回傳照第一次出現的時間排
  function compile(cues, opts = {}) {
    const exclude = opts.exclude || isFiller;
    const candidate = opts.candidate || (() => true);
    const base = opts.base || ((w) => w);
    const phrasesIn = opts.phrases || (() => []);
    const words = new Map();
    const phrases = new Map();
    let order = 0;
    const hit = (map, w, kind, cue, form, ok) => {
      let e = map.get(w);
      if (!e) {
        e = { w, kind, count: 0, t: num(cue.start), end: num(cue.end), ctx: String(cue.text).trim(), form, times: [], order: order++, ok: false };
        map.set(w, e);
      }
      e.count++;
      const at = num(cue.start);
      if (at >= 0 && e.times.at(-1) !== at && e.times.length < MAX_TIMES) e.times.push(at);
      if (ok) e.ok = true;
    };
    for (const cue of Array.isArray(cues) ? cues : []) {
      if (!cue || typeof cue.text !== 'string' || cue.marker || isSoundCue(cue.text)) continue;
      const plain = stripSoundCues(cue.text);
      for (const m of plain.matchAll(TOKEN)) {
        const token = m[0];
        if (token.length > 80) continue;
        const low = token.toLowerCase();
        const initial = /(^|[.!?])["'(\s]*$/.test(plain.slice(0, m.index));
        hit(words, base(low), 'word', cue, low, candidate(token, { initial }));
      }
      for (const { w } of phrasesIn(cue.text)) hit(phrases, w, 'phrase', cue, w, true);
    }
    return [...[...words.values()].filter((e) => e.ok), ...phrases.values()].filter((e) => !exclude(e.w)).sort((a, b) => a.order - b.order).slice(0, opts.limit || LIMIT)
      .map(({ ok, order: _, ...e }) => e);
  }
  // 排序：time（第一次出現）、count（出現次數多的在前）、az（字母）
  function sortEntries(entries, mode) {
    const time = (a, b) => (a.t < 0) - (b.t < 0) || a.t - b.t;
    const by = { time, count: (a, b) => b.count - a.count || time(a, b), az: (a, b) => (a.w < b.w ? -1 : a.w > b.w ? 1 : 0) }[mode] || time;
    return [...entries].sort(by);
  }
  const num = (v) => (Number.isFinite(v) && v >= 0 ? v : -1);
  // 這個時間（那一句）裡有沒有這個字
  const atTime = (e, start) => start >= 0 && (e.times.length ? e.times.includes(start) : e.t === start);

  // 每部影片存的精簡清單：[字, 次數, 第一次出現的秒數]
  const pack = (entries) => entries.map((e) => [e.w, e.count, e.t]);

  // 從快取的詞義裡挑一個：同來源優先，其次（允許退回時）Google
  function pickMeaning(rows, provider, fallback) {
    const list = Array.isArray(rows) ? rows.filter((r) => r && r.m) : [];
    return list.find((r) => r.provider === provider) ||
      (fallback ? list.find((r) => r.provider === 'google') : null) || null;
  }

  function chunks(list, size = LOOKUP_BATCH) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
  }

  return { STATES, NAMES, LEVEL, CUTS, LIMIT, LOOKUP_BATCH, LOOKUP_MAX, stateOf, isFiller, studying, hidden, createPicker, isSoundCue, stripSoundCues, compile, sortEntries, atTime, pack, pickMeaning, chunks };
});
