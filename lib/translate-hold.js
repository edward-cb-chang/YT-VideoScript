// 等 AI 譯文：開影片或跳到還沒翻譯的地方，先暫停；譯文到了續播。只管「什麼時候停、什麼時候放」，畫面由 content.js 畫。
// status()：'ready' 這裡的譯文都有了（或不會有了）｜'waiting' 還沒到｜'unknown' 還看不出來｜
//           'blocked' 暫時不管（廣告）｜'off' 這種情況不等（沒開、不是 AI 翻譯、直播、跟讀…）
// 規矩：只停「正在播」的影片，只續播「自己停的」影片；每次 arm 最多停一次，中途不會再停。
(function (root, factory) {
  if (typeof module === 'object') module.exports = factory;
  else root.createTranslateHold = factory;
})(globalThis, function ({ video, status, resume, changed = () => {}, delay = 600, limit = 8000, timers = globalThis, now = () => Date.now() }) {
  let armedUntil = 0;              // 0 = 沒在看；過了時間就算了，不讓它在播到一半時才停下來
  let held = null, heldUntil = 0;  // 被這裡暫停的影片
  let heldAt = 0, repeats = 0;
  let graceTimer = null, limitTimer = null;

  function stopGrace() {
    if (graceTimer !== null) timers.clearTimeout(graceTimer);
    graceTimer = null;
  }
  function disarm() { armedUntil = 0; stopGrace(); }
  function release(play) {
    const v = held;
    if (!v) return;
    held = null;
    timers.clearTimeout(limitTimer);
    changed(false);
    if (play && v.isConnected && v.paused) resume(v);
  }
  function startLimit() {
    timers.clearTimeout(limitTimer);
    heldUntil = now() + limit;
    limitTimer = timers.setTimeout(() => release(true), limit);
  }
  // 還在緩衝的不算正在播：那時暫停會打斷 YouTube 自己的 play()
  const playing = (v) => Boolean(v) && !v.paused && !(v.readyState < 3);
  // 很快就到的譯文不要讓影片停一下又播：先等 delay，到時還缺才停
  function pauseSoon() {
    if (graceTimer !== null) return;
    graceTimer = timers.setTimeout(() => {
      graceTimer = null;
      const v = video();
      if (!armedUntil || held || !playing(v) || status() !== 'waiting') return;
      disarm();
      held = v;
      heldAt = now();
      repeats = 0;
      v.pause();
      startLimit();
      changed(true);
    }, delay);
  }
  function check() {
    if (!held && !armedUntil) return;
    if (held && !held.isConnected) { release(false); return; }
    const state = status();
    if (held) {
      if (state === 'ready' || state === 'off') release(true);
      else if (state === 'blocked') { release(true); armedUntil = now() + limit; } // 廣告照播，播完再看一次
      return;
    }
    if (state === 'blocked') { stopGrace(); armedUntil = now() + limit; return; }
    if (now() > armedUntil || state === 'ready' || state === 'off') { disarm(); return; }
    const v = video();
    if (state !== 'waiting' || !playing(v)) { stopGrace(); return; }
    pauseSoon();
  }

  return {
    // 換了影片、或使用者跳到別處
    arm() {
      if (held) startLimit();      // 停著的時候又跳：新的位置重新算時間
      else { stopGrace(); armedUntil = now() + limit; }
      check();
    },
    check,
    // 影片動起來了。使用者按的（byUser）：放手，這次不再停。
    // 剛停下的一秒內、又沒有人按：是播放器自己補叫的 play()（開影片時 YouTube 會連叫好幾次），再停一次
    played(byUser) {
      if (!byUser && held && !held.paused && now() - heldAt < 1000 && repeats < 3) { repeats++; held.pause(); return; }
      release(false);
      disarm();
    },
    // 學習卡、挑字、跟讀接手這支暫停中的影片，之後由它們負責續播
    take() { const v = held; release(false); disarm(); return v; },
    // 翻譯在 ms 之後才會再試（被限流）：等不到就別等了
    retryIn(ms) { if (ms > (held ? heldUntil - now() : limit)) { release(true); disarm(); } },
    cancel(play) { release(play); disarm(); },
    get holding() { return held !== null; }
  };
});
