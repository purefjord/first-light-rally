// Records the fixed-step QA run as a 60 Hz pose trace for tools/audio-lab.py.
//   node tools/audio-trace.mjs OUT.json [dry|wet|wide] [--from S] [--seconds N] [--flat]
// --flat: the QA driver steers, but the throttle is flat out wherever it is not braking and it
// brakes harder: full-throttle pulls through the gears and hard lifts, as a player drives.
// --excursion S0:S1:M: between stage metres S0 and S1, run M metres off the QA line (ramped in
// and out over 25 m), e.g. 4.9 puts the right-hand wheels in the snow beyond the tarmac.
// Each frame carries the fields src/acoustics.js reads, plus a chase-camera listener.
import { writeFileSync } from 'node:fs';
import { sample } from '../src/course.js';
import { STEP, createCar, stepCar } from '../src/physics.js';
import { checkGate, copyPose, newAttempt } from '../src/run.js';
import { drive } from './qa-driver.mjs';

const args = process.argv.slice(2);
const out = args[0];
const line = args.find(arg => ['dry', 'wet', 'wide'].includes(arg)) ?? 'dry';
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? Number(args[index + 1]) : fallback;
};
const from = option('--from', -Infinity);
const seconds = option('--seconds', 240);
const flat = args.includes('--flat');
const excursion = args.includes('--excursion') ? args[args.indexOf('--excursion') + 1].split(':').map(Number) : null;
const ramp = (a, b, v) => Math.max(0, Math.min(1, (v - a) / (b - a)));
if (!out) throw new Error('usage: node tools/audio-trace.mjs OUT.json [line] [--from S] [--seconds N]');

const round = (value, places = 4) => typeof value === 'number' ? Number(value.toFixed(places)) : value;
const CAR = ['x', 'y', 'z', 's', 'offset', 'heading', 'vx', 'vy', 'vz', 'yawRate', 'speed', 'forwardSpeed',
  'forwardAcceleration', 'absPulse', 'throttle', 'brake', 'handbrake', 'steer', 'gear', 'rpm', 'boost', 'load',
  'shift', 'shiftTime'];
const WHEEL = ['x', 'y', 'z', 's', 'offset', 'surface', 'spin', 'angularVelocity', 'load', 'travelRate', 'slip',
  'slipAngle', 'slipRatio', 'slipForward', 'slipSide', 'contact', 'wet'];
const pick = (object, keys) => Object.fromEntries(keys.map(key => [key, round(object[key])]));

const car = createCar(-5);
const attempt = newAttempt();
const frames = [];
const stepsPerFrame = Math.round(1 / (STEP * 60));
let input;
let started = null;
for (let i = 0; i < 240 / STEP; i++) {
  if (i % stepsPerFrame === 0) {
    let steered = car;
    if (excursion) {
      const [s0, s1, metres] = excursion;
      const extra = metres * ramp(s0, s0 + 25, car.s) * (1 - ramp(s1 - 25, s1, car.s));
      const p = sample(car.s);
      // The driver steers this shifted copy back to its line, so the real car runs extra metres off it.
      steered = { ...car, x: car.x - p.rx * extra, z: car.z - p.rz * extra };
    }
    input = drive(steered, line, sample);
    if (flat) input = { ...input, throttle: input.brake > .04 ? 0 : 1, brake: Math.min(1, input.brake * 2.6) };
    if (started === null && car.s >= from) started = i;
    if (started !== null) {
      const sin = Math.sin(car.heading), cos = Math.cos(car.heading);
      frames.push({ ...pick(car, CAR), wheels: car.wheels.map(wheel => pick(wheel, WHEEL)),
        eye: [round(car.x - sin * 6.2), round(car.y + 1.9), round(car.z - cos * 6.2)],
        rightX: round(cos), rightZ: round(-sin) });
      if (frames.length >= seconds * 60) break;
    }
  }
  const before = copyPose(car);
  stepCar(car, input, STEP);
  if (checkGate(attempt, before, car, i * STEP, STEP)?.finished) break;
}
writeFileSync(out, JSON.stringify({ line, from, rate: 60, frames }));
console.log(`${frames.length} frames (${(frames.length / 60).toFixed(2)} s) → ${out}`);
