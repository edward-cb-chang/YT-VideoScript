// 播一句：播完與中途停掉要分得出來（跟讀靠它決定「換你念」）
const test = require('node:test');
const assert = require('node:assert/strict');
const createReplay = require('../lib/replay.js');

class Video extends EventTarget {
  constructor() { super(); Object.assign(this, { currentTime: 0, playbackRate: 1, readyState: 4, paused: true, isConnected: true, seeking: false }); }
  closest() { return null; }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { if (this.paused) return; this.paused = true; this.dispatchEvent(new Event('pause')); }
}

test('播到句尾：暫停、還原速度，回報 true 一次', () => {
  const v = new Video(), done = [], r = createReplay();
  r.play(v, 2, 4, 0.75, () => done.push('fail'), (x) => done.push(x));
  assert.deepEqual([v.currentTime, v.playbackRate, r.active], [2, 0.75, true]);
  v.currentTime = 4; v.dispatchEvent(new Event('timeupdate'));
  assert.deepEqual([v.paused, v.playbackRate, r.active, done], [true, 1, false, [true]]);
});

test('使用者暫停、停止、換一句：回報 false，不當成播完', () => {
  const v = new Video(), done = [], r = createReplay();
  r.play(v, 2, 4, 1, undefined, (x) => done.push('a' + x)); v.pause();
  r.play(v, 2, 4, 1, undefined, (x) => done.push('b' + x)); r.stop();
  r.play(v, 2, 4, 1, undefined, (x) => done.push('c' + x));
  r.play(v, 5, 6, 1, undefined, (x) => done.push('d' + x)); r.stop();
  assert.deepEqual(done, ['afalse', 'bfalse', 'cfalse', 'dfalse']);
});
