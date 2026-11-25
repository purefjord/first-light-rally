// External QA controller. Outputs the same normalized axes as a standard gamepad.
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const radians = value => Math.atan2(Math.sin(value), Math.cos(value));
function smooth(start, end, value) {
  const t = clamp((value - start) / (end - start), 0, 1);
  return t * t * (3 - 2 * t);
}

function targetOffset(s, line) {
  // 'snow' (look-dev and audio only): right-hand wheels in the snow beyond the tarmac.
  // (s 330-440: the right shoulder has no guardrail there, environment.js RAILS.)
  if (line === 'snow') return 4.9 * smooth(330, 355, s) * (1 - smooth(415, 440, s));
  const apex = smooth(680, 754, s) * (1 - smooth(801, 895, s));
  return (line === 'dry' ? -2.05 : 2.40) * apex;
}

function targetSpeed(s, line, sample) {
  let speed = 34.3;
  for (let ahead = 1; ahead < 115; ahead += 3) {
    const distance = s + ahead;
    const radius = 1 / Math.max(.001, Math.abs(sample(distance).curvature));
    const water = smooth(728, 757, distance) * (1 - smooth(790, 813, distance));
    let lateralLimit = 4.5;
    if (line === 'wet') lateralLimit -= water * 1.6;
    const curveSpeed = Math.sqrt(radius * lateralLimit);
    speed = Math.min(speed, Math.sqrt(curveSpeed * curveSpeed + 5.2 * ahead));
  }
  if (line === 'wide') {
    const overspeed = smooth(690, 729, s) * (1 - smooth(764, 816, s));
    speed += overspeed * 6.8;
    const settle = smooth(758, 771, s) * (1 - smooth(835, 885, s));
    speed += (Math.min(speed, 14) - speed) * settle;
  }
  return speed;
}

export function drive(car, line, sample) {
  const {s, x, z, heading, speed, vx, vz} = car;
  const look = 6.0 + Math.max(0, speed) * .56;
  const p = sample(s + look);
  const offset = targetOffset(p.s, line);
  const dx = p.x + p.rx * offset - x;
  const dz = p.z + p.rz * offset - z;
  const desiredHeading = Math.atan2(dx, dz);
  const actualHeading = speed > 6 ? heading + .28 * radians(Math.atan2(vx, vz) - heading) : heading;
  const curvature = 2 * Math.sin(radians(desiredHeading - actualHeading)) / Math.max(look * .70, Math.hypot(dx, dz));
  const turn = Math.atan((2.48 + .00065 * speed * speed) * curvature);
  const controlScale = .54 - .40 * clamp(speed / 40, 0, 1);
  const delta = targetSpeed(s, line, sample) - speed;
  return {
    steer: clamp(turn / controlScale, -1, 1),
    throttle: clamp(.16 + .30 * delta, 0, 1),
    brake: clamp(-.30 - .23 * delta, 0, 1),
  };
}
