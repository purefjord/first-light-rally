import { COURSE_LENGTH, GALLERY, ROAD_HALF_WIDTH, WET, roadPoint, sample, smooth } from './course.js';

const mix = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const angleDelta = (target, from) => Math.atan2(Math.sin(target - from), Math.cos(target - from));
const offset = (pose, x, y, z, heading = pose.heading) => {
  const si = Math.sin(heading);
  const co = Math.cos(heading);
  return [pose.x + co * x + si * z, pose.y + y, pose.z - si * x + co * z];
};
const camera = (eye, target, fov, name, trackside = false) => ({ eye, target, fov, name, trackside });

export function wetMirrorPlane(pose) {
  if (pose.s < WET.start - 14 || pose.s > WET.end + 13) return undefined;
  const at = clamp(pose.s, WET.start, WET.end);
  const lateral = clamp(pose.offset || 0, 0, ROAD_HALF_WIDTH - .4);
  const road = sample(at);
  const origin = roadPoint(road, lateral, .009);
  const ahead = roadPoint(sample(at + .5), lateral);
  const behind = roadPoint(sample(at - .5), lateral);
  const right = roadPoint(road, lateral + .4);
  const left = roadPoint(road, lateral - .4);
  const [ax, ay, az] = ahead.map((value, index) => value - behind[index]);
  const [bx, by, bz] = right.map((value, index) => value - left[index]);
  const normal = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
  const length = Math.hypot(...normal);
  return { origin, normal: normal.map(value => value / length) };
}

const edits = [
  { from: -32, to: 104, at: 32, offset: 6.5, height: 1.01, name: 'START GATE', fov: .69 },
  { from: 164, to: 290, at: 242, offset: -6.5, height: 1.15, name: 'RIDGE SWEEPER', fov: .66 },
  { from: 416, to: 524, at: 485, offset: 5.6, height: .91, name: 'FIRST CREST', fov: .72 },
  { from: 2450, to: 2605, at: 2520, offset: 6.3, height: 1.22, name: 'RED SNOW FENCE', fov: .72 },
  { from: 2620, to: 2780, at: 2722, offset: -6.0, height: 1.22, name: 'FINAL HAIRPIN', fov: .77 },
  { from: 2925, to: 3064, at: COURSE_LENGTH + 12, offset: -6.3, height: 1.35, name: 'TIMING BEAM', fov: .75 }
];
const replayViews = ['director', 'chase', 'cockpit'];

export class Cameras {
  constructor(model) {
    this.model = model;
    this.view = 'chase';
    this.replayView = 'director';
    this.reducedMotion = false;
    this.reset();
  }

  toggle() {
    this.view = this.view === 'chase' ? 'cockpit' : 'chase';
    this.reset();
    return this.view;
  }

  toggleReplay() {
    this.replayView = replayViews[(replayViews.indexOf(this.replayView) + 1) % replayViews.length];
    this.reset();
    return this.replayView;
  }

  reset() {
    this.smoothed = null;
    this.mode = '';
    this.dwell = 0;
    this.cue = [0, 0, 0];
  }

  get(pose, phase, dt) {
    this.dwell += dt;
    if (dt > 0) {
      const acceleration = phase === 'gate' || phase === 'finish' || this.reducedMotion
        ? [0, 0, 0] : [pose.lateralAcceleration, pose.verticalAcceleration, pose.forwardAcceleration];
      this.cue = this.cue.map((previous, axis) => {
        const measured = clamp(acceleration[axis] || 0, -24, 24);
        const response = axis === 1 ? 16 : 10;
        return previous + (measured - previous) * (1 - Math.exp(-dt * response));
      });
    }
    let shot;
    if (phase === 'gate') {
      const drift = this.reducedMotion ? 0 : .5 - .5 * Math.cos(this.dwell * .24);
      shot = this.hero(pose, drift);
    } else if (phase === 'finish') {
      shot = this.finish(pose);
    } else if (phase === 'replay') {
      if (this.replayView === 'chase') shot = this.chase(pose);
      else if (this.replayView === 'cockpit') shot = this.cockpit(pose);
      else shot = this.replay(pose);
    } else if (this.view === 'cockpit') shot = this.cockpit(pose);
    else shot = this.chase(pose);

    if (this.mode !== shot.name || !this.smoothed) this.smoothed = shot;
    else if (shot.name === 'CHASE' && dt > 0) {
      const blend = 1 - Math.exp(-dt * 8.5);
      this.smoothed = {
        ...shot,
        eye: mix(this.smoothed.eye, shot.eye, blend),
        target: mix(this.smoothed.target, shot.target, 1 - Math.exp(-dt * 10.5))
      };
    } else if (shot.trackside && dt > 0) {
      this.smoothed = { ...shot, target: mix(this.smoothed.target, shot.target, 1 - Math.exp(-dt * 8.5)) };
    } else if (dt > 0) this.smoothed = shot;
    this.mode = shot.name;
    let scene = this.smoothed;
    if (!this.reducedMotion && (shot.name === 'CHASE' || scene.cockpit) && phase !== 'gate' && phase !== 'finish') {
      // Road vibration: phase from stage distance (replays shake identically),
      // amplitude from speed, harder off the asphalt; the onboard camera is rigid.
      const speed = Math.min(1, Math.abs(pose.speed || 0) / 45);
      const rough = pose.wheels?.some(wheel => wheel.surface === 'snow') ? 2.2 : 1;
      const s = pose.s || 0;
      const amount = speed * speed * rough * (scene.cockpit ? .0045 : .0065);
      const v = (Math.sin(s * 2.31) * .6 + Math.sin(s * 3.73 + 1.3) * .4) * amount;
      const h = (Math.sin(s * 1.77 + .4) * .5 + Math.sin(s * 4.19) * .5) * amount * .5;
      const shake = [h * Math.cos(pose.heading || 0), v, -h * Math.sin(pose.heading || 0)];
      scene = { ...scene, eye: scene.eye.map((c, i) => c + shake[i]),
        target: scene.target.map((c, i) => c + shake[i] * (scene.cockpit ? 3 : .4)) };
    }
    if (shot.trackside && phase === 'replay') {
      scene.focus = Math.hypot(scene.eye[0] - pose.x, scene.eye[1] - pose.y - .18, scene.eye[2] - pose.z);
    }
    scene.fogCeiling = 100;   // the valley mist pool's top (renderer.js MIST); density is spatial
    scene.waterPlane = scene.cockpit ? undefined : wetMirrorPlane(pose);
    return scene;
  }

  hero(pose, drift = 0) {
    const eye = offset(pose, -5.62 - .44 * drift, 1.27 + .14 * drift, -3.35 + .72 * drift);
    const target = offset(pose, -.44, .43, 1.28);
    return camera(eye, target, .82, 'START GATE');
  }

  finish(pose) {
    const eye = offset(pose, 4.7, 1.04, 5.4);
    const target = offset(pose, .65, .47, -.57);
    return camera(eye, target, .85, 'FINISH');
  }

  cockpit(pose) {
    const eye = this.model.eye(pose);
    const ahead = this.model.target(pose);
    const ground = sample(pose.s);
    const excessPitch = clamp((pose.pitch || 0) - Math.atan(ground.grade), -.11, .11);
    const compensation = this.reducedMotion ? .76 : .43;
    const [side, up, forward] = this.reducedMotion ? [0, 0, 0] : this.cue;
    const displaced = offset(pose, clamp(-side * .0039, -.043, .043),
      clamp(-up * .0027, -.036, .036), clamp(-forward * .0043, -.044, .044));
    const eyeShift = [displaced[0] - pose.x, displaced[1] - pose.y, displaced[2] - pose.z];
    const seated = eye.map((coordinate, index) => coordinate + eyeShift[index]);
    const dx = ahead[0] - eye[0];
    const dz = ahead[2] - eye[2];
    const yaw = this.reducedMotion ? 0 : clamp((pose.yawRate || 0) * .17, -.080, .080);
    const si = Math.sin(yaw), co = Math.cos(yaw);
    const target = [seated[0] + dx * co + dz * si,
      ahead[1] + eyeShift[1] - Math.hypot(dx, dz) * Math.tan(excessPitch * compensation),
      seated[2] - dx * si + dz * co];
    return { ...camera(seated, target, 1.05, 'COCKPIT'), cockpit: true, near: .09 };
  }

  chase(pose) {
    const speed = Math.min(1, (pose.speed || 0) / 56);
    const dynamic = this.reducedMotion ? 0 : speed;
    const slipHeading = (pose.forwardSpeed || 0) > 4
      ? angleDelta(Math.atan2(pose.vx, pose.vz), pose.heading) : 0;
    const [side, up, forward] = this.reducedMotion ? [0, 0, 0] : this.cue;
    const direction = this.reducedMotion ? 0 : clamp(.24 * slipHeading + (pose.yawRate || 0) * .08, -.15, .15);
    const lookHeading = pose.heading + direction;
    const eye = offset(pose, clamp(-side * .017, -.22, .22),
      2.17 + dynamic * .24 + clamp(-up * .010, -.12, .12),
      -6.75 - dynamic * .75 - clamp(forward * .034, -.40, .34), lookHeading);
    const target = offset(pose, 0, .34, 9.0 + dynamic * 6, lookHeading);
    const groundBehind = sample(pose.s - 6.5);
    eye[1] = Math.max(eye[1], groundBehind.y + 1.58);
    return camera(eye, target, .81 + dynamic * .072, 'CHASE');
  }

  replay(pose) {
    if (pose.s > GALLERY.end - 70 && pose.s < WET.end + 36) {
      const mark = sample(WET.start + 42);
      const eye = roadPoint(mark, -5.20, .90);
      const stop = sample(WET.start + 67);
      const rest = [stop.x, stop.y + .62, stop.z];
      const follow = [pose.x, pose.y + .19, pose.z];
      const target = mix(follow, rest, smooth(WET.start + 50, WET.start + 83, pose.s));
      return camera(eye, target, .81, 'GALLERY EXIT', true);
    }
    const shot = edits.find(edit => pose.s >= edit.from && pose.s < edit.to);
    if (shot) return this.trackside(pose, shot.at, shot.offset, shot.height, shot.name, shot.fov);
    if (pose.s >= GALLERY.start + 7 && pose.s < GALLERY.end - 70) return this.cockpit(pose);
    return this.chase(pose);
  }

  trackside(pose, s, offsetMetres, y, name, fov) {
    const eye = roadPoint(sample(s), offsetMetres, y);
    return camera(eye, [pose.x, pose.y + .18, pose.z], fov, name, true);
  }
}

export function listener(scene) {
  const dx = scene.target[0] - scene.eye[0];
  const dz = scene.target[2] - scene.eye[2];
  const dy = scene.target[1] - scene.eye[1];
  const norm = Math.hypot(dx, dz) || 1, length = Math.hypot(dx, dy, dz) || 1;
  return { x: scene.eye[0], y: scene.eye[1], z: scene.eye[2], rightX: dz / norm, rightZ: -dx / norm,
    forwardX: dx / length, forwardY: dy / length, forwardZ: dz / length };
}
