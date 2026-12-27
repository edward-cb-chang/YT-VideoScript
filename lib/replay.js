// A single sentence may own playback at a time. Release the old rate on every exit.
(function (root, factory) {
  if (typeof module === 'object') module.exports = factory;
  else root.createSentenceReplay = factory;
})(globalThis, function () {
  let cancel = null;
  function stop() { cancel?.(); }
  // done(true)：播到句尾；done(false)：中途停掉（使用者暫停、拖動、換句）
  function play(video, start, end, rate = 1, fail = () => {}, done = () => {}) {
    stop();
    if (!video || !Number.isFinite(start) || start < 0) return fail();
    const previous = video.playbackRate;
    const limit = end > start ? end : start + 5;
    const events = new AbortController();
    const listen = (type,fn) => video.addEventListener(type,fn,{signal:events.signal});
    let timer;
    const finish = () => settle(false);
    function settle(completed) {
      if (cancel !== finish) return;
      cancel = null;
      events.abort();
      clearInterval(timer);
      if (video.playbackRate === rate) video.playbackRate = previous;
      if (completed) video.pause();
      done(completed);
    }
    cancel = finish;
    function check() {
      if (!video.isConnected || video.closest('.ad-showing')) { finish(); return; }
      if (video.seeking) return;
      if (video.currentTime >= limit - 0.045) {
        settle(true);
      }
    }
    function error() {
      if (cancel === finish) { finish(); fail(); }
    }
    function begin() {
      if (cancel !== finish) return;
      try {
        video.currentTime = start;
        video.playbackRate = rate;
        listen('timeupdate',check);
        listen('ended',() => settle(true));
        listen('emptied',finish);
        listen('pause',() => { if (video.paused) finish(); });
        listen('seeking',() => {
          if (video.currentTime < start - 0.2 || video.currentTime > limit + 0.2) finish();
        });
        timer = setInterval(check,35);
        video.play().catch(error);
      } catch { error(); }
    }
    listen('error',error);
    if (video.readyState >= 1) begin();
    else listen('loadedmetadata',begin);
  }
  return { stop, play, get active() { return !!cancel; } };
});
