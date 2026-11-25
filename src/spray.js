import { REPLAY_HZ } from './run.js';

const MAX_LIFE = 2.1;
const WATER = [.77, .84, .89];
const MIST = [.70, .79, .84];
const SNOW = [.88, .91, .87];
const CLUMP = [.80, .83, .84];
const STEAM = [.84, .86, .88];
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

// Packed snow torn out by the tread: small dense lumps that arc out and drop fast.
function snowClump(nozzle, r, v, strength) {
  return {
    ...nozzle,
    vx: nozzle.vx * .9 - nozzle.sin * r * 2 + nozzle.cos * nozzle.side * (.8 + v * 2.8),
    vy: 1.0 + r * 2.4,
    vz: nozzle.vz * .9 - nozzle.cos * r * 2 - nozzle.sin * nozzle.side * (.8 + v * 2.8),
    gravity: 9.8, drag: .7, life: .35 + r * .55, width: .028 + v * .035,
    swell: .25, opacity: Math.min(.95, .55 + strength * .5), stretch: 1.15, angle: (r - .5) * 3,
    color: CLUMP
  };
}

// The rooster tail behind a driven wheel at speed: powder thrown high that hangs and drifts.
function roosterTail(nozzle, r, v, strength) {
  return {
    ...nozzle,
    vx: nozzle.vx * .55 + nozzle.cos * nozzle.side * (.3 + v * 1.4),
    vy: 2.0 + r * 2.6,
    vz: nozzle.vz * .55 - nozzle.sin * nozzle.side * (.3 + v * 1.4),
    gravity: 1.3, drag: 2.1, life: 1.0 + r * .9, width: .2 + v * .22,
    swell: 3.2, opacity: strength * (.12 + v * .1), stretch: 1, angle: (r - .5) * 2,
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
    if (!pose) return;
    this.exhaust(pose, tick);
    if (pose.speed < 3) return;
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
      if (!snow && random(seed) > strength) continue;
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
        // A tyre ploughing the shoulder throws a roost, not a few flakes: up to three powder
        // puffs and a clump per tick, and a rooster tail behind the rear wheels at speed.
        const roost = Math.min(3, (.6 + 2.4 * pace) * pressure * (.7 + .6 * scrub));
        for (let k = 0; k < roost; k++) {
          if (k + 1 > roost && random(seed + 20 + k) > roost - k) break;
          this.drops.push(snowPowder(nozzle, random(seed + 30 + k), random(seed + 40 + k), strength));
        }
        if (random(seed + 11) < .35 + .5 * pace) this.drops.push(snowClump(nozzle, random(seed + 12), random(seed + 13), strength));
        if (index >= 2 && random(seed + 14) < pace * (.45 + .5 * scrub)) {
          this.drops.push(roosterTail(nozzle, random(seed + 15), random(seed + 16), strength));
        }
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

  // Cold-air condensation from the twin tailpipes: puffs that swell, drift
  // with the wind, rise a little and thin out; thicker on throttle and revs.
  exhaust(pose, tick) {
    const load = Math.min(1, .3 + (pose.throttle || 0) * .45 + Math.min(1, (pose.rpm || 900) / 7500) * .35);
    const sin = Math.sin(pose.heading), cos = Math.cos(pose.heading);
    for (let pipe = 0; pipe < 2; pipe++) {
      const seed = tick * 73 + pipe * 91943 + 7;
      if (random(seed) > .95 * load) continue;
      const px = .625 + (pipe ? .057 : -.057), pz = -2.24;
      const r = random(seed + 1), v = random(seed + 2);
      const jet = 1.2 + load * 2.2;
      this.drops.push({
        x: pose.x + px * cos + pz * sin, y: pose.y - .337, z: pose.z - px * sin + pz * cos,
        vx: (pose.vx || 0) * .55 - sin * jet + (r - .5) * .5,
        vy: .15 + v * .25,
        vz: (pose.vz || 0) * .55 - cos * jet + (v - .5) * .5,
        gravity: -.45, drag: 2.8, life: .8 + r * 1.2, width: .035 + v * .03,
        swell: 9, opacity: .025 + load * .035, stretch: 1, angle: (r - .5) * 3,
        color: STEAM, time: tick / REPLAY_HZ
      });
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
