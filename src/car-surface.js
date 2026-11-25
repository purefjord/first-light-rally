import { UNLOADED_RADIUS } from "./physics.js";

// Longitudinal stations in metres: z, shoulder half-width, deck height,
// deck half-width, sill height. Local zero follows the chassis datum.
export const bodyStations = [
  [-2.13, 0.754, 0.104, 0.667, -0.259],
  [-2.09, 0.848, 0.183, 0.736, -0.322],
  [-1.94, 0.889, 0.256, 0.786, -0.357],
  [-1.70, 0.919, 0.303, 0.808, -0.383],
  [-1.42, 0.935, 0.333, 0.808, -0.389],
  [-1.12, 0.927, 0.354, 0.796, -0.396],
  [-0.79, 0.897, 0.370, 0.778, -0.405],
  [-0.42, 0.879, 0.377, 0.768, -0.409],
  [ 0.04, 0.874, 0.383, 0.768, -0.409],
  [ 0.54, 0.883, 0.390, 0.772, -0.404],
  [ 0.81, 0.906, 0.381, 0.787, -0.395],
  [ 1.16, 0.935, 0.330, 0.804, -0.389],
  [ 1.43, 0.933, 0.294, 0.800, -0.374],
  [ 1.75, 0.907, 0.229, 0.780, -0.353],
  [ 2.04, 0.860, 0.158, 0.745, -0.328],
  [ 2.16, 0.770, 0.100, 0.684, -0.310],
];

// M11: the beltline sits ~10 cm higher than the v2.0 body (glasshouse ~1/3 of the height), the
// shoulder is a crisp crease instead of a 10 cm roll, and the deck/bonnet crown is flatter.
// Shoulder: from the glass sill (deck edge) a sloped top runs out to the crease, then a tight
// superellipse turn drops into the near-vertical body side.
export const CREASE = 0.058, CREASE_DROP = 0.024, CREASE_N = 5, DECK_CROWN = 0.014;
// Blistered arches: the side below the crease swells out around each wheel opening.
export const FLARE = 0.03;

const mix = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// Limiting tangents at extrema keeps shut lines and fender crests within
// their designed cross sections. The CPU anchors bolts and trim against the
// same cubic the GPU uses to generate the surrounding sheet metal.
const stationTangents = bodyStations.map((station, row) => {
  const previous = bodyStations[row - 1];
  const next = bodyStations[row + 1];
  return station.slice(1).map((value, index) => {
    const a = previous ? (value - previous[index + 1]) / (station[0] - previous[0]) : null;
    const b = next ? (next[index + 1] - value) / (next[0] - station[0]) : null;
    if (a === null || b === null) return a ?? b;
    return a * b > 0 ? 2 * a * b / (a + b) : 0;
  });
});

const profileIntervals = bodyStations.slice(0, -1).map((station, row) => {
  const next = bodyStations[row + 1];
  const length = next[0] - station[0];
  return station.slice(1).map((start, column) => {
    const delta = next[column + 1] - start;
    const startSlope = length * stationTangents[row][column];
    const endSlope = length * stationTangents[row + 1][column];
    return [start, startSlope, 3 * delta - 2 * startSlope - endSlope, startSlope + endSlope - 2 * delta];
  });
});

export function profile(z) {
  let index = bodyStations.findIndex(station => station[0] >= z);
  if (index < 0) index = bodyStations.length - 1;
  if (index === 0) index = 1;
  const start = bodyStations[index - 1][0];
  const t = clamp((z - start) / (bodyStations[index][0] - start), 0, 1);
  return profileIntervals[index - 1].map(([a, b, c, d]) => ((d * t + c) * t + b) * t + a);
}

export function topPoint(z, fraction) {
  const [, deck, width] = profile(z);
  return [width * fraction, deck + DECK_CROWN * (1 - fraction * fraction), z];
}

export function sidePoint(z, side, fraction, skinOffset = 0) {
  const [width, deck, topWidth, sill] = profile(z);
  const distance = Math.min(Math.abs(z - 1.24), Math.abs(z + 1.24));
  const archInfluence = Math.max(0, 1 - distance / 0.47);
  const radius = z > 0 ? 0.445 : 0.413;
  const crown = z > 0 ? 0.161 : 0.140;
  const skirt = mix(sill, crown, Math.pow(Math.max(0, 1 - (distance / radius) ** 2), 0.62));
  const shoulder = Math.max(deck - CREASE, skirt + 0.04);
  const under = Math.max(shoulder - CREASE_DROP, mix(skirt, shoulder, 0.5));
  if (fraction === 0) return [side * (topWidth + skinOffset), deck, z];
  if (fraction <= 0.28) {
    const angle = (1 - fraction / 0.28) * Math.PI / 2;
    const c = Math.max(0, Math.cos(angle)) ** (2 / CREASE_N);
    const s = Math.max(0, Math.sin(angle)) ** (2 / CREASE_N);
    const x = width + (topWidth - width) * (1 - c);
    const y = shoulder + (deck - shoulder) * (1 - c) + (under - shoulder) * (1 - s);
    return [side * (x + skinOffset), y, z];
  }
  const t = (fraction - 0.28) / 0.72;
  const blister = FLARE * (1 - smoothstep(radius + 0.02, radius + 0.15, distance)) * smoothstep(0, 0.3, t);
  const x = width - (0.072 - 0.071 * archInfluence) * t * t + Math.sin(Math.PI * t) * 0.004 + blister;
  return [side * (x + skinOffset), mix(under, skirt, t), z];
}

export function softenContact(x, y, z, travel) {
  const ground = -UNLOADED_RADIUS + travel;
  if (y >= ground) return [x, y, z];
  const bulge = Math.sign(x) * Math.min(0.009, (ground - y) * 0.30);
  return [x + bulge, ground, z];
}

// Glass corners (the v2.0 data) raised along their pillar edges until they sit `gap` above the
// deck: the roof, headers and pillar lines above the belt are unchanged, so cage and crew fit.
export function onBelt(bottom, top, gap) {
  let t = 0;
  for (let i = 0; i < 8; i++) {
    const target = profile(mix(bottom[2], top[2], t))[1] + gap;
    t = (target - bottom[1]) / (top[1] - bottom[1]);
  }
  return bottom.map((value, i) => mix(value, top[i], t));
}
const mirrorX = ([x, y, z]) => [-x, y, z];
const screenTop = [0.588, 0.787, 0.196];
const screenBase = onBelt([0.752, 0.317, 0.854], screenTop, 0.033);
export const screen = [mirrorX(screenBase), screenBase, screenTop, mirrorX(screenTop)];
const backTop = [0.566, 0.744, -0.646];
const backBase = onBelt([0.729, 0.29, -1.535], backTop, 0.033);
export const backlight = [backBase, mirrorX(backBase), mirrorX(backTop), backTop];
// Right-hand side windows (mirror x for the left): drop glass and fixed quarter light.
const aTop = [0.588, 0.824, 0.191], bTopFront = [0.569, 0.798, -0.529], bTopRear = [0.569, 0.797, -0.541];
const cTop = [0.567, 0.770, -0.675];
const quarterFront = onBelt([0.78, 0.288, -0.708], bTopRear, 0.016);
const quarterBase = onBelt([0.797, 0.278, -1.442], cTop, 0.02);
// The quarter light ends ~half way back; the broad sheet-metal sail behind it makes the C-pillar
// (a coupé's glasshouse reads as a bubble when the glass runs all the way to the backlight).
const quarterCut = quarterFront.map((v, i) => mix(v, quarterBase[i], 0.5));
export const sideGlass = {
  front: [onBelt([0.754, 0.307, 0.852], aTop, 0.02), aTop, bTopFront, onBelt([0.779, 0.288, -0.697], bTopFront, 0.016)],
  rear: [quarterFront, bTopRear, cTop, quarterCut],
  sail: [quarterCut, cTop, quarterBase],
};
// Pillar trims: bottom on the belt, top at the roof.
export const pillars = {
  a: [onBelt([0.748, 0.325, 0.844], [0.589, 0.796, 0.197], 0.03), [0.589, 0.796, 0.197]],
  b: [onBelt([0.778, 0.290, -0.701], [0.570, 0.798, -0.534], 0.012), [0.570, 0.798, -0.534]],
  c: [onBelt([0.790, 0.290, -1.446], [0.565, 0.767, -0.675], 0.016), [0.565, 0.767, -0.675]],
};
// Height the beltline rose at z (for kit authored against the v2.0 belt: mirrors, door trim).
export const BELT_LIFT = 0.098;

const shaderNumber = n => n.toPrecision(10);
const stationCount = bodyStations.length;
const stationOffsets = bodyStations.map(([z]) => shaderNumber(z)).join(", ");
const coefficients = ["A", "B", "C", "D"].map((name, term) => {
  const values = profileIntervals.map(interval =>
    "  vec4(" + interval.map(channel => shaderNumber(channel[term])).join(", ") + ")");
  return "const vec4 carProfile" + name + "[" + (stationCount - 1) + "] = vec4[](\n" +
    values.join(",\n") + "\n);";
}).join("\n");

export const carSurfaceGLSL = `
const float carPi = 3.141592653589793;
const float carStationZ[${stationCount}] = float[](${stationOffsets});
${coefficients}

vec4 carBodyProfile(float z) {
  int lo = 0;
  int hi = ${stationCount - 1};
  for (int step = 0; step < ${Math.ceil(Math.log2(stationCount - 1))}; ++step) {
    int middle = (lo + hi) / 2;
    if (z <= carStationZ[middle]) hi = middle;
    else lo = middle;
  }
  float t = clamp((z - carStationZ[lo]) / (carStationZ[lo + 1] - carStationZ[lo]), 0.0, 1.0);
  return ((carProfileD[lo] * t + carProfileC[lo]) * t + carProfileB[lo]) * t + carProfileA[lo];
}

vec3 carDeckPoint(float z, float fraction) {
  vec4 shape = carBodyProfile(z);
  return vec3(shape.z * fraction, shape.y + ${shaderNumber(DECK_CROWN)} * (1.0 - fraction * fraction), z);
}

vec3 carSidePoint(float z, float side, float fraction, float skinOffset) {
  vec4 shape = carBodyProfile(z);
  if (fraction == 0.0) return vec3(side * (shape.z + skinOffset), shape.y, z);
  float distanceToAxle = abs(abs(z) - 1.24);
  float archInfluence = max(0.0, 1.0 - distanceToAxle / 0.47);
  float radius = z > 0.0 ? 0.445 : 0.413;
  float crown = z > 0.0 ? 0.161 : 0.140;
  float arch = distanceToAxle / radius;
  float skirt = mix(shape.w, crown, pow(max(0.0, 1.0 - arch * arch), 0.62));
  float shoulder = max(shape.y - ${shaderNumber(CREASE)}, skirt + 0.04);
  float under = max(shoulder - ${shaderNumber(CREASE_DROP)}, mix(skirt, shoulder, 0.5));
  if (fraction <= 0.28) {
    float angle = (1.0 - fraction / 0.28) * (carPi * 0.5);
    float c = pow(max(cos(angle), 0.0), ${shaderNumber(2 / CREASE_N)});
    float s = pow(max(sin(angle), 0.0), ${shaderNumber(2 / CREASE_N)});
    float x = shape.x + (shape.z - shape.x) * (1.0 - c);
    float y = shoulder + (shape.y - shoulder) * (1.0 - c) + (under - shoulder) * (1.0 - s);
    return vec3(side * (x + skinOffset), y, z);
  }
  float t = (fraction - 0.28) / 0.72;
  float blister = ${shaderNumber(FLARE)} * (1.0 - smoothstep(radius + 0.02, radius + 0.15, distanceToAxle)) * smoothstep(0.0, 0.3, t);
  float x = shape.x - (0.072 - 0.071 * archInfluence) * t * t + sin(carPi * t) * 0.004 + blister;
  return vec3(side * (x + skinOffset), mix(under, skirt, t), z);
}

vec3 carWheelPoint(float x, float radius, float angle, float deflection) {
  float y = radius * cos(angle);
  float z = radius * sin(angle);
  if (deflection >= 0.0) {
    float floorHeight = -${shaderNumber(UNLOADED_RADIUS)} + deflection;
    if (y < floorHeight) {
      x += sign(x) * min(0.009, (floorHeight - y) * 0.30);
      y = floorHeight;
    }
  }
  return vec3(x, y, z);
}

vec3 carWheelNormal(vec2 a, vec2 b, float angle) {
  vec2 slope = vec2(a.y - b.y, b.x - a.x);
  slope *= inversesqrt(max(dot(slope, slope), 1e-20));
  return vec3(slope.x, slope.y * cos(angle), slope.y * sin(angle));
}
`;
