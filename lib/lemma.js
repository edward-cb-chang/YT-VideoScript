// 詞形還原（規則＋不規則動詞表）與「原形」判斷。純邏輯，背景程式、內容腳本、單字庫頁面與 Node 測試共用。
//   lemmas(w)：可能的原形集合（含自己），比對片語用，寧可多給。
//   baseOf(rank)(w)：學習資料用的原形。scrutinizing 和 scrutinize 算同一個字；有疑問就不合併：
//     原形要在常用字表裡，而且不比這個詞形罕見太多（compelling 比 compel 常見得多 → 自成一字；scrutinized 和 scrutinize 差不多 → 合併），INDEPENDENT 另外排除。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTTLemma = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const IRREGULAR = `be:am,is,are,was,were,been,being,'s,'re,'m;come:came;go:went,gone,goes;get:got,gotten;take:took,taken;give:gave,given;
find:found;run:ran;bring:brought;keep:kept;break:broke,broken;build:built;lay:laid;pay:paid;stand:stood;hold:held;make:made;stick:stuck;
spell:spelt;wind:wound;lose:lost;fall:fell,fallen;grow:grew,grown;show:shown;think:thought;throw:threw,thrown;write:wrote,written;
wake:woke,woken;tear:tore,torn;wear:wore,worn;sleep:slept;speak:spoke,spoken;spend:spent;feed:fed;leave:left;send:sent;win:won;
draw:drew,drawn;drive:drove,driven;dig:dug;do:did,done,does;have:has,had;lead:led;meet:met;sit:sat;spin:spun;strike:struck;hang:hung;
blow:blew,blown;buy:bought;say:said;see:saw,seen;know:knew,known;begin:began,begun;tell:told;feel:felt;mean:meant;teach:taught;
catch:caught;rise:rose,risen;bear:bore,borne;sell:sold;lend:lent;bend:bent;bind:bound;choose:chose,chosen;freeze:froze,frozen;
steal:stole,stolen;swing:swung;ride:rode,ridden;eat:ate,eaten;lean:leant;shake:shook,shaken;fight:fought;seek:sought;cling:clung;sink:sank,sunk;
hide:hid,hidden;light:lit;sing:sang,sung;ring:rang,rung;drink:drank,drunk;swim:swam,swum;shoot:shot;shine:shone;shrink:shrank,shrunk;spring:sprang,sprung;
swear:swore,sworn;bite:bit,bitten;forget:forgot,forgotten;forgive:forgave,forgiven;hear:heard;learn:learnt;burn:burnt;dream:dreamt;deal:dealt;creep:crept;
sweep:swept;weep:wept;bleed:bled;breed:bred;speed:sped;flee:fled;fly:flew,flown;weave:wove,woven;become:became;overcome:overcame;undergo:underwent,undergone;
understand:understood;withdraw:withdrew,withdrawn;mistake:mistook,mistaken;arise:arose,arisen;awake:awoke,awoken;foresee:foresaw,foreseen;
use:used,using;owe:owed,owing;die:dying;lie:lying;tie:tying`;
  const back = new Map();
  for (const line of IRREGULAR.replace(/\n/g, '').split(';')) {
    const [base, forms] = line.split(':');
    for (const f of forms.split(',')) back.set(f, base);
  }

  // 同一個字在一部影片裡出現很多次，整理單字表、每句比對片語都會問：算過的留著（回傳的 Set 不可以改）
  const known = new Map();
  function lemmas(word) {
    let out = known.get(word);
    if (out) return out;
    out = derive(String(word).toLowerCase().replace(/’/g, "'"));
    if (known.size > 20000) known.clear();
    known.set(word, out);
    return out;
  }
  function derive(w) {
    const out = new Set([w]);
    if (back.has(w)) out.add(back.get(w));
    if (w.length <= 3) return out;
    const add = (re, ...ends) => { if (re.test(w)) for (const e of ends) out.add(w.replace(re, e)); };
    add(/ies$/, 'y', 'ie');
    add(/ied$/, 'y');
    add(/(s|x|z|ch|sh|o)es$/, '$1');
    add(/([^s])s$/, '$1');
    add(/ed$/, '', 'e');
    add(/([b-df-hj-np-tv-z])\1ed$/, '$1');
    add(/ing$/, '', 'e');
    add(/([b-df-hj-np-tv-z])\1ing$/, '$1');
    add(/ck(ed|ing)$/, 'c');
    add(/in'$/, '', 'e');
    return out;
  }

  // 形式像變化形、其實是另一個字
  const INDEPENDENT = new Set(('leaves lives glasses goods news means thanks arms customs manners interesting interested deed plains lefts ' +
    'saying meaning building meeting being feeling beginning drawing painting setting crossing wedding ceiling stocking clothing ' +
    'seasoned wired rugged biased tired demanding outstanding crippling thriving ground wound bound found saw left felt lay lens savings earnings pants trousers physics economics mathematics ' +
    // 看起來像複數，單數是別的意思或根本不是字
    'https odds riches pros cons shorts jeans whoops alas mars laos humanities whats theirs premises remains basics classics mechanics dynamics ceramics graphics electronics ' +
    'cosmetics linguistics athletics gymnastics pediatrics aesthetics semantics genetics robotics optics acoustics ethics politics statistics ' +
    // 過去式剛好和另一個字同形
    'bore borne rose drunk founded founding fined manned manning canned canning bodied cooped ' +
    // 名詞：和動詞的意思不同
    'willing marketing accounting housing lighting banking boxing bowling coating wording backing outing footing inning bedding tubing networking catering incoming herring evening concerning ' +
    // 當形容詞用、意思和動詞不同
    'refreshing intimidating confusing surprising shocking challenging disappointing charming promising entertaining intriguing thrilling encouraging convincing inspiring relaxing exhausting ' +
    'heartbreaking alarming rewarding satisfying appealing flattering soothing striking comforting troubling dazzling reassuring humiliating welcoming degrading missing existing remaining leading lasting ' +
    'upsetting worrying revealing forgiving caring loving daring sparkling fleeting ' +
    'advanced experienced concerned fixed reserved determined skilled talented gifted detailed engaged celebrated distinguished esteemed crowded addicted mixed armed cultured composed twisted crooked spirited dated handicapped').split(' '));
  // 規則會挑錯的
  const EXACT = { corpses: 'corpse', breathing: 'breathe', bathing: 'bathe', bathed: 'bathe', clothed: 'clothe', pasted: 'paste', pasting: 'paste', panicked: 'panic', panicking: 'panic', trafficking: 'traffic', trafficked: 'traffic', mimicked: 'mimic', mimicking: 'mimic',
    // 不規則的複數名詞
    hypotheses: 'hypothesis', analyses: 'analysis', crises: 'crisis', theses: 'thesis', syntheses: 'synthesis', parentheses: 'parenthesis', diagnoses: 'diagnosis', phenomena: 'phenomenon', criteria: 'criterion',
    wolves: 'wolf', knives: 'knife', wives: 'wife', shelves: 'shelf', thieves: 'thief', loaves: 'loaf', calves: 'calf', mice: 'mouse', geese: 'goose', oxen: 'ox', stimuli: 'stimulus', fungi: 'fungus', nuclei: 'nucleus', vertices: 'vertex', matrices: 'matrix' };
  // 三個字母以下只還原這幾個（its、has、was 這類不動）
  const SHORT = new Set(['ran', 'ate', 'met', 'sat', 'won', 'led', 'fed', 'dug', 'got', 'hid', 'lit']);
  // 不會是動詞或名詞原形的常用字：thing → the、herring → her 都是拼法剛好像
  const NOT_BASE = new Set('the her she his him its not but and for are was were this that than then with who how why all any one two per via yes our you your they them their what'.split(' '));
  const VOWEL = /[aeiouy]/;

  const RATIO = 1.7;

  // 學習資料用的原形候選：比 lemmas() 嚴格，去掉字尾後要像一個字
  function stems(w) {
    if (back.has(w)) return [back.get(w)];
    if (Object.hasOwn(EXACT, w)) return [EXACT[w]];
    const out = [];
    let m;
    if ((m = /^(.+)(ed|ing)$/.exec(w))) {
      const s = m[1];
      if (s.length < 3 || !VOWEL.test(s)) return out;
      if (/ied$/.test(w)) return [w.slice(0, -3) + 'y'];
      const cvc = /^[^aeiou]*[aeiou][^aeiouwxy]$/.test(s);   // noted、hoping：單音節沒有重複字尾，原形一定有 e
      if (!cvc && !/[^su]s$/.test(s)) out.push(s);            // lapsed 不是 laps
      out.push(s + 'e');
      if (/([b-df-hj-np-tv-z])\1$/.test(s)) out.push(s.slice(0, -1));
      return out;
    }
    if (/ies$/.test(w)) return [w.slice(0, -3) + 'y', w.slice(0, -1)];
    if (/(s|x|z|ch|sh|o)es$/.test(w)) out.push(w.slice(0, -2));
    if (/[^su]s$/.test(w) && !/is$/.test(w)) out.push(w.slice(0, -1));
    return out;
  }

  function baseOf(rank) {
    const one = (w) => {
      if (INDEPENDENT.has(w) || (w.length < 4 && !SHORT.has(w))) return w;
      let best = null;
      for (const c of stems(w)) {
        if (c !== w && c.length > 2 && !NOT_BASE.has(c) && rank.has(c) && (best === null || rank.get(c) < rank.get(best))) best = c;
      }
      if (best === null) return w;
      return rank.has(w) && rank.get(best) > RATIO * rank.get(w) ? w : best;
    };
    // 片語本身就是一個條目（raise money），不拆開還原
    return (word) => (word.includes(' ') ? word : one(word));
  }
  // 字幕上的字 → 依序找哪幾筆：自己、去掉所有格、原形、連字號裡的每一段。一個字的狀態用第一筆找得到的；都沒有就記在 fallback。
  // it's、let's 這類是縮寫，不是所有格。
  const CONTRACTION = /^(it|that|let|what|he|she|there|here|who|where|how|when|why)'s$/;
  const plain = (word) => String(word).toLowerCase().replace(/’/g, "'");
  function lookupKeys(word, base) {
    const w = plain(word);
    if (w.includes(' ')) return { keys: [w], parts: [], fallback: w };
    const bare = CONTRACTION.test(w) ? w : w.replace(/'s$|'$/, '') || w;
    const b = base(bare);
    // 自己沒有標過的連字號字（mitigation-first）：看裡面有沒有標過的字
    const parts = bare.includes('-') ? bare.split('-').filter((p) => p.length > 2).flatMap((p) => [p, base(p)]) : [];
    return { keys: [...new Set([w, bare, b])], parts: [...new Set(parts)], fallback: b };
  }
  return { lemmas, baseOf, lookupKeys, plain };
});
