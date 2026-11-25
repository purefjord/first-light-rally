// Audio DSP regression tests (Node, no browser): node --test tools/test-audio.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { impulse } from '../src/reverb.js';
import { createEngine } from './engine-bench.mjs';

const rate = 48000;
const level = samples => 10 * Math.log10(samples.reduce((sum, v) => sum + v * v, 0) / samples.length + 1e-30);

test('engine stays finite, bounded and cheap through a full pull, lift and anti-lag', () => {
  const lab = createEngine(rate);
  const started = process.hrtime.bigint();
  const { tail, bay } = lab.render(8, t => ({ rpm: 900 + 6800 * Math.min(1, t / 5), load: t < 5 ? 1 : -1,
    boost: t < 5 ? Math.min(1, t / 3) : .5, antilag: t < 5 ? 0 : 1 }));
  const msPerBlock = Number(process.hrtime.bigint() - started) / 1e6 / (tail.length / 128);
  for (const channel of [tail, bay]) {
    assert.ok(channel.every(Number.isFinite), 'no NaN or Infinity');
    assert.ok(channel.every(v => Math.abs(v) < 6), 'no runaway feedback in the waveguides');
    const mean = channel.reduce((a, b) => a + b, 0) / channel.length;
    assert.ok(Math.abs(mean) < .01, 'no DC offset');
  }
  assert.ok(msPerBlock < (128 / rate * 1000) * .1, `worklet under 10% of the audio thread (${msPerBlock.toFixed(3)} ms/block)`);
});

test('engine is louder under load than on the overrun, and idles quietly', () => {
  const at = params => level(createEngine(rate).render(1.5, params).tail.slice(rate));
  const pull = at({ rpm: 5000, load: 1, boost: .8 });
  const coast = at({ rpm: 5000, load: -1 });
  const idle = at({ rpm: 950, load: 0 });
  assert.ok(pull - coast > 6, `load vs overrun ${(pull - coast).toFixed(1)} dB`);
  assert.ok(pull - idle > 8, `pull vs idle ${(pull - idle).toFixed(1)} dB`);
});

test('generated spaces: gallery T30 near 0.95 s with highs decaying faster; valley echoes arrive late', () => {
  const [left] = impulse('gallery', rate);
  const t30 = (signal, smooth) => {
    // Schroeder backward integration of a one-pole-filtered response (band split by smoothing).
    const x = new Float64Array(signal.length);
    let y = 0;
    for (let i = 0; i < signal.length; i++) { y = smooth * y + (1 - smooth) * signal[i]; x[i] = smooth ? y : signal[i] - y; }
    const energy = new Float64Array(x.length);
    let sum = 0;
    for (let i = x.length - 1; i >= 0; i--) { sum += x[i] * x[i]; energy[i] = sum; }
    const db = i => 10 * Math.log10(energy[i] / energy[0]);
    const find = target => { let i = 0; while (i < x.length - 1 && db(i) > target) i++; return i / rate; };
    return 2 * (find(-35) - find(-5));
  };
  const low = t30(left, .98), broadband = t30(left, 0);
  assert.ok(low > .75 && low < 1.2, `low-band T30 ${low.toFixed(2)} s`);
  assert.ok(broadband <= low + .05, 'high frequencies do not outlast the lows');
  const [valley] = impulse('valley', rate);
  const first = valley.findIndex(v => Math.abs(v) > 1e-4) / rate;
  assert.ok(first > .15 && first < .25, `first rock-face echo at ${first.toFixed(3)} s`);
});
