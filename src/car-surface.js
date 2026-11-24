import { UNLOADED_RADIUS } from "./physics.js";

// Longitudinal stations in metres: z, shoulder half-width, deck height,
// deck half-width, sill height. Local zero follows the chassis datum.
export const bodyStations = [
  [-2.13, 0.754, 0.099, 0.667, -0.259],
  [-2.09, 0.848, 0.166, 0.736, -0.322],
  [-1.94, 0.889, 0.219, 0.789, -0.357],
  [-1.70, 0.919, 0.247, 0.818, -0.383],
  [-1.42, 0.935, 0.259, 0.824, -0.389],
  [-1.12, 0.927, 0.265, 0.824, -0.396],
  [-0.79, 0.897, 0.272, 0.808, -0.405],
  [-0.42, 0.879, 0.278, 0.800, -0.409],
  [ 0.04, 0.874, 0.284, 0.800, -0.409],
  [ 0.54, 0.883, 0.291, 0.804, -0.404],
  [ 0.81, 0.906, 0.285, 0.807, -0.395],
  [ 1.16, 0.935, 0.259, 0.811, -0.389],
  [ 1.43, 0.933, 0.238, 0.804, -0.374],
  [ 1.75, 0.907, 0.193, 0.783, -0.353],
  [ 2.04, 0.860, 0.142, 0.747, -0.328],
  [ 2.16, 0.770, 0.096, 0.684, -0.310],
];

const mix = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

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
  return [width * fraction, deck + 0.028 * (1 - fraction * fraction), z];
}

export function sidePoint(z, side, fraction, skinOffset = 0) {
  const [width, deck, topWidth, sill] = profile(z);
  const distance = Math.min(Math.abs(z - 1.24), Math.abs(z + 1.24));
  const archInfluence = Math.max(0, 1 - distance / 0.47);
  const radius = z > 0 ? 0.445 : 0.413;
  const crown = z > 0 ? 0.161 : 0.140;
  const skirt = mix(sill, crown, Math.pow(Math.max(0, 1 - (distance / radius) ** 2), 0.62));
  const shoulder = Math.max(deck - 0.104, skirt + 0.015);
  if (fraction === 0) return [side * (topWidth + skinOffset), deck, z];
  if (fraction <= 0.28) {
    const angle = fraction / 0.28 * Math.PI / 2;
    const y = mix(deck, shoulder, 1 - Math.cos(angle));
    return [side * (mix(topWidth, width, Math.sin(angle)) + skinOffset), y, z];
  }
  const t = (fraction - 0.28) / 0.72;
  const x = width - (0.072 - 0.071 * archInfluence) * t * t + Math.sin(Math.PI * t) * 0.004;
  return [side * (x + skinOffset), mix(shoulder, skirt, t), z];
}

export function softenContact(x, y, z, travel) {
  const ground = -UNLOADED_RADIUS + travel;
  if (y >= ground) return [x, y, z];
  const bulge = Math.sign(x) * Math.min(0.009, (ground - y) * 0.30);
  return [x + bulge, ground, z];
}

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
  return vec3(shape.z * fraction, shape.y + 0.028 * (1.0 - fraction * fraction), z);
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
  float shoulder = max(shape.y - 0.104, skirt + 0.015);
  if (fraction <= 0.28) {
    float angle = fraction * (carPi / 0.56);
    float y = mix(shape.y, shoulder, 1.0 - cos(angle));
    return vec3(side * (mix(shape.z, shape.x, sin(angle)) + skinOffset), y, z);
  }
  float t = (fraction - 0.28) / 0.72;
  float x = shape.x - (0.072 - 0.071 * archInfluence) * t * t + sin(carPi * t) * 0.004;
  return vec3(side * (x + skinOffset), mix(shoulder, skirt, t), z);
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
