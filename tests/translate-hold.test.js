const test = require('node:test');
const assert = require('node:assert/strict');
const createTranslateHold = require('../lib/translate-hold.js');

// 假時鐘和假影片：state 隨時可以改，tick(ms) 讓時間走
function setup(state = 'waiting') {
  let now = 1000, seq = 0;
  const due = new Map();
  const timers = {
    setTimeout: (fn, ms) => { due.set(++seq, { at: now + ms, fn }); return seq; },
    clearTimeout: (id) => { due.delete(id); }
  };
  const video = { paused: false, isConnected: true, pauses: 0, pause() { this.paused = true; this.pauses++; } };
  const log = { resumed: 0, changed: [] };
  const box = { state, video, log };
  box.hold = createTranslateHold({ video: () => box.video, status: () => box.state, timers, now: () => now,
    resume: (v) => { v.paused = false; log.resumed++; }, changed: (on) => log.changed.push(on) });
  box.tick = (ms) => {
    const end = now + ms;
    for (;;) {
      const next = [...due.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      due.delete(next[0]); now = next[1].at; next[1].fn();
    }
    now = end;
  };
  // 之後每 250 ms check 一次，和實際的 timeupdate／tick 一樣
  box.run = (ms) => { for (let t = 0; t < ms; t += 250) { box.tick(250); box.hold.check(); } };
  return box;
}
const held = () => { const x = setup(); x.hold.arm(); x.tick(600); assert.equal(x.video.paused, true); return x; };

test('缺譯文：過了緩衝時間才暫停，到了自動續播', () => {
  const x = setup();
  x.hold.arm();
  x.tick(599);
  assert.equal(x.video.paused, false);
  x.tick(1);
  assert.equal(x.video.paused, true);
  assert.equal(x.hold.holding, true);
  x.state = 'ready'; x.hold.check();
  assert.equal(x.video.paused, false);
  assert.equal(x.log.resumed, 1);
  assert.deepEqual(x.log.changed, [true, false]);
});

test('很快就到的譯文不暫停', () => {
  const x = setup();
  x.hold.arm();
  x.tick(400);
  x.state = 'ready'; x.hold.check();
  x.tick(2000);
  assert.equal(x.video.pauses, 0);
});

test('已經翻好的影片完全不暫停，之後缺譯文也不在播到一半時停', () => {
  const x = setup('ready');
  x.hold.arm();
  x.state = 'waiting';
  x.run(5000);
  assert.equal(x.video.pauses, 0);
});

test('最多等 8 秒就續播，之後不再停', () => {
  const x = held();
  x.tick(7999);
  assert.equal(x.video.paused, true);
  x.tick(1);
  assert.equal(x.video.paused, false);
  x.run(10000);
  assert.equal(x.video.pauses, 1);
});

test('使用者按播放：立刻放手，這次不再停', () => {
  const x = held();
  x.video.paused = false; x.hold.played(true);
  x.run(5000);
  assert.equal(x.video.pauses, 1);
  assert.equal(x.log.resumed, 0);
  assert.equal(x.hold.holding, false);
});

test('還沒停之前使用者按播放：也不再停', () => {
  const x = setup();
  x.video.paused = true;
  x.hold.arm();
  x.video.paused = false; x.hold.played(true);
  x.run(5000);
  assert.equal(x.video.pauses, 0);
});

test('還在緩衝的影片先不停，播起來才停', () => {
  const x = setup();
  x.video.readyState = 1;
  x.hold.arm();
  x.run(2000);
  assert.equal(x.video.pauses, 0);
  x.video.readyState = 4;
  x.run(1000);
  assert.equal(x.video.pauses, 1);
});

test('剛停下就被播放器自己叫起來：再停一次；過了一秒或超過三次就放手', () => {
  const x = held();
  x.video.paused = false; x.hold.played(false);
  assert.equal(x.video.paused, true);
  assert.equal(x.hold.holding, true);
  x.tick(1000);
  x.video.paused = false; x.hold.played(false);
  assert.equal(x.video.paused, false);
  assert.equal(x.hold.holding, false);
  const y = held();
  for (let i = 0; i < 4; i++) { y.video.paused = false; y.hold.played(false); }
  assert.equal(y.video.paused, false);
});

test('原本就暫停的影片：不停也不自動播', () => {
  const x = setup();
  x.video.paused = true;
  x.hold.arm();
  x.run(3000);
  x.state = 'ready'; x.hold.check();
  assert.equal(x.video.pauses, 0);
  assert.equal(x.log.resumed, 0);
});

test('不該等的情況（沒開、非 AI、直播…）不暫停；停著時變成這樣就續播', () => {
  const x = setup('off');
  x.hold.arm();
  x.run(3000);
  assert.equal(x.video.pauses, 0);
  const y = held();
  y.state = 'off'; y.hold.check();
  assert.equal(y.video.paused, false);
});

test('廣告：不停廣告，播完才看要不要等', () => {
  const x = setup('blocked');
  x.hold.arm();
  x.run(30000);
  assert.equal(x.video.pauses, 0);
  x.state = 'waiting'; x.hold.check(); x.tick(600);
  assert.equal(x.video.pauses, 1);
});

test('停著時插進廣告：放掉讓廣告播，播完還缺就再等', () => {
  const x = held();
  x.state = 'blocked'; x.hold.check();
  assert.equal(x.video.paused, false);
  x.state = 'waiting'; x.hold.check(); x.tick(600);
  assert.equal(x.video.pauses, 2);
});

test('看不出來的時候不停；停著時看不出來就繼續等', () => {
  const x = setup('unknown');
  x.hold.arm();
  x.run(3000);
  assert.equal(x.video.pauses, 0);
  const y = held();
  y.state = 'unknown'; y.hold.check();
  assert.equal(y.video.paused, true);
});

test('太久看不出來就算了，不在播到一半時突然停', () => {
  const x = setup('unknown');
  x.hold.arm();
  x.run(9000);
  x.state = 'waiting';
  x.run(3000);
  assert.equal(x.video.pauses, 0);
});

test('停著時又跳到別處：重新算 8 秒', () => {
  const x = held();
  x.tick(6000);
  x.hold.arm();
  x.tick(6000);
  assert.equal(x.video.paused, true);
  x.tick(2000);
  assert.equal(x.video.paused, false);
});

test('學習卡等接手：回傳那支影片，不自動續播', () => {
  const x = held();
  assert.equal(x.hold.take(), x.video);
  x.state = 'ready'; x.run(10000);
  assert.equal(x.video.paused, true);
  assert.equal(x.log.resumed, 0);
  assert.equal(setup().hold.take(), null);
});

test('被限流且很久才會重試：不等了', () => {
  const x = held();
  x.hold.retryIn(3000);
  assert.equal(x.video.paused, true);
  x.hold.retryIn(20000);
  assert.equal(x.video.paused, false);
  const y = setup();
  y.hold.arm(); y.hold.retryIn(20000); y.run(3000);
  assert.equal(y.video.pauses, 0);
});

test('取消：可以選擇要不要續播；影片元素被換掉就放手', () => {
  const x = held();
  x.hold.cancel(false);
  assert.equal(x.video.paused, true);
  const y = held();
  y.hold.cancel(true);
  assert.equal(y.video.paused, false);
  const z = held();
  z.video.isConnected = false; z.hold.check();
  assert.equal(z.hold.holding, false);
  assert.equal(z.log.resumed, 0);
});
