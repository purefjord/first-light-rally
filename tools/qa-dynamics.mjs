// Compare controlled manoeuvres and timed runs against one or more source trees.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { drive } from './qa-driver.mjs';

const radiansToDegrees = 180 / Math.PI;
const brakingSpeed = 25;
const coast = Object.freeze({ throttle: 0, brake: 0, steer: 0 });
const sum = values => values.reduce((total, value) => total + value, 0);
const loads = car => car.wheels.map(wheel => wheel.load);

async function openSource(source) {
  const load = filename => import(pathToFileURL(resolve(source, filename)));
  const modules = await Promise.all(['src/course.js', 'src/physics.js', 'src/run.js'].map(load));
  return Object.assign({}, ...modules);
}

function rolling(model, s, speed, offset = 0) {
  const car = model.resetCar(model.createCar(s), s, offset);
  const road = model.sample(s);
  Object.assign(car, { speed, forwardSpeed: speed, vx: road.tx * speed, vz: road.tz * speed,
    vy: road.grade * speed, gear: 3 });
  for (const wheel of car.wheels) wheel.angularVelocity = speed / model.WHEEL_RADIUS;
  return car;
}

function frontShare(car) {
  const [leftFront, rightFront, leftRear, rightRear] = loads(car);
  return (leftFront + rightFront) / (leftFront + rightFront + leftRear + rightRear);
}

function parked(model) {
  const car = model.createCar(20);
  const start = { x: car.x, z: car.z };
  for (let i = 0; i < Math.round(2 / model.STEP); i++) {
    model.stepCar(car, { ...coast, brake: .4 }, model.STEP);
  }
  const totalLoad = sum(loads(car));
  const drift = Math.hypot(car.x - start.x, car.z - start.z);
  assert.ok(Math.abs(totalLoad - 4) < .12 && drift < .18, 'The parked car settles on four loaded tires');
  return { totalLoad, frontLoadShare: frontShare(car), drift };
}

function braking(model) {
  const car = rolling(model, 20, brakingSpeed);
  const command = { ...coast, brake: 1 };
  const initialPitch = car.pitch;
  const initialShare = frontShare(car);
  let elapsed = 0;
  let distance = 0;
  let lock = 0;
  let peakDive = 0;
  let frontLoadShare = initialShare;
  let peakDeceleration = 0;
  while (car.speed > 1 && elapsed < 8) {
    const { x, z, speed } = car;
    model.stepCar(car, command, model.STEP);
    elapsed += model.STEP;
    distance += Math.hypot(car.x - x, car.z - z);
    frontLoadShare = Math.max(frontLoadShare, frontShare(car));
    peakDive = Math.max(peakDive, initialPitch - car.pitch);
    peakDeceleration = Math.max(peakDeceleration, (speed - car.speed) / model.STEP);
    if (car.speed > 5 && car.wheels.some(wheel => wheel.slipRatio < -.65)) lock += model.STEP;
  }
  assert.ok(car.speed <= 1, 'The dry stop must slow from 90 km/h to 1 m/s');
  assert.ok(frontLoadShare > .57 && peakDive > .002, 'Braking transfers load forward and pitches the body');
  return { entryKmh: brakingSpeed * 3.6, exitKmh: car.speed * 3.6, elapsed, distance, lock,
    initialFrontLoadShare: initialShare, frontLoadShare, pitchDiveDegrees: peakDive * radiansToDegrees,
    peakDecelerationG: peakDeceleration / 9.81 };
}

function crest(model) {
  const car = rolling(model, 455, 34.3);
  let minimum = { s: car.s, totalLoad: 4 };
  let longestUnloaded = 0;
  let unloadedRun = 0;
  let lowestContacts = 4;
  let peakLanding = 0;
  for (let t = 0; car.s < 544 && t < 5; t += model.STEP) {
    model.stepCar(car, coast, model.STEP);
    if (car.s < 475) continue;
    const totalLoad = sum(loads(car));
    if (totalLoad < minimum.totalLoad) minimum = { s: car.s, totalLoad, wheels: loads(car) };
    lowestContacts = Math.min(lowestContacts, car.wheels.filter(wheel => wheel.contact).length);
    unloadedRun = totalLoad < 2.8 ? unloadedRun + model.STEP : 0;
    longestUnloaded = Math.max(longestUnloaded, unloadedRun);
    if (car.s > minimum.s) peakLanding = Math.max(peakLanding, totalLoad);
  }
  assert.ok(car.s >= 544 && minimum.totalLoad < 3.8, 'The crest must unload the suspension');
  assert.ok(peakLanding > minimum.totalLoad + .5, 'Suspension must recover load after the crest');
  return { entryKmh: 34.3 * 3.6, minimum, lowestContacts, longestUnloaded, peakLanding };
}

function steering(model) {
  const observations = [];
  for (const speed of [8, 26]) {
    const car = rolling(model, 22, speed);
    const dt = model.STEP;
    const hold = { ...coast, keyboard: true, steer: 1 };
    const release = { ...coast, keyboard: true, steer: 0 };
    for (let i = 0; i < Math.round(.1 / dt); i++) model.stepCar(car, hold, dt);
    const tapAngle = car.steer;
    let peakOuterLoadShare = 0;
    for (let i = 0; i < Math.round(.25 / dt); i++) {
      model.stepCar(car, hold, dt);
      const [leftFront, rightFront, leftRear, rightRear] = loads(car);
      peakOuterLoadShare = Math.max(peakOuterLoadShare, (leftFront + leftRear) /
        (leftFront + rightFront + leftRear + rightRear));
    }
    const rollDegrees = Math.abs(car.roll - Math.atan(-car.ground.bank)) * radiansToDegrees;
    for (let i = 0; i < Math.round(.42 / dt); i++) model.stepCar(car, release, dt);
    const releasedAngle = Math.abs(car.steer) * radiansToDegrees;
    assert.ok(tapAngle > 0 && releasedAngle < .25, 'A released keyboard tap recentres the steering');
    observations.push({ startKmh: speed * 3.6, tapAngleDegrees: tapAngle * radiansToDegrees,
      releasedAngleDegrees: releasedAngle, peakOuterLoadShare, rollDegrees });
  }
  assert.ok(observations[0].tapAngleDegrees > observations[1].tapAngleDegrees,
    'Faster keyboard steering has a gentler initial response');
  assert.ok(observations.every(item => item.peakOuterLoadShare > .52), 'Cornering transfers load to the outer wheels');
  return observations;
}

function run(model, line) {
  const car = model.createCar(-5);
  const attempt = model.newAttempt();
  const tape = new model.Tape();
  const dt = model.STEP;
  const wet = Array(4).fill(null);
  let outside = { offset: Infinity };
  let sampledOutside = { offset: Infinity };
  let distance = 0;
  let understeerSeconds = 0;
  let peakFrontSlipExcess = 0;
  let terminalTime;
  let input;
  tape.push(car, 0);
  for (let i = 0; i < 210 / dt; i++) {
    if (i % 2 === 0) input = drive(car, line, model.sample);
    const before = model.copyPose(car);
    model.stepCar(car, input, dt);
    const time = (i + 1) * dt;
    const crossed = model.checkGate(attempt, before, car, i * dt, dt);
    if (car.s >= model.GALLERY.end && car.s < model.WET.end) {
      distance += Math.hypot(car.x - before.x, car.z - before.z);
    }
    if (car.s >= model.WET.start && car.s < model.WET.end + 40) {
      if (car.offset < outside.offset) outside = { offset: car.offset, time };
      if (i % 2 === 1 && car.offset < sampledOutside.offset) {
        sampledOutside = { offset: car.offset, time, pose: model.copyPose(car) };
      }
      const [frontLeft, frontRight, rearLeft, rearRight] = car.wheels.map(wheel => Math.abs(wheel.slipAngle));
      const excess = (frontLeft + frontRight - rearLeft - rearRight) / 2;
      peakFrontSlipExcess = Math.max(peakFrontSlipExcess, excess);
      if (excess > .075) understeerSeconds += dt;
      car.wheels.forEach((wheel, index) => {
        if (wet[index] === null && wheel.wet > .30) wet[index] = { s: wheel.s, time };
      });
    }
    if (crossed?.finished) {
      terminalTime = crossed.time;
      tape.push(model.interpolatePose(before, model.copyPose(car), (terminalTime - i * dt) / dt), terminalTime);
      break;
    }
    if (i % 2 === 1) tape.push(car, time);
  }
  assert.ok(terminalTime && attempt.splits.length === model.SECTORS.length, line + ' must finish all gates');
  const restored = tape.at(outside.time);
  const replayOffsetError = Math.abs(restored.offset - outside.offset);
  const restoredSample = tape.at(sampledOutside.time);
  const replayWheelLoadError = Math.max(...restoredSample.wheels.map((wheel, i) =>
    Math.abs(wheel.load - sampledOutside.pose.wheels[i].load)));
  const replayFields = ['compression', 'camber', 'travelRate', 'slipForward', 'slipSide', 'angularVelocity'];
  for (const field of replayFields) {
    for (let i = 0; i < restoredSample.wheels.length; i++) {
      const live = sampledOutside.pose.wheels[i][field];
      if (!Number.isFinite(live)) continue;
      assert.ok(Math.abs(restoredSample.wheels[i][field] - live) < .008,
        'Replay must preserve each wheel’s ' + field);
    }
  }
  assert.ok(replayOffsetError < .04 && replayWheelLoadError < .005, 'Replay must reproduce path and loaded wheels');
  if (line === 'dry') assert.ok(wet.every(value => value === null), 'Dry arc must avoid the wet surface');
  else {
    assert.ok(wet.every(Boolean), 'The wet arc must reach water at all four wheels');
    assert.equal(new Set(wet.map(value => value.time)).size, 4, 'Each wheel has its own wet onset');
  }
  if (line === 'wide') assert.ok(outside.offset < -2.65, 'Overspeed must miss the inside line visibly');
  return { line, time: terminalTime, splits: attempt.splits, galleryDistance: distance, wet,
    outsideOffset: outside.offset, replayOffsetError, replayWheelLoadError, understeerSeconds,
    peakFrontSlipExcessDegrees: peakFrontSlipExcess * radiansToDegrees };
}

for (const source of process.argv.slice(2).length ? process.argv.slice(2) : ['.']) {
  const model = await openSource(source);
  const dry = run(model, 'dry');
  const wet = run(model, 'wet');
  const wide = run(model, 'wide');
  assert.ok(wet.galleryDistance < dry.galleryDistance - 1, 'The wet line trades grip for a shorter arc');
  console.log(JSON.stringify({ source, parked: parked(model), braking: braking(model), crest: crest(model), keyboard: steering(model),
    gallery: { dry, wet, wide } }, (_, value) => typeof value === 'number' ? Number(value.toFixed(5)) : value));
}
