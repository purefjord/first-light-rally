// Blackglass Pass. Distances and elevations are measured in metres.
// Heading is clockwise from +Z. The right-hand road verge has positive offset.
export const COURSE_LENGTH = 3000;
export const ROAD_HALF_WIDTH = 4.4;
export const COURSE_MIN = -32;
export const COURSE_MAX = 3064;
export const GALLERY = { start: 570, end: 702 };
export const WET = { start: 714, end: 814 };
export const VIADUCT = { start: 1128, end: 1406 };

// Roadside barriers. This is the gameplay truth: physics.js collides with them and
// environment.js draws them from the same data.
// W-beam guardrails as [start s, end s, side]. The beam's back sits RAIL_BACK from the centre
// line and its crest (the face a car meets) 83 mm nearer; the ends ramp down over 7 m and flare.
export const RAILS = [
  [80, 311, 1], [446, 570, 1], [797, 852, -1], [928, 1067, -1], [1224, 1412, 1],
  [VIADUCT.start, VIADUCT.end, -1], [1550, 1741, 1], [1828, 1988, -1], [2030, 2192, 1], [2270, 2437, 1],
  [2632, 2800, -1], [2898, 3046, -1],
];
export const RAIL_BACK = 4.84;
export const RAIL_FACE = RAIL_BACK - .083;
export function railEnds(s, lo, hi) {
  const ramp = Math.min(smooth(lo, lo + 7, s), 1 - smooth(hi - 7, hi, s));
  return { drop: -.78 * (1 - ramp), flare: .7 * (1 - ramp) * (1 - ramp) };
}
// Avalanche gallery: the kerb in front of the mountain-side wall (left), and the columns on the
// open side (right) with their footings, one every 9 m.
export const GALLERY_WALL = 5.13;
export const GALLERY_COLUMNS = { first: GALLERY.start + 4.45, spacing: 9, offset: 5.25, radius: .48 };
export const ROAD_JOINTS = [
  { s: GALLERY.start + 1.25, skew: .086, width: .065, contactHalfLength: .32, depth: .0027 },
  { s: GALLERY.start + 36.5, skew: -.062, width: .048, contactHalfLength: .29, depth: .0017 },
  { s: GALLERY.end - 39.2, skew: .074, width: .049, contactHalfLength: .29, depth: .0018 },
  { s: GALLERY.end - 1.4, skew: -.096, width: .072, contactHalfLength: .34, depth: .0029 },
];
export const DRAIN_GRATES = {
  positions: [714, 731, 754, 782, 809], offset: 4.18,
  halfWidth: .135, halfLength: .30, contactHalfWidth: .23, contactHalfLength: .42,
};
export const FENCE = { start: 2480, end: 2660 };
export const SECTORS = [702, 1775, COURSE_LENGTH];
export const SECTOR_NAMES = ['The Ridge', 'The Gallery', 'The Cloud Line'];

export const HEADINGS = [
  [-32, .21], [64, .21], [110, .29], [257, .71], [316, .71],
  [390, .49], [485, .17], [537, .17], [600, .21], [690, .20],
  [720, .23], [750, .49], [784, 1.06], [821, 1.62], [877, 1.80],
  [931, 2.03], [966, 2.49], [1006, 3.19], [1052, 3.53], [1106, 3.46],
  [1208, 3.28], [1302, 3.19], [1398, 3.42], [1489, 3.55], [1537, 3.53],
  [1571, 3.21], [1610, 2.43], [1648, 1.51], [1690, .62], [1760, .18],
  [1855, .04], [1935, -.20], [1983, -.14], [2040, .39], [2115, .81],
  [2169, .83], [2245, .51], [2350, .11], [2442, -.11], [2515, -.22],
  [2568, -.12], [2610, .15], [2650, .63], [2680, 1.28], [2711, 2.10],
  [2744, 2.94], [2780, 3.23], [2855, 3.20], [2942, 3.07], [3020, 3.02], [3064, 3.02],
];

export const ELEVATIONS = [
  [-32, 244.4], [0, 244], [94, 241], [200, 236], [317, 229], [410, 224],
  [459, 225.43], [478, 225.73], [485, 225.76], [504, 224.49], [527, 221.45], [570, 215], [622, 211],
  [702, 202], [784, 194], [885, 187], [1005, 175], [1108, 169],
  [1240, 162], [1340, 154], [1498, 145], [1610, 136], [1730, 124],
  [1890, 114], [2025, 104], [2160, 93], [2320, 82], [2460, 70],
  [2600, 61], [2696, 54], [2820, 46], [3000, 36], [3064, 33],
];

const STEP = 2;
const cap = (value, min, max) => Math.min(max, Math.max(min, value));
export const smooth = (a, b, value) => {
  const t = cap((value - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;

function controls(knots) {
  const slopes = knots.slice(1).map(([s, value], i) => (value - knots[i][1]) / (s - knots[i][0]));
  return knots.map(([s, value], i) => {
    const before = slopes[i - 1] ?? slopes[i];
    const after = slopes[i] ?? before;
    const slope = before * after > 0 ? 2 * before * after / (before + after) : 0;
    return { s, value, slope };
  });
}

function evaluate(knots, s) {
  let end = 1;
  while (end < knots.length - 1 && s > knots[end].s) end++;
  const a = knots[end - 1];
  const b = knots[end];
  const span = b.s - a.s;
  const t = cap((s - a.s) / span, 0, 1);
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    value: (2 * t3 - 3 * t2 + 1) * a.value + (t3 - 2 * t2 + t) * a.slope * span +
      (-2 * t3 + 3 * t2) * b.value + (t3 - t2) * b.slope * span,
    slope: ((6 * t2 - 6 * t) * (a.value - b.value)) / span +
      (3 * t2 - 4 * t + 1) * a.slope + (3 * t2 - 2 * t) * b.slope,
  };
}

const headings = controls(HEADINGS);
const elevations = controls(ELEVATIONS);

function bankAt(s, curve) {
  const normalBank = cap(-curve * 3.8, -.091, .091);
  const galleryBank = smooth(699, 729, s) * (1 - smooth(774, 808, s));
  return normalBank + galleryBank * .049 + .009 * Math.sin(s * .014);
}

export const samples = [];
let x = COURSE_MIN * Math.sin(HEADINGS[0][1]);
let z = COURSE_MIN * Math.cos(HEADINGS[0][1]);
for (let s = COURSE_MIN; s <= COURSE_MAX; s += STEP) {
  const heading = evaluate(headings, s);
  const elevation = evaluate(elevations, s);
  const tx = Math.sin(heading.value);
  const tz = Math.cos(heading.value);
  samples.push({ s, x, y: elevation.value, z, heading: heading.value, tx, tz, rx: tz, rz: -tx,
    bank: bankAt(s, heading.slope), grade: elevation.slope, curvature: heading.slope, width: ROAD_HALF_WIDTH });
  const midHeading = evaluate(headings, s + STEP / 2).value;
  x += STEP * Math.sin(midHeading);
  z += STEP * Math.cos(midHeading);
}

export function sample(s) {
  const index = cap((s - COURSE_MIN) / STEP, 0, samples.length - 1);
  const low = Math.min(Math.floor(index), samples.length - 2);
  const t = index - low;
  const a = samples[low];
  const b = samples[low + 1];
  const heading = mix(a.heading, b.heading, t);
  const tx = Math.sin(heading);
  const tz = Math.cos(heading);
  return { s: mix(a.s, b.s, t), x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), z: mix(a.z, b.z, t),
    heading, tx, tz, rx: tz, rz: -tx, bank: mix(a.bank, b.bank, t), grade: mix(a.grade, b.grade, t),
    curvature: mix(a.curvature, b.curvature, t), width: ROAD_HALF_WIDTH };
}

function project(x, z, first, end) {
  let distanceSquared = Infinity;
  let s = 0;
  for (let i = first; i < end; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = cap(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz), 0, 1);
    const ex = x - a.x - dx * t;
    const ez = z - a.z - dz * t;
    const nextDistance = ex * ex + ez * ez;
    if (nextDistance < distanceSquared) {
      distanceSquared = nextDistance;
      s = a.s + STEP * t;
    }
  }
  return { s, distanceSquared };
}

export function locate(x, z, hintS) {
  const end = samples.length - 1;
  let nearest;
  if (Number.isFinite(hintS)) {
    const i = cap(Math.round((hintS - COURSE_MIN) / STEP), 0, end);
    nearest = project(x, z, Math.max(0, i - 88), Math.min(end, i + 88));
  }
  if (!nearest || nearest.distanceSquared > 60 * 60) nearest = project(x, z, 0, end);
  const p = sample(nearest.s);
  p.offset = (x - p.x) * p.rx + (z - p.z) * p.rz;
  p.distance = Math.sqrt(nearest.distanceSquared);
  return p;
}

export function wetEdge(s) {
  const strength = smooth(WET.start, 751, s) * (1 - smooth(784, WET.end, s));
  return ROAD_HALF_WIDTH - strength * (3.48 + .15 * Math.sin(s * .37) + .13 * Math.sin(s * .83));
}

export function roadJointS(joint, offset) {
  return joint.s + joint.skew * offset;
}

function nearestRoadJoint(s, offset) {
  if (s < GALLERY.start - 3 || s > GALLERY.end + 3) return null;
  let nearest = null;
  let closest = Infinity;
  for (const joint of ROAD_JOINTS) {
    const distance = Math.abs(s - roadJointS(joint, offset));
    if (distance < closest) {
      closest = distance;
      nearest = joint;
    }
  }
  return nearest;
}

export function roadJointDistance(s, offset) {
  const joint = nearestRoadJoint(s, offset);
  return joint ? s - roadJointS(joint, offset) : Infinity;
}

function footprint(value) {
  const center = Math.max(0, 1 - value * value);
  return center * center;
}

export function roadTexture(s, offset, wet = 0) {
  const shoulder = Math.abs(offset);
  const snow = smooth(ROAD_HALF_WIDTH - .06, ROAD_HALF_WIDTH + .27, shoulder);
  const brokenEdge = smooth(3.48, 4.57, shoulder) * (1 - smooth(5.10, 6.60, shoulder));
  const baseline = Math.sin(s * 1.1 + offset * 1.3) * .0015 +
    Math.sin(s * 2.6 - offset * .82) * .00061;
  const phase = .83 * Math.sin(s * .71 + offset * 1.87);
  const grit = Math.sin(s * 4.08 - offset * 2.62 + phase) * .00113 +
    Math.sin(s * 5.61 + offset * 3.71 - phase) * .00054;
  let height = baseline * mix(.78, 2.6, snow) + grit * brokenEdge * (.52 + 1.28 * snow);
  let grain = .22 - .08 * wet + brokenEdge * (.13 + .33 * snow + .06 * Math.sin(s * .39 + offset * 2.7));

  const joint = nearestRoadJoint(s, offset);
  if (joint && shoulder < ROAD_HALF_WIDTH + .12) {
    // The loaded tire bridges a narrow joint, so the contact depression is wider than the visible seal.
    const contact = footprint((s - roadJointS(joint, offset)) / joint.contactHalfLength);
    height -= joint.depth * contact;
    grain += .39 * contact;
  }

  const drain = DRAIN_GRATES;
  const across = offset - drain.offset;
  if (s > drain.positions[0] - drain.contactHalfLength && s < drain.positions.at(-1) + drain.contactHalfLength &&
      Math.abs(across) < drain.contactHalfWidth) {
    const overlap = footprint(across / drain.contactHalfWidth);
    for (const grate of drain.positions) {
      const contact = overlap * footprint((s - grate) / drain.contactHalfLength);
      height += contact * .0021;
      grain += contact * .34;
    }
  }
  return { height, grain: cap(grain, 0, 1) };
}

export function roadHeight(p, offset) {
  const outside = Math.max(0, Math.abs(offset) - ROAD_HALF_WIDTH);
  const snowbank = smooth(0, 1.35, outside) * (1 - smooth(2.5, 7.1, outside));
  const bankThickness = .58 + .25 * Math.sin(p.s * .031 + Math.sign(offset)) + .14 * Math.sin(p.s * .091);
  return p.y + p.bank * cap(offset, -8, 8) - .012 * Math.min(Math.abs(offset), ROAD_HALF_WIDTH) +
    snowbank * bankThickness;
}

export function roadPoint(p, offset, lift = 0) {
  return [p.x + p.rx * offset, roadHeight(p, offset) + lift, p.z + p.rz * offset];
}

export function contact(x, z, hintS) {
  const p = locate(x, z, hintS);
  const off = Math.abs(p.offset);
  const asphalt = off <= ROAD_HALF_WIDTH;
  const inside = p.offset - wetEdge(p.s);
  const wet = asphalt && p.s > WET.start && p.s < WET.end ? smooth(-.13, .37, inside) : 0;
  p.centerY = p.y;
  p.y = roadHeight(p, p.offset);
  p.wet = wet;
  p.grip = asphalt ? mix(1.04, .58, wet) : .41;
  p.surface = asphalt ? (wet > .11 ? 'wet' : 'dry') : 'snow';
  return p;
}
