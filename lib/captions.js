// 整份字幕軌的純邏輯：解析 YouTube timedtext（json3）、切段、依時間或文字找出對應的那一行。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.YTTCaptions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const MAX_CUES = 3000;

  // https://www.youtube.com/api/timedtext?v=ID&lang=en&kind=asr&fmt=json3...
  function parseTimedTextUrl(url) {
    let u;
    try { u = new URL(url, 'https://www.youtube.com'); } catch (e) { return null; }
    if (!/(^|\.)youtube\.com$/.test(u.hostname) || u.pathname !== '/api/timedtext') return null;
    const p = u.searchParams;
    const videoId = p.get('v') || '';
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) return null;
    return {
      videoId,
      lang: p.get('lang') || '',
      kind: p.get('kind') || '',      // 'asr' = 自動產生
      tlang: p.get('tlang') || '',    // 有值代表是 YouTube 自己的機器翻譯
      fmt: p.get('fmt') || ''
    };
  }

  // 上傳者提供（非自動產生、也不是 YouTube 翻譯過）的字幕才整份翻譯
  function isUploaderTrack(info) {
    return Boolean(info && info.kind !== 'asr' && !info.tlang);
  }

  function normalizeCueText(s) {
    return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  // json3：{ events: [{ tStartMs, dDurationMs, segs: [{ utf8 }] }] }
  function parseJson3(data) {
    const events = data && Array.isArray(data.events) ? data.events : [];
    const cues = [];
    for (const ev of events) {
      if (!ev || !Array.isArray(ev.segs)) continue;
      const text = ev.segs.map((s) => (s && typeof s.utf8 === 'string' ? s.utf8 : '')).join('')
        .replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const start = Number(ev.tStartMs) / 1000;
      const end = start + (Number(ev.dDurationMs) || 0) / 1000;
      if (!Number.isFinite(start)) continue;
      cues.push({ start, end: Math.max(end, start), text: text.slice(0, 500) });
      if (cues.length >= MAX_CUES) break;
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  // 找出 time（秒）正在顯示的所有字幕行
  function cuesAt(cues, time) {
    const out = [];
    let lo = 0, hi = cues.length - 1, first = cues.length;
    while (lo <= hi) { // 第一個 start > time 的位置
      const mid = (lo + hi) >> 1;
      if (cues[mid].start > time) { first = mid; hi = mid - 1; } else lo = mid + 1;
    }
    for (let i = first - 1; i >= 0 && i >= first - 8; i--) {
      if (cues[i].end > time) out.unshift(i);
    }
    return out;
  }

  function indexAt(cues, time) {
    let lo = 0, hi = cues.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= time) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  // 畫面上的字幕文字 → 整份翻譯中的譯文；找不到就回傳 null（交給即時翻譯）
  function lookupTranslation(track, shownText, time) {
    if (!track || !track.cues || !track.translations) return null;
    const key = normalizeCueText(shownText);
    const byText = track.textIndex && track.textIndex.get(key);
    if (byText != null && track.translations[byText]) return track.translations[byText];
    if (typeof time === 'number') {
      const idx = cuesAt(track.cues, time);
      if (idx.length && normalizeCueText(idx.map((i) => track.cues[i].text).join(' ')) === key &&
          idx.every((i) => track.translations[i])) {
        return idx.map((i) => track.translations[i]).join(' ');
      }
    }
    return null;
  }

  // 畫面上的字幕文字對應到整份字幕的哪幾行（找不到回傳空陣列）
  function cueIndexes(track, shownText, time) {
    if (!track || !track.cues) return [];
    const key = normalizeCueText(shownText);
    const byText = track.textIndex && track.textIndex.get(key);
    if (byText != null) return [byText];
    if (typeof time !== 'number') return [];
    const idx = cuesAt(track.cues, time);
    return idx.length && normalizeCueText(idx.map((i) => track.cues[i].text).join(' ')) === key ? idx : [];
  }

  // 挑下一批要整份翻譯的字幕行：從 fromIndex（目前播放位置）往後找還沒翻、也還沒送出的行，
  // 到結尾後再從頭補前面。state[i]：0 = 還沒處理，其他值 = 已翻好、翻譯中或失敗。
  // 每次都重新從播放位置找，所以使用者拖動進度後，下一批會自動改從新位置開始。
  function nextBatch(cues, state, fromIndex, maxItems, maxChars) {
    const n = cues.length;
    const out = [];
    let chars = 0;
    const start = Math.min(Math.max(0, fromIndex | 0), Math.max(0, n - 1));
    for (let step = 0; step < n && out.length < maxItems; step++) {
      const i = (start + step) % n;
      if (out.length && i === 0) break; // 繞回開頭時不跟結尾那段拼在同一批
      if (state[i]) continue;
      const len = cues[i].text.length + 1;
      if (out.length && chars + len > maxChars) break;
      out.push(i); chars += len;
    }
    return out;
  }

  // 即時翻譯的排程（畫面上的字幕一變就呼叫 update）。為了滾動式自動字幕設計：
  // - 自動字幕會一個字一個字冒出來，文字幾乎不會「停下來」。所以除了 debounce，還有 maxWait：
  //   字幕一直在變時，最晚 maxWait 毫秒也會送出一次（送的是當下最新的文字）。
  // - 每次文字變動算一個新版本 v。翻譯結果只要比畫面上正在顯示的版本新就顯示，
  //   不要求「回來時字幕還是同一句」，所以中文會跟著往前走，不會卡在舊句子。
  //   同一版本時，品質較好的（main，例如 Claude）可以取代先頂著的（fast，Google）。
  // 整句顯示（whole() 為真）不一樣：每句英文獨立出現，別句的中文晚到就丟掉，否則中英文會錯開。
  // lanes：fast（先頂著）、main（選定的來源）。plan 給每條 lane 的 { debounce, maxWait }，null 表示這次不送。
  function createLiveSync({ request, show, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now, whole = () => false }) {
    const QUALITY = { fast: 1, main: 2, known: 3 };
    let v = 0;
    let text = '';
    let shown = { v: -1, q: 0 };
    const texts = new Map(); // 版本 → 那時的字幕文字（show 的第三個參數：這段中文是哪句英文的翻譯）
    const lanes = { fast: { timer: null, since: 0 }, main: { timer: null, since: 0 } };
    function arm(kind, opt) {
      const lane = lanes[kind];
      if (lane.timer) clearTimer(lane.timer);
      lane.timer = null;
      if (!opt) { lane.since = 0; return; }
      if (!lane.since) lane.since = now();
      const maxWait = typeof opt.maxWait === 'number' ? opt.maxWait : Infinity;
      const wait = Math.max(0, Math.min(opt.debounce, lane.since + maxWait - now()));
      lane.timer = setTimer(() => {
        lane.timer = null; lane.since = 0;
        request(text, kind, v);
      }, wait);
    }
    return {
      // 字幕文字變了；回傳這次的版本號
      update(t, plan) {
        v++; text = t;
        texts.set(v, t);
        if (texts.size > 200) texts.delete(texts.keys().next().value);
        arm('fast', plan && plan.fast);
        arm('main', plan && plan.main);
        return v;
      },
      // 翻譯結果回來（rv = 送出時的版本）；有顯示就回傳 true
      result(rv, kind, zh) {
        const q = QUALITY[kind] || 1;
        if (!zh || rv < shown.v || (rv === shown.v && q <= shown.q)) return false;
        if (whole() && texts.get(rv) !== text) return false;
        shown = { v: rv, q };
        show(zh, kind, texts.get(rv) || '');
        return true;
      },
      // 目前這句已經有現成譯文（整份翻譯、快取、本機紀錄）
      // 現成譯文可以換掉先前的現成譯文：整份翻譯重送成功時，畫面上的可能是那一行的 Google 暫譯
      known(zh) { arm('fast', null); arm('main', null); if (shown.v === v && shown.q === QUALITY.known) shown.q = QUALITY.main; return this.result(v, 'known', zh); },
      // 目前顯示的是不是最新版本的譯文（顯示錯誤訊息前先確認，避免蓋掉別的結果）
      isCurrent(rv) { return rv === v; },
      get version() { return v; },
      get text() { return text; },
      reset() { arm('fast', null); arm('main', null); v++; text = ''; shown = { v: -1, q: 0 }; }
    };
  }

  // ---------- 整句顯示（自動產生的字幕） ----------
  // 自動字幕是逐字冒出、兩行滾動的。整句顯示：先把整份字幕拆成「字 + 時間」，再依標點、停頓、長度重新切成句子，
  // 每句有開始時間，播放到哪句就整句顯示哪句。

  const MARKER_RE = /^\[[^\]\[]{1,40}\]$/;
  const MARKER_ZH = {
    music: '[音樂]', applause: '[掌聲]', laughter: '[笑聲]', laughs: '[笑聲]', laughing: '[笑聲]', cheering: '[歡呼]',
    cheers: '[歡呼]', sighs: '[嘆氣]', inaudible: '[聽不清楚]', silence: '[靜音]', snorts: '[哼聲]', 'no audio': '[沒有聲音]',
    'foreign': '[外語]', 'background noise': '[背景噪音]', coughs: '[咳嗽]', clapping: '[拍手]'
  };
  // [Music]、[Applause] 這類標記：不送翻譯，直接顯示對應的中文（沒有對照就原樣顯示）
  function isMarker(text) { return MARKER_RE.test(String(text || '').trim()); }
  function markerZh(text) {
    const k = String(text || '').trim().slice(1, -1).trim().toLowerCase();
    return MARKER_ZH[k] || String(text || '').trim();
  }

  const MAX_WORDS = 60000;
  // 估計每個字的時間時，一個字元最多算幾秒；整行平均比 FASTEST_CHAR 還短，就不可能是真的時間
  const SLOWEST_CHAR = 0.13, FASTEST_CHAR = 0.02, LINE_PAUSE = 1.2;
  // 把字幕文字切成字；[ ] 括起來的標記（可能有空白，例如 [audience laughs]）當成一個字
  function tokenize(text) {
    const out = [];
    const re = /\[[^\]\[]{1,40}\]|[^\s\[\]]+|\[/g;
    let m;
    while ((m = re.exec(String(text || '')))) out.push(m[0].replace(/\s+/g, ' '));
    return out;
  }

  // 時間相同的一串字（字幕只給整行一個時間）：依字元位置平均分到下一個時間或這行結束，每個字才有自己的時間。
  // 不分開的話，同一行裡的句子開始時間都一樣，播放時只會顯示最後一句。
  // words：照時間排好的 [{ t, end, w }]，end 是那一行的結束。回傳 [{ t, w }]
  function spreadTimes(words) {
    const out = [];
    for (let i = 0, j; i < words.length; i = j) {
      const { t } = words[i];
      let total = 0, end = t, pos = 0;
      // 兩行只差一點點時間（1.00、1.05 秒）時，前一行來不及說完：和下一行一起分
      const together = (x) => x.t === t || (j - i > 1 && x.t - t < total * FASTEST_CHAR);
      for (j = i; j < words.length && together(words[j]); j++) { total += words[j].w.length + 1; end = Math.max(end, words[j].end); }
      if (!(end > t)) end = t + 5;
      if (j < words.length) end = Math.min(end, words[j].t);
      // 說完之後字幕常會多停一下（例如後面是音樂）：不要把字攤到那裡
      end = Math.min(end, t + total * SLOWEST_CHAR);
      // 同一行裡每個字的時間是估的，字和字的間隔不代表停頓（join：後面不照停頓斷句）
      for (let k = i; k < j; k++) { out.push({ t: t + (end - t) * (pos / total), w: words[k].w, ...(k < j - 1 ? { join: true } : {}) }); pos += words[k].w.length + 1; }
      // 整行只有一個時間時，上面把字集中在前面；下一行如果在估計說完後不久就開始，行界也不算停頓（說得慢，不是停下來）。
      // 只有兩個字同時間的不算一行（逐字字幕偶爾一格放兩個字），照原本的停頓判斷
      if (j - i > 2 && j < words.length && words[j].t - (t + total * SLOWEST_CHAR) < LINE_PAUSE) out[out.length - 1].join = true;
    }
    return out;
  }

  // ASR 的 json3：通常每個 seg 一個字，時間 = 事件開始 + tOffsetMs；有時整行只有一個時間。回傳 [{ t（秒）, w }]
  function parseAsrWords(data) {
    const words = [];
    if (!data || !Array.isArray(data.events)) return words;
    for (const ev of data.events) {
      if (!ev || !Array.isArray(ev.segs) || ev.aAppend) continue;
      const base = Number(ev.tStartMs);
      if (!Number.isFinite(base)) continue;
      const end = (base + (Number(ev.dDurationMs) || 0)) / 1000;
      for (const seg of ev.segs) {
        if (!seg || typeof seg.utf8 !== 'string') continue;
        const t = (base + (Number(seg.tOffsetMs) || 0)) / 1000;
        for (const w of tokenize(seg.utf8)) words.push({ t, end, w: w.slice(0, 100) });
        if (words.length >= MAX_WORDS) return spreadTimes(words.sort((a, b) => a.t - b.t));
      }
    }
    return spreadTimes(words.sort((a, b) => a.t - b.t));
  }

  // 轉錄稿（字幕記錄面板）：每段 5～8 秒、照時間切，不是照句子切。段內每個字的時間依字元位置平均分配。
  // segments：[{ start（秒）, end?（秒）, text }]
  function transcriptWords(segments) {
    const segs = (Array.isArray(segments) ? segments : [])
      .filter((x) => x && Number.isFinite(Number(x.start)) && typeof x.text === 'string' && x.text.trim())
      .map((x) => ({ start: Number(x.start), end: Number(x.end), text: x.text.replace(/\s+/g, ' ').trim().slice(0, 2000) }))
      .sort((a, b) => a.start - b.start);
    const words = [];
    segs.forEach((seg, i) => {
      const end = seg.end > seg.start ? seg.end : seg.start + (i < segs.length - 1 ? 12 : 5); // 沒給結束：到下一段開始為止
      for (const w of tokenize(seg.text)) words.push({ t: seg.start, end, w: w.slice(0, 100) });
    });
    return spreadTimes(words.slice(0, MAX_WORDS));
  }

  const SENTENCE_END = /[.?!。？！]["'”’)\]]*$/;
  const CLAUSE_END = /[,;:，；：]["'”’)]*$/;
  // 沒有標點時，句子太長就在這些字前面斷開（口語的開頭詞）
  const BREAK_BEFORE = /^(um+|uh+|so|and|but|because|okay|ok|yeah|right|like|well|now|then|which|where|when|if)$/i;
  const SENTENCE_DEFAULTS = { softWords: 14, maxWords: 22, minWords: 4, pauseSec: 1.2, maxSec: 9, linger: 3 };

  // 字 → 句子：[{ start, end, text, marker? }]
  // - 句號、問號、驚嘆號結尾就斷句
  // - 兩個字之間停頓超過 pauseSec 就斷句（ASR 有逐字時間；轉錄稿段內的時間是估的，只有段落之間的空檔會超過）
  // - 超過 softWords 個字：遇到逗號、或下一個字是口語開頭詞（um、so、and…）就斷；超過 maxWords 或 maxSec 一定斷
  // - 標記（[Music]）前後沒有話時自成一句；夾在句子中間的標記不顯示、不送翻譯
  // - 太短的句子（少於 minWords 個字）和下一句合併
  function buildSentences(words, options) {
    const o = { ...SENTENCE_DEFAULTS, ...(options || {}) };
    const raw = [];
    let cur = [];
    const flush = () => {
      if (!cur.length) return;
      raw.push({ start: cur[0].t, last: cur[cur.length - 1].t, words: cur.map((x) => x.w) });
      cur = [];
    };
    const list = Array.isArray(words) ? words : [];
    for (let i = 0; i < list.length; i++) {
      const x = list[i];
      if (!x || typeof x.w !== 'string' || !Number.isFinite(x.t)) continue;
      const prev = cur[cur.length - 1];
      if (prev && !prev.join && x.t - prev.t >= o.pauseSec) flush();
      if (isMarker(x.w)) {
        if (cur.length) continue; // 句子中間的標記：略過
        const before = raw[raw.length - 1];
        if (before && before.marker && before.words[0].toLowerCase() === x.w.toLowerCase()) { before.last = x.t; continue; }
        raw.push({ start: x.t, last: x.t, words: [x.w], marker: true });
        continue;
      }
      if (cur.length && x.t - cur[0].t >= o.maxSec && cur.length >= o.minWords) flush();
      cur.push(x);
      const next = list[i + 1];
      if (SENTENCE_END.test(x.w)) flush();
      else if (cur.length >= o.maxWords) flush();
      else if (cur.length >= o.softWords && (CLAUSE_END.test(x.w) || (next && BREAK_BEFORE.test(String(next.w).replace(/[^\w']/g, ''))))) flush();
    }
    flush();
    // 合併太短的句子
    const merged = [];
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      const n = raw[i + 1];
      if (!c.marker && n && !n.marker && c.words.length < o.minWords && c.words.length + n.words.length <= o.maxWords &&
          n.start - c.last < o.pauseSec) {
        raw[i + 1] = { start: c.start, last: n.last, words: c.words.concat(n.words) };
        continue;
      }
      merged.push(c);
    }
    return merged.map((c, i) => {
      const n = merged[i + 1];
      const end = Math.max(c.start + 1, Math.min(n ? n.start : Infinity, c.last + o.linger));
      const cue = { start: c.start, end, text: c.words.join(' ').slice(0, 500) };
      if (c.marker) cue.marker = true;
      return cue;
    });
  }

  // 播放到 time 秒時要顯示哪一句：開始時間 ≤ time 的最後一句（還沒開始就是 -1）。
  // 一句會一直顯示到下一句開始，中間不變；拖動進度時直接重算。
  function cueForTime(cues, time) {
    if (!Array.isArray(cues) || !cues.length || !(time >= cues[0].start)) return -1;
    return indexAt(cues, time);
  }

  // 取不到整份字幕時的退路：從畫面上的滾動字幕累積文字，等句子結束、停頓或太長才整句吐出。
  // push(畫面上的文字, 現在毫秒) / poll(現在毫秒) 回傳這次完成的句子（字串陣列）。
  function createSentenceAccumulator(options) {
    const o = { softWords: 14, maxWords: 22, pauseMs: 1200, maxMs: 8000, ...(options || {}) };
    const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
    let tail = [];   // 最近看過的字（正規化後），用來找新視窗和舊內容重疊的部分
    let buf = [];    // 目前這句累積的字（原樣）
    let bufStart = 0;
    let lastWordAt = 0;
    const out = [];
    const emit = () => {
      const words = buf.filter((w) => !isMarker(w));
      buf = [];
      if (words.length) out.push(words.join(' '));
      else if (bufMarker) out.push(bufMarker);
      bufMarker = '';
    };
    let bufMarker = '';
    const add = (w, next, now) => {
      if (isMarker(w)) { if (!buf.length) { bufMarker = w; buf.push(w); emit(); } return; }
      if (!buf.length) bufStart = now;
      buf.push(w);
      if (SENTENCE_END.test(w) || buf.length >= o.maxWords) emit();
      else if (buf.length >= o.softWords && (CLAUSE_END.test(w) || (next && BREAK_BEFORE.test(next.replace(/[^\w']/g, ''))))) emit();
    };
    return {
      push(text, now) {
        const words = tokenize(text);
        const keys = words.map(norm);
        // 舊內容的結尾 == 新視窗的開頭：重疊 k 個字，之後的才是新的字
        let k = Math.min(keys.length, tail.length);
        for (; k > 0; k--) {
          let ok = true;
          for (let i = 0; i < k; i++) if (tail[tail.length - k + i] !== keys[i]) { ok = false; break; }
          if (ok) break;
        }
        const fresh = words.slice(k);
        if (fresh.length) lastWordAt = now;
        fresh.forEach((w, i) => add(w, fresh[i + 1], now));
        tail = tail.concat(keys.slice(k)).slice(-60);
        return out.splice(0);
      },
      poll(now) {
        if (buf.length && (now - lastWordAt >= o.pauseMs || now - bufStart >= o.maxMs)) emit();
        return out.splice(0);
      },
      get pending() { return buf.length; },
      reset() { tail = []; buf = []; bufMarker = ''; out.length = 0; }
    };
  }

  // 滾動式字幕（一個字一個字冒出來、舊的一行捲走）裡哪些字是新說的：和前一個畫面重疊的部分不算。
  // 每個字只交出一次，記第一次冒出來的時間；等畫面停住（settle）或那個字捲走才交出，這時句子最完整。
  // gap 秒內同一個字只算一次（畫面重畫、重疊判斷不出來時也不會膨脹）。
  function createRollingWords({ gap = 8 } = {}) {
    let tokens = [];          // 目前畫面上的字：{ w, phrase, t, ctx, given }
    const last = new Map();   // 字或片語 → 最後一次算數的時間
    const repeated = (key, t) => last.has(key) && Math.abs(t - last.get(key)) < gap;
    function take(list) {
      const out = [];
      for (const x of list) {
        for (const key of [x.w, x.phrase]) {
          if (!key || x.given.has(key)) continue;
          x.given.add(key);
          if (repeated(key, x.t)) continue;
          last.set(key, x.t);
          out.push({ w: key, t: x.t, ctx: x.ctx });
        }
      }
      return out;
    }
    return {
      // next：[{ w, phrase }]，phrase 只放在片語的第一個字。回傳捲走而可以記錄的 [{ w, t, ctx }]
      update(next, text, t) {
        let k = Math.min(tokens.length, next.length);
        while (k > 0 && !next.slice(0, k).every((x, i) => x.w === tokens[tokens.length - k + i].w)) k--;
        const kept = tokens.slice(tokens.length - k);
        const out = take(tokens.slice(0, tokens.length - k));
        tokens = next.map((x, i) => ({ ...(kept[i] || { t, given: new Set() }), w: x.w, phrase: x.phrase, ctx: text }));
        return out;
      },
      settle: () => take(tokens),
      // 畫面上第 i 個字開頭的 key 是什麼時候說的（和已經記錄的那一筆同一個時間）
      timeOf(i, key) {
        const t = tokens[i]?.t;
        return t != null && repeated(key, t) ? last.get(key) : t;
      },
      reset() { tokens = []; last.clear(); }
    };
  }

  function buildTextIndex(cues) {
    const map = new Map();
    cues.forEach((c, i) => { const k = normalizeCueText(c.text); if (!map.has(k)) map.set(k, i); });
    return map;
  }

  return {
    MAX_CUES, parseTimedTextUrl, isUploaderTrack, normalizeCueText, parseJson3,
    cuesAt, indexAt, lookupTranslation, buildTextIndex, cueIndexes, nextBatch, createLiveSync,
    isMarker, markerZh, tokenize, parseAsrWords, transcriptWords, buildSentences, cueForTime, createSentenceAccumulator, createRollingWords
  };
});
