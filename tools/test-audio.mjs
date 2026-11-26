// Audio DSP regression tests (Node, no browser): node --test tools/test-audio.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { VehicleAcoustics } from '../src/acoustics.js';
import { listener } from '../src/cameras.js';
import { createCar } from '../src/physics.js';
import { impulse } from '../src/reverb.js';
import { createEngine } from './engine-bench.mjs';

// A point given in the car's own frame (m right, up, forward of its centre), in world space.
function onCar(car, right, up, forward) {
  const sin = Math.sin(car.heading), cos = Math.cos(car.heading);
  return [car.x + right * cos + forward * sin, car.y + up, car.z - right * sin + forward * cos];
}

test('sounds come from where their sources are, seen from the camera', () => {
  const car = createCar(200);
  const chase = listener({ eye: onCar(car, 0, 1.6, -6), target: onCar(car, 0, .5, 0) });
  const behind = new VehicleAcoustics().sample(car, chase, 1 / 60, 0);
  assert.ok(behind.tail.at[2] > 3 && behind.tail.at[1] < 0, 'exhaust ahead of and below the camera');
  assert.ok(behind.tail.pan > 0 && behind.tail.pan < .2, `exhaust a little right (${behind.tail.pan})`);
  assert.ok(behind.tires[0].pan < 0 && behind.tires[1].pan > 0, 'left wheels left, right wheels right');
  assert.ok(Math.abs(behind.tires[0].pan) < .3, 'from 6 m back the wheels are not hard-panned');
  // The car turned 40 degrees to the right under the same camera: its tail swings left.
  const turned = { ...car, heading: car.heading + .7 };
  const yawed = new VehicleAcoustics().sample(turned, chase, 1 / 60, 0);
  assert.ok(yawed.tail.pan < behind.tail.pan - .15, `tail swings across (${behind.tail.pan} to ${yawed.tail.pan})`);
  // From the driver's seat: engine ahead, exhaust and rear-right wheel behind, that wheel right.
  const seat = onCar(car, -.36, .65, -.3);
  const cockpit = listener({ eye: seat, target: onCar(car, -.36, .6, 10) });
  const inside = new VehicleAcoustics().sample(car, cockpit, 1 / 60, 0, { cockpit: true });
  assert.ok(inside.bay.at[2] > .8, 'engine in front');
  assert.ok(inside.tail.at[2] < -1, 'exhaust behind');
  assert.ok(inside.tires[3].at[2] < 0 && inside.tires[3].pan > .3, 'rear-right wheel behind and to the right');
  assert.ok(inside.tires[0].pan < 0, 'front-left wheel to the left');
});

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

test('snow contact worklet: silent off snow, bounded and cheap on it, louder with tread speed', async () => {
  const { contactWorkletSource } = await import('../src/contact-voice.js');
  let Processor;
  const scope = { sampleRate: rate, AudioWorkletProcessor: class {}, registerProcessor: (name, type) => { Processor = type; } };
  new Function(...Object.keys(scope), contactWorkletSource())(...Object.values(scope));
  const run = (values, seconds = 2) => {
    const node = new Processor(), params = {};
    for (const d of Processor.parameterDescriptors) params[d.name] = new Float32Array([values[d.name[0]] ?? 0]);
    const out = [];
    const started = process.hrtime.bigint();
    for (let b = 0; b < seconds * rate / 128; b++) {
      const channels = [[0, 1, 2, 3].map(() => new Float32Array(128))];
      node.process([], channels, params);
      out.push(...channels[0][0]);
    }
    return { samples: out, ms: Number(process.hrtime.bigint() - started) / 1e6 / (seconds * rate / 128) };
  };
  assert.ok(run({}).samples.every(v => v === 0), 'off snow it is silent');
  const slow = run({ c: .4, s: .4, r: .3, v: 6 }), fast = run({ c: .4, s: .4, r: .3, v: 30 });
  for (const { samples } of [slow, fast]) {
    assert.ok(samples.every(Number.isFinite), 'finite');
    assert.ok(samples.every(v => Math.abs(v) <= 1.25), 'saturated below 1.25');
  }
  // Inside the worklet tread speed sets the impact rate; the level law lives in acoustics.js.
  const sprayAt = v => level(run({ s: .4, v }).samples);
  assert.ok(sprayAt(30) - sprayAt(3) > 2, 'spray impact rate rises with tread speed');
  assert.ok(fast.ms < (128 / rate * 1000) * .05, `under 5% of the audio thread (${fast.ms.toFixed(3)} ms/block)`);
});
