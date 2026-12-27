import assert from 'node:assert/strict';
import test from 'node:test';
import { Vad } from '../../ui/vad.js';

const feed = (vad, db, ms, boost) => { const out = []; for (let t = 0; t < ms; t += 20) { const e = vad.push(db + (t % 40 ? 1 : -1), 20, boost); if (e) out.push(e); } return out; };

test('VAD: silence is quiet, speech starts, a pause ends it', () => {
  const vad = new Vad();
  assert.deepEqual(feed(vad, -65, 1000), []);
  assert.deepEqual(feed(vad, -25, 800), ['start']);
  assert.deepEqual(feed(vad, -65, 500), [], 'a short pause does not cut the sentence');
  assert.deepEqual(feed(vad, -65, 500), ['end']);
});

test('VAD: clicks are ignored and a noisy fan does not hold the mic open', () => {
  const vad = new Vad();
  assert.deepEqual(feed(vad, -20, 60), []);
  assert.ok(feed(vad, -40, 8000).includes('end'), 'steady noise becomes the floor');
  assert.deepEqual(feed(vad, -40, 3000), []);
  assert.deepEqual(feed(vad, -18, 400), ['start'], 'speech over the fan still works');
});

test('VAD: while speaking, playback echo needs to beat the barge-in margin', () => {
  const vad = new Vad();
  assert.deepEqual(feed(vad, -42, 600, 10), []);
  assert.deepEqual(feed(vad, -20, 300, 10), ['start']);
});
