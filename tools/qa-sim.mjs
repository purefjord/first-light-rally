// Fast feedback on route, gates, record storage, and replay data.
// Browser verification is separate in qa-browser.py and qa-fixture.mjs.
import assert from 'node:assert/strict';
import { COURSE_LENGTH, GALLERY, SECTORS, WET, sample } from '../src/course.js';
import { STEP, createCar, stepCar } from '../src/physics.js';
import { Tape, checkGate, copyPose, interpolatePose, newAttempt, readBest, recoveryDistance, writeBest } from '../src/run.js';
import { drive } from './qa-driver.mjs';

const data = new Map();
globalThis.localStorage = {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, String(value)),
};

const gate = sample(SECTORS[0]);
const nearGate = delta => ({ s: gate.s + delta, x: gate.x + gate.tx * delta, z: gate.z + gate.tz * delta });
assert.equal(checkGate(newAttempt(), nearGate(-1), nearGate(1), 1, STEP), null, 'Sector gate cannot precede the start');
assert.equal(readBest(), null, 'No initial record');
const lines = process.argv.slice(2).length ? process.argv.slice(2) : ['dry', 'wet', 'wide'];
const galleryDistances = new Map();
for (const line of lines) {
  const car = createCar(-5);
  const attempt = newAttempt();
  const tape = new Tape();
  const wet = [null, null, null, null];
  let outside = 0;
  let galleryOutside = Infinity;
  let galleryOutsideTime = 0;
  let galleryOutsidePose;
  let galleryDistance = 0;
  let nextLog = 0;
  let input;
  let finishSeconds;
  const stepsPerInput = Math.max(1, Math.round(1 / (STEP * Number(process.env.QA_INPUT_HZ || 60))));
  tape.push(car, 0);
  for (let i = 0; i < 240 / STEP; i++) {
    if (i % stepsPerInput === 0) input = drive(car, line, sample);
    const before = copyPose(car);
    stepCar(car, input, STEP);
    const time = (i + 1) * STEP;
    const crossing = checkGate(attempt, before, car, i * STEP, STEP);
    if (crossing?.finished) {
      const endpoint = interpolatePose(before, car, (crossing.time - i * STEP) / STEP);
      tape.push(endpoint, crossing.time);
    } else if (i % 2 === 1) tape.push(car, time);
    if (car.s >= GALLERY.end && car.s < WET.end) {
      galleryDistance += Math.hypot(car.x - before.x, car.z - before.z);
    }
    if (car.s >= GALLERY.end && car.s < 854) {
      if (car.offset < galleryOutside) {
        galleryOutside = car.offset;
        galleryOutsideTime = time;
        galleryOutsidePose = copyPose(car);
      }
      car.wheels.forEach((wheel, index) => {
        if (wet[index] === null && wheel.wet > .30) wet[index] = {s: wheel.s, time, offset: wheel.offset};
      });
    }
    outside = Math.max(outside, Math.abs(car.offset));
    if (process.env.QA_VERBOSE && car.s >= nextLog) {
      console.log(line, [time, car.s, car.offset, car.speed, input.throttle, input.brake, input.steer].map(value => value.toFixed(2)).join(' '));
      nextLog = car.s + (car.s > 650 && car.s < 860 ? 10 : 110);
    }
    if (crossing?.finished) {
      finishSeconds = crossing.time;
      break;
    }
  }
  assert.ok(finishSeconds, line + ' must finish with validated gate order');
  assert.equal(attempt.nextGate, SECTORS.length + 1);
  assert.ok(attempt.splits.every((split, i) => split > (attempt.splits[i - 1] ?? 0)));
  assert.equal(attempt.splits.at(-1), finishSeconds);
  assert.equal(tape.duration, finishSeconds);
  assert.ok(Math.abs(tape.at(tape.duration).s - COURSE_LENGTH) < .04);
  if (line === 'dry') assert.ok(wet.every(wheel => !wheel), 'Outside arc stays dry');
  if (line !== 'dry') {
    assert.ok(wet.every(Boolean), 'All four wheels reach water');
    assert.equal(new Set(wet.map(wheel => wheel.time)).size, 4, 'Water affects each wheel as it enters');
    assert.ok(wet[1].time < wet[0].time && wet[3].time < wet[2].time, 'Inside wheels reach water first');
  }
  const recorded = tape.at(galleryOutsideTime);
  assert.ok(Math.abs(recorded.offset - galleryOutside) < .035, 'Recorded replay keeps the actual line');
  assert.ok(Math.abs(recorded.throttle - galleryOutsidePose.throttle) < .08);
  if (line === 'wide') assert.ok(recorded.offset < -2.65, 'Overspeed demonstrably runs wide');
  recorded.wheels.forEach((wheel, index) => {
    const actual = galleryOutsidePose.wheels[index];
    assert.ok(Math.abs(wheel.steer - actual.steer) < .015);
    assert.ok(Math.abs(wheel.spin - actual.spin) < .6);
    assert.ok(Math.abs(wheel.compression - actual.compression) < .025);
    assert.ok(Math.abs(wheel.wet - actual.wet) < .13);
  });
  const best = { time: finishSeconds, splits: attempt.splits };
  if (!readBest() || finishSeconds < readBest().time) writeBest(best);
  assert.ok(readBest().time <= finishSeconds, 'Stored record retains the fastest time');
  const next = newAttempt();
  next.nextGate = 1;
  assert.ok(recoveryDistance({ s: SECTORS[0] + 8 }, next) < SECTORS[0], 'Recovery cannot skip the sector gate');
  const round = number => Number(number.toFixed(3));
  galleryDistances.set(line, galleryDistance);
  console.log(JSON.stringify({ line, time: round(finishSeconds), splits: attempt.splits.map(round),
    worstOffset: round(outside), outsideAtGallery: round(galleryOutside), actualReplayOffset: round(recorded.offset),
    galleryDistance: round(galleryDistance),
    firstWet: wet.map(wheel => wheel && Object.fromEntries(Object.entries(wheel).map(([key, value]) => [key, round(value)]))) }));
}

if (galleryDistances.has('dry') && galleryDistances.has('wet')) {
  assert.ok(galleryDistances.get('wet') < galleryDistances.get('dry') - 1, 'The wet apex saves distance');
}
