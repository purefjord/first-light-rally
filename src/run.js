import { COURSE_LENGTH, ROAD_HALF_WIDTH, SECTORS, sample } from './course.js';

const gates = [0, ...SECTORS].map(sample);
const bestKey = 'first-light-rally:blackglass:v1';
const tau = 2 * Math.PI;
export const REPLAY_HZ = 60;

export function formatTime(seconds, precision = 3) {
  const units = 10 ** precision;
  const total = Math.max(0, Math.floor(seconds * units + 1e-6));
  const minutes = Math.floor(total / (60 * units));
  const whole = Math.floor(total / units) % 60;
  const fraction = precision ? '.' + String(total % units).padStart(precision, '0') : '';
  return minutes + ':' + String(whole).padStart(2, '0') + fraction;
}

export function readBest() {
  try {
    const best = JSON.parse(localStorage.getItem(bestKey));
    if (best && Number.isFinite(best.time) && best.time > 0 && best.splits?.length === 3 &&
      best.splits.every(split => Number.isFinite(split) && split > 0)) return best;
  } catch {}
  return null;
}

export function writeBest(best) {
  try { localStorage.setItem(bestKey, JSON.stringify(best)); } catch {}
}

export function newAttempt() {
  return { eligible: true, recoveries: 0, splits: [], nextGate: 0 };
}

export function checkGate(attempt, before, after, elapsed, dt) {
  const gate = gates[attempt.nextGate];
  if (!gate || Math.abs(after.s - gate.s) > 12) return null;
  const side = pose => (pose.x - gate.x) * gate.tx + (pose.z - gate.z) * gate.tz;
  const from = side(before);
  const to = side(after);
  if (from >= 0 || to < 0) return null;
  const fraction = -from / (to - from);
  const x = before.x + (after.x - before.x) * fraction;
  const z = before.z + (after.z - before.z) * fraction;
  if (Math.abs((x - gate.x) * gate.rx + (z - gate.z) * gate.rz) > ROAD_HALF_WIDTH) return null;
  const time = elapsed + dt * fraction;
  attempt.nextGate++;
  if (attempt.nextGate > 1) attempt.splits.push(time);
  return { time, finished: attempt.nextGate === gates.length, sector: attempt.nextGate - 2 };
}

export function recoveryDistance(car, attempt) {
  const next = gates[attempt.nextGate]?.s ?? COURSE_LENGTH;
  return Math.min(next - 5, Math.max(-5, car.s - 8));
}

const bodyKeys = ['x', 'y', 'z', 'heading', 'pitch', 'roll', 's', 'offset', 'speed', 'forwardSpeed',
  'vx', 'vy', 'vz', 'yawRate', 'forwardAcceleration', 'lateralAcceleration', 'verticalAcceleration',
  'rpm', 'gear', 'load', 'boost', 'shift', 'shiftTime', 'absPulse', 'throttle', 'brake', 'handbrake', 'steer', 'onRoad', 'covered'];
const wheelKeys = ['x', 'y', 'z', 'steer', 'spin', 'angularVelocity', 'compression', 'load',
  'camber', 'travelRate', 'tireDeflection', 'slip', 'slipAngle', 'slipRatio', 'slipForward', 'slipSide',
  'wet', 's', 'offset', 'contact'];
const booleans = new Set(['shift', 'covered', 'onRoad', 'contact']);
const discrete = new Set(['gear', 'surface', ...booleans]);
const surfaces = ['dry', 'wet', 'snow'];
const wheelStride = wheelKeys.length + 1;
const stride = 1 + bodyKeys.length + 4 * wheelStride;
const pageSize = stride * 480;

export function copyPose(car) {
  const pose = {};
  for (const key of bodyKeys) pose[key] = car[key];
  pose.wheels = car.wheels.map(wheel => {
    const copy = { surface: wheel.surface };
    for (const key of wheelKeys) copy[key] = wheel[key];
    return copy;
  });
  return pose;
}

function mix(a, b, t, key) {
  if (a === undefined || b === undefined || discrete.has(key) || typeof a === 'boolean') return t < .5 ? a : b;
  if (key === 'heading') {
    const difference = ((b - a + Math.PI) % tau + tau) % tau - Math.PI;
    return a + difference * t;
  }
  return a + (b - a) * t;
}

export function interpolatePose(before, after, t) {
  const result = {};
  for (const key of bodyKeys) result[key] = mix(before[key], after[key], t, key);
  result.wheels = before.wheels.map((wheel, i) => {
    const next = after.wheels[i];
    const output = {};
    for (const key of wheelKeys) output[key] = mix(wheel[key], next[key], t, key);
    output.surface = mix(wheel.surface, next.surface, t, 'surface');
    return output;
  });
  return result;
}

export class Tape {
  constructor() {
    this.pages = [];
    this.length = 0;
    this.duration = 0;
  }

  push(car, time) {
    const absolute = this.length * stride;
    const pageIndex = Math.floor(absolute / pageSize);
    const page = this.pages[pageIndex] ?? (this.pages[pageIndex] = new Float32Array(pageSize));
    let i = absolute % pageSize;
    page[i++] = time;
    for (const key of bodyKeys) page[i++] = Number(car[key] ?? 0);
    for (const wheel of car.wheels) {
      for (const key of wheelKeys) page[i++] = Number(wheel[key] ?? 0);
      page[i++] = Math.max(0, surfaces.indexOf(wheel.surface));
    }
    this.duration = time;
    this.length++;
  }

  timeAt(index) {
    const absolute = index * stride;
    return this.pages[Math.floor(absolute / pageSize)][absolute % pageSize];
  }

  poseAt(index) {
    const absolute = index * stride;
    const page = this.pages[Math.floor(absolute / pageSize)];
    let i = absolute % pageSize + 1;
    const pose = {};
    for (const key of bodyKeys) {
      const value = page[i++];
      pose[key] = booleans.has(key) ? Boolean(value) : value;
    }
    pose.wheels = [];
    for (let w = 0; w < 4; w++) {
      const wheel = {};
      for (const key of wheelKeys) {
        const value = page[i++];
        wheel[key] = booleans.has(key) ? Boolean(value) : value;
      }
      wheel.surface = surfaces[page[i++]];
      pose.wheels.push(wheel);
    }
    return pose;
  }

  at(time) {
    if (!this.length) return null;
    if (time <= 0 || this.length < 2) return this.poseAt(0);
    if (time >= this.duration) return this.poseAt(this.length - 1);
    let left = 0;
    let right = this.length - 1;
    while (right - left > 1) {
      const middle = (left + right) >> 1;
      if (this.timeAt(middle) <= time) left = middle;
      else right = middle;
    }
    const leftTime = this.timeAt(left);
    const blend = (time - leftTime) / Math.max(1e-6, this.timeAt(right) - leftTime);
    const a = this.poseAt(left);
    const b = this.poseAt(right);
    if (Math.hypot(a.x - b.x, a.z - b.z) > 4.5) return blend < .97 ? a : b;
    return interpolatePose(a, b, blend);
  }
}
