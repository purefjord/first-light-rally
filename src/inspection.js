import { sample } from './course.js';

export const INSPECTION_MODES = ['exterior', 'wheel', 'cockpit'];
export const INSPECTION_WHEELS = ['FL', 'FR', 'RL', 'RR'];
const SUN_DIRECTION = [-.67, .56, .53];
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function locate(pose, x, y, z) {
  const si = Math.sin(pose.heading), co = Math.cos(pose.heading);
  return [pose.x + co * x + si * z, pose.y + y, pose.z - si * x + co * z];
}

function orbitEye(target, heading, yaw, pitch, radius) {
  const horizontal = radius * Math.cos(pitch);
  return [
    target[0] + horizontal * Math.sin(heading + yaw),
    target[1] + radius * Math.sin(pitch),
    target[2] + horizontal * Math.cos(heading + yaw)
  ];
}

export class InspectionRig {
  constructor(model) {
    this.model = model;
    this.wheel = 0;
    this.select('exterior');
  }

  select(mode) {
    if (!INSPECTION_MODES.includes(mode)) return;
    this.mode = mode;
    this.yaw = mode === 'exterior' ? -.83 : 0;
    this.pitch = mode === 'exterior' ? .255 : .083;
    this.distance = mode === 'exterior' ? 5.2 : 1.94;
    if (mode === 'cockpit') this.pitch = 0;
  }

  selectWheel(index) {
    if (!Number.isInteger(index) || index < 0 || index >= INSPECTION_WHEELS.length) return;
    this.wheel = index;
    this.select('wheel');
  }

  orbit(yawDelta, pitchDelta) {
    if (this.mode === 'cockpit') {
      this.yaw = clamp(this.yaw + yawDelta, -.63, .63);
      this.pitch = clamp(this.pitch + pitchDelta, -.33, .26);
    } else if (this.mode === 'wheel') {
      this.yaw = clamp(this.yaw + yawDelta, -.72, .72);
      this.pitch = clamp(this.pitch + pitchDelta, -.04, .50);
    } else {
      this.yaw = Math.atan2(Math.sin(this.yaw + yawDelta), Math.cos(this.yaw + yawDelta));
      this.pitch = clamp(this.pitch + pitchDelta, .08, .89);
    }
  }

  zoom(amount) {
    if (this.mode === 'cockpit') {
      this.distance = clamp(this.distance + amount * .5, 1.05, 2.8);
    } else {
      this.distance = clamp(this.distance + amount,
        this.mode === 'wheel' ? 1.21 : 3.05, this.mode === 'wheel' ? 3.12 : 8.9);
    }
  }

  scene(pose) {
    let eye, target, fov, near;
    if (this.mode === 'cockpit') {
      eye = this.model.eye(pose);
      const forward = this.model.target(pose);
      const horizon = Math.atan2(forward[0] - eye[0], forward[2] - eye[2]);
      const pitch = Math.atan2(forward[1] - eye[1], Math.hypot(forward[0] - eye[0], forward[2] - eye[2]));
      target = orbitEye(eye, horizon, this.yaw, pitch + this.pitch, 10);
      fov = .76 + this.distance * .15;
      near = .085;
    } else if (this.mode === 'wheel') {
      const wheel = pose.wheels[this.wheel];
      const side = this.wheel % 2 ? 1 : -1;
      const axle = this.wheel < 2 ? 1 : -1;
      target = [wheel.x, wheel.y - .11, wheel.z];
      const yaw = side * (Math.PI / 2 - axle * .48) + this.yaw;
      eye = orbitEye(target, pose.heading, yaw, this.pitch, this.distance);
      eye[1] = Math.max(eye[1], sample(pose.s).y + .11);
      fov = .66;
      near = .055;
    } else {
      target = locate(pose, 0, .19, .10);
      eye = orbitEye(target, pose.heading, this.yaw, this.pitch, this.distance);
      fov = .78;
      near = .095;
    }
    const cockpit = this.mode === 'cockpit';
    return {
      eye, target, fov, near, cockpit, inspection: true, sun: SUN_DIRECTION,
      fog: 0, materialDetail: true,
      name: this.mode === 'wheel' ? INSPECTION_WHEELS[this.wheel] + ' CONTACT' : this.mode.toUpperCase()
    };
  }
}
