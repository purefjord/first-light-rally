import assert from 'node:assert/strict';
import test from 'node:test';
import { Cameras, wetMirrorPlane } from '../src/cameras.js';
import { COURSE_LENGTH, GALLERY_COLUMNS, GALLERY_WALL, RAIL_FACE, ROAD_HALF_WIDTH, SECTORS, contact, sample } from '../src/course.js';
import { FrameBudget } from '../src/frame-budget.js';
import { ControllerRumble, rumbleLevels } from '../src/haptics.js';
import { INSPECTION_WHEELS, InspectionRig } from '../src/inspection.js';
import { STEP, WHEEL_RADIUS, createCar, resetCar, stepCar } from '../src/physics.js';
import { reflectPoint } from '../src/reflections.js';
import { modelMatrix } from '../src/renderer.js';
import { REPLAY_HZ, Tape, checkGate, copyPose, newAttempt, recoveryDistance } from '../src/run.js';

function nearly(actual, expected, tolerance = 0.0005) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} differs from ${expected}`);
}

function offsetGate(s, distance, offset = 0) {
  const gate = sample(s);
  return {
    s: s + distance,
    x: gate.x + gate.tx * distance + gate.rx * offset,
    z: gate.z + gate.tz * distance + gate.rz * offset,
  };
}

// Launches the car at `speed` m/s, turned `angle` rad off the road heading, and drives on at part
// throttle. Returns the furthest any body corner got to each side, the largest impact and the
// final state.
function crash(s, offset, angle, speed, seconds = 2.5, each = () => {}) {
  const car = resetCar(createCar(), s, offset);
  car.heading += angle;
  car.vx = Math.sin(car.heading) * speed;
  car.vz = Math.cos(car.heading) * speed;
  car.gear = 3;
  for (const wheel of car.wheels) wheel.angularVelocity = speed / WHEEL_RADIUS;
  const reach = { left: 0, right: 0 };
  let impact = 0;
  for (let i = 0; i < seconds / STEP; i++) {
    stepCar(car, { throttle: .35, brake: 0, steer: 0 }, STEP);
    impact = Math.max(impact, car.impact);
    each(car);
    const sin = Math.sin(car.heading), cos = Math.cos(car.heading);
    for (const [r, f] of [[-.92, 2.0], [.92, 2.0], [-.92, -2.0], [.92, -2.0]]) {
      const corner = contact(car.x + cos * r + sin * f, car.z - sin * r + cos * f, car.s);
      reach.right = Math.max(reach.right, corner.offset);
      reach.left = Math.max(reach.left, -corner.offset);
    }
  }
  return { car, reach, impact };
}

test('guardrails stop the car: a glancing hit scrapes along, a steep one bounces back', () => {
  const glancing = crash(200, 2, .3, 26);
  assert.ok(glancing.impact > 1, 'the hit is reported');
  assert.ok(glancing.reach.right < RAIL_FACE + .06, `body reached ${glancing.reach.right} past the rail face`);
  assert.ok(glancing.car.speed > 13, 'a glancing hit keeps most of the speed');
  assert.ok(Math.abs(glancing.car.offset) < RAIL_FACE, 'the car stays on the road side');
  const steep = crash(250, 1, 1.0, 22);
  assert.ok(steep.reach.right < RAIL_FACE + .06, `body reached ${steep.reach.right} past the rail face`);
  assert.ok(steep.impact > glancing.impact, 'a steeper hit is harder');
  // Without a rail (right shoulder, s 311-446) the car runs off into the snow as before.
  const open = crash(380, 2, .3, 26);
  assert.ok(open.reach.right > RAIL_FACE + .5 && open.impact === 0);
});

test('the gallery wall and its columns are solid', () => {
  const wall = crash(620, -2, -.35, 24);
  assert.ok(wall.reach.left < GALLERY_WALL + .06, `body reached ${wall.reach.left} into the wall`);
  assert.ok(wall.impact > 1);
  // Aimed at a column on the open side: the body may glance off and slip through the 9 m gap to
  // the next one, but never overlaps a column's footing.
  const s = GALLERY_COLUMNS.first + GALLERY_COLUMNS.spacing * 4;
  const column = sample(s);
  const centre = [column.x + column.rx * GALLERY_COLUMNS.offset, column.z + column.rz * GALLERY_COLUMNS.offset];
  let closest = Infinity;
  const { impact } = crash(s - 8.4, 2.2, .36, 20, 1.5, car => {
    const dx = centre[0] - car.x, dz = centre[1] - car.z;
    const sin = Math.sin(car.heading), cos = Math.cos(car.heading);
    const right = dx * cos - dz * sin, forward = dx * sin + dz * cos;
    const outside = Math.hypot(Math.max(0, Math.abs(right) - .92), Math.max(0, forward - 2.1, -2.08 - forward));
    closest = Math.min(closest, outside);
  });
  assert.ok(impact > 1, 'the column is hit');
  assert.ok(closest > GALLERY_COLUMNS.radius - .06, `body came within ${closest} m of the column centre`);
});

test('timing accepts ordered forward crossings within the road', () => {
  const attempt = newAttempt();
  const cross = (s, offset = 0) => checkGate(attempt, offsetGate(s, -.25, offset), offsetGate(s, .75, offset), 2, STEP);
  assert.equal(cross(SECTORS[0]), null);
  assert.equal(checkGate(attempt, offsetGate(0, .25), offsetGate(0, -.75), 0, STEP), null);
  assert.equal(cross(0, ROAD_HALF_WIDTH + .5), null);
  assert.equal(attempt.nextGate, 0);

  const start = cross(0);
  assert.equal(start.finished, false);
  nearly(start.time, 2 + STEP / 4);
  assert.equal(cross(0), null);
  assert.equal(cross(COURSE_LENGTH), null);
  assert.equal(recoveryDistance({ s: 800 }, attempt), SECTORS[0] - 5);
  assert.equal(recoveryDistance({ s: -10 }, attempt), -5);

  for (let index = 0; index < SECTORS.length; index++) {
    const result = cross(SECTORS[index], -3);
    assert.equal(result.sector, index);
    assert.equal(result.finished, index === SECTORS.length - 1);
  }
  assert.equal(attempt.splits.length, 3);
  assert.equal(cross(COURSE_LENGTH), null);
});

test('replay retains discrete state and continuous wheel rotation', () => {
  const car = createCar(732);
  const before = copyPose(car);
  const tape = new Tape();
  assert.equal(tape.at(0), null);
  assert.equal('ground' in before.wheels[0], false);
  tape.push(before, 0);

  const after = copyPose(car);
  after.shift = true;
  after.covered = false;
  after.boost = .43;
  after.wheels[0].contact = false;
  after.wheels[0].surface = 'wet';
  after.wheels[0].spin = 4.5;
  after.wheels[0].angularVelocity = 171;
  after.wheels[0].travelRate = .51;
  after.wheels[0].tireDeflection = .024;
  after.wheels[0].slipSide = -.90;
  after.forwardAcceleration = -7.0;
  after.wheels[0].slipAngle = .17;
  tape.push(after, 1 / REPLAY_HZ);

  const middle = tape.at(.7 / REPLAY_HZ);
  assert.equal(middle.shift, true);
  assert.equal(middle.covered, false);
  assert.equal(middle.wheels[0].contact, false);
  assert.equal(middle.wheels[0].surface, 'wet');
  nearly(middle.boost, .43 * .7);
  nearly(middle.wheels[0].slipAngle, .17 * .7);
  nearly(middle.wheels[0].spin, 4.5 * .7);
  nearly(middle.wheels[0].angularVelocity, 171 * .7);
  nearly(middle.wheels[0].travelRate, .51 * .7);
  nearly(middle.wheels[0].tireDeflection, (before.wheels[0].tireDeflection ?? 0) * .3 + .024 * .7);
  nearly(middle.wheels[0].slipSide, -.90 * .7);
  nearly(middle.forwardAcceleration, -7.0 * .7);

  const recovery = createCar(720);
  tape.push(recovery, 2 / REPLAY_HZ);
  nearly(tape.at(1.5 / REPLAY_HZ).x, after.x);
  nearly(tape.at(2 / REPLAY_HZ).x, recovery.x);
});

test('cockpit inertia follows measured acceleration and reduced motion suppresses seat displacement', () => {
  const model = {
    eye: pose => [pose.x, pose.y + .75, pose.z],
    target: pose => [pose.x, pose.y + .75, pose.z + 10]
  };
  const seat = new Cameras(model);
  seat.view = 'cockpit';
  const pose = { ...createCar(743), forwardAcceleration: -7, lateralAcceleration: 8, verticalAcceleration: 3 };
  const normal = seat.get(pose, 'running', .12);
  const cue = Math.hypot(...normal.eye.map((value, i) => value - model.eye(pose)[i]));
  assert.ok(cue > .02 && cue < .08);
  seat.reducedMotion = true;
  const reduced = seat.get(pose, 'running', .12);
  assert.deepEqual(reduced.eye, model.eye(pose));
});

test('gamepad feedback separates wet scrub and suspension and cancels on pause', () => {
  const pose = { ...createCar(745), speed: 18, rpm: 4400, load: .4, absPulse: .5, verticalAcceleration: 9 };
  pose.wheels[0] = { ...pose.wheels[0], contact: true, load: 1.2, wet: 1, slipForward: 3, slipSide: 3, travelRate: .5 };
  const levels = rumbleLevels(pose);
  assert.ok(levels.strongMagnitude > .1 && levels.weakMagnitude > .1);
  const dry = { ...pose, wheels: pose.wheels.map(wheel => ({ ...wheel, wet: 0 })) };
  nearly(rumbleLevels(dry).strongMagnitude, levels.strongMagnitude);
  assert.ok(rumbleLevels(dry).weakMagnitude < levels.weakMagnitude);
  const calls = [];
  const gamepad = { vibrationActuator: {
    effects: ['dual-rumble'],
    playEffect: (kind, params) => { calls.push([kind, params]); return Promise.resolve('complete'); },
    reset: () => { calls.push(['reset']); return Promise.resolve(); },
  } };
  const controller = new ControllerRumble();
  controller.update(gamepad, pose, .016, true);
  controller.update(gamepad, pose, .016, true);
  controller.update(gamepad, pose, .016, false);
  assert.deepEqual(calls.map(call => call[0]), ['dual-rumble', 'reset']);
  assert.equal(calls[0][1].duration, 66);
});

test('the wet reflection plane preserves tangents and reverses signed height', () => {
  assert.equal(wetMirrorPlane({ s: 110, offset: 0 }), undefined);
  const plane = wetMirrorPlane({ s: 761, offset: 2.3 });
  nearly(Math.hypot(...plane.normal), 1, 1e-7);
  assert.ok(plane.normal[1] > .97);
  const lifted = plane.origin.map((value, axis) => value + .48 * plane.normal[axis]);
  const mirrored = reflectPoint(lifted, plane);
  const restored = reflectPoint(mirrored, plane);
  for (let i = 0; i < 3; i++) {
    nearly(mirrored[i], plane.origin[i] - .48 * plane.normal[i], 1e-6);
    nearly(restored[i], lifted[i], 1e-6);
  }
});

test('adaptive scaling requires sustained frame pressure and recovery', () => {
  const budget = new FrameBudget();
  const feed = (count, ms) => {
    for (let i = 0; i < count; i++) budget.sample(ms);
  };
  feed(10, 45);
  feed(32, 16.7);
  feed(20, 200);
  assert.equal(budget.scale, 1);
  feed(42, 27);
  assert.equal(budget.scale, .76);
  feed(42 * 5, 16.7);
  assert.equal(budget.scale, .76);
  feed(42 * 4, 12.2);
  assert.equal(budget.scale, .88);
  budget.reset();
  assert.equal(budget.scale, 1);
});

test('daylight inspection frames the actual resting contact patches without moving the car', () => {
  const car = createCar(-5);
  const parked = copyPose(car);
  const rig = new InspectionRig({
    eye: pose => [pose.x, pose.y + .7, pose.z],
    target: pose => [pose.x, pose.y + .7, pose.z + 5]
  });
  const first = rig.scene(car);
  assert.equal(first.inspection, true);
  rig.orbit(-.22, .1);
  rig.zoom(-.3);
  assert.notDeepEqual(rig.scene(car).eye, first.eye);
  for (const [index, label] of INSPECTION_WHEELS.entries()) {
    rig.selectWheel(index);
    const scene = rig.scene(car);
    const wheel = car.wheels[index];
    assert.equal(scene.name, label + ' CONTACT');
    assert.ok(scene.eye[1] > wheel.y - .32);
    nearly(scene.target[0], wheel.x);
    nearly(scene.target[2], wheel.z);
    assert.ok(wheel.tireDeflection > 0);
  }
  rig.select('cockpit');
  const cockpit = rig.scene(car);
  assert.equal(cockpit.cockpit, true);
  rig.orbit(.6, -.3);
  assert.notDeepEqual(rig.scene(car).target, cockpit.target);
  assert.deepEqual(copyPose(car), parked);
});

test('wheel and chassis rotations preserve the lengths and angles of the model axes', () => {
  const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
  for (const [yaw, pitch, roll] of [[0, Math.PI / 4, 0], [.4, -.7, .13], [-1.2, 8.5, -.08]]) {
    const transform = modelMatrix([0, 0, 0], yaw, pitch, roll);
    const axes = [transform.slice(0, 3), transform.slice(4, 7), transform.slice(8, 11)];
    for (let i = 0; i < axes.length; i++) {
      for (let j = 0; j < axes.length; j++) nearly(dot(axes[i], axes[j]), Number(i === j), 1e-6);
    }
  }
});
