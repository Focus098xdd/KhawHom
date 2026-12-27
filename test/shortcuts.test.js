import assert from 'node:assert/strict';
import test from 'node:test';
import { ShortcutMatcher } from '../src/main/shortcuts.js';

function matcher(trigger, extra = {}) {
  const fired = [];
  const timers = [];
  const m = new ShortcutMatcher({
    bindings: [{ action: 'x', trigger, ...extra }], onAction: (_, phase, gap) => fired.push(gap === undefined ? phase : gap),
    setTimer: (fn) => { const t = { fn }; timers.push(t); return t; }, clearTimer: (t) => { t.fn = () => {}; },
  });
  const tap = (at, key = trigger.key) => { m.key('down', key, at); m.key('up', key, at + 10); };
  return { m, fired, tap, elapse: () => timers.splice(0).forEach((t) => t.fn()) };
}
const pause = { type: 'double-tap', key: 'MediaPlayPause', windowMs: 450, bounceMs: 40 };

test('two taps inside the window fire once and report the gap', () => {
  const { tap, fired } = matcher(pause);
  tap(1000); tap(1300);
  assert.deepEqual(fired, [300]);
});

test('a single tap, or taps too far apart, do nothing', () => {
  const { tap, fired } = matcher(pause);
  tap(1000); tap(1451); tap(2000);
  assert.deepEqual(fired, []);
});

test('window edges: exactly 450 ms fires, and a late tap starts a new pair', () => {
  const { tap, fired } = matcher(pause);
  tap(0); tap(450); tap(5000); tap(5600); tap(5900);
  assert.deepEqual(fired, [450, 300]);
});

test('switch bounce is ignored without losing the real second tap', () => {
  const { tap, fired } = matcher(pause);
  tap(1000); tap(1015); tap(1250);
  assert.deepEqual(fired, [250]);
});

test('holding the key auto-repeats and must not count as a double tap', () => {
  const { m, fired } = matcher(pause);
  for (let at = 0; at < 1000; at += 33) m.key('down', 'MediaPlayPause', at);
  m.key('up', 'MediaPlayPause', 1000);
  assert.deepEqual(fired, []);
});

test('triple tap fires once, four taps fire twice', () => {
  const a = matcher(pause);
  a.tap(0); a.tap(200); a.tap(400);
  assert.equal(a.fired.length, 1);
  a.tap(600);
  assert.equal(a.fired.length, 2);
});

test('another key between the taps cancels the gesture', () => {
  const { tap, fired } = matcher(pause);
  tap(0); tap(100, 'A'); tap(200);
  assert.deepEqual(fired, []);
});

test('the window is configurable and disabled bindings stay silent', () => {
  const slow = matcher({ ...pause, windowMs: 900 });
  slow.tap(0); slow.tap(800);
  assert.equal(slow.fired.length, 1);
  const off = matcher(pause, { enabled: false });
  off.tap(0); off.tap(200);
  assert.deepEqual(off.fired, []);
});

test('hold starts after the delay and ends on release', () => {
  const { m, fired, elapse } = matcher({ type: 'hold', key: 'CtrlRight' });
  m.key('down', 'CtrlRight', 0); elapse(); m.key('down', 'CtrlRight', 400); m.key('up', 'CtrlRight', 900);
  assert.deepEqual(fired, ['start', 'end']);
});

test('a quick tap or a key combo is not a hold', () => {
  const { m, tap, fired, elapse } = matcher({ type: 'hold', key: 'CtrlRight' });
  tap(0); elapse();
  m.key('down', 'CtrlRight', 100); m.key('down', 'C', 150); elapse(); m.key('up', 'CtrlRight', 300);
  assert.deepEqual(fired, []);
});

test('dispose during a hold closes it, so the microphone cannot stay open', () => {
  const { m, fired, elapse } = matcher({ type: 'hold', key: 'CtrlRight' });
  m.key('down', 'CtrlRight', 0); elapse(); m.dispose();
  assert.deepEqual(fired, ['start', 'end']);
});
