import { DRAIN_GRATES, GALLERY, roadJointDistance, roadTexture, sample, smooth } from './course.js';
import { WHEEL_RADIUS } from './physics.js';

const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const follow = (value, target, dt, time) => target + (value - target) * Math.exp(-dt / time);
const radians = 2 * Math.PI;
const soundSpeed = 333;
const ringTeeth = 51;
const pinionTeeth = 12;
const drivenTeeth = [60, 40, 31, 25, 24];
const galleryEnd = sample(GALLERY.end);
const galleryStart = sample(GALLERY.start);

function slabInterval(before, after, center, extent) {
  const travel = after - before;
  if (Math.abs(travel) < .00001)
    return Math.abs(before - center) <= extent ? [-Infinity, Infinity] : [Infinity, -Infinity];
  const near = (center - extent - before) / travel;
  const far = (center + extent - before) / travel;
  return [Math.min(near, far), Math.max(near, far)];
}

function grateEntry(before, after) {
  const { positions, offset, contactHalfWidth, contactHalfLength } = DRAIN_GRATES;
  const start = Math.min(before.distance, after.distance);
  const last = Math.max(before.distance, after.distance);
  if (last < positions[0] - contactHalfLength || start > positions[positions.length - 1] + contactHalfLength)
    return -1;
  const [across, clear] = slabInterval(before.offset, after.offset, offset, contactHalfWidth);
  if (across > 1 || clear < 0 || across > clear) return -1;
  for (const s of positions) {
    if (s + contactHalfLength < start || s - contactHalfLength > last) continue;
    if (Math.abs(before.distance - s) <= contactHalfLength &&
      Math.abs(before.offset - offset) <= contactHalfWidth) continue;
    const [enter, exit] = slabInterval(before.distance, after.distance, s, contactHalfLength);
    const time = Math.max(enter, across);
    if (time >= 0 && time <= Math.min(exit, clear, 1)) return time;
  }
  return -1;
}

function spread(distance, reference) {
  return reference / Math.hypot(reference, distance);
}

function location(source, listener, motion) {
  const dx = source.x - listener.x;
  const dy = source.y - listener.y;
  const dz = source.z - listener.z;
  const distance = Math.max(.35, Math.hypot(dx, dy, dz));
  const radial = (motion.x * dx + motion.y * dy + motion.z * dz) / distance;
  const right = dx * listener.rightX + dz * listener.rightZ;
  return {
    distance,
    pan: clamp(.93 * right / distance, -.96, .96),
    // Listener space (m right, up, forward of the ear) for the HRTF panners.
    at: [right, dx * listener.upX + dy * listener.upY + dz * listener.upZ,
      dx * listener.forwardX + dy * listener.forwardY + dz * listener.forwardZ],
    doppler: soundSpeed / (soundSpeed + clamp(radial, -75, 75)),
  };
}

function carPoint(car, sin, cos, side, up, along) {
  return { x: car.x + side * cos + along * sin, y: car.y + up, z: car.z - side * sin + along * cos };
}

function galleryAcoustics(car, tail, listener, direct, trackside) {
  const s = car.s ?? 0;
  const amount = smooth(GALLERY.start - 4, GALLERY.start + 3, s) *
    (1 - smooth(GALLERY.end - 1, GALLERY.end + 4, s)) * (1 - smooth(5, 5.6, Math.abs(car.offset ?? 0)));
  if (amount < .0001) return { amount: 0 };
  const road = sample(s);
  const wallOffset = (tail.x - road.x) * road.rx + (tail.z - road.z) * road.rz + 5.37;
  const wall = { x: tail.x - 2 * wallOffset * road.rx, y: tail.y, z: tail.z - 2 * wallOffset * road.rz };
  const ceiling = { x: tail.x, y: 2 * (road.y + 5.44) - tail.y, z: tail.z };
  const entryDistance = Math.hypot(listener.x - galleryStart.x, listener.z - galleryStart.z);
  const exitDistance = Math.hypot(listener.x - galleryEnd.x, listener.z - galleryEnd.z);
  const opening = exitDistance < entryDistance ? galleryEnd : galleryStart;
  const portal = { x: opening.x, y: opening.y + 1.35, z: opening.z };
  const portalReach = Math.hypot(tail.x - portal.x, tail.y - portal.y, tail.z - portal.z);
  const path = (point, strength, cutoff, extension = 0) => {
    const echo = location(point, listener, { x: 0, y: 0, z: 0 });
    return {
      delay: clamp((echo.distance + extension - direct.distance) / soundSpeed, .004, .22),
      gain: strength * amount * (trackside ? spread(echo.distance + extension, 12) : clamp(direct.distance / echo.distance, .2, .8)),
      pan: echo.pan,
      cutoff,
    };
  };
  return {
    amount,
    wall: path(wall, trackside ? .42 : .71, 4260),
    ceiling: path(ceiling, trackside ? .36 : .66, 5310),
    portal: path(portal, trackside ? .68 : .08, 2240, portalReach),
    scatter: { delay: .078, gain: amount * (trackside ? .14 * spread(direct.distance, 13) : .19), pan: .47, cutoff: 1800 },
  };
}

function wheelAcoustics(wheel, index, car, ear, motion, speed, trackside, cockpit) {
  const contact = wheel?.contact === false ? 0 : clamp(wheel?.load ?? 1, 0, 1.8) ** .71;
  const wet = clamp(wheel?.wet ?? 0);
  const surface = wheel?.surface || 'dry';
  const snow = surface === 'snow';
  const distance = wheel?.s ?? car.s ?? 0;
  const offset = wheel?.offset ?? car.offset ?? 0;
  const grain = contact > .02 && speed > .8 ? roadTexture(distance, offset, wet).grain : 0;
  const loaded = location(wheel ?? car, ear, motion);
  const side = index % 2 === 0 ? -1 : 1;
  // Where the wheel really is relative to the camera, in every view (was a fixed +/-.53 in the
  // chase view and +/-.62 in the cockpit, whatever the car's angle).
  const pan = loaded.pan;
  const volume = (trackside ? spread(loaded.distance, 4.4) * 1.08 : cockpit ? .62 : 1) * contact;
  const asphaltSpeed = clamp(speed / 32);
  const treadSpeed = Math.abs(wheel?.angularVelocity ?? speed / WHEEL_RADIUS) * WHEEL_RADIUS;
  const skidSpeed = Math.abs(wheel?.slipForward ?? (wheel?.slipRatio ?? 0) * speed);
  const lateralSpeed = Math.abs(wheel?.slipSide ?? Math.tan(wheel?.slipAngle ?? 0) * speed);
  const combinedSpeed = Math.hypot(skidSpeed * .85, lateralSpeed);
  const saturation = clamp(((wheel?.slip ?? 0) - .45) / .85);
  const scrub = saturation * clamp((combinedSpeed - .4) / 5.7) ** .78;
  // Tyre-road noise rises ~35 dB per decade of speed (CPX measurements): amplitude ~ v^1.75.
  const roll = asphaltSpeed ** 1.75 * volume * (.86 + .14 * clamp(treadSpeed / 10));
  const doppler = trackside ? loaded.doppler : 1;
  const spin = wheel?.spin ?? 0;
  const ripple = .95 + .05 * Math.cos(spin * 3 + index * .31);
  const compacting = clamp((wheel?.travelRate ?? 0) / 1.7);
  const crush = snow ? roll * (.032 + .115 * grain + compacting * .10) : roll * .012 * grain;
  // Physical snow contact (contact-voice.js): crunch from compaction, spray from the tread
  // (wheelspin throws more), rumble from load changes. volume carries distance and cabin.
  const onSnow = snow && contact > .02;
  const snowCrunch = onSnow ? .45 * volume * clamp(speed / 25) ** .7 * (.55 + .45 * clamp(contact)) : 0;
  const snowSpray = onSnow ? .5 * volume * clamp((treadSpeed - 1.5) / 28) ** 1.2 : 0;
  const snowRumble = onSnow ? .33 * volume * clamp(speed / 18) * (.6 + compacting * .8) : 0;
  return {
    pan, at: loaded.at, wet, contact, doppler, surface, distance, offset, grain, volume,
    snowCrunch, snowSpray, snowRumble, treadSpeed: treadSpeed * doppler,
    joint: roadJointDistance(distance, offset),
    playRate: (.54 + clamp(treadSpeed / 44) * .8 + index * .024) * doppler,
    lowCut: ((snow ? 300 : 160) + speed * 8.4 + skidSpeed * 11) * doppler,
    grainCut: ((snow ? 580 : 850) + speed * 8 + treadSpeed * 1.8) * doppler,
    crushCut: ((snow ? 231 : 367) + treadSpeed * 6 + grain * 151) * doppler,
    waterCut: (1350 + speed * 29) * doppler,
    scrubCut: (670 + speed * 12 + combinedSpeed * 31 - wet * 240 + index * 57) * doppler,
    scrubQ: snow ? 1.05 : 5.5 - wet * 3.3,
    low: roll * ripple * (snow ? .34 : .093) * (1 - wet * .53),
    grainNoise: roll * ripple * (snow ? .044 + grain * .058 : .102 + grain * .045) * (1 - wet * .51),
    crush,
    water: wet * roll * (.36 + clamp(combinedSpeed / 10) * .20),
    scrub: roll * scrub * (snow ? .26 : .64 - wet * .32),
    snowEntry: clamp((lateralSpeed + compacting * 1.8) / 5.2) * volume,
    bump: clamp((wheel?.travelRate ?? 0) / 3) * clamp(((wheel?.load ?? 1) - 1.15) / 2.2),
  };
}

export class VehicleAcoustics {
  constructor() {
    this.shaft = 0;
    this.pressure = 0;
    this.previous = null;
    this.liftReady = false;
    this.lastLift = -1;
    this.lastChassis = -1;
    this.lastImpact = -1;
    this.lastScrape = -1;
    this.lastWater = [-1, -1, -1, -1];
    this.lastJoint = [-1, -1, -1, -1];
    this.lastSnow = [-1, -1, -1, -1];
    this.loadSide = 0;
    this.lastLash = -1;
    this.lastPad = -1;
    this.antilag = 0;
  }

  sample(car, camera, dt, time, { trackside = false, cockpit = false, cut = false } = {}) {
    const speed = Math.abs(car.speed ?? 0);
    const rpm = car.rpm || 970;
    const sin = Math.sin(car.heading ?? 0);
    const cos = Math.cos(car.heading ?? 0);
    const throttle = clamp(car.throttle ?? 0);
    const brake = clamp(car.brake ?? 0);
    const load = car.load ?? throttle;
    const driven = clamp(load * .92 + Math.max(load, 0) ** .6 * .08);
    const overrun = clamp(-load);
    const pressureTarget = clamp(car.boost ?? throttle * clamp((rpm - 1900) / 3600));
    const onBoost = clamp((rpm - 1550) / 4800) * throttle;
    const prior = this.previous;
    const frame = clamp(dt || 1 / 60, .001, .12);
    const continuous = !cut && prior && Math.hypot(car.x - prior.x, car.z - prior.z) < 2 + speed * frame * 2.4;
    if (!continuous) {
      this.pressure = pressureTarget;
      this.shaft = clamp(.27 * pressureTarget + .73 * onBoost);
      this.liftReady = false;
    }
    const storedPressure = this.pressure;
    this.pressure = follow(this.pressure, pressureTarget, frame, pressureTarget > this.pressure ? .082 : .115);
    this.shaft = follow(this.shaft, clamp(.64 * pressureTarget + .36 * onBoost), frame, .15);
    if (throttle > .27 && this.pressure > .17) this.liftReady = true;

    const listener = camera?.eye ?? camera?.position ?? camera;
    const ear = {
      x: listener?.x ?? listener?.[0] ?? car.x,
      y: listener?.y ?? listener?.[1] ?? car.y,
      z: listener?.z ?? listener?.[2] ?? car.z,
      rightX: camera?.rightX ?? cos, rightZ: camera?.rightZ ?? -sin,
      forwardX: camera?.forwardX ?? sin, forwardY: camera?.forwardY ?? 0, forwardZ: camera?.forwardZ ?? cos,
    };
    // Up = forward x right (right is horizontal; x right, y up, z forward is left-handed here).
    ear.upX = ear.forwardY * ear.rightZ;
    ear.upY = ear.forwardZ * ear.rightX - ear.forwardX * ear.rightZ;
    ear.upZ = -ear.forwardY * ear.rightX;
    const tail = carPoint(car, sin, cos, .57, -.29, -2.12);
    const intake = carPoint(car, sin, cos, -.29, .23, 1.35);
    const movingListener = continuous && trackside &&
      Math.hypot(ear.x - prior.ear.x, ear.y - prior.ear.y, ear.z - prior.ear.z) < 1.4 + speed * frame;
    const motion = {
      x: (car.vx ?? 0) - (movingListener ? clamp((ear.x - prior.ear.x) / frame, -48, 48) : 0),
      y: (car.vy ?? 0) - (movingListener ? clamp((ear.y - prior.ear.y) / frame, -20, 20) : 0),
      z: (car.vz ?? 0) - (movingListener ? clamp((ear.z - prior.ear.z) / frame, -48, 48) : 0),
    };
    const tailMotion = { ...motion, x: motion.x + (car.yawRate ?? 0) * (tail.z - car.z), z: motion.z - (car.yawRate ?? 0) * (tail.x - car.x) };
    const intakeMotion = { ...motion, x: motion.x + (car.yawRate ?? 0) * (intake.z - car.z), z: motion.z - (car.yawRate ?? 0) * (intake.x - car.x) };
    const rear = location(tail, ear, tailMotion);
    const front = location(intake, ear, intakeMotion);
    const gallery = galleryAcoustics(car, tail, ear, rear, trackside);
    const look = (sin * (car.x - ear.x) + cos * (car.z - ear.z)) / Math.max(1, rear.distance);
    const tailDoppler = trackside ? rear.doppler : 1;
    const bayDoppler = trackside ? front.doppler : 1;
    const tailLevel = trackside ? spread(rear.distance, 6.4) * (1.10 + .32 * clamp(look, -1, 1)) * (1 - gallery.amount * .46)
      : cockpit ? .72 : 1;
    const bayLevel = trackside ? spread(front.distance, 5.6) * (.81 - .27 * clamp(look, -1, 1)) * (1 - gallery.amount * .56)
      : cockpit ? 1 : .55;
    const film = car.wheels ?? [];
    const tires = film.map((wheel, index) => wheelAcoustics(wheel, index, car, ear, motion, speed, trackside, cockpit));
    const axleRate = index => ((Math.abs(film[index]?.angularVelocity ?? speed / WHEEL_RADIUS) +
      Math.abs(film[index + 1]?.angularVelocity ?? speed / WHEEL_RADIUS)) * .5) / radians;
    const frontRate = axleRate(0);
    const rearRate = axleRate(2);
    const wheelRate = (frontRate + rearRate) * .5;
    const gear = car.gear || 1;
    const shaftHz = wheelRate * ringTeeth / pinionTeeth;
    const clutch = car.shift ? .1 + .9 * (1 - clamp((car.shiftTime ?? .17) / .12)) ** 2 : 1;
    const driveMesh = Math.max(25, shaftHz * (gear < 0 ? 38 : drivenTeeth[gear - 1] ?? 24));
    const diffMesh = Math.max(20, rearRate * ringTeeth);
    const axleWindup = clamp(Math.abs(frontRate - rearRate) * .48);
    const rattle = clamp((car.absPulse ?? 0) * .8);
    const revs = clamp((rpm - 1200) / 5700);
    const idle = .095 * (1 - throttle) * (1 - clamp(speed / 10));
    const jitter = (.22 * Math.sin(time * 15.2) + .10 * Math.sin(time * 22.6)) * (1 - clamp(speed / 10)) * (1 - throttle);
    const crank = Math.max(7.3, rpm / 120) + jitter;
    const turbine = (602 + 1770 * this.shaft ** .88) * bayDoppler;
    const overdrive = (1 - driven) ** 1.25;
    const loadSide = load > .22 ? 1 : load < -.18 ? -1 : 0;
    const sideslip = (car.vx ?? 0) * cos - (car.vz ?? 0) * sin;
    const events = [];

    if (continuous) {
      if (gear !== prior.gear && speed > 5) {
        events.push({ kind: 'shift', amount: (.20 + .16 * driven + .09 * overrun) * bayLevel, pitch: bayDoppler });
        if (gear > prior.gear && storedPressure > .34) {
          events.push({ kind: 'crack', amount: storedPressure * tailLevel * .32, pitch: tailDoppler });
        }
      } else if (prior.shift && !car.shift && speed > 5) {
        events.push({ kind: 'engage', amount: (.20 + .34 * driven) * bayLevel, pitch: bayDoppler });
      } else if (!car.shift && speed > 4.8 && loadSide && this.loadSide && loadSide !== this.loadSide &&
        time - this.lastLash > .36) {
        events.push({ kind: 'lash', amount: (.08 + .22 * Math.abs(load)) * bayLevel, pitch: bayDoppler });
        this.lastLash = time;
      }
      if (this.liftReady && throttle < .15) {
        this.liftReady = false;
        if (storedPressure > .16 && time - this.lastLift > .36) {
          this.lastLift = time;
          events.push({ kind: 'lift', amount: storedPressure * bayLevel, pitch: bayDoppler });
          if (rpm > 3900 && storedPressure > .48) {
            events.push({ kind: 'crack', amount: storedPressure * tailLevel * .20, pitch: tailDoppler, antilag: true });
          }
          if (rpm > 4200 && storedPressure > .5) this.antilag = clamp((storedPressure - .25) * 1.3);
        }
      }
      let bump = 0;
      for (let index = 0; index < tires.length; index++) {
        const tire = tires[index];
        const previousTire = prior.tires[index];
        if (previousTire && speed > 4.5 && tire.contact > .12) {
          const span = tire.joint - previousTire.joint;
          const crosses = (previousTire.joint < 0 && tire.joint >= 0) ||
            (previousTire.joint > 0 && tire.joint <= 0);
          if (crosses && Math.abs(span) < Math.abs(tire.distance - previousTire.distance) * 1.15 + .22 &&
            time - this.lastJoint[index] > .083) {
            const delay = clamp(-previousTire.joint / span) * Math.min(frame, .025);
            events.push({ kind: 'joint', wheel: index, delay,
              amount: tire.volume * (.12 + .22 * clamp(speed / 30)) * (1 - tire.wet * .24),
              pitch: tire.doppler });
            this.lastJoint[index] = time;
          }
          const grate = grateEntry(previousTire, tire);
          if (grate >= 0 && time - this.lastJoint[index] > .083) {
            events.push({ kind: 'grate', wheel: index, delay: grate * Math.min(frame, .025),
              amount: tire.volume * (.105 + .16 * clamp(speed / 27)), pitch: tire.doppler });
            this.lastJoint[index] = time;
          }
          if (previousTire.surface !== 'snow' && tire.surface === 'snow' &&
            tire.snowEntry > .06 && time - this.lastSnow[index] > .22) {
            events.push({ kind: 'snow', wheel: index, amount: tire.snowEntry * .34, pitch: tire.doppler });
            this.lastSnow[index] = time;
          }
        }
        if (previousTire && previousTire.wet < .20 && tire.wet >= .20 && speed > 10 && tire.contact > .12 &&
          time - this.lastWater[index] > .23) {
          events.push({ kind: 'water', wheel: index, amount: tire.water * .38, pitch: tire.doppler });
          this.lastWater[index] = time;
        }
        if (tire.bump > .37 && (previousTire?.bump ?? 0) < .37) bump = Math.max(tire.bump, bump);
      }
      // Barrier hit (physics impulse, m/s): a heavy body thud, and a metallic bite on top.
      const impact = car.impact || 0;
      if (impact > .4 && time - this.lastImpact > .1) {
        this.lastImpact = time;
        const hit = clamp(impact / 7);
        const [right, forward] = car.impactAt ?? [0, 0];
        const where = location(carPoint(car, sin, cos, right, .05, forward), ear, motion);
        const level = trackside ? spread(where.distance, 5) : 1;
        events.push({ kind: 'impact', amount: (.3 + .7 * hit) * level * 1.15, pitch: bayDoppler, at: where.at, pan: where.pan });
        events.push({ kind: 'grate', amount: (.15 + .5 * hit) * level, pitch: bayDoppler * .7, at: where.at, pan: where.pan });
      } else if (impact > .03 && speed > 4 && time - this.lastScrape > .055) {
        // Held against the barrier: a run of short metallic grinds, quicker and louder with speed.
        this.lastScrape = time;
        const [right, forward] = car.impactAt ?? [0, 0];
        const where = location(carPoint(car, sin, cos, right, .05, forward), ear, motion);
        events.push({ kind: 'grate', amount: (.08 + .22 * clamp(speed / 35)) * (trackside ? spread(where.distance, 5) : 1),
          pitch: bayDoppler * (.55 + .35 * clamp(speed / 35)), at: where.at, pan: where.pan });
      }
      if (bump > .38 && time - this.lastChassis > .11) {
        this.lastChassis = time;
        events.push({ kind: 'bump', amount: bump * bayLevel * .51, pitch: bayDoppler });
      }
      const frontTire = (tires[1]?.contact ?? 0) > (tires[0]?.contact ?? 0) ? 1 : 0;
      const brakeTire = tires[frontTire];
      if (brakeTire?.contact > .22 && prior.brake <= .19 && brake > .19 && speed > 7.5 &&
        time - this.lastPad > .34) {
        events.push({ kind: 'pad', wheel: frontTire, amount: brakeTire.volume * (.08 + .18 * brake) *
          (1 - .35 * brakeTire.wet) * (cockpit ? 1 : .55), pitch: brakeTire.doppler });
        this.lastPad = time;
      }
    }
    this.antilag *= Math.exp(-frame / (throttle > .35 || !continuous ? .06 : .4));
    if (loadSide || !continuous) this.loadSide = loadSide;
    this.previous = { x: car.x, z: car.z, ear, gear, brake, shift: car.shift, tires };

    return {
      rpm: rpm + jitter * 120,
      load: driven > 0 ? driven : -overrun,
      boost: this.pressure,
      antilag: this.antilag,
      doppler: tailDoppler,
      crank: crank * tailDoppler,
      bayCrank: crank * bayDoppler,
      power: .024 + driven ** .74 * (.48 + .055 * revs),
      coast: .036 + idle + overdrive * (.116 + .10 * overrun),
      tail: { pan: rear.pan, at: rear.at, volume: Math.max(0, tailLevel),
        shell: Math.max(760, (cockpit ? 2820 : 5760) + driven * 1460 - rear.distance * (trackside ? 33 : 0)),
        chest: 2.4 + driven * 2.2, pipe: .15 + driven * .12 },
      bay: { pan: front.pan, at: front.at, volume: Math.max(0, bayLevel),
        runner: (460 + rpm * .066 + driven * 215) * bayDoppler,
        induction: driven * (.105 + .11 * revs), valves: .021 + (.04 * revs + .022 * overrun),
        shaft: turbine, blade: turbine * 6, turbo: .045 * this.shaft ** 1.35,
        airCut: (1660 + this.shaft * 2450) * bayDoppler,
        breeze: driven * (.10 + this.shaft * .30) },
      drive: { mesh: driveMesh * bayDoppler, diff: diffMesh * bayDoppler,
        meshGain: clamp(speed / 25) ** .9 * clutch * (.010 + driven * .028 + .021 * overrun) * (cockpit ? 1 : .44),
        diffGain: clamp(speed / 25) * (.009 + driven * .017 + overrun * .016 + axleWindup * .019) * (cockpit ? 1 : .55),
        abs: rattle * clamp(speed / 12) * (cockpit ? .083 : .039) },
      turbulence: { level: trackside ? .023 - gallery.amount * .013
        : (cockpit ? .60 : 1) * 1.84 * clamp(speed / 55) ** 3 * // dipole flow noise: ~60 dB per decade
          (.25 - gallery.amount * .15 + .045 * clamp(Math.abs(sideslip) / 7)),
      cutoff: 420 + speed * 43,
      pan: !trackside ? clamp(-sideslip / 26, -.21, .21) * (1 - gallery.amount * .48) : 0 },
      gallery,
      // Late reverberation sends (pre-distance). Inside the cockpit the cabin shields most of it.
      // A trackside microphone far from the car still hears less of the space than one beside it.
      reverb: { valley: (1 - gallery.amount) * (cockpit ? .012 : .028) * (trackside ? Math.sqrt(40 / (40 + rear.distance)) : 1),
        gallery: gallery.amount * (cockpit ? .006 : .013) },
      tires,
      events,
    };
  }

  reset() {
    this.antilag = 0;
    this.previous = null;
    this.liftReady = false;
  }
}
