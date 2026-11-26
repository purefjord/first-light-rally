import { contact, GALLERY, GALLERY_COLUMNS, GALLERY_WALL, RAILS, RAIL_FACE, railEnds, roadTexture, sample } from './course.js';

export const STEP = 1 / 120;
export const WHEEL_RADIUS = 0.325;
export const RIDE_HEIGHT = 0.56;
export const wheelLayout = [
  { x: -0.82, z: 1.24, front: true, index: 0 },
  { x: 0.82, z: 1.24, front: true, index: 1 },
  { x: -0.82, z: -1.24, front: false, index: 2 },
  { x: 0.82, z: -1.24, front: false, index: 3 },
];

const MASS = 1170;
const GRAVITY = 9.81;
const STATIC_LOAD = MASS * GRAVITY / 4;
const UNSPRUNG_MASS = 37;
const UNSPRUNG_WEIGHT = UNSPRUNG_MASS * GRAVITY;
const SPRUNG_MASS = MASS - 4 * UNSPRUNG_MASS;
const WEIGHT_BIAS = 0.13;
const SPRUNG_WEIGHT_BIAS = WEIGHT_BIAS * MASS / SPRUNG_MASS;
const CENTER_HEIGHT = 0.52;
const REST_WHEEL_HEIGHT = RIDE_HEIGHT - WHEEL_RADIUS;
const SPRING = 37000;
const COMPRESSION_DAMPING = 3650;
const REBOUND_DAMPING = 4650;
const FRONT_ANTI_ROLL = 4600;
const REAR_ANTI_ROLL = 3650;
const TIRE_VERTICAL_STIFFNESS = 186000;
const TIRE_VERTICAL_DAMPING = 880;
export const UNLOADED_RADIUS = WHEEL_RADIUS + STATIC_LOAD / TIRE_VERTICAL_STIFFNESS;
const DROOP = 0.14;
const BUMP = 0.115;
const WHEEL_INERTIA = 1.45;
const FINAL_DRIVE = 4.25;
const RATIOS = [3.16, 1.90, 1.41, 1.09, 0.86];
const RADIANS_TO_RPM = 60 / (2 * Math.PI);

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const unit = value => clamp(value, 0, 1);
const approach = (value, target, step) => value + clamp(target - value, -step, step);
const YAW_INERTIA = 1690;

// ---- Barriers: guardrails, the gallery wall and its columns are solid ----------------------
// The body is sampled at points round its outline (right, forward from the centre, metres).
// A point inside a barrier gets a rigid-body impulse at that point, so a glancing hit scrapes
// along and turns the car while a square one bounces it back, plus a push out of the barrier.
const BODY_POINTS = [2.02, 1.2, 0, -1.2, -2.0].flatMap(forward => [[-.92, forward], [.92, forward]]);
const BODY = { halfWidth: .92, front: 2.1, rear: -2.08 };
const STEEL = { restitution: .22, friction: .32 };      // W-beam: gives, then scrapes
const CONCRETE = { restitution: .28, friction: .45 };
const NEAREST_FACE = Math.min(RAIL_FACE, GALLERY_WALL, GALLERY_COLUMNS.offset - GALLERY_COLUMNS.radius);
const BODY_REACH = Math.hypot(.92, 2.1);

function barrierFace(s, side) {
  if (side < 0 && s >= GALLERY.start && s < GALLERY.end) return { at: GALLERY_WALL, surface: CONCRETE };
  for (const [lo, hi, railSide] of RAILS) {
    if (side !== railSide || s < lo || s >= hi) continue;
    const { drop, flare } = railEnds(s, lo, hi);
    // Where the end has ramped down into the snow the car rides over it.
    return drop < -.45 ? null : { at: RAIL_FACE + flare, surface: STEEL };
  }
  return null;
}

function applyImpulse(car, ax, az, jx, jz) {
  car.vx += jx / MASS;
  car.vz += jz / MASS;
  car.yawRate += (jx * az - jz * ax) / YAW_INERTIA;
}

// Contact at body point a (world offset from the car centre) against a barrier whose normal n
// points back toward the road. Returns the speed change (m/s) the hit caused.
function strike(car, ax, az, nx, nz, surface) {
  const vn = (car.vx + car.yawRate * az) * nx + (car.vz - car.yawRate * ax) * nz;
  if (vn >= 0) return 0;
  const arm = nx * az - nz * ax;
  const jn = -(1 + surface.restitution) * vn / (1 / MASS + arm * arm / YAW_INERTIA);
  applyImpulse(car, ax, az, jn * nx, jn * nz);
  const tx = -nz, tz = nx;
  const vt = (car.vx + car.yawRate * az) * tx + (car.vz - car.yawRate * ax) * tz;
  const tangentArm = tx * az - tz * ax;
  const limit = surface.friction * jn;
  const jt = clamp(-vt / (1 / MASS + tangentArm * tangentArm / YAW_INERTIA), -limit, limit);
  applyImpulse(car, ax, az, jt * tx, jt * tz);
  return Math.hypot(jn, jt) / MASS;
}

// Resolves body contacts with the barriers near road position p (a contact() result for the car
// centre). Changes nothing unless some part of the body is inside a barrier; returns the impact
// speed change (0 for none).
function collide(car, p) {
  if (Math.abs(p.offset) + BODY_REACH < NEAREST_FACE) return 0;
  const sin = Math.sin(car.heading), cos = Math.cos(car.heading);
  let impact = 0;
  const pushed = { [-1]: 0, [1]: 0 };
  for (const [right, forward] of BODY_POINTS) {
    const ax = cos * right + sin * forward, az = -sin * right + cos * forward;
    const offset = p.offset + ax * p.rx + az * p.rz;
    const side = Math.sign(offset);
    const face = barrierFace(p.s + ax * p.tx + az * p.tz, side);
    if (!face) continue;
    const depth = Math.abs(offset) - face.at - pushed[side];
    if (depth <= 0) continue;
    const nx = -side * p.rx, nz = -side * p.rz;
    car.x += nx * depth;
    car.z += nz * depth;
    pushed[side] += depth;
    const hit = strike(car, ax, az, nx, nz, face.surface);
    if (hit > impact) { impact = hit; car.impactAt = [right, forward]; }
  }
  // Gallery columns: a round footing against the body's box (closest point on the box).
  const { first, spacing, offset: columnOffset, radius } = GALLERY_COLUMNS;
  if (p.offset + BODY_REACH > columnOffset - radius && p.s > GALLERY.start - 3 && p.s < GALLERY.end + 3) {
    const nearest = Math.round((p.s - first) / spacing);
    for (let k = nearest - 1; k <= nearest + 1; k++) {
      const s = first + k * spacing;
      if (s < GALLERY.start || s >= GALLERY.end) continue;
      const column = sample(s);
      const cx = column.x + column.rx * columnOffset - car.x, cz = column.z + column.rz * columnOffset - car.z;
      const localRight = cx * cos - cz * sin, localForward = cx * sin + cz * cos;
      const right = clamp(localRight, -BODY.halfWidth, BODY.halfWidth);
      const forward = clamp(localForward, BODY.rear, BODY.front);
      const ax = cos * right + sin * forward, az = -sin * right + cos * forward;
      let dx = ax - cx, dz = az - cz;
      let distance = Math.hypot(dx, dz);
      if (distance >= radius) continue;
      if (distance < 1e-6) { dx = -column.rx; dz = -column.rz; distance = 0; } // centre inside: out toward the road
      const nx = distance > 0 ? dx / distance : dx, nz = distance > 0 ? dz / distance : dz;
      const depth = radius - distance;
      car.x += nx * depth;
      car.z += nz * depth;
      const hit = strike(car, ax, az, nx, nz, CONCRETE);
      if (hit > impact) { impact = hit; car.impactAt = [right, forward]; }
    }
  }
  return impact;
}

export function createCar(startS = 0) {
  return resetCar({ wheels: wheelLayout.map(() => ({})) }, startS);
}

export function resetCar(car, s = 0, offset = 0) {
  const road = sample(s);
  const x = road.x + road.rx * offset;
  const z = road.z + road.rz * offset;
  const ground = contact(x, z, s);
  const y = ground.y + RIDE_HEIGHT;
  const pitch = Math.atan(road.grade);
  const roll = -Math.atan(road.bank);
  Object.assign(car, {
    x, y, z, s, offset, heading: road.heading, pitch, roll,
    ground,
    vx: 0, vy: 0, vz: 0, pitchRate: 0, rollRate: 0, yawRate: 0,
    speed: 0, forwardSpeed: 0, lateralSpeed: 0,
    forwardAcceleration: 0, lateralAcceleration: 0, verticalAcceleration: 0, absPulse: 0,
    throttle: 0, brake: 0, handbrake: 0, steer: 0, steeringInput: 0,
    gear: 1, rpm: 970, boost: 0, load: 0, shift: false, shiftTime: 0,
    reverseTimer: 0, impact: 0, onRoad: Math.abs(offset) <= road.width,
    covered: s >= GALLERY.start && s < GALLERY.end && Math.abs(offset) <= road.width + 0.55,
  });

  const sin = Math.sin(car.heading);
  const cos = Math.cos(car.heading);
  for (const layout of wheelLayout) {
    const wheel = car.wheels[layout.index];
    sampleWheel(car, wheel, layout, sin, cos);
    const cornerWeight = staticCornerWeight(layout);
    Object.assign(wheel, {
      steer: 0, spin: 0, angularVelocity: 0, load: cornerWeight / STATIC_LOAD,
      hubHeight: wheel.roadHeight + UNLOADED_RADIUS - cornerWeight / TIRE_VERTICAL_STIFFNESS,
      hubVelocity: 0, roadVelocity: 0, travelRate: 0,
      slip: 0, slipAngle: 0, slipRatio: 0, slipForward: 0, slipSide: 0,
      longitudinalDeflection: 0, lateralDeflection: 0, brakePressure: 1,
    });
    placeWheel(car, wheel, layout);
  }
  return car;
}

function staticCornerWeight(layout) {
  return STATIC_LOAD * (1 + WEIGHT_BIAS / layout.z);
}

function suspensionMount(car, layout) {
  return car.y + car.pitch * layout.z - car.roll * layout.x - REST_WHEEL_HEIGHT;
}

function sampleWheel(car, wheel, layout, sin, cos) {
  wheel.x = car.x + layout.x * cos + layout.z * sin;
  wheel.z = car.z - layout.x * sin + layout.z * cos;
  const ground = contact(wheel.x, wheel.z, car.s + layout.z);
  wheel.ground = ground;
  wheel.roadHeight = ground.y + roadTexture(ground.s, ground.offset, ground.wet).height;
  wheel.s = ground.s;
  wheel.offset = ground.offset;
  wheel.surface = ground.surface;
}

function placeWheel(car, wheel, layout) {
  const ground = wheel.ground;
  wheel.compression = wheel.hubHeight - suspensionMount(car, layout);
  wheel.y = wheel.hubHeight;
  wheel.camber = car.roll * .34 - Math.sign(layout.x) * (.018 + .31 * wheel.compression);
  const separation = wheel.roadHeight + UNLOADED_RADIUS - wheel.y;
  wheel.tireDeflection = Math.max(0, separation);
  wheel.contact = wheel.load > .005 && separation > -.003;
  wheel.wet = wheel.contact ? ground.wet : 0;
}

function tireNormal(wheel) {
  const deflection = wheel.roadHeight + UNLOADED_RADIUS - wheel.hubHeight;
  if (deflection <= 0) return 0;
  const deformationRate = clamp(wheel.roadVelocity - wheel.hubVelocity, -5, 5);
  const damping = TIRE_VERTICAL_DAMPING * unit(deflection / .010);
  return clamp(TIRE_VERTICAL_STIFFNESS * deflection + damping * deformationRate, 0, STATIC_LOAD * 4.5);
}

function sprungSupport(car, wheel, layout) {
  const travel = wheel.compression;
  const bodyPointRate = car.vy + car.pitchRate * layout.z - car.rollRate * layout.x;
  const rate = clamp(wheel.hubVelocity - bodyPointRate, -5, 5);
  const damper = rate < 0 ? REBOUND_DAMPING : COMPRESSION_DAMPING;
  const damperBleed = 1 + Math.max(0, Math.abs(rate) - .22) * (rate > 0 ? .58 : .28);
  const opposite = car.wheels[layout.index ^ 1].compression;
  const antiRoll = (layout.front ? FRONT_ANTI_ROLL : REAR_ANTI_ROLL) * clamp(travel - opposite, -.16, .16);
  const topOut = Math.min(0, travel + DROOP) * 92000;
  const bump = Math.max(0, travel - BUMP);
  const bumpStop = bump * (48000 + bump * 1900000);
  wheel.travelRate = rate;
  return staticCornerWeight(layout) - UNSPRUNG_WEIGHT + SPRING * travel +
    damper * rate / damperBleed + antiRoll + topOut + bumpStop;
}

function updatePowertrain(car, accelerator, brakePedal, dt) {
  const nearlyStopped = Math.abs(car.forwardSpeed) < 0.32 && car.speed < 0.55;
  let throttle = accelerator;
  let brake = brakePedal;
  if (car.gear === -1) {
    if (accelerator > 0.08 && nearlyStopped) {
      car.gear = 1;
      car.reverseTimer = 0;
    } else {
      throttle = brakePedal * (1 - accelerator);
      brake = accelerator;
    }
  } else {
    car.reverseTimer = nearlyStopped && accelerator < 0.04 && brakePedal > 0.55
      ? car.reverseTimer + dt : 0;
    if (car.reverseTimer > 0.42) {
      car.gear = -1;
      throttle = brakePedal;
      brake = 0;
    }
  }

  car.throttle = approach(car.throttle, throttle, (throttle > car.throttle ? 7.8 : 22) * dt);
  car.brake = approach(car.brake, brake, (brake > car.brake ? 13 : 18) * dt);
  car.shiftTime = Math.max(0, car.shiftTime - dt);

  let ratio = car.gear === -1 ? 3.3 : RATIOS[car.gear - 1];
  const [fl, fr, rl, rr] = car.wheels;
  const shaftSpeed = Math.abs((fl.angularVelocity + fr.angularVelocity) * .22 +
    (rl.angularVelocity + rr.angularVelocity) * .28);
  const roadSpeed = Math.abs(car.forwardSpeed) / WHEEL_RADIUS;
  const wheelRpm = (.74 * roadSpeed + .26 * shaftSpeed) * RADIANS_TO_RPM;
  const linkedRpm = wheelRpm * ratio * FINAL_DRIVE;
  if (car.shiftTime === 0 && car.gear > 0) {
    if (car.gear < RATIOS.length && linkedRpm > 6600) {
      car.gear += 1;
      car.shiftTime = 0.23;
    } else if (car.gear > 1 && linkedRpm < (car.throttle > 0.55 ? 3220 : 2220)) {
      car.gear -= 1;
      car.shiftTime = 0.19;
    }
    ratio = RATIOS[car.gear - 1];
  }

  const clutch = unit(1 - Math.abs(car.forwardSpeed) / 9);
  const idleRpm = 970 + 1880 * car.throttle * clutch;
  const rpmTarget = clamp(Math.max(idleRpm, wheelRpm * ratio * FINAL_DRIVE), 970, 7240);
  car.rpm += (rpmTarget - car.rpm) * Math.min(1, dt * (car.shiftTime > 0 ? 15 : 11));
  const boostTarget = car.throttle * unit((car.rpm - 1900) / 1950);
  car.boost += (boostTarget - car.boost) * dt * (boostTarget > car.boost ? 2.7 : 6.0);

  const torqueCut = car.shiftTime > 0.07 ? 0.04 : 1 - car.shiftTime / 0.075;
  const revCut = 1 - unit((car.rpm - 6920) / 280);
  const powerBand = 0.77 + 0.23 * Math.exp(-Math.pow((car.rpm - 4300) / 2300, 2));
  const revLoad = 0.34 + 0.66 * unit((car.rpm - 1050) / 5000);
  const power = car.throttle * revCut * torqueCut;
  car.shift = car.shiftTime > 0;
  car.load = clamp(power * (0.72 + car.boost * 0.28) - (1 - car.throttle) * revLoad * (1 - clutch), -1, 1);

  const engineTorque = (171 + 161 * car.boost) * powerBand * power;
  const overrunTorque = 46 * revLoad * (1 - car.throttle) * (1 - clutch) * torqueCut;
  return (engineTorque - overrunTorque) * ratio * FINAL_DRIVE * 0.84 * (car.gear < 0 ? -1 : 1);
}

function updateSteering(car, input, dt) {
  const requested = clamp(input.steer || 0, -1, 1);
  const speed = Math.abs(car.forwardSpeed);
  if (input.keyboard) {
    const reversing = requested * car.steeringInput < 0;
    const rate = reversing ? 5.7 : requested === 0 ? 4.1 : 3.0;
    car.steeringInput = approach(car.steeringInput, reversing ? 0 : requested, rate * dt);
  } else {
    car.steeringInput += (requested - car.steeringInput) * Math.min(1, dt / .018);
  }
  // Progressive rack gain keeps parking lock and gives a road-speed tap a shallow turn.
  const angleLimit = input.keyboard
    ? (0.025 + 0.515 / (1 + Math.pow(speed / 6.3, 1.55))) * (1 - 0.09 * unit((speed - 17) / 20))
    : 0.54 - 0.40 * unit(speed / 40);
  const target = car.steeringInput * angleLimit;
  car.steer = approach(car.steer, target, (input.keyboard ? 2.2 : 6) * dt);
}

function differential(car, driveTorque) {
  const [fl, fr, rl, rr] = car.wheels;
  // Equal and opposite viscous coupling resists wheel-speed differences.
  const centre = couplingTorque(rl.angularVelocity + rr.angularVelocity - fl.angularVelocity - fr.angularVelocity, 2.7, 107);
  const front = couplingTorque(fr.angularVelocity - fl.angularVelocity, 4.05, 59);
  const rear = couplingTorque(rr.angularVelocity - rl.angularVelocity, 5.85, 72);
  const coupling = 0.13 + 0.87 * unit(Math.abs(driveTorque) / 540);
  const frontTorque = driveTorque * 0.22 + centre * coupling;
  const rearTorque = driveTorque * 0.28 - centre * coupling;
  return [frontTorque + front * coupling, frontTorque - front * coupling,
    rearTorque + rear * coupling, rearTorque - rear * coupling];
}

function couplingTorque(speedDifference, rate, capacity) {
  const torque = rate * speedDifference;
  return torque / (1 + Math.abs(torque) / capacity);
}

function serviceBrake(wheel, request, grip, lateralDemand, longitudinal, wet, dt) {
  const speed = Math.abs(longitudinal);
  const control = grip > 0 && request > 0 ? unit((speed - 3) / 3) : 0;
  const brakingSlip = (speed - Math.sign(longitudinal) * wheel.angularVelocity * WHEEL_RADIUS) / Math.max(4, speed);
  const cornering = unit(Math.abs(lateralDemand) / Math.max(1, grip));
  const torqueLimit = grip * WHEEL_RADIUS * (1.15 - 0.36 * cornering * cornering);
  const predicted = unit(1 - torqueLimit / Math.max(1, request));
  const feedback = Math.max(0, brakingSlip - (0.205 - 0.063 * wet)) * 2.65;
  const reduction = control * clamp(predicted + feedback, 0, 0.94);
  const target = 1 - reduction;
  wheel.brakePressure = approach(wheel.brakePressure, target, (target < wheel.brakePressure ? 21 : 8) * dt);
  return request * wheel.brakePressure;
}

function forceEnvelope(demand, wet) {
  const knee = .78;
  const crest = 1.22;
  if (demand <= knee) return 1;
  if (demand < crest) {
    const transition = demand - knee;
    return 1 - transition * transition / (.88 * demand);
  }
  const slide = unit((demand - crest) / 2);
  return (1 - (.15 + wet * .065) * slide * slide * (3 - 2 * slide)) / demand;
}

export function stepCar(car, input, dt = STEP) {
  const center = car.ground;
  const sin = Math.sin(car.heading);
  const cos = Math.cos(car.heading);
  const forwardSpeed = car.vx * sin + car.vz * cos;
  const rightSpeed = car.vx * cos - car.vz * sin;
  const driveTorque = updatePowertrain(car, unit(input.throttle || 0), unit(input.brake || 0), dt);
  const driveTorques = differential(car, driveTorque);
  const handbrake = unit(input.handbrake || 0);
  car.handbrake = approach(car.handbrake, handbrake, 16 * dt);
  updateSteering(car, input, dt);
  const steeringTangent = Math.tan(car.steer);

  let sprungForce = 0;
  let tireLoad = 0;
  let forceForward = 0;
  let forceRight = 0;
  let snowLoad = 0;
  let torqueYaw = -32 * car.yawRate;
  let torquePitch = 0;
  let torqueRoll = 0;
  car.absPulse = 0;
  for (const layout of wheelLayout) {
    const wheel = car.wheels[layout.index];
    const axleFromCOM = layout.z - WEIGHT_BIAS;
    const ground = wheel.ground;
    const normal = tireNormal(wheel);
    const support = sprungSupport(car, wheel, layout);
    const hubAcceleration = (normal - support - UNSPRUNG_WEIGHT) / UNSPRUNG_MASS;
    wheel.hubVelocity = clamp(wheel.hubVelocity + hubAcceleration * dt, -8, 8);
    wheel.hubHeight += wheel.hubVelocity * dt;

    // Inner and outer front wheels follow different radii through the steering rack.
    const steer = layout.front ? Math.atan(steeringTangent / (1 - layout.x * steeringTangent / 2.48)) : 0;
    const steerSin = Math.sin(steer);
    const steerCos = Math.cos(steer);
    const axleRightSpeed = rightSpeed + car.yawRate * axleFromCOM;
    const axleForwardSpeed = forwardSpeed - car.yawRate * layout.x;
    const longitudinal = axleForwardSpeed * steerCos + axleRightSpeed * steerSin;
    const lateral = axleRightSpeed * steerCos - axleForwardSpeed * steerSin;

    const slipAngle = Math.atan2(lateral, Math.max(2.7, Math.abs(longitudinal)));
    const wet = ground.wet;
    const filmSpeed = unit((Math.abs(longitudinal) - 16) / 22);
    const coefficient = ground.grip * (layout.front ? 0.985 : 1.025) * (1 - wet * 0.10 * filmSpeed);
    const loadRatio = normal / STATIC_LOAD;
    const stiffnessScale = Math.pow(loadRatio, 0.78);
    const grip = normal > 0 ? coefficient * normal * clamp(Math.pow(loadRatio, -.12), .82, 1.17) : 0;
    const longGrip = grip * (1.027 - .046 * wet);
    const sideGrip = grip * (1.012 - .028 * wet);
    const response = 1 - Math.exp(-dt * (Math.abs(longitudinal) + 7) / 0.24);
    wheel.lateralDeflection += ((normal > 0 ? slipAngle : 0) - wheel.lateralDeflection) * response;
    const camberThrust = .065 * (wheel.camber + Math.atan(ground.bank));
    const sideDemand = -(layout.front ? 33200 : 36100) * stiffnessScale * (wheel.lateralDeflection - camberThrust);
    const brakeShare = layout.front ? 0.315 : 0.185;
    const brakeRequest = MASS * GRAVITY * WHEEL_RADIUS * 1.32 * car.brake * brakeShare;
    const brakeTorque = serviceBrake(wheel, brakeRequest, longGrip, sideDemand, longitudinal, wet, dt) +
      (layout.front ? 0 : 1760 * car.handbrake);
    car.absPulse = Math.max(car.absPulse, car.brake * (1 - wheel.brakePressure));
    const wheelTorque = driveTorques[layout.index];
    const freeSpin = approach(wheel.angularVelocity + wheelTorque / WHEEL_INERTIA * dt, 0, brakeTorque / WHEEL_INERTIA * dt);
    const relativeSpeed = freeSpin * WHEEL_RADIUS - longitudinal;
    const slipSpeed = Math.max(3.5, Math.abs(longitudinal));
    const longRelaxation = dt * (Math.abs(longitudinal) + 10) / .168;
    const longMemory = wheel.longitudinalDeflection;
    let longitudinalForce = 0;
    let lateralForce = 0;
    let slip = 0;

    if (normal > 0) {
      const stiffness = 13400 * stiffnessScale;
      // Backward Euler couples tread deflection to wheel inertia during brake release.
      const wheelFeedback = dt * stiffness * WHEEL_RADIUS * WHEEL_RADIUS / (WHEEL_INERTIA * slipSpeed);
      const longDemand = stiffness * (longMemory + longRelaxation * relativeSpeed / slipSpeed)
        / (1 + longRelaxation * (1 + wheelFeedback));
      slip = Math.hypot(longDemand / longGrip, sideDemand / sideGrip);
      const scale = forceEnvelope(slip, wet);
      longitudinalForce = longDemand * scale;
      lateralForce = sideDemand * scale;
    }

    const wheelRight = lateralForce * steerCos + longitudinalForce * steerSin;
    const wheelForward = longitudinalForce * steerCos - lateralForce * steerSin;
    sprungForce += support;
    tireLoad += normal;
    if (ground.surface === 'snow') snowLoad += normal;
    forceForward += wheelForward;
    forceRight += wheelRight;
    torqueYaw += axleFromCOM * wheelRight - layout.x * wheelForward;
    torquePitch += (layout.z - SPRUNG_WEIGHT_BIAS) * support + CENTER_HEIGHT * wheelForward;
    torqueRoll -= layout.x * support + CENTER_HEIGHT * wheelRight;

    wheel.angularVelocity = clamp(freeSpin - longitudinalForce * WHEEL_RADIUS / WHEEL_INERTIA * dt, -200, 340);
    wheel.spin += wheel.angularVelocity * dt;
    wheel.steer = steer;
    wheel.load = normal / STATIC_LOAD;
    wheel.slip = clamp(slip, 0, 2.5);
    wheel.slipForward = wheel.angularVelocity * WHEEL_RADIUS - longitudinal;
    wheel.slipSide = lateral;
    wheel.slipRatio = clamp(wheel.slipForward / slipSpeed, -3, 3);
    wheel.longitudinalDeflection = normal > 0
      ? (longMemory + longRelaxation * wheel.slipRatio) / (1 + longRelaxation) : 0;
    wheel.slipAngle = slipAngle;
  }

  car.verticalAcceleration = sprungForce / SPRUNG_MASS - GRAVITY;
  car.vy += car.verticalAcceleration * dt;
  car.y += car.vy * dt;
  car.pitchRate += (torquePitch / 1650 - 0.25 * car.pitchRate) * dt;
  car.rollRate += (torqueRoll / 620 - 0.28 * car.rollRate) * dt;
  car.yawRate += torqueYaw / YAW_INERTIA * dt;
  car.pitch += car.pitchRate * dt;
  car.roll += car.rollRate * dt;
  car.heading += car.yawRate * dt;

  const rolling = Math.tanh(forwardSpeed * 1.5) * (132 * tireLoad + 438 * snowLoad) / (MASS * GRAVITY);
  const drag = 0.40 * forwardSpeed * Math.abs(forwardSpeed);
  const gravityForward = -GRAVITY * center.grade;
  const gravityRight = -GRAVITY * center.bank;
  const accelForward = (forceForward - rolling - drag) / MASS;
  const accelRight = forceRight / MASS;
  let accelX = sin * accelForward + cos * accelRight + center.tx * gravityForward + center.rx * gravityRight;
  let accelZ = cos * accelForward - sin * accelRight + center.tz * gravityForward + center.rz * gravityRight;

  // The snow verge cushions excursions progressively before the deep ploughed bank.
  const edge = Math.abs(center.offset) - center.width - 0.70;
  if (edge > 0) {
    const side = Math.sign(center.offset);
    const across = (car.vx * center.rx + car.vz * center.rz) * side;
    const resistance = Math.max(0, edge * (9.7 + edge * 3.4) + across * 4.6);
    accelX -= center.rx * resistance * side + car.vx * Math.min(1.5, edge * 0.80);
    accelZ -= center.rz * resistance * side + car.vz * Math.min(1.5, edge * 0.80);
  }

  car.forwardAcceleration = accelX * sin + accelZ * cos;
  car.lateralAcceleration = accelX * cos - accelZ * sin;
  car.vx += accelX * dt;
  car.vz += accelZ * dt;
  car.x += car.vx * dt;
  car.z += car.vz * dt;
  car.impact = 0;
  if (Math.abs(center.offset) + BODY_REACH + Math.hypot(car.vx, car.vz) * dt * 2 >= NEAREST_FACE) {
    car.impact = collide(car, contact(car.x, car.z, center.s));
  }
  car.speed = Math.hypot(car.vx, car.vz);
  const poseSin = Math.sin(car.heading);
  const poseCos = Math.cos(car.heading);
  car.forwardSpeed = car.vx * poseSin + car.vz * poseCos;
  car.lateralSpeed = car.vx * poseCos - car.vz * poseSin;
  const position = contact(car.x, car.z, center.s);
  car.ground = position;
  car.s = position.s;
  car.offset = position.offset;
  car.onRoad = Math.abs(position.offset) <= position.width;
  car.covered = position.s >= GALLERY.start && position.s < GALLERY.end
    && Math.abs(position.offset) <= position.width + 0.55;
  for (const layout of wheelLayout) {
    const wheel = car.wheels[layout.index];
    const previousHeight = wheel.roadHeight;
    sampleWheel(car, wheel, layout, poseSin, poseCos);
    wheel.roadVelocity = (wheel.roadHeight - previousHeight) / dt;
    placeWheel(car, wheel, layout);
  }
  return car;
}
