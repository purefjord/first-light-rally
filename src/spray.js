import { REPLAY_HZ } from './run.js';

const MAX_LIFE = 1.58;
const WATER = [.77, .84, .89];
const MIST = [.70, .79, .84];
const SNOW = [.88, .91, .87];
const WIND_X = .48;
const WIND_Z = -.19;

function random(seed) {
  let n = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function waterJet(nozzle, r, v, strength, fine) {
  const vy = fine ? 1.40 + r * 1.75 : .45 + r * 1.88;
  return {
    ...nozzle,
    vx: nozzle.vx - nozzle.sin * (2.1 + r * 4.4) + nozzle.cos * nozzle.side * (.4 + v * 2.55),
    vy,
    vz: nozzle.vz - nozzle.cos * (2.1 + r * 4.4) - nozzle.sin * nozzle.side * (.4 + v * 2.55),
    gravity: 6.15, drag: 1.8, life: .23 + r * .33, width: (fine ? .04 : .09) + v * .105,
    swell: .37, opacity: strength * (.43 + v * .26),
    stretch: 1.45 + v * .75, angle: (r - .50) * 2.2,
    color: WATER
  };
}

function sprayMist(nozzle, r, v, strength) {
  return {
    ...nozzle,
    vx: nozzle.vx + nozzle.cos * nozzle.side * (.3 + v * 1.82),
    vy: .22 + r * 1.1,
    vz: nozzle.vz - nozzle.sin * nozzle.side * (.3 + v * 1.82),
    gravity: .70, drag: 2.75, life: .76 + r * .81, width: .17 + v * .24,
    swell: 2.25, opacity: strength * (.14 + v * .12),
    stretch: 1 + v * .50, angle: (r - .50) * 1.4,
    color: MIST
  };
}

function snowPowder(nozzle, r, v, strength) {
  return {
    ...nozzle,
    vx: nozzle.vx - nozzle.sin * r * 4 + nozzle.cos * nozzle.side * (.7 + v * 3.50),
    vy: .33 + r * 1.65,
    vz: nozzle.vz - nozzle.cos * r * 4 - nozzle.sin * nozzle.side * (.7 + v * 3.50),
    gravity: 2.50, drag: 1.65, life: .45 + r * .52, width: .11 + v * .23,
    swell: 1.22, opacity: strength * (.27 + v * .30),
    stretch: 1 + v * .38, angle: (r - .50) * 2.5,
    color: SNOW
  };
}

export class Spray {
  constructor() {
    this.drops = [];
    this.time = 0;
    this.tick = 0;
  }

  clear(time = 0) {
    this.drops.length = 0;
    this.time = time;
    this.tick = Math.floor(time * REPLAY_HZ + .0001);
  }

  update(pose, time, tape) {
    const nextTick = Math.floor(time * REPLAY_HZ + .0001);
    const firstTick = Math.max(this.tick + 1, nextTick - Math.ceil(MAX_LIFE * REPLAY_HZ));
    for (let tick = firstTick; tick <= nextTick; tick++) this.emit(tape ? tape.at(tick / REPLAY_HZ) : pose, tick);
    this.tick = nextTick;
    this.time = time;
    this.drops = this.drops.filter(drop => time - drop.time < drop.life);
  }

  emit(pose, tick) {
    if (!pose || pose.speed < 3) return;
    const pace = Math.min(1, (pose.speed - 3) / 22);
    for (let index = 0; index < pose.wheels.length; index++) {
      const wheel = pose.wheels[index];
      if (!wheel.contact) continue;
      const snow = wheel.surface === 'snow';
      const wet = wheel.wet || 0;
      if (wet < .09 && !snow) continue;
      const scrub = Math.min(1, Math.abs(wheel.slipAngle || 0) * 4 + Math.abs(wheel.slipRatio || 0) * .55);
      const pressure = Math.min(1.1, .38 + wheel.load * .62);
      const strength = (snow ? .22 + .35 * scrub : wet) * pressure * (.18 + .80 * pace + .22 * scrub);
      const seed = tick * 59 + index * 35731;
      if (random(seed) > strength) continue;
      const heading = pose.heading + (wheel.steer || 0);
      const cos = Math.cos(heading);
      const sin = Math.sin(heading);
      const side = index % 2 ? 1 : -1;
      const downstream = pose.speed * (.49 + random(seed + 2) * .19);
      const nozzle = {
        x: wheel.x - sin * .22 + cos * side * .065,
        y: wheel.y - .25,
        z: wheel.z - cos * .22 - sin * side * .065,
        vx: pose.vx * .77 - sin * downstream,
        vz: pose.vz * .77 - cos * downstream,
        sin, cos, side,
        time: tick / REPLAY_HZ
      };
      const r = random(seed + 3);
      const v = random(seed + 4);
      if (snow) {
        this.drops.push(snowPowder(nozzle, r, v, strength));
      } else {
        this.drops.push(waterJet(nozzle, r, v, strength, false));
        if (random(seed + 5) < strength * .74) {
          this.drops.push(waterJet(nozzle, random(seed + 9), random(seed + 10), strength, true));
        }
        if (random(seed + 6) < .42 + pace * .39) {
          this.drops.push(sprayMist(nozzle, random(seed + 7), random(seed + 8), strength));
        }
      }
    }
  }

  seek(tape, time) {
    this.clear(Math.max(0, time - MAX_LIFE));
    this.update(tape.at(time), time, tape);
  }

  points() {
    const time = this.time;
    return this.drops.map(drop => {
      const age = Math.max(0, time - drop.time);
      const ratio = age / drop.life;
      const travel = (1 - Math.exp(-age * drop.drag)) / drop.drag;
      const fadeIn = Math.min(1, .42 + age * 22);
      return {
        x: drop.x + drop.vx * travel + WIND_X * (age - travel),
        z: drop.z + drop.vz * travel + WIND_Z * (age - travel),
        y: drop.y + Math.max(-.045, drop.vy * travel - .5 * drop.gravity * age * age),
        size: drop.width * (.78 + ratio * drop.swell),
        alpha: drop.opacity * fadeIn * (1 - ratio) ** 1.6,
        stretch: drop.stretch, angle: drop.angle, color: drop.color
      };
    });
  }
}
