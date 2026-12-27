// 跟讀頁面：放在播放器裡的 iframe，但屬於擴充功能自己的來源。
// 麥克風、錄音、語音辨識都在這裡：Chrome 的麥克風權限因此只給這個擴充功能，不會給 youtube.com，網頁也拿不到錄音。
// 影片由內容腳本控制；兩邊用 chrome.runtime 傳訊息（網頁收不到，也不能假冒），不用 window.postMessage。
(() => {
  const { compare } = globalThis.YTTCompare;
  const $ = (id) => document.getElementById(id);
  const MAX_SECONDS = 60;
  const RESULT_WAIT_MS = 6000;   // 停止錄音後最多等辨識結果多久
  const KEYS = { practiceRepeat: 1, practiceRate: 1, practiceSpeech: 'ask' };

  let cfg = { ...KEYS };
  let tabId = null;
  let cur = null;                // 目前的句子（內容腳本給的）
  let take = null;               // 最近一次錄音 { url, heard, result }
  let session = null;            // 錄音中 { stream, recorder, speech, started, timer }
  let phase = 'idle';            // idle｜asking（等麥克風允許）｜recording｜working（等辨識結果）
  let playing = '';              // original｜mine｜both
  let gen = 0;                   // 換句或離開就加 1：晚到的結果不要
  const audio = new Audio();

  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', textContent: text || '' });
  const tell = (type, data) => { if (tabId != null) chrome.tabs.sendMessage(tabId, { type: 'practice.' + type, ...data }, () => void chrome.runtime.lastError); };
  const save = (key, value) => { cfg[key] = value; chrome.storage.sync.set({ [key]: value }); };

  function status(text, warn = false, action) {
    $('status').replaceChildren(text || '');
    $('status').classList.toggle('warn', warn);
    if (action) $('status').append(Object.assign(el('button', '', action[0]), { type: 'button', onclick: action[1] }));
  }

  // ---------- 畫面 ----------
  function render() {
    const busy = phase !== 'idle';
    $('count').textContent = cur ? (cur.total > 1 ? `${cur.index} / ${cur.total}` : '') : '';
    $('prev').disabled = busy || !cur?.prev;
    $('next').disabled = busy || !cur?.next;
    $('play').disabled = busy || !cur;
    $('play').textContent = playing === 'original' ? '■ 停止' : cur && !cur.timed ? '▶ 電腦語音' : '▶ 原句';
    $('rate').setAttribute('aria-pressed', String(cfg.practiceRate !== 1));
    $('rate').textContent = cfg.practiceRate === 1 ? '1×' : '0.75×';
    $('repeat').value = String(cfg.practiceRepeat);
    $('rec').disabled = !cur || phase === 'asking' || phase === 'working';
    $('rec').setAttribute('aria-pressed', String(phase === 'recording'));
    if (phase !== 'recording') $('rec').textContent = phase === 'working' ? '處理中…' : take ? '● 再錄一次' : '● 錄音';
    $('mine').disabled = $('both').disabled = busy || !take;
    $('mine').textContent = playing === 'mine' ? '■ 停止' : '▶ 我的';
    $('both').textContent = playing === 'both' ? '■ 停止' : '原句＋我的';
    $('speechRow').hidden = cfg.practiceSpeech === 'ask';
    $('speech').value = cfg.practiceSpeech === 'on' ? 'on' : 'off';
    $('speech').disabled = busy;
  }

  function renderSentence() {
    const r = take?.result;
    $('sentence').replaceChildren(...(!r ? [cur?.text || ''] : r.tokens.map((t) => {
      if (!t.word) return t.text;
      const w = el('span', 'w ' + t.status);
      if (t.status !== 'diff') w.textContent = t.text;
      else w.append(el('span', '', t.text), el('small', '', t.heard));
      w.title = { ok: '聽出來了', missing: '沒聽到這個字', diff: '辨識成：' + t.heard }[t.status];
      return w;
    })));
    const box = $('result');
    box.hidden = !r;
    $('ask').hidden = !r || (r.ok === r.total && !r.extra.length);
    if (!r) return;
    const missing = r.tokens.filter((t) => t.status === 'missing').length, diff = r.tokens.filter((t) => t.status === 'diff').length;
    const parts = [missing && `沒聽到 ${missing} 個`, diff && `聽成別的字 ${diff} 個`, r.extra.length && '多出來：' + r.extra.map((x) => x.text).join('、')].filter(Boolean);
    box.replaceChildren(el('b', '', r.ok === r.total && !r.extra.length ? `${r.total} 個字全對` : `對了 ${r.ok} / ${r.total} 個字`),
      parts.length ? ' · ' + parts.join(' · ') : '');
    box.title = '聽到：' + take.heard;
  }

  // ---------- 換句 ----------
  function discard() {
    audio.pause();
    audio.removeAttribute('src');
    if (take) URL.revokeObjectURL(take.url);
    take = null;
    $('feedback').hidden = true;
  }
  function show(msg) {
    gen++;
    release();
    discard();
    phase = 'idle';
    playing = '';
    cur = msg;
    $('zh').textContent = msg.zh || '';
    $('consent').hidden = true;
    status('');
    renderSentence();
    render();
    if (msg.autoplay) playOriginal();
  }

  // ---------- 播放 ----------
  function halt() { // 停掉正在播的（原句或錄音）
    const was = playing;
    playing = '';
    audio.pause();
    if (was === 'original' || was === 'both') tell('stop');
    render();
    return was;
  }
  function playOriginal() {
    if (halt() === 'original') return;
    playing = 'original';
    status('');
    tell('play', { rate: cfg.practiceRate, count: cfg.practiceRepeat });
    render();
  }
  function playBoth() {
    if (halt() === 'both') return;
    playing = 'both';
    tell('play', { rate: cfg.practiceRate, count: 1 });
    render();
  }
  function playMine(as = 'mine') {
    if (as === 'mine' && halt() === 'mine') return;
    playing = as;
    audio.src = take.url;
    audio.play().catch(() => { playing = ''; status('無法播放錄音，請再按一次。', true); render(); });
    render();
  }
  audio.onended = () => { playing = ''; render(); };
  function played({ done, error }) {
    if (error) status(error, true);
    if (playing === 'both' && done && take) { playMine('both'); return; }
    if (playing !== 'original' && playing !== 'both') return;
    const turn = playing === 'original' && done;
    playing = '';
    if (turn && !take && phase === 'idle' && $('consent').hidden) status('換你念');
    render();
  }

  // ---------- 錄音 ----------
  // 停掉麥克風與辨識，不留結果
  function release() {
    const s = session;
    session = null;
    if (!s) return;
    clearInterval(s.timer);
    s.speech?.abort();
    if (s.recorder.state !== 'inactive') s.recorder.stop();
    s.stream.getTracks().forEach((t) => t.stop());
  }

  const MIC_ERRORS = {
    NotFoundError: '找不到麥克風。接上麥克風後再按一次錄音。',
    NotReadableError: '麥克風打不開，可能正被其他程式使用。關掉那個程式後再試。',
    AbortError: '麥克風打不開，請再試一次。'
  };
  const openMicSettings = () => chrome.tabs.create({ url: 'chrome://settings/content/siteDetails?site=' + encodeURIComponent(location.origin + '/') });
  async function micProblem(e) {
    const state = await navigator.permissions.query({ name: 'microphone' }).then((p) => p.state, () => '');
    if (e.name !== 'NotAllowedError' && e.name !== 'SecurityError') status(MIC_ERRORS[e.name] || '無法使用麥克風，請再試一次。', true);
    else if (/system/i.test(e.message)) status(/Mac/.test(navigator.userAgent)
      ? 'macOS 不允許 Chrome 使用麥克風：到「系統設定 → 隱私權與安全性 → 麥克風」允許 Chrome，然後重新啟動 Chrome。'
      : 'Windows 不允許 Chrome 使用麥克風：到「設定 → 隱私權與安全性 → 麥克風」開啟。', true);
    else if (state === 'denied') status('麥克風被封鎖，請在 Chrome 設定改成允許。', true, ['開啟設定', openMicSettings]);
    else status('沒有允許麥克風。再按一次錄音，並選「允許」。', true);
  }

  async function record() {
    if (phase === 'recording') { finish(); return; }
    if (phase !== 'idle' || !cur) return;
    if (cfg.practiceSpeech === 'ask') { halt(); status(''); $('consent').hidden = false; $('consent').scrollIntoView({ block: 'nearest' }); $('withSpeech').focus(); return; }
    halt();
    tell('stop'); // 影片如果在播也停下，免得錄進去
    phase = 'asking';
    status('等待麥克風權限…');
    render();
    const mine = gen;
    let stream;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'NotFoundError');
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      if (mine !== gen) return;
      phase = 'idle';
      await micProblem(e);
      render();
      return;
    }
    if (mine !== gen) { stream.getTracks().forEach((t) => t.stop()); return; }
    discard();
    renderSentence();
    const track = stream.getAudioTracks()[0];
    const chunks = [];
    const recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const s = session = { stream, recorder, chunks, speech: cfg.practiceSpeech === 'on' ? listen(track) : null, started: Date.now() };
    track.onended = () => { if (session === s) finish('麥克風中斷了，保留已經錄到的部分。'); };
    recorder.start();
    phase = 'recording';
    status('錄音中');
    const tickClock = () => {
      const sec = Math.floor((Date.now() - s.started) / 1000);
      $('rec').textContent = `停止 ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
      if (sec >= MAX_SECONDS) finish(`錄滿 ${MAX_SECONDS} 秒，自動停止。`);
    };
    s.timer = setInterval(tickClock, 250);
    render();
    tickClock();
  }

  // 語音辨識和錄音用同一條音軌（Chrome 135 起 start() 收音軌；更舊的版本會忽略參數、自己開麥克風）
  function listen(track) {
    const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
    const s = { text: '', error: '', stop() {}, abort() {}, ended: Promise.resolve() };
    if (!Recognition) { s.error = 'unsupported'; return s; }
    const r = new Recognition();
    r.lang = 'en-US';
    r.continuous = true;
    r.interimResults = true;
    s.ended = new Promise((resolve) => { r.onend = resolve; });
    r.onresult = (e) => {
      s.text = [...e.results].map((x) => x[0].transcript.trim()).filter(Boolean).join(' ');
      if (session?.speech === s && phase === 'recording') status(s.text);
    };
    r.onerror = (e) => { if (e.error !== 'aborted') s.error = e.error; };
    s.stop = () => { try { r.stop(); } catch (e) { /* 已經停了 */ } };
    s.abort = () => { try { r.abort(); } catch (e) { /* 已經停了 */ } };
    try { r.start(track); } catch (e) { s.error = 'start'; s.ended = Promise.resolve(); }
    return s;
  }
  const SPEECH_ERRORS = {
    network: '語音辨識連不上網路；錄音還在，可以自己聽。',
    'not-allowed': 'Chrome 不允許語音辨識；錄音還在，可以自己聽。',
    'service-not-allowed': 'Chrome 不允許語音辨識；錄音還在，可以自己聽。',
    'audio-capture': '語音辨識收不到麥克風的聲音；錄音還在，可以自己聽。',
    'language-not-supported': '這個瀏覽器的語音辨識不支援英文；錄音還在，可以自己聽。',
    unsupported: '這個瀏覽器沒有語音辨識；錄音還在，可以自己聽。',
    start: '語音辨識無法啟動；錄音還在，可以自己聽。',
    timeout: '語音辨識沒有回應；錄音還在，可以自己聽，或再錄一次。',
    '': '沒有聽到說話的聲音，靠近麥克風再錄一次。'
  };

  async function finish(note = '') {
    const s = session;
    if (!s || phase !== 'recording') return;
    const mine = gen;
    phase = 'working';
    clearInterval(s.timer);
    status(s.speech ? '辨識中…' : '');
    render();
    await new Promise((resolve) => {
      if (s.recorder.state === 'inactive') { resolve(); return; }
      s.recorder.onstop = resolve;
      s.recorder.stop();
    });
    if (s.speech) {
      s.speech.stop();
      const late = await Promise.race([s.speech.ended.then(() => false), new Promise((r) => setTimeout(r, RESULT_WAIT_MS, true))]);
      if (late && !s.speech.text) s.speech.error ||= 'timeout';
      s.speech.abort();
    }
    s.stream.getTracks().forEach((t) => t.stop()); // 放掉麥克風，分頁上的錄音標示才會消失
    if (session === s) session = null;
    if (mine !== gen) return;
    phase = 'idle';
    const blob = new Blob(s.chunks, { type: s.recorder.mimeType });
    if (!blob.size) { status('沒有錄到聲音，請再試一次。', true); render(); return; }
    const heard = s.speech?.text || '';
    take = { url: URL.createObjectURL(blob), heard, result: heard ? compare(cur.text, heard) : null };
    tell('take'); // 錄到一次：記進練習紀錄
    if (heard) status(note, Boolean(note));
    else if (s.speech) status(note || SPEECH_ERRORS[s.speech.error === 'no-speech' ? '' : s.speech.error] || '語音辨識失敗；錄音還在，可以自己聽。', true);
    else status(note, Boolean(note));
    renderSentence();
    render();
  }

  // ---------- Claude 回饋：只送原句和辨識出的文字 ----------
  async function askClaude() {
    if (!take?.result) return;
    const mine = gen, t = take;
    $('ask').disabled = true;
    $('feedback').hidden = false;
    $('feedback').replaceChildren('Claude 正在看…');
    const reveal = () => setTimeout(() => $('feedback').scrollIntoView({ block: 'nearest' }), 150); // 等框架長高再捲
    reveal();
    const sentence = cur.text.replace(/\[[^\][]{1,40}\]/g, ' ').replace(/\s+/g, ' ').trim();
    const r = await chrome.runtime.sendMessage({ type: 'speaking.feedback', sentence, heard: t.heard }).catch(() => null);
    $('ask').disabled = false;
    if (mine !== gen || take !== t) return;
    if (!r?.ok) {
      const box = el('p', '', '拿不到 Claude 的建議：' + (r?.error || '背景程式沒有回應'));
      $('feedback').replaceChildren(box);
      if (r?.code === 'host_missing') $('feedback').append(Object.assign(el('button', '', '開啟設定頁'), { type: 'button', onclick: () => chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') }) }));
      reveal();
      return;
    }
    const { missed, tips } = r.feedback;
    const list = el('ul');
    list.append(...tips.map((x) => el('li', '', x)));
    $('feedback').replaceChildren(el('p', '', missed), tips.length ? list : '');
    $('ask').hidden = true; // 同一次錄音不必再問
    reveal();
  }

  // ---------- 操作 ----------
  const go = (d) => { if (phase === 'idle' && (d < 0 ? cur?.prev : cur?.next)) { halt(); tell('go', { d }); } };
  const exit = () => { gen++; release(); discard(); tell('exit'); };
  for (let n = 1; n <= 5; n++) $('repeat').append(new Option(`播 ${n} 次`, n));
  $('prev').onclick = () => go(-1);
  $('next').onclick = () => go(1);
  $('play').onclick = playOriginal;
  $('rate').onclick = () => { save('practiceRate', cfg.practiceRate === 1 ? 0.75 : 1); if (playing === 'original') { halt(); playOriginal(); } render(); };
  $('repeat').onchange = () => save('practiceRepeat', Number($('repeat').value));
  $('rec').onclick = record;
  $('mine').onclick = () => playMine();
  $('both').onclick = playBoth;
  $('ask').onclick = askClaude;
  $('exit').onclick = exit;
  $('speech').onchange = () => save('practiceSpeech', $('speech').value);
  const choose = (value) => { save('practiceSpeech', value); $('consent').hidden = true; $('rec').focus(); record(); };
  $('withSpeech').onclick = () => choose('on');
  $('onlyRecord').onclick = () => choose('off');
  $('cancel').onclick = () => { $('consent').hidden = true; $('rec').focus(); };
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    if (e.key === 'Escape') { e.preventDefault(); if ($('consent').hidden) exit(); else $('cancel').click(); return; }
    if (e.target.matches('select')) return;
    const press = { r: 'rec', p: 'play', m: 'mine', b: 'both', ArrowLeft: 'prev', ArrowRight: 'next' }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); exit(); } // 同一個快捷鍵開關
    else if (press && !e.shiftKey) { e.preventDefault(); $(press).click(); }
  });

  // ---------- 和內容腳本連線 ----------
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (sender.id !== chrome.runtime.id) return;
    // 影片頁用廣播，要認分頁；單字庫頁面（句型練習的「念出來」）是指名送到這個分頁，擴充功能頁面送的沒有 sender.tab
    if (sender.tab ? sender.tab.id !== tabId : !sender.url?.startsWith(chrome.runtime.getURL('bank.html'))) return;
    if (msg?.type === 'practice.show') show(msg);
    else if (msg?.type === 'practice.zh') $('zh').textContent = msg.zh;
    else if (msg?.type === 'practice.played') played(msg);
  });
  addEventListener('pagehide', () => { release(); discard(); });
  new ResizeObserver(() => tell('height', { h: Math.ceil(document.body.getBoundingClientRect().height) })).observe(document.body);
  Promise.all([chrome.tabs.getCurrent(), chrome.storage.sync.get(KEYS)]).then(([tab, saved]) => {
    cfg = { practiceRepeat: Math.min(5, Math.max(1, Math.round(saved.practiceRepeat) || 1)), practiceRate: saved.practiceRate === 0.75 ? 0.75 : 1,
      practiceSpeech: ['on', 'off'].includes(saved.practiceSpeech) ? saved.practiceSpeech : 'ask' };
    tabId = tab?.id ?? null;
    render();
    tell('ready');
    tell('height', { h: Math.ceil(document.body.getBoundingClientRect().height) });
  });
})();
