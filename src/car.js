import { MAT, modelMatrix, multiplyMatrices, vehicleLampLevel } from "./renderer.js";
import { CarGeometry } from "./car-geometry.js";
import { backlight, BELT_LIFT, bodyStations, pillars, profile, screen, sideGlass, sidePoint, softenContact, topPoint } from "./car-surface.js";
import { UNLOADED_RADIUS } from "./physics.js";
import { armMesh, wheelHands, wheelWrist, cabin, cage, CREW_X, elbowMesh, FOREARM, UPPER_ARM, dashKit, GEAR_PIVOT, gearGate, gearLever, HANDBRAKE_PIVOT, handbrakeLever, HEAD_PIVOT, helmet, interiorMirror, TRIP, tripPoint, TUB, tub, wipers } from "./rally-kit.js";

const paint = "#bf2e1c";
const flarePaint = "#b82b1b";
const brightPaint = "#cc3523";
const shadedPaint = "#92271d";
const ivory = "#e8d9b5";
const graphite = "#24252a";
const trim = "#1a1d20";
const rubber = "#222126";
const alloy = "#777b7c";
const wheelRadius = 0.325;
const wheelHalfWidth = 0.115;
const TAU = Math.PI * 2;

const mix = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const scale = (a, s) => a.map(x => x * s);
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = a => scale(a, 1 / (Math.hypot(...a) || 1));
const lerp3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// Grids describe authored control points. The GPU joins them, triangulates
// each cell and computes the smooth normals used in paint and glass.
function smoothGrid(mesh, rows, color, material, reverse = false) {
  mesh.grid(rows, color, material, reverse);
}

function bodySamples(from, to, detailed = true) {
  const stops = new Set([from, to]);
  for (const [z] of bodyStations) if (z > from && z < to) stops.add(z);
  for (let z = -2.11; z < 2.15; z += detailed ? .095 : .31) if (z > from && z < to) stops.add(z);
  for (const axle of [-1.24, 1.24]) {
    const radius = axle > 0 ? 0.445 : 0.413;
    const segments = detailed ? 24 : 8;
    for (let i = 0; i <= segments; i++) {
      const z = axle + radius * Math.cos(Math.PI * i / segments);
      if (z > from && z < to) stops.add(z);
    }
    for (const z of [axle - radius - 0.006, axle + radius + 0.006]) {
      if (z > from && z < to) stops.add(z);
    }
  }
  return [...stops].sort((a, b) => a - b);
}

function deck(mesh, from, to, color = paint, material = MAT.PAINT, detailed = true) {
  const samples = bodySamples(from, to, detailed);
  const crossSection = detailed ? [-1, -.92, -.71, -.45, 0, .45, .71, .92, 1] : [-1, -.67, 0, .67, 1];
  mesh.deck(samples, crossSection, color, material);
}

function planeBox(mesh, x, y, z, width, height, depth, color, material = MAT.DIFFUSE) {
  mesh.box([x, y, z], [width, height, depth], color, material);
}

function tube(mesh, from, to, radius, color, material, steps = 8, endRadius = radius) {
  mesh.tube(from, to, radius, color, material, steps, endRadius);
}

function disk(mesh, x, y, z, inner, outer, color, material, side = -1, steps = 28) {
  mesh.disk(x, y, z, inner, outer, color, material, side, steps);
}

function molding(mesh, x, y, z, width, height, radius, depth, color, material, direction = 1) {
  mesh.molding(x, y, z, width, height, radius, depth, color, material, direction);
}

function curvedPane(corners, crown) {
  const [a, b, c, d] = corners;
  const normal = unit(cross(sub(b, a), sub(c, a)));
  return function surface(u, v, lift = 0) {
    const bottom = a.map((value, i) => mix(value, b[i], u));
    const top = d.map((value, i) => mix(value, c[i], u));
    return add(bottom.map((value, i) => mix(value, top[i], v)),
      scale(normal, crown * 16 * u * (1 - u) * v * (1 - v) + lift));
  };
}

function pane(mesh, glass, corners, tint, inset = 0.955, crown = 0.024, detailed = true) {
  const surface = curvedPane(corners, crown);
  const edge = (1 - inset) * 0.5;
  const rim = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const seals = detailed ? [[0, .42, .001, .0026, "#393a36"], [.42, .72, .0026, .0041, "#55524a"],
    [.72, 1.62, .0041, .0012, "#1b211f"]] : [[0, 1.25, .001, .0026, "#343633"]];
  const divisions = detailed ? 12 : 5;
  for (let i = 0; i < rim.length; i++) {
    const first = rim[i];
    const last = rim[(i + 1) % rim.length];
    const rows = Array.from({ length: divisions + 1 }, (_, step) =>
      first.map((r, k) => mix(r, last[k], step / divisions)));
    const insetPoint = (point, t, height) =>
      surface(...point.map(r => mix(r, .5, edge * 2 * t)), height);
    for (const [from, to, start, end, color] of seals) {
      smoothGrid(mesh, rows.map(point =>
        [insetPoint(point, from, start), insetPoint(point, to, end)]),
      color, MAT.RUBBER);
    }
  }
  const curved = new CarGeometry();
  curved.pane(corners, crown, divisions, edge, inset, .004, tint, MAT.GLASS, true);
  glass.push(curved.build());
  return surface;
}

const type = {
  A: [[0,0,.5,1],[.5,1,1,0],[.2,.4,.8,.4]], D: [[0,0,0,1],[0,1,.78,1],[.78,1,1,.74],[1,.74,1,.26],[1,.26,.78,0],[.78,0,0,0]],
  R: [[0,0,0,1],[0,1,.82,1],[.82,1,1,.8],[1,.8,.82,.55],[.82,.55,0,.55],[.42,.55,1,0]],
  E: [[1,1,0,1],[0,1,0,0],[0,0,1,0],[0,.52,.79,.52]], N: [[0,0,0,1],[0,1,1,0],[1,0,1,1]],
  V: [[0,1,.5,0],[.5,0,1,1]], S: [[1,1,0,1],[0,1,0,.53],[0,.53,1,.53],[1,.53,1,0],[1,0,0,0]],
  T: [[0,1,1,1],[.5,1,.5,0]], U: [[0,1,0,0],[0,0,1,0],[1,0,1,1]],
  B: [[0,0,0,1],[0,1,.8,1],[.8,1,1,.78],[1,.78,.8,.52],[.8,.52,0,.52],[.8,.52,1,.26],[1,.26,.8,0],[.8,0,0,0]],
  O: [[0,0,0,1],[0,1,1,1],[1,1,1,0],[1,0,0,0]], K: [[0,0,0,1],[0,.4,1,1],[.36,.62,1,0]],
  M: [[0,0,0,1],[0,1,.5,.43],[.5,.43,1,1],[1,1,1,0]], H: [[0,0,0,1],[1,0,1,1],[0,.5,1,.5]],
  P: [[0,0,0,1],[0,1,1,1],[1,1,1,.52],[1,.52,0,.52]], X: [[0,0,1,1],[0,1,1,0]],
  C: [[1,1,.18,1],[.18,1,0,.8],[0,.8,0,.2],[0,.2,.18,0],[.18,0,1,0]],
  F: [[0,0,0,1],[0,1,1,1],[0,.53,.8,.53]], I: [[0,1,1,1],[.5,1,.5,0],[0,0,1,0]],
  L: [[0,1,0,0],[0,0,1,0]],
  "/": [[0,0,1,1]], "–": [[0,.5,1,.5]],
  G: [[1,1,0,1],[0,1,0,0],[0,0,1,0],[1,0,1,.45],[1,.45,.55,.45]], Y: [[0,1,.5,.5],[1,1,.5,.5],[.5,.5,.5,0]],
  W: [[0,1,.22,0],[.22,0,.5,.62],[.5,.62,.78,0],[.78,0,1,1]], J: [[1,1,1,.2],[1,.2,.8,0],[.8,0,.2,0],[.2,0,0,.22]],
  Z: [[0,1,1,1],[1,1,0,0],[0,0,1,0]], ".": [[.42,0,.58,0],[.42,.1,.58,.1]], "+": [[.5,.2,.5,.8],[.2,.5,.8,.5]],
};

const digitSegments = [
  [0.09, 1, 0.91, 1], [0.94, 0.91, 0.94, 0.57], [0.94, 0.44, 0.94, 0.09],
  [0.09, 0, 0.91, 0], [0.06, 0.09, 0.06, 0.44], [0.06, 0.57, 0.06, 0.91],
  [0.1, 0.5, 0.9, 0.5],
];
const digitCodes = ["012345", "12", "01643", "01236", "5612", "05623", "056423", "012", "0123456", "012356"];
for (let i = 0; i < 10; i++) type[i] = [...digitCodes[i]].map(index => digitSegments[index]);

function strokes(mesh, value, x, y, z, height, color, view = -1, material = MAT.DIFFUSE) {
  const width = height * 0.62;
  const advance = width * 1.48;
  const start = -(height * 0.015 + (value.length - 1) * advance + width) * 0.5;
  for (let i = 0; i < value.length; i++) {
    const off = start + i * advance;
    for (const [ax, ay, bx, by] of type[value[i]] || []) {
      const a = [x - view * (off + ax * width), y + ay * height, z];
      const b = [x - view * (off + bx * width), y + by * height, z];
      const normal = scale(unit([b[1] - a[1], a[0] - b[0], 0]), height * 0.062);
      mesh.quad(add(a, normal), add(b, normal), sub(b, normal), sub(a, normal), color, material, [0, 0, view]);
    }
  }
}

function doorGraphics(mesh, side, detailed) {
  // Lay the print on the curved skin, including the return at the rocker.
  const point = (z, fraction, lift = 0.004) => sidePoint(z, side, fraction, lift);
  const normal = [side, 0, 0];
  const ink = (points, color, lift) => mesh.quad(...points.map(([z, f]) => point(z, f, lift)), color, MAT.DECAL, normal);
  const strip = (start, end, top, bottom, color) => {
    const stops = bodySamples(start, end, detailed);
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1];
      const b = stops[i];
      ink([[a, top], [b, top], [b, bottom], [a, bottom]], color);
    }
  };
  strip(-0.77, 0.71, 0.803, 0.817, "#b99d74");
  strip(-0.77, 0.71, 0.826, 0.832, "#67342a");
  // The competition plate is screen printed on a chamfered adhesive decal.
  const border = detailed ? [-.372, -.32, -.25, -.17, -.09, -.01, .07, .15, .19, .24] :
    [-.372, -.32, -.09, .19, .24];
  smoothGrid(mesh, border.map((z, index) => {
    const trim = index === 0 || index === border.length - 1 ? 0.044 : 0;
    return Array.from({ length: 7 }, (_, col) => point(z, mix(.375 + trim, .739 - trim, col / 6), .005));
  }), "#e2cfab", MAT.DECAL, side < 0);
  // Bold competition numerals as filled shapes: a squared-oval 0 and an open 4.
  for (const [index, digit] of [..."04"].entries()) {
    const place = ([x, y]) => [-0.066 + (-0.171 + 0.201 * index + 0.139 * x) * side, 0.682 - 0.225 * y];
    const fill = quad => ink((side > 0 ? quad : [...quad].reverse()).map(place), "#2b2a28", 0.010);
    if (digit === "0") {
      const ring = (k, inset) => {
        const a = k / 32 * TAU, c = Math.cos(a), s = Math.sin(a);
        const e = v => Math.sign(v) * Math.abs(v) ** .62;
        return [.5 + e(c) * (.5 - inset), .5 + e(s) * (.5 - inset * .62)];
      };
      for (let k = 0; k < 32; k++) fill([ring(k, 0), ring(k + 1, 0), ring(k + 1, .25), ring(k, .25)]);
    } else {
      fill([[.60, 0], [.86, 0], [.86, 1], [.60, 1]]);
      fill([[0, .22], [1, .22], [1, .38], [0, .38]]);
      fill([[0, .38], [.28, .38], [.80, 1], [.52, 1]]);
    }
  }
  for (const z of [-1.63, -1.51, -1.39]) {
    ink([[z, 0.164], [z + 0.072, 0.164], [z + 0.022, 0.235], [z - 0.052, 0.235]], "#d8ba90");
  }
}

function bodyShutLines(mesh, side) {
  const material = MAT.DECAL;
  const normal = [side, 0, 0];
  const slit = (z, f, df, lift) => sidePoint(z, side, f + df, lift);
  for (let i = 0; i < 18; i++) {
    const left = -.795 + i * .0708;
    const right = left + .0708;
    mesh.quad(slit(left, .886, -.0048, .006), slit(right, .886, -.0048, .006),
      slit(right, .886, .003, .006), slit(left, .886, .003, .006), "#422922", material, normal);
    mesh.quad(slit(left, .886, .003, .0058), slit(right, .886, .003, .0058),
      slit(right, .886, .0068, .0058), slit(left, .886, .0068, .0058), "#d16346", material, normal);
  }
  if (side < 0) {
    const curve = (angle, radius) => slit(-1.46 + Math.cos(angle) * .078 * radius,
      .34 + Math.sin(angle) * .114 * radius, 0, .005);
    for (let i = 0; i < 24; i++) {
      const a = i * TAU / 24, b = (i + 1) * TAU / 24;
      mesh.quad(curve(a, 1), curve(b, 1), curve(b, .96), curve(a, .96), "#6b382d", material, normal);
    }
  }
}

function exterior(mesh, glass, detailed, driver = true) {
  const samples = bodySamples(-2.13, 2.16, detailed);
  const sideFractions = detailed ? [0, .044, .095, .145, .19, .235, .28, .41, .55, .70, .86, .94, 1]
    : [0, .095, .19, .28, .55, .86, 1];
  deck(mesh, -2.13, -1.477, paint, MAT.PAINT, detailed);
  // The detailed body is open over the cabin (rally-kit tub); the deck stays under the dash and
  // over the rear shelf, and closes the whole cabin at waist height in the low LOD.
  if (detailed) {
    deck(mesh, -1.477, TUB.rear, "#35332e", MAT.LEATHER, detailed);
    deck(mesh, TUB.front, .811, "#35332e", MAT.LEATHER, detailed);
  } else deck(mesh, -1.477, .811, "#35332e", MAT.LEATHER, detailed);
  deck(mesh, .811, 2.16, paint, MAT.PAINT, detailed);
  for (const side of [-1, 1]) {
    // A null tint selects the procedural road-dust gradient in GLSL.
    mesh.side(samples, sideFractions, side, 0, null, MAT.PAINT, side < 0);
    for (const axle of [-1.24, 1.24]) {
      const radius = axle > 0 ? 0.445 : 0.413;
      const arch = bodySamples(axle - radius + .00001, axle + radius - .00001, detailed);
      smoothGrid(mesh, arch.map(z => {
        const p = sidePoint(z, side, 1);
        // A rolled flare lip standing proud of the blister.
        return [add(p, [-side * 0.002, 0.040, 0]), add(p, [side * 0.012, 0.024, 0]), add(p, [side * 0.019, 0.010, 0]),
          add(p, [side * 0.013, 0.000, 0]), add(p, [-side * 0.027, -0.006, 0])];
      }), flarePaint, MAT.PAINT, side < 0);
      smoothGrid(mesh, arch.map(z => {
        const p = sidePoint(z, side, 1);
        return [add(p, [-side * 0.026, -0.007, 0]), add(p, [-side * 0.185, -0.021, 0])];
      }), "#282b28", MAT.TIRE, side < 0);
      // The tire opening exposes the matte wheel tub instead of the landscape.
      smoothGrid(mesh, arch.map(z => {
        const [, y] = sidePoint(z, side, 1);
        return [[side * .568, y + .036, z], [side * .563, -.393, z]];
      }), "#171b19", MAT.RUBBER, side < 0);
    }
    smoothGrid(mesh, bodySamples(-0.80, 0.77, detailed).map(z => {
      const p = sidePoint(z, side, 0.92, 0.014);
      return [add(p, [0, 0.035, 0]), p, add(p, [-side * 0.028, -0.030, 0])];
    }), shadedPaint, MAT.PAINT, side < 0);
    smoothGrid(mesh, bodySamples(-1.94, 1.95, detailed).map(z => {
      const p = sidePoint(z, side, 0.244, 0.006);
      return [add(p, [0, 0.001, 0]), add(p, [0, -0.009, 0])];
    }), trim, MAT.RUBBER, side < 0);
    doorGraphics(mesh, side, detailed);
    if (!detailed) {
      mirror(mesh, side);
      continue;
    }
    bodyShutLines(mesh, side);
    for (const [z, taper] of [[0.61, -0.15], [-0.88, 0.095]]) {
      const stops = [0.075, 0.15, 0.245, 0.345, 0.49, 0.65, 0.79, 0.89];
      for (let i = 1; i < stops.length; i++) {
        const a = stops[i - 1];
        const b = stops[i];
        const point = (fraction, width) => sidePoint(z + fraction * taper + width, side, fraction, 0.008);
        mesh.quad(point(a, -0.0035), point(b, -0.0035), point(b, 0.0028), point(a, 0.0028),
          "#3a2020", MAT.DECAL, [side, 0, 0]);
      }
    }
    const handle = sidePoint(-0.655, side, 0.29, 0.014);
    planeBox(mesh, ...handle, 0.018, 0.025, 0.141, trim, MAT.RUBBER);
    tube(mesh, add(handle, [side * 0.007, 0.006, -0.059]), add(handle, [side * 0.015, 0.010, 0.035]),
      0.010, "#69615e", MAT.METAL, 8, 0.008);
    tube(mesh, add(handle, [side * 0.010, -0.001, 0.051]), add(handle, [side * 0.017, -0.001, 0.051]),
      0.007, "#b3a792", MAT.METAL, 8);
    const marker = sidePoint(1.725, side, 0.25, 0.007);
    planeBox(mesh, ...marker, 0.016, 0.025, 0.079, "#49362b", MAT.RUBBER);
    planeBox(mesh, marker[0] + side * 0.010, marker[1], marker[2], 0.009, 0.016, 0.063, "#d58b30", MAT.LENS);
    for (const axle of [-1.24, 1.24]) {
      const z = axle - 0.398;
      const outer = side * 0.925;
      const inner = side * 0.75;
      mesh.quad([outer, -0.223, z + 0.060], [inner, -0.248, z + 0.060],
        [inner, -0.490, z + 0.010], [outer, -0.466, z - 0.032], "#352e2a", MAT.TIRE, [0, 0, -1]);
    }
    mirror(mesh, side);
  }
  planeBox(mesh, 0, -.310, 0, 1.57, .038, 3.82, trim, MAT.RUBBER);
  const glassSurfaces = glazing(mesh, glass, detailed);
  if (detailed) livery(mesh, glassSurfaces);
  cage(mesh, !detailed ? "low" : driver ? "high" : "inspection");
  if (detailed) cabinSilhouettes(mesh, driver);
  else {
    planeBox(mesh, 0, .361, .584, 1.36, .15, .337, "#232827", MAT.LEATHER);
    cabin(mesh, true, "low");
    for (const x of [-CREW_X, CREW_X]) mesh.ellipsoid([x, .675, -.345], [.108, .12, .124], 6, 10, 1, "#d9d5c8", MAT.PAINT);
  }
  fascia(mesh, glass, detailed);
  chassisDetails(mesh, detailed);
}


function glazing(mesh, glass, detailed) {
  const quarters = [];
  pane(mesh, glass, screen, [0.27, 0.32, 0.30, 0.40], 0.952, 0.038, detailed);
  const rear = pane(mesh, glass, backlight, [0.19, 0.28, 0.26, 0.54], 0.947, 0.031, detailed);
  // Fine copper traces are bonded inside the rear glass, below the reflection.
  if (detailed) for (let row = 0; row < 10; row++) {
    const v = 0.135 + row * 0.075;
    smoothGrid(mesh, Array.from({ length: 11 }, (_, i) => {
      const u = 0.071 + i * 0.0858;
      return [rear(u, v - 0.0018, .0004), rear(u, v + 0.0018, .0004)];
    }), "#7e5540", MAT.DECAL);
  }
  mesh.quad([-0.588, 0.784, 0.195], [0.588, 0.784, 0.195], [0.588, 0.818, 0.195], [-0.588, 0.818, 0.195],
    shadedPaint, MAT.PAINT, [0, 0.46, 0.89]);
  mesh.quad([0.566, 0.743, -0.646], [-0.566, 0.743, -0.646], [-0.566, 0.778, -0.646], [0.566, 0.778, -0.646],
    shadedPaint, MAT.PAINT, [0, 0.46, -0.89]);
  const roof = Array.from({ length: 12 }, (_, row) => {
    const t = row / 11;
    const width = mix(0.566, 0.588, t);
    return Array.from({ length: 13 }, (_, col) => {
      const edge = 2 * col / 12 - 1;
      const arc = Math.sqrt(1 - edge * edge);
      return [edge * width, mix(.778, .817, t) + arc * .039 + .015 * Math.sin(t * Math.PI),
        mix(-.646 - .020 * arc, .196 + .047 * arc, t)];
    });
  });
  smoothGrid(mesh, roof, paint, MAT.PAINT);
  const leading = roof[roof.length - 1];
  const trailing = roof[0];
  for (let i = 0; i < leading.length - 1; i++) {
    const a = leading[i];
    const b = leading[i + 1];
    mesh.quad([a[0], 0.809, 0.196], [b[0], 0.809, 0.196], b, a, paint, MAT.PAINT, [0, 0.33, 0.94]);
    const c = trailing[i];
    const d = trailing[i + 1];
    mesh.quad([d[0], 0.773, -0.645], [c[0], 0.773, -0.645], c, d, paint, MAT.PAINT, [0, 0.27, -0.96]);
  }
  for (const side of [-1, 1]) {
    const p = (x, y, z) => [side * x, y, z];
    const q = ([x, y, z]) => p(x, y, z);
    const front = sideGlass.front.map(q);
    const rear = sideGlass.rear.map(q);
    pane(mesh, glass, side > 0 ? front.reverse() : front, [0.24, 0.31, 0.29, 0.49], 0.925, 0.015, detailed);
    quarters.push([pane(mesh, glass, side > 0 ? rear.reverse() : rear, [0.20, 0.29, 0.27, 0.59], 0.902, 0.011, detailed), side]);
    // Window sill: from the glass base out to the deck edge, following the deck along z.
    const base = [sideGlass.front[0], sideGlass.front[3], sideGlass.sail[2]];
    const glassBase = z => {
      const [a, b] = z > base[1][2] ? [base[1], base[0]] : [base[2], base[1]];
      const t = clamp((z - a[2]) / (b[2] - a[2]), 0, 1);
      return a.map((v, i) => mix(v, b[i], t));
    };
    const sillStops = bodySamples(base[2][2], base[0][2], detailed);
    smoothGrid(mesh, sillStops.map(z => {
      const [x, y] = glassBase(z);
      return [p(x - .004, y - .012, z), sidePoint(z, side, 0, .0015)];
    }), brightPaint, MAT.PAINT, side < 0);
    smoothGrid(mesh, sillStops.map(z => {
      const [x, y] = glassBase(z);
      return [p(x - .002, y + .006, z), p(x + .006, y - .006, z)];
    }), "#151719", MAT.RUBBER, side < 0);
    // The pillar data ends on the glass line, a few cm above the deck (onBelt gaps). The tubes run
    // on along the same line until they sink ~1.5 cm into the body, so no open end floats there.
    const sunk = ([low, high], d) => add(low, scale(unit(sub(low, high)), d));
    tube(mesh, q(sunk(pillars.a, .075)), q(pillars.a[1]), 0.019, paint, MAT.PAINT, 10);
    // (B stops where the applique below starts easing back to the glass, which hides its end.)
    tube(mesh, q(sunk(pillars.b, .032)), q(lerp3(pillars.b[0], pillars.b[1], .8)), 0.018, trim, MAT.LEATHER, 8);
    // Satin-black B-pillar applique over the glass joint, and the painted C-pillar sail.
    {
      const [b0, b1] = pillars.b.map(q);
      const n = unit(cross(sub(b1, b0), [0, 0, 1]));
      // Satin trim (not clear-coat: gloss mirrors the sky at grazing angles). Wide enough to cover
      // both panes' seal bands (door glass ahead, quarter light behind) and the pillar tube, so it
      // reads as one black pillar rather than two frames with a slot between. Crowned across, and
      // easing back to the glass line at the top so it tucks under the roof edge.
      const out = scale(n, Math.sign(n[0]) === side ? .023 : -.023);
      const strip = [-.052, -.03, -.01, .01, .03, .052];
      const foot = sunk([b0, b1], .032);
      const rows = [0, .3, .6, .82, .92, .965];
      smoothGrid(mesh, rows.map(t => strip.map(dz => add(add(lerp3(foot, b1, t), [0, 0, dz]),
        scale(out, (1 - (dz / .052) ** 2 * .55) * (t > .82 ? 1 - (t - .82) / .145 * .7 : 1))))),
      "#121315", MAT.LEATHER, side > 0);
      const [s0, s1, s2] = sideGlass.sail.map(q);
      const sn = unit(cross(sub(s1, s0), sub(s2, s0)));
      const lift = scale(sn, Math.sign(sn[0]) === side ? .004 : -.004);
      smoothGrid(mesh, [0, .25, .5, .75, 1].map(t => [0, .5, 1].map(u =>
        add(lerp3(lerp3(s0, s2, u), s1, t * .985), lift))), paint, MAT.PAINT, side > 0);
    }
    tube(mesh, q(sunk(pillars.c, .06)), q(pillars.c[1]), 0.021, paint, MAT.PAINT, 10);
    tube(mesh, p(0.578, 0.794, 0.185), p(0.569, 0.763, -0.653), 0.008, "#4e302a", MAT.RUBBER, 8);
  }
  wipers(mesh, detailed ? "high" : "low");
  return { quarters, backlight: rear };
}

function cabinSilhouettes(mesh, driver) {
  dashboard(mesh);
  cabin(mesh, driver, "high");
}

const suit = "#2f4660";
const shoulders = [-1, 1].map(side => [-0.364 + side * .175, .535, -.39]);
const upperArmLength = .335, forearmLength = .32;
// The glove's wrist, from the grip on the rim (rally-kit), is where the IK forearm ends.
const cuff = side => wheelWrist(side);

// Two-bone arm from the shoulder to the glove cuff on the (turning) wheel; the
// elbow bends outwards and down, as a driver's does.
function armPose(body, steer, side) {
  const shoulder = pointOn(body, shoulders[side < 0 ? 0 : 1]);
  const wrist = pointOn(steer, cuff(side));
  const reach = sub(wrist, shoulder);
  const distance = Math.min(Math.hypot(...reach), upperArmLength + forearmLength - .002);
  const along = unit(reach);
  const poleLocal = [side * .75, -.6, -.1];
  const pole = [0, 1, 2].map(i => body[i] * poleLocal[0] + body[4 + i] * poleLocal[1] + body[8 + i] * poleLocal[2]);
  const bend = unit(sub(pole, scale(along, pole[0] * along[0] + pole[1] * along[1] + pole[2] * along[2])));
  const a = (upperArmLength ** 2 - forearmLength ** 2 + distance ** 2) / (2 * distance);
  const h = Math.sqrt(Math.max(0, upperArmLength ** 2 - a * a));
  const elbow = add(add(shoulder, scale(along, a)), scale(bend, h));
  return { shoulder, elbow, wrist };
}

function mirror(mesh, side) {
  tube(mesh, [side * 0.734, 0.302 + BELT_LIFT, 0.554], [side * 0.911, 0.344 + BELT_LIFT, 0.594], 0.029, trim, MAT.RUBBER, 7, 0.023);
  const outline = [[-0.095, 0.028], [-0.076, 0.049], [0.062, 0.044], [0.101, 0.027],
    [0.102, -0.026], [0.073, -0.046], [-0.073, -0.049], [-0.097, -0.029]];
  const point = ([x, y], size, z) => [side * (0.91 + x * size), 0.354 + BELT_LIFT + y * size, z + x * 0.29];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    const shell = [point(a, 0.99, 0.535), point(b, 0.99, 0.535), point(b, 1.04, 0.600), point(a, 1.04, 0.600)];
    const cap = [point(a, 1.04, 0.600), point(b, 1.04, 0.600), point(b, 0.63, 0.667), point(a, 0.63, 0.667)];
    mesh.quad(...(side > 0 ? shell : shell.reverse()), paint, MAT.PAINT);
    mesh.quad(...(side > 0 ? cap : cap.reverse()), paint, MAT.PAINT);
    mesh.triangle(point([0, 0], 1, 0.667), point(a, 0.63, 0.667), point(b, 0.63, 0.667), paint, MAT.PAINT, [0, 0, 1]);
    mesh.quad(point(a, 0.99, 0.535), point(b, 0.99, 0.535), point(b, 0.80, 0.528), point(a, 0.80, 0.528),
      trim, MAT.RUBBER, [0, 0, -1]);
    mesh.triangle(point([0, 0], 1, 0.530), point(a, 0.80, 0.530), point(b, 0.80, 0.530),
      "#80949c", MAT.MIRROR, [0, 0, -1]);
  }
}

function headlight(mesh, lenses, x, width, side) {
  const height = .108;
  const y = .022;
  const plane = 2.169;
  const rings = 5;
  const segments = 24;
  const point = (a, radius, z) => {
    const oval = (value, extent) => Math.sign(value) * Math.abs(value) ** .71 * extent;
    return [x + oval(Math.cos(a), width * radius * .5), y + oval(Math.sin(a), height * radius * .5), z];
  };
  const reflector = Array.from({ length: rings }, (_, ring) => {
    const r = .105 + .895 * ring / (rings - 1);
    return Array.from({ length: segments + 1 }, (_, i) => point(i * TAU / segments, r,
      plane - .012 + .020 * r * r));
  });
  // Silvered paraboloid: smooth analytic normals tilt toward the axis, so the
  // bowl mirrors the surroundings instead of showing flat facets.
  const bowlNormal = ([px, py]) => {
    const u = (px - x) / (width * .5), v = (py - y) / (height * .5);
    return unit([-.040 * u / (width * .5), -.040 * v / (height * .5), 1]);
  };
  for (let j = 0; j < segments; j++) {
    for (let r = 0; r < rings - 1; r++) {
      const corners = [reflector[r][j], reflector[r + 1][j], reflector[r + 1][j + 1], reflector[r][j + 1]];
      mesh.quad(...corners, "#d8d9d2", MAT.MIRROR, corners.map(bowlNormal));
    }
  }
  disk(mesh, x - side * .004, y, plane - .007, 0, .012, "#f6dc95", MAT.LENS, 1, 16);
  // A slightly crowned clear polycarbonate cover sits above the silver bowl.
  const surface = curvedPane([
    [x - width * .5, y - height * .51, plane + .009],
    [x + width * .5, y - height * .51, plane + .009],
    [x + width * .5, y + height * .51, plane + .009],
    [x - width * .5, y + height * .51, plane + .009],
  ], .010);
  smoothGrid(lenses, Array.from({ length: 7 }, (_, j) => Array.from({ length: 13 }, (_, i) =>
    surface(i / 12, j / 6))), [.9, .92, .9, .1], MAT.GLASS, true);
  // Prismatic flutes break up the reflected bars at close range.
  for (let i = 1; i < 13; i++) {
    const u = i / 13;
    const rows = Array.from({ length: 5 }, (_, t) => {
      const v = .05 + .22 * t;
      return [surface(u - .002, v, -.0008), surface(u + .002, v, -.0008)];
    });
    smoothGrid(mesh, rows, i % 3 === 0 ? "#bbbba4" : "#889588", MAT.LENS, true);
  }
}

function fascia(mesh, glass, detailed) {
  const shoulder = [[-0.857, 2.01], [-0.807, 2.088], [-0.704, 2.148],
    [-0.530, 2.169], [-0.284, 2.183], [0, 2.19], [0.284, 2.183], [0.530, 2.169],
    [0.704, 2.148], [0.807, 2.088], [0.857, 2.01]];
  const shell = rows => shoulder.map(([x, z]) => rows.map(([y, shrink, step]) =>
    [x * shrink, y, z + step]));
  smoothGrid(mesh, shell([
    [-0.342, 0.967, -0.042], [-0.320, 0.998, -0.004], [-0.279, 1.006, 0.027],
    [-0.239, 1.013, 0.029], [-0.208, 1.009, 0.022], [-0.175, .994, 0.002],
    [-0.142, .978, -.028], [-0.111, .973, -.045],
  ]), paint, MAT.PAINT);
  smoothGrid(mesh, shell([[-0.345, 0.97, -0.025], [-0.353, 1.015, 0.001], [-0.343, 1.015, 0.038], [-0.316, 1.013, 0.038]]),
    "#242628", MAT.TIRE);
  smoothGrid(mesh, shell([[-0.134, 0.964, -.043], [-0.075, 0.964, -.021], [0.050, .930, -.026], [0.108, .896, -.025]]),
    shadedPaint, MAT.PAINT);
  molding(mesh, 0, 0.006, 2.149, 0.650, 0.151, 0.018, 0.018, "#242621", MAT.LEATHER);
  molding(mesh, 0, 0.006, 2.162, 0.608, 0.108, 0.009, 0.010, "#14191a", MAT.DIFFUSE);
  for (let i = -9; i <= 9; i += detailed ? 1 : 3) {
    const x = i * 0.029;
    mesh.quad([x - .004, -.040, 2.177], [x + .004, -.040, 2.177], [x + .004, .050, 2.177],
      [x - .004, .050, 2.177], "#535552", MAT.METAL, [0, 0, 1]);
  }
  molding(mesh, 0, -0.219, 2.214, 0.720, 0.146, 0.032, 0.018, "#272725", MAT.LEATHER);
  molding(mesh, 0, -0.219, 2.230, 0.655, 0.103, 0.016, 0.006, "#363b3b", MAT.METAL);
  for (let i = -4; i <= 4; i++) {
    const y = -0.220 + i * .010;
    mesh.quad([-.314, y - .0015, 2.239], [.314, y - .0015, 2.239],
      [.314, y + .0015, 2.242], [-.314, y + .0015, 2.242], "#848780", MAT.METAL, [0, 0, 1]);
  }
  molding(mesh, 0, 0.023, 2.180, 0.119, 0.061, 0.011, 0.007, "#332f2c", MAT.METAL);
  strokes(mesh, "S4", 0, 0.008, 2.190, 0.033, ivory, 1, MAT.METAL);
  for (const side of [-1, 1]) {
    const x = side * 0.556;
    molding(mesh, x, 0.023, 2.126, 0.436, 0.170, 0.025, 0.027, "#25282a", MAT.LEATHER);
    const lenses = new CarGeometry();
    for (const [offset, width] of [[-0.090, .151], [.074, .166]]) {
      if (detailed) headlight(mesh, lenses, x + side * offset, width, side);
      else molding(mesh, x + side * offset, .022, 2.146, width, .108, .017, .029, "#c1c3aa", MAT.LENS);
    }
    molding(mesh, x + side * .075, -.086, 2.123, .222, .049, .013, .022, "#45352a", MAT.LEATHER);
    molding(mesh, x + side * .075, -.086, 2.143, .193, .034, .010, .007, "#d8ad6b", MAT.LENS);
    const fog = x - side * .062;
    tube(mesh, [fog, -.218, 2.185], [fog, -.218, 2.225], .073, "#2b2c2b", MAT.RUBBER, 24, .064);
    disk(mesh, fog, -.218, 2.228, .050, .065, "#c9c8c0", MAT.MIRROR, 1);
    if (detailed) fogLamp(mesh, lenses, fog, -.218, 2.229, .050);
    else disk(mesh, fog, -.218, 2.230, 0, .050, "#b49a55", MAT.LENS, 1);
    if (detailed) glass.push(lenses.build());
  }

  const quarter = [[-0.868, -1.98], [-0.839, -2.042], [-0.743, -2.117], [-.58, -2.133],
    [-.29, -2.145], [0, -2.147], [.29, -2.145], [.58, -2.133], [.743, -2.117], [.839, -2.042], [.868, -1.98]];
  const tail = rows => quarter.map(([x, z]) => rows.map(([y, shrink, step]) => [x * shrink, y, z - step]));
  smoothGrid(mesh, tail([[-.314, .962, -.008], [-.284, .989, .024], [-.218, 1.008, .037],
    [-.179, 1.014, .029], [-.133, 1.004, -.006], [-.096, .990, -.030]]), paint, MAT.PAINT, true);
  smoothGrid(mesh, tail([[-.339, .953, .008], [-.325, .977, .025], [-.285, .993, .028]]),
    "#2a2927", MAT.TIRE, true);
  smoothGrid(mesh, tail([[-.112, .966, -.016], [-.026, .976, -.001], [.069, .964, -.010], [.120, .914, -.026]]),
    shadedPaint, MAT.PAINT, true);
  molding(mesh, 0, 0.001, -2.141, 1.59, 0.171, 0.023, 0.017, "#2a2524", MAT.LEATHER, -1);
  molding(mesh, 0, -0.049, -2.159, 0.322, 0.070, 0.012, 0.014, "#3e4644", MAT.METAL, -1);
  strokes(mesh, "FLR 04", 0, -0.063, -2.176, 0.030, "#ebe0be", -1);
  strokes(mesh, "VARDEN", 0, 0.018, -2.163, 0.043, "#d4cbb1", -1, MAT.METAL);
  for (const side of [-1, 1]) {
    const x = side * 0.511;
    molding(mesh, x, .010, -2.156, .495, .135, .018, .016, "#6d261d", MAT.LENS, -1);
    molding(mesh, x + side * .064, .010, -2.171, .301, .108, .010, .005, "#a42e21", MAT.LENS, -1);
    molding(mesh, x - side * .134, .022, -2.170, .081, .073, .011, .006, "#c7ab75", MAT.LENS, -1);
    molding(mesh, x - side * .136, -.030, -2.170, .103, .021, .008, .006, "#b07d42", MAT.LENS, -1);
    if (detailed) for (let i = -11; i <= 11; i++) {
      const t = x + i * .019;
      mesh.quad([t, -.033, -2.179], [t + .002, -.035, -2.179],
        [t + .002, .054, -2.179], [t, .055, -2.179], "#823b30", MAT.LENS, [0, 0, -1]);
    }
    molding(mesh, x * 1.16, -.222, -2.181, .111, .028, .010, .012, "#ab4f31", MAT.LENS, -1);
  }
}

// Period auxiliary lamp: a silvered paraboloid and bulb shield behind a domed,
// fluted selective-yellow cover.
function fogLamp(mesh, lenses, x, y, plane, radius) {
  const rings = 5, segments = 28;
  const at = (a, r, z) => [x + Math.cos(a) * r * radius, y + Math.sin(a) * r * radius, z];
  const bowl = Array.from({ length: rings }, (_, ring) => {
    const r = .16 + .84 * ring / (rings - 1);
    return Array.from({ length: segments + 1 }, (_, i) => at(i * TAU / segments, r, plane - .030 + .026 * r * r));
  });
  const normal = ([px, py]) => unit([-.052 * (px - x) / radius / radius, -.052 * (py - y) / radius / radius, 1]);
  for (let j = 0; j < segments; j++) for (let r = 0; r < rings - 1; r++) {
    const corners = [bowl[r][j], bowl[r + 1][j], bowl[r + 1][j + 1], bowl[r][j + 1]];
    mesh.quad(...corners, "#d4d3ca", MAT.MIRROR, corners.map(normal));
  }
  disk(mesh, x, y, plane - .026, 0, radius * .16, "#3a3b38", MAT.METAL, 1, 16);
  tube(mesh, [x, y, plane - .026], [x, y, plane - .012], radius * .13, "#f3e6b8", MAT.LENS, 10, radius * .09);
  tube(mesh, [x, y, plane - .013], [x, y, plane - .010], radius * .2, "#bdbcb2", MAT.MIRROR, 10);
  const dome = (a, r) => at(a, r, plane + .002 + .006 * (1 - r * r));
  smoothGrid(lenses, Array.from({ length: 5 }, (_, j) => Array.from({ length: segments + 1 }, (_, i) =>
    dome(i * TAU / segments, 1 - j / 4))), [.96, .80, .30, .16], MAT.GLASS, true);
  // Vertical flutes: thin raised ribs across the cover catch the light.
  for (let i = -6; i <= 6; i++) {
    const u = i / 7;
    const span = Math.sqrt(1 - u * u) * .96;
    const rows = Array.from({ length: 5 }, (_, k) => {
      const v = -span + 2 * span * k / 4;
      const r = Math.hypot(u, v), a = Math.atan2(v, u);
      const p = dome(a, r);
      return [add(p, [-.0016, 0, .0004]), add(p, [.0016, 0, .0004])];
    });
    smoothGrid(mesh, rows, "#c9a650", MAT.LENS, true);
  }
}

function chassisDetails(mesh, detailed) {
  // Period bolt-on wing, with a black trailing edge visible from chase view.
  // Cambered airfoil on swan-neck stands, closed by thin endplates.
  // M11: the boot deck rose ~5.5 cm with the beltline; the wing rides on it.
  const W = .056;
  const lead = [.367 + W, -1.846], trail = [.408 + W, -2.112];
  const chord = [trail[0] - lead[0], trail[1] - lead[1]];
  const up = [-chord[1], chord[0]].map(v => v / Math.hypot(...chord));
  const foil = Array.from({ length: 25 }, (_, i) => {
    const k = i < 12 ? 1 - i / 12 : (i - 12) / 12;
    const c = (1 - Math.cos(Math.PI * k)) / 2;
    const thick = .6 * (.2969 * Math.sqrt(c) - .126 * c - .3516 * c * c + .2843 * c ** 3 - .1036 * c ** 4);
    const camber = -.05 * 4 * c * (1 - c) * .5;
    const offset = (i < 12 ? thick : -thick) + camber;
    return [lead[0] + chord[0] * c + up[0] * offset * .261, lead[1] + chord[1] * c + up[1] * offset * .261];
  });
  smoothGrid(mesh, [-.776, -.4, 0, .4, .776].map(x => foil.map(([y, z]) => [x, y, z])), paint, MAT.PAINT);
  for (const side of [-1, 1]) {
    // Endplate: a thin moulded plate with a raked leading edge.
    const outline = [[.33, -1.86], [.43, -1.83], [.47, -1.95], [.465, -2.13], [.395, -2.15], [.335, -2.04]];
    const plate = x => outline.map(([y, z]) => [x, y + W, z]);
    const inner = plate(side * .777), outer = plate(side * .789);
    for (let i = 0; i < outline.length; i++) {
      const j = (i + 1) % outline.length;
      mesh.quad(inner[i], inner[j], outer[j], outer[i], graphite, MAT.PAINT);
      mesh.quad(outer[i], outer[j], inner[j], inner[i], graphite, MAT.PAINT);
    }
    for (let i = 1; i < outline.length - 1; i++) {
      mesh.triangle(outer[0], outer[i], outer[i + 1], graphite, MAT.PAINT, [side, 0, 0]);
      mesh.triangle(outer[0], outer[i + 1], outer[i], graphite, MAT.PAINT, [side, 0, 0]);
      mesh.triangle(inner[0], inner[i], inner[i + 1], graphite, MAT.PAINT, [-side, 0, 0]);
      mesh.triangle(inner[0], inner[i + 1], inner[i], graphite, MAT.PAINT, [-side, 0, 0]);
    }
    // Stand: a flat alloy blade from the deck lid to the wing's underside.
    const x = side * .58;
    const stand = [[.238, -1.72], [.248, -1.80], [.372, -1.93], [.380, -1.99], [.372, -2.00], [.238, -1.84]];
    const blade = dx => stand.map(([y, z]) => [x + dx, y + W, z]);
    const l = blade(-.006), r = blade(.006);
    for (let i = 0; i < stand.length; i++) {
      const j = (i + 1) % stand.length;
      mesh.quad(l[i], l[j], r[j], r[i], graphite, MAT.METAL);
      mesh.quad(r[i], r[j], l[j], l[i], graphite, MAT.METAL);
    }
    for (let i = 1; i < stand.length - 1; i++) for (const [p, n] of [[l, -1], [r, 1]]) {
      mesh.triangle(p[0], p[i], p[i + 1], graphite, MAT.METAL, [n, 0, 0]);
      mesh.triangle(p[0], p[i + 1], p[i], graphite, MAT.METAL, [n, 0, 0]);
    }
  }
  // Gurney strip along the trailing edge.
  planeBox(mesh, 0, .418 + W, -2.108, 1.552, .018, .004, graphite, MAT.RUBBER);
  for (const x of [0.57, 0.682]) {
    tube(mesh, [x, -0.337, -1.77], [x, -0.337, -2.207], 0.046, "#77726b", MAT.METAL, 16, 0.043);
    disk(mesh, x, -0.337, -2.211, 0.032, 0.043, "#908b7b", MAT.METAL);
    disk(mesh, x, -0.337, -2.206, 0, 0.035, "#16191e", MAT.RUBBER);
  }
  if (detailed) {
    underbody(mesh);
    hoodDetails(mesh);
  } else {
    const y = topPoint(1.24, 0)[1] + .013;
    mesh.quad([-.14, y + .042, 1.44], [.14, y + .042, 1.44],
      [.113, y + .017, 1.02], [-.113, y + .017, 1.02], paint, MAT.PAINT);
  }
}

function underbody(mesh) {
  // The pressed gravel guard, exhaust and driveline sit above the sill datum.
  const skid = [[-.259, .49, .36], [-.315, .53, .99], [-.346, .52, 1.52], [-.312, .47, 1.87]];
  smoothGrid(mesh, skid.map(([y, x, z]) => [[-x, y + .012, z], [-x + .025, y, z],
    [0, y - .016, z], [x - .025, y, z], [x, y + .012, z]]), "#675f52", MAT.METAL, true);
  tube(mesh, [-.028, -.369, .66], [-.035, -.375, -1.21], .033, "#53534d", MAT.METAL, 10, .027);
  tube(mesh, [.397, -.35, .33], [.427, -.366, -1.37], .044, "#77675b", MAT.METAL, 12);
  tube(mesh, [.427, -.366, -1.37], [.607, -.33, -1.83], .040, "#675f59", MAT.METAL, 12);
  for (const z of [-1.24, 1.24]) {
    planeBox(mesh, 0, -.346, z, .984, .091, .150, "#322f2b", MAT.RUBBER);
    tube(mesh, [0, -.342, z - .16], [0, -.342, z + .114], .089, "#4e514e", MAT.METAL, 14, .112);
  }
  for (const x of [-.48, .48]) for (const z of [1.02, 1.63]) {
    tube(mesh, [x, -.327, z], [x, -.344, z], .011, "#9a8b78", MAT.METAL, 6);
  }
}

function hoodDetails(mesh) {
  const heightAt = (x, z) => topPoint(z, x / profile(z)[2])[1];
  for (const side of [-1, 1]) {
    const x = side * 0.448;
    const grille = [1.052, 1.16, 1.26, 1.43, 1.472].map(z => {
      const width = mix(0.13, 0.095, (z - 1.052) / 0.42);
      return [-1, 1].map(direction => {
        const pointX = x + direction * width;
        return [pointX, heightAt(pointX, z) + 0.006, z];
      });
    });
    smoothGrid(mesh, grille, trim, MAT.RUBBER);
    for (let i = 0; i < 5; i++) {
      const z = 1.088 + i * 0.079;
      const half = (0.226 - i * 0.008) * 0.5;
      const p = (px, pz, offset) => [px, heightAt(px, pz) + offset, pz];
      mesh.quad(p(x - half, z - 0.014, 0.008), p(x - half, z + 0.014, 0.018),
        p(x + half, z + 0.014, 0.018), p(x + half, z - 0.014, 0.008), shadedPaint, MAT.PAINT);
    }
  }
  const scoop = [[.966, .116, .002], [1.03, .131, .012], [1.15, .134, .025],
    [1.26, .135, .037], [1.42, .132, .051], [1.47, .128, .055]];
  const profileRows = scoop.map(([z, width, rise]) =>
    [-1, -.82, -.55, 0, .55, .82, 1].map(f => [
      f * width, heightAt(f * width, z) + .0015 + rise * Math.sqrt(1 - f * f), z,
    ]));
  smoothGrid(mesh, profileRows, brightPaint, MAT.PAINT);
  const lip = profileRows.at(-1);
  for (let i = 0; i < lip.length - 1; i++) {
    const a = lip[i], b = lip[i + 1];
    mesh.quad([a[0], heightAt(a[0], a[2]) + .001, a[2]], [b[0], heightAt(b[0], b[2]) + .001, b[2]],
      b, a, "#302925", MAT.RUBBER, [0, 0, 1]);
  }
  for (const side of [-1, 1]) {
    const border = [[.863, .689], [1.03, .691], [1.33, .673], [1.70, .641], [1.901, .611], [1.982, .530]];
    const contour = border.slice(1).flatMap(([z, x], i) => {
      const [z0, x0] = border[i];
      return Array.from({ length: 8 }, (_, j) => [mix(z0, z, j / 8), mix(x0, x, j / 8)]);
    });
    contour.push(border.at(-1));
    smoothGrid(mesh, contour.map(([z, width]) => [width - .0031, width + .0031]
      .map(x => [side * x, heightAt(x, z) + .0032, z])),
    "#763e30", MAT.DECAL);
    const pinX = side * .602, pinZ = 1.856;
    const y = heightAt(pinX, pinZ) + .002;
    tube(mesh, [pinX, y, pinZ], [pinX, y + .004, pinZ], .018, "#858279", MAT.METAL, 12);
    tube(mesh, [pinX - .021, y + .006, pinZ], [pinX + .016, y + .006, pinZ - .010], .0025,
      "#cfbca0", MAT.METAL, 6);
  }
}

function wheelRing(mesh, profile, color, material, steps = 36, deflection = null) {
  mesh.wheelRing(profile, color, material, steps, deflection);
}

function wheelFace(mesh, x, inner, outer, color, material, steps = 30) {
  const profile = [[x, outer], [x, inner]];
  wheelRing(mesh, profile, color, material, steps);
}

// M11e: true R16 rims (flange ~0.215 m) with the 215/60 sidewall, a 296 mm disc, and a dished
// face: the spokes fall from the rim lip to a recessed hub instead of standing proud of it.
const RIM = .885, DISC = .74;
const wheelPaint = "#a7a397", wheelPaintLinear = [.38, .36, .32];
const spokeProfile = [[.060, .088, .31], [.081, .091, .287], [.104, .096, .22],
  [.138, .102, .164], [.181, .109, .141], [.201, .114, .135]];
const spokeRepeat = TAU / 6;
const wheelShutter = 1 / 92;
const wheelExposures = [.14, .26, .38, .50, .62, .74, .88, spokeRepeat];

function spokeIntegral(angle, halfWidth) {
  const t = angle + halfWidth;
  const repetitions = Math.floor(t / spokeRepeat);
  return repetitions * halfWidth * 2 + Math.min(t - repetitions * spokeRepeat, halfWidth * 2);
}

function spokeExposure(mesh, sweep) {
  // Integrate periodic spoke coverage over the shutter aperture. The vertices
  // carry fractional opacity, so the stationary caliper and rotor remain visible.
  const slices = sweep >= spokeRepeat ? 36 : 84;
  const center = .14;
  const opacity = (a, w) =>
    clamp((spokeIntegral(a + sweep * .5, w) - spokeIntegral(a - sweep * .5, w)) / sweep, 0, 1);
  function sample(row, i) {
    const [r, x, w] = spokeProfile[row];
    const a = i * TAU / slices;
    const angle = a + center;
    return [[x, r * Math.cos(angle), r * Math.sin(angle)],
      [...wheelPaintLinear, opacity(a, w)]];
  }
  for (let j = 0; j < spokeProfile.length - 1; j++) {
    for (let i = 0; i < slices; i++) {
      const samples = [sample(j, i), sample(j + 1, i), sample(j + 1, i + 1), sample(j, i + 1)];
      if (samples.every(([, color]) => color[3] < .001)) continue;
      mesh.quad(...samples.map(([point]) => point), samples.map(([, color]) => color), MAT.PAINT, [1, 0, 0]);
    }
  }
}

const lowTireTravel = .016;
const tireTravel = Array.from({ length: 9 }, (_, i) => i * .008);

function tire(mesh, detailed, travel) {
  const sections = detailed ? 48 : 24;
  const rimToTread = radius => radius + (UNLOADED_RADIUS - wheelRadius) *
    clamp((radius - .212) / (wheelRadius - .212), 0, 1);
  const profile = [
    [-.101, .197], [-wheelHalfWidth, .228], [-.117, .262], [-.107, .297],
    [-.082, .3215], [-.054, wheelRadius], [.053, wheelRadius], [.081, .3215],
    [.107, .297], [.117, .262], [wheelHalfWidth, .228], [.099, .199],
  ];
  const steps = detailed ? profile : [profile[0], profile[3], profile[5], profile[6], profile[8], profile[11]];
  wheelRing(mesh, steps.map(([x, r]) => [x, rimToTread(r)]), rubber, MAT.TIRE, sections, travel);
  if (!detailed) return;
  for (const profile of [
    [[.1125, .286], [.1166, .271], [.1168, .265]],
    [[.1172, .240], [.1168, .2325], [.111, .225]],
  ]) {
    wheelRing(mesh, profile.map(([x, r]) => [x, rimToTread(r)]), "#373537", MAT.TIRE, sections, travel);
  }
  for (const x of [-.022, .022]) {
    wheelRing(mesh, [[x - .004, UNLOADED_RADIUS + .0008], [x + .004, UNLOADED_RADIUS + .0008]],
      "#181a19", MAT.TIRE, sections, travel);
  }
}

function wheel(mesh, moving = false, detailed = true) {
  const sections = detailed ? 48 : 24;
  wheelFace(mesh, 0.046, 0.0, 0.219 * RIM, "#2b2d2c", MAT.METAL, sections);
  wheelFace(mesh, 0.059, 0.131 * DISC, 0.200 * DISC, "#726d64", MAT.METAL, sections);
  wheelFace(mesh, 0.061, 0.170 * DISC, 0.196 * DISC, "#8c877d", MAT.METAL, sections);
  wheelFace(mesh, 0.071, 0.050, 0.125 * DISC, "#494b49", MAT.METAL, sections);
  // Barrel and rim lip: a deep inner barrel, then the flange the tyre bead sits on.
  wheelRing(mesh, [[0.062, 0.208], [0.083, 0.211], [0.099, 0.214], [0.110, 0.216],
    [0.118, 0.213], [0.119, 0.205], [0.110, 0.193], [0.072, 0.180]], wheelPaint, MAT.PAINT, sections);
  wheelFace(mesh, 0.118, 0.204, 0.213, "#d8d4c8", MAT.METAL, sections);
  wheelFace(mesh, 0.090, 0.0, 0.066, wheelPaint, MAT.PAINT, sections);
  wheelFace(mesh, 0.092, 0.0, 0.031, "#5b5a55", MAT.METAL, 20);
  wheelFace(mesh, 0.095, 0.0, 0.020, "#8d352c", MAT.LENS, 20);
  if (detailed && !moving) for (let i = 0; i < 24; i++) for (let j = 0; j < 3; j++) {
    const r = (.145 + .019 * j) * DISC, t = i * TAU / 24 + .045 * j;
    const p = [.0615, r * Math.cos(t), r * Math.sin(t)];
    const hole = k => [p[0], p[1] + Math.cos(k * TAU / 8) * .0036, p[2] + Math.sin(k * TAU / 8) * .0036];
    for (let k = 0; k < 8; k++) mesh.triangle(p, hole(k), hole(k + 1), "#1d1f1e", MAT.DECAL, [1, 0, 0]);
  }
  if (moving && !detailed) wheelFace(mesh, .100, .066, .200, "#6e6b64", MAT.PAINT, sections);
  if (!moving) for (let i = 0; i < 6; i++) {
    const a = i * spokeRepeat + .14;
    const p = (x, radius, angle) => [x, radius * Math.cos(a + angle), radius * Math.sin(a + angle)];
    if (!detailed) {
      mesh.quad(p(.10, .066, -.30), p(.10, .202, -.134),
        p(.10, .202, .134), p(.10, .066, .30), wheelPaint, MAT.PAINT, [1, 0, 0]);
      continue;
    }
    smoothGrid(mesh, spokeProfile.map(([r, x, w]) => [
      p(x - .015, r, -w - .047), p(x - .003, r, -w), p(x, r, -.045),
      p(x, r, .045), p(x - .003, r, w), p(x - .015, r, w + .047),
    ]), wheelPaint, MAT.PAINT);
  }
  if (detailed && !moving) for (let i = 0; i < 5; i++) {
    const a = i * TAU / 5;
    const lug = [0.089, 0.046 * Math.cos(a), 0.046 * Math.sin(a)];
    tube(mesh, lug, add(lug, [0.013, 0, 0]), 0.010, "#84827c", MAT.METAL, 6, 0.009);
    tube(mesh, add(lug, [0.010, 0, 0]), add(lug, [0.015, 0, 0]), 0.006, "#acaa9e", MAT.METAL, 6);
  }

}

function coilover(mesh) {
  const body = "#333735";
  tube(mesh, [0, 0, 0], [0, .59, 0], .031, body, MAT.METAL, 10, .028);
  tube(mesh, [0, .57, 0], [0, 1, 0], .013, "#a09a88", MAT.METAL, 10);
  for (const y of [.30, .87]) {
    tube(mesh, [0, y - .022, 0], [0, y + .022, 0], .059, "#534b3f", MAT.METAL, 12);
  }
  const turns = 5.4;
  const segments = 60;
  const rows = Array.from({ length: segments + 1 }, (_, i) => {
    const t = i / segments;
    const angle = t * turns * TAU;
    const sin = Math.sin(angle), cos = Math.cos(angle);
    return Array.from({ length: 6 }, (_, j) => {
      const section = j * TAU / 5;
      const radius = .053 + Math.cos(section) * .0085;
      return [cos * radius, .314 + .55 * t + Math.sin(section) * .015, sin * radius];
    });
  });
  smoothGrid(mesh, rows, "#af713e", MAT.PAINT);
  tube(mesh, [-.036, .037, 0], [.036, .037, 0], .013, "#6b6254", MAT.METAL, 8);
}

function controlArm(mesh) {
  tube(mesh, [0, 0, 0], [0, 1, 0], .016, "#5f5d51", MAT.METAL, 7, .022);
  for (const y of [.052, .92]) {
    tube(mesh, [0, y - .033, 0], [0, y + .033, 0], .028, "#393737", MAT.RUBBER, 8);
  }
}

function segmentMatrix(from, to) {
  const branch = sub(to, from);
  const axis = unit(branch);
  const basis = Math.abs(axis[2]) < .87 ? [0, 0, 1] : [1, 0, 0];
  const across = unit(cross(axis, basis));
  const normal = cross(across, axis);
  return new Float32Array([
    ...across, 0, ...branch, 0, ...normal, 0, ...from, 1,
  ]);
}

function suspension(body, carrier, side, z, meshes) {
  const upper = pointOn(body, [side * .616, .311, z - .044]);
  const knuckle = pointOn(carrier, [-side * .144, -.012, .038]);
  const ball = pointOn(carrier, [-side * .142, -.123, -.024]);
  return [
    { mesh: meshes.strut, model: segmentMatrix(knuckle, upper), noShadow: true },
    { mesh: meshes.arm, model: segmentMatrix(pointOn(body, [side * .405, -.299, z - .172]), ball), noShadow: true },
    { mesh: meshes.arm, model: segmentMatrix(pointOn(body, [side * .429, -.294, z + .147]), ball), noShadow: true },
  ];
}

function runningLights(mesh) {
  for (const side of [-1, 1]) {
    const x = side * .630;
    // The lit reflector projects through the clear headlight cover.
    molding(mesh, x, .022, 2.178, .144, .078, .021, .009, "#f4d5a1", MAT.EMISSIVE);
    molding(mesh, x, .026, 2.188, .117, .027, .008, .002, "#fbead0", MAT.EMISSIVE);
    molding(mesh, side * .583, -.005, -2.181, .192, .030, .009, .005, "#701c18", MAT.EMISSIVE, -1);
  }
}

function caliper(mesh) {
  // Cast twin-piston caliper bridging the rotor edge: a rounded section swept
  // along an arc, its ends pinched closed, with a bridge bolt on the face.
  const sweep = (cx, cr, hx, hr, from, to, color, material) => {
    const section = Array.from({ length: 21 }, (_, i) => {
      const a = i / 20 * TAU, c = Math.cos(a), s = Math.sin(a);
      return [Math.sign(c) * Math.abs(c) ** .4, Math.sign(s) * Math.abs(s) ** .4];
    });
    smoothGrid(mesh, Array.from({ length: 13 }, (_, j) => {
      const t = j / 12 * 2 - 1;
      const end = Math.sqrt(Math.max(0, 1 - t ** 6));
      const theta = mix(from, to, (t + 1) / 2);
      return section.map(([u, v]) => {
        const r = cr + v * hr * mix(.35, 1, end);
        return [cx + u * hx * mix(.35, 1, end), r * Math.cos(theta), r * Math.sin(theta)];
      });
    }), color, material, true);
  };
  sweep(.067, .163 * DISC, .025, .033, -.62, .38, "#b8913f", MAT.PAINT);
  // Pad backing plates show as darker slivers either side of the rotor.
  sweep(.067, .178 * DISC, .016, .019, -.68, .44, "#3a3631", MAT.METAL);
  for (const theta of [-.40, .18]) {
    const p = [.092, .150 * DISC * Math.cos(theta), .150 * DISC * Math.sin(theta)];
    tube(mesh, p, add(p, [.005, 0, 0]), .0085, "#5d5850", MAT.METAL, 6, .0075);
  }
}

const speedDial = { x: -0.512, y: 0.407, z: 0.429, radius: 0.088, max: 220, step: 20 };
const rpmDial = { x: -0.303, y: 0.419, z: 0.422, radius: 0.102, max: 8, step: 1 };
const boostDial = { x: -0.115, y: 0.391, z: 0.416, radius: 0.052, max: 1, step: 0.25 };
const steeringOrigin = [-0.410, 0.280, 0.371];
const eyePoint = [-0.354, 0.640, -0.232];
const viewPoint = [-0.312, 0.256, 15.50];
const dialAngle = t => -2.28 + 4.56 * t;

function gauge(mesh, {x, y, z, radius, max, step}, units, redline = Infinity) {
  disk(mesh, x, y, z + 0.009, 0, radius + 0.013, trim, MAT.LEATHER, -1, 44);
  disk(mesh, x, y, z + 0.005, radius - 0.005, radius + 0.009, "#514c43", MAT.METAL, -1, 44);
  disk(mesh, x, y, z + 0.001, radius - 0.007, radius + 0.004, "#766958", MAT.METAL, -1, 44);
  disk(mesh, x, y, z + 0.004, 0, radius - 0.006, "#222825", MAT.LEATHER, -1, 44);
  const ticks = Math.round(max / step) * 4;
  for (let t = 0; t <= ticks; t++) {
    const major = t % 4 === 0;
    const angle = dialAngle(t / ticks);
    const s = Math.sin(angle);
    const c = Math.cos(angle);
    const depth = radius * (major ? 0.136 : 0.059);
    const width = major ? 0.0021 : 0.0010;
    const rim = radius - 0.010;
    const p = (r, a) => [x + s * r + c * a, y + c * r - s * a, z + 0.003];
    const color = t / ticks * max >= redline ? "#ec4b2c" : major ? "#ead9a8" : "#9a9a80";
    mesh.quad(p(rim, -width), p(rim, width), p(rim - depth, width), p(rim - depth, -width),
      color, MAT.DECAL, [0, 0, -1]);
    if (!major || !units) continue;
    const value = Math.round(t / ticks * max);
    if (max > 50 && value % 40 !== 0) continue;
    const extent = rim - depth - 0.012;
    strokes(mesh, String(value), x + s * extent, y + c * extent - 0.005, z + 0.002, 0.010, "#ddd3a4");
  }
  if (units) strokes(mesh, units, x, y - radius * 0.37, z + 0.001, 0.008, "#bdb397");
  disk(mesh, x, y, z - 0.012, 0, 0.010, "#46433b", MAT.METAL, -1, 16);
  if (Number.isFinite(redline)) {
    for (let j = 0; j < 8; j++) {
      const p = (t, r) => [x + Math.sin(dialAngle(t)) * r, y + Math.cos(dialAngle(t)) * r, z + 0.002];
      const a = mix(redline / max, 1, j / 8);
      const b = mix(redline / max, 1, (j + 1) / 8);
      mesh.quad(p(a, radius - .007), p(b, radius - .007), p(b, radius - .011), p(a, radius - .011),
        "#ad3d2c", MAT.DECAL, [0, 0, -1]);
    }
  }
}

function cockpitGlass(mesh) {
  // The instrument covers sit in front of the animated needles. They share a
  // transparent batch because all three are coplanar as seen from the driver.
  for (const {x, y, z, radius} of [speedDial, rpmDial, boostDial]) {
    const point = (r, a) => [x + Math.sin(a) * radius * r,
      y + Math.cos(a) * radius * r, z - .018 - .004 * (1 - r * r)];
    const color = [.70, .73, .69, .13];
    const normal = (r, a) => unit([r * Math.sin(a) * .095, r * Math.cos(a) * .095, -1]);
    for (let i = 0; i < 36; i++) {
      const a = i * TAU / 36, b = (i + 1) * TAU / 36;
      mesh.triangle(point(0, a), point(.5, a), point(.5, b),
        color, MAT.GLASS, [normal(0, a), normal(.5, a), normal(.5, b)]);
      mesh.quad(point(.5, a), point(1, a), point(1, b), point(.5, b),
        color, MAT.GLASS, [normal(.5, a), normal(1, a), normal(1, b), normal(.5, b)]);
    }
  }
}

function cabinSunShade(mesh) {
  const surface = curvedPane(screen, .038);
  const nodes = Array.from({ length: 14 }, (_, j) => {
    const u = .025 + .95 * j / 13;
    return [.86, .923, .975].map(v => surface(u, v, -.012));
  });
  const colors = [[.21, .32, .28, .012], [.20, .31, .27, .089], [.16, .27, .24, .22]];
  for (let j = 0; j < nodes.length - 1; j++) for (let k = 0; k < 2; k++) {
    mesh.quad(nodes[j][k], nodes[j][k + 1], nodes[j + 1][k + 1], nodes[j + 1][k],
      [colors[k], colors[k + 1], colors[k + 1], colors[k]], MAT.GLASS, [0, -.59, -.81]);
  }
}

// The road-car dash (kept by the user's choice): shell, demister, binnacle and gauges, centre
// stack, vents and radio. Drawn in the cockpit and, since M10, in the detailed exterior.
function dashboard(mesh) {
  const shell = [];
  for (const x of [-0.801, -0.719, -0.633, -0.161, 0.068, 0.365, 0.643, 0.743, 0.806]) {
    const lift = Math.abs(x) > 0.660 ? -0.046 : 0;
    shell.push([
      [x, 0.324 + lift, 0.864],
      [x, 0.399 + lift, 0.678],
      [x, 0.430 + lift, 0.531],
      [x, 0.405 + lift, 0.435],
      [x, 0.318 + lift, 0.445],
      [x, 0.205 + lift, 0.497],
      [x, 0.057 + lift, 0.581],
    ]);
  }
  smoothGrid(mesh, shell, "#444340", MAT.LEATHER);
  // The long curved demister grille sits just behind the lower screen seal.
  const demister = Array.from({ length: 11 }, (_, i) => {
    const x = -.635 + .109 * i;
    const dip = Math.max(0, Math.abs(x) - .44) * .083;
    return [[x, .374 - dip, .720], [x, .366 - dip, .747]];
  });
  smoothGrid(mesh, demister, "#292c28", MAT.RUBBER);
  for (let i = 0; i < 33; i++) {
    const x = -.624 + i * .0329;
    const y = .372 - Math.max(0, Math.abs(x) - .44) * .083;
    mesh.quad([x - .004, y, .727], [x + .004, y, .727], [x + .004, y - .003, .740],
      [x - .004, y - .003, .740], "#171c1d", MAT.DIFFUSE, [0, 1, 0]);
  }
  molding(mesh, -.369, .416, .503, .647, .262, .046, .054, "#242825", MAT.LEATHER, -1);
  const cowl = [[-.686, .462], [-.650, .492], [-.594, .516], [-.518, .533],
    [-.43, .536], [-.31, .542], [-.228, .538], [-.154, .523], [-.080, .496], [-.049, .459]];
  const cowlRows = cowl.map(([x, y]) => [[x, y, .570], [x, y + .022, .523],
    [x, y + .019, .449], [x, y + .006, .426], [x, y - .004, .421]]);
  smoothGrid(mesh, cowlRows, "#3e3e37", MAT.LEATHER);
  for (let i = 1; i < cowl.length; i++) {
    const [x, y] = cowl[i - 1], [nx, ny] = cowl[i];
    tube(mesh, [x, y + .003, .421], [nx, ny + .003, .421], .003, "#292b28", MAT.LEATHER, 5);
  }
  gauge(mesh, speedDial, "KM/H");
  gauge(mesh, rpmDial, "RPM X 1000", 6.5);
  gauge(mesh, boostDial, "", 0.86);
  strokes(mesh, "TURBO", -0.113, 0.337, 0.416, 0.006, "#bdb590");
  for (const [x, color] of [[-0.603, "#9e4838"], [-0.566, "#89764a"], [-0.218, "#55664a"]]) {
    planeBox(mesh, x, 0.316, 0.448, 0.017, 0.008, 0.004, color, MAT.DIFFUSE);
  }
  molding(mesh, -.079, .317, .435, .041, .027, .004, .014, "#565948", MAT.LEATHER, -1);
  molding(mesh, -.079, .317, .423, .030, .020, .003, .004, "#2a332b", MAT.LENS, -1);
  molding(mesh, .145, .324, .455, .322, .179, .019, .066, "#2a2b29", MAT.LEATHER, -1);
  vent(mesh, 0.076, 0.357, 0.379, 0.138, 0.065);
  vent(mesh, 0.231, 0.357, 0.379, 0.138, 0.065);
  vent(mesh, 0.640, 0.365, 0.413, 0.138, 0.047);
  vent(mesh, -0.722, 0.360, 0.421, 0.111, 0.050);
  molding(mesh, 0.137, 0.269, 0.390, 0.271, 0.044, .007, 0.022, "#1f2729", MAT.LEATHER, -1);
  molding(mesh, 0.137, 0.275, 0.365, 0.117, 0.018, .004, 0.004, "#52684c", MAT.LENS, -1);
  strokes(mesh, "ALPINE", .137, .269, .359, .010, "#a6af81", -1, MAT.DECAL);
  for (const x of [0.038, 0.236]) {
    disk(mesh, x, 0.267, 0.36, 0.0, 0.016, "#51524c", MAT.LEATHER, -1, 20);
    disk(mesh, x, 0.267, 0.357, 0.011, 0.014, "#797969", MAT.METAL, -1, 20);
  }
  for (const x of [0.07, 0.136, 0.202]) {
    disk(mesh, x, 0.205, 0.419, 0.0, 0.018, "#555349", MAT.LEATHER, -1, 20);
    disk(mesh, x, 0.205, 0.416, 0.010, 0.014, "#373a37", MAT.METAL, -1, 20);
  }
}

function cockpit(mesh) {
  deck(mesh, 0.79, 2.16);
  hoodDetails(mesh);
  dashboard(mesh);
  planeBox(mesh, 0.169, -0.018, 0.252, 0.242, 0.222, 0.710, "#282c30", MAT.RUBBER);
  tube(mesh, [0.154, 0.102, 0.154], [0.146, 0.198, 0.184], 0.018, "#62615a", MAT.METAL, 8);
  tube(mesh, [.146, .180, .183], [.146, .218, .185], .031, "#2d312f", MAT.LEATHER, 12, .026);
  tube(mesh, [.146, .218, .185], [.146, .225, .186], .026, "#6c6c62", MAT.METAL, 12, .019);

  for (const side of [-1, 1]) {
    const a0 = pillars.a[0];
    tube(mesh, [side * (a0[0] - .004), a0[1], a0[2] + .003], [side * 0.578, 0.795, 0.193], 0.035, "#3d413f", MAT.LEATHER, 9);
    tube(mesh, [side * (a0[0] - .032), a0[1] + .001, a0[2] - .003], [side * 0.550, 0.789, 0.203], 0.011, "#666662", MAT.DIFFUSE, 5);
    tube(mesh, [side * 0.566, 0.792, 0.193], [side * 0.567, 0.777, -0.722], 0.032, "#363a39", MAT.LEATHER, 9);
    planeBox(mesh, side * 0.737, 0.1975, -0.025, 0.06, 0.355, 1.25, "#393d3c", MAT.LEATHER);
    tube(mesh, [side * .684, .307 + BELT_LIFT, -.545], [side * .694, .319 + BELT_LIFT, .600], .013, "#6b5b49", MAT.LEATHER, 8);
    planeBox(mesh, side * 0.637, 0.192, 0.175, 0.040, 0.042, 0.134, "#575c57", MAT.METAL);
    mirror(mesh, side);
  }
  tube(mesh, [-0.568, 0.811, 0.217], [0.568, 0.811, 0.217], 0.024, "#333532", MAT.LEATHER, 9);
  mesh.quad([-0.56,0.813,-0.81], [-0.56,0.813,0.235], [0.56,0.813,0.235], [0.56,0.813,-0.81],
    "#484841", MAT.LEATHER, [0,-1,0]);
  interiorMirror(mesh, eyePoint);
  windscreenBanner(mesh, true);
  wipers(mesh, "high");
}

function vent(mesh, x, y, z, width, height) {
  molding(mesh, x, y, z + .011, width, height, .007, .018, "#282b2a", MAT.LEATHER, -1);
  molding(mesh, x, y, z - .008, width - .014, height - .011, .005, .005, "#1a1e1e", MAT.DIFFUSE, -1);
  for (const t of [-0.29, -0.1, .10, .29]) {
    const yy = y + t * height;
    const left = x - (width - .018) / 2;
    const right = x + (width - .018) / 2;
    mesh.quad([left, yy + .002, z - .016], [right, yy + .002, z - .016],
      [right, yy - .003, z - .019], [left, yy - .003, z - .019],
      "#51534f", MAT.LEATHER, [0, .6, -.8]);
  }
  planeBox(mesh, x + width * 0.193, y, z - 0.022, 0.013, height * 0.56, 0.006, "#464b46", MAT.METAL);
}

function glove(mesh, side) {
  const p = (x, y, z) => [side * x, y, z];
  tube(mesh, p(.223, -.097, -.137), p(.193, -.009, -.052), .033, "#3a3e3c", MAT.LEATHER, 10, .026);
  tube(mesh, p(.196, -.023, -.064), p(.193, -.010, -.054), .029, "#8b4b36", MAT.LEATHER, 10);
  mesh.ellipsoid(p(.172, .039, -.018), [.037, .052, .025], 9, 15, side, "#51524d", MAT.LEATHER);
  for (let i = 0; i < 4; i++) {
    const y = .013 + i * .017;
    const x = .188 - .002 * i;
    tube(mesh, p(x, y, -.027), p(x + .003, y + .007, .010), .0115, "#4a4d4a", MAT.LEATHER, 8, .0108);
    tube(mesh, p(x + .003, y + .007, .010), p(x - .014, y + .007, .026), .0108, "#535451", MAT.LEATHER, 8, .0065);
  }
  tube(mesh, p(.151, .007, -.025), p(.137, .039, -.038), .014, "#414542", MAT.LEATHER, 8, .010);
  tube(mesh, p(.136, .037, -.037), p(.146, .051, -.029), .010, "#454a47", MAT.LEATHER, 8, .0055);
  mesh.quad(p(.159, .047, -.042), p(.178, .049, -.043), p(.177, .046, -.045), p(.158, .044, -.044),
    "#ac9471", MAT.DECAL, [0, 0, -1]);
}

function steeringWheel(mesh) {
  const radius = 0.176;
  const rim = 0.021;
  mesh.torus(radius, rim, 52, 10, "#393934", MAT.LEATHER);
  const stitch = a => [Math.sin(a) * (radius - .014), Math.cos(a) * (radius - .014), -.017];
  for (let i = 0; i < 42; i++) {
    const a = i * TAU / 42;
    const p = stitch(a);
    const q = stitch(a + .042);
    tube(mesh, p, q, .0009, "#9a8b70", MAT.DECAL, 5);
  }
  for (const a of [-1.55, 1.55, Math.PI]) {
    const p = (r, delta, z) => [Math.sin(a + delta) * r, Math.cos(a + delta) * r, z];
    mesh.quad(p(0.040, -0.32, -0.012), p(0.171, -0.17, 0.003), p(0.171, 0.17, 0.003), p(0.04, 0.32, -0.012),
      "#45494c", MAT.METAL, [0, 0, -1]);
    disk(mesh, ...p(0.124, 0, -0.002), 0, 0.008, "#1e2528", MAT.RUBBER, -1, 14);
    disk(mesh, ...p(0.115, -.06, -0.004), .002, .004, "#777971", MAT.METAL, -1, 8);
  }
  molding(mesh, 0, .001, -.006, .133, .088, .023, .024, "#2e322f", MAT.LEATHER, -1);
  molding(mesh, 0, .003, -.031, .069, .027, .006, .006, "#4d4d43", MAT.METAL, -1);
  strokes(mesh, "S4", 0, -.004, -.039, .015, "#cabb91", -1, MAT.METAL);
  planeBox(mesh, 0, radius + 0.005, -0.019, 0.011, 0.019, 0.008, "#c69862", MAT.RUBBER);
  wheelHands(mesh);
}

function needle(mesh) {
  mesh.triangle([-0.0037, -0.015, 0], [0.0033, -0.015, 0], [0.0010, 0.080, 0],
    "#e86135", MAT.EMISSIVE, [0, 0, -1]);
  mesh.triangle([-0.0030, 0.007, -0.001], [0.0002, 0.080, -0.001], [0.0025, 0.010, -0.001],
    "#ed9354", MAT.DECAL, [0, 0, -1]);
}

function pointOn(matrix, [x, y, z]) {
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  ];
}

function chassisMatrix(state) {
  return modelMatrix([state.x, state.y, state.z], state.heading, state.pitch, state.roll);
}

const restWheelPositions = [[-0.82, -0.235, 1.24], [0.82, -0.235, 1.24],
  [-0.82, -0.235, -1.24], [0.82, -0.235, -1.24]];

function mappedLetters(mesh, value, height, place, color, normal, material = MAT.DECAL) {
  const advance = height * .85;
  const width = height * .58;
  const first = -((value.length - 1) * advance + width) * .5;
  for (let i = 0; i < value.length; i++) {
    const x = first + i * advance;
    for (const [ax, ay, bx, by] of type[value[i]] || []) {
      const a = [x + ax * width, ay * height];
      const b = [x + bx * width, by * height];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const w = .053 * height / length;
      const dx = (a[1] - b[1]) * w, dy = (b[0] - a[0]) * w;
      mesh.quad(place(a[0] + dx, a[1] + dy), place(b[0] + dx, b[1] + dy),
        place(b[0] - dx, b[1] - dy), place(a[0] - dx, a[1] - dy), color, material, normal);
    }
  }
}

function fastener(mesh, center, normal, radius, tone = "#96968b", depth = .003, slots = true) {
  const tip = add(center, scale(normal, depth));
  tube(mesh, center, tip, radius, "#585951", MAT.METAL, 6, radius * .85);
  const basis = Math.abs(normal[1]) < .85 ? [0, 1, 0] : [0, 0, 1];
  const right = unit(cross(basis, normal));
  const up = cross(normal, right);
  const point = (x, y, lift = 0) => add(add(tip, scale(normal, lift)), add(scale(right, x), scale(up, y)));
  for (let i = 0; i < 6; i++) {
    const a = i * TAU / 6, b = (i + 1) * TAU / 6;
    mesh.triangle(tip, point(.85 * radius * Math.cos(a), .85 * radius * Math.sin(a)),
      point(.85 * radius * Math.cos(b), .85 * radius * Math.sin(b)), i % 2 ? tone : "#a6a598", MAT.METAL, normal);
  }
  if (slots) {
    mesh.quad(point(-radius * .57, -radius * .09, .0004), point(radius * .57, -radius * .09, .0004),
      point(radius * .57, radius * .09, .0004), point(-radius * .57, radius * .09, .0004),
      "#333938", MAT.DECAL, normal);
  }
}

function towEye(mesh, x, y, start, direction) {
  const face = start + direction * .023;
  const cap = face + direction * .008;
  const ochre = direction > 0 ? "#be7c3e" : "#ae5837";
  molding(mesh, x, y + .031, start, .061, .057, .010, .009, "#393c37", MAT.RUBBER, direction);
  tube(mesh, [x, y + .028, start], [x, y + .015, cap], .011, "#888477", MAT.METAL, 10, .016);
  tube(mesh, [x, y, face], [x, y, cap], .031, ochre, MAT.PAINT, 20);
  disk(mesh, x, y, cap + direction * .001, .019, .031, ochre, MAT.PAINT, direction, 24);
  disk(mesh, x, y, face, .017, .022, "#4d4132", MAT.METAL, direction, 20);
  fastener(mesh, [x, y + .047, start + direction * .010], [0, 0, direction], .008);
}

function inspectionCoachwork(mesh) {
  towEye(mesh, -.354, -.258, 2.229, 1);
  towEye(mesh, -.417, -.279, -2.181, -1);
  for (const side of [-1, 1]) {
    const normal = [side, 0, 0];
    for (const axle of [-1.24, 1.24]) for (const at of [-.273, -.188, -.083, .033, .143, .242]) {
      const p = sidePoint(axle + at, side, 1, .009);
      fastener(mesh, add(p, [0, .017, 0]), normal, .0043, "#8a8780", .0018, false);
    }
    for (const z of [-.69, -.26, .17, .61]) {
      const p = sidePoint(z, side, .928, .018);
      fastener(mesh, p, normal, .0067, "#a19a83", .0023);
    }
    const badge = sidePoint(.503, side, .446, .011);
    planeBox(mesh, ...badge, .014, .046, .144, "#676b64", MAT.METAL);
    for (const z of [-.062, .062]) fastener(mesh, add(badge, [side * .009, .015, z]), normal, .003, "#b7aa95", .0019, false);
    mappedLetters(mesh, "VARDEN", .012, (x, y) => add(badge, [side * .0093, y - .010, side * x]),
      "#eee1c0", normal, MAT.METAL);
    mappedLetters(mesh, "4WD TURBO", .006, (x, y) => add(badge, [side * .0094, y - .018, side * x]),
      "#b1ae97", normal);
    if (side > 0) {
      const outlet = sidePoint(-.664, side, .198, .007);
      planeBox(mesh, outlet[0], outlet[1], outlet[2], .012, .013, .054, "#414845", MAT.RUBBER);
      tube(mesh, add(outlet, [side * .004, .003, -.020]), add(outlet, [side * .009, .008, .019]),
        .004, "#1e2424", MAT.RUBBER, 6);
    }
    for (const direction of [-1, 1]) {
      const head = direction > 0;
      const outerX = side * (head ? .752 : .730);
      const z = direction * (head ? 2.145 : 2.184);
      for (const y of [-.032, .077]) fastener(mesh, [outerX, y, z], [0, 0, direction], .0052, "#827d70", .0035);
    }
    const fog = side * .494;
    for (const theta of [Math.PI * .31, Math.PI * .98, Math.PI * 1.66]) {
      fastener(mesh, [fog + .062 * Math.cos(theta), -.218 + .062 * Math.sin(theta), 2.230],
        [0, 0, 1], .0041, "#b4ae9a", .0021, false);
    }
    const exhaust = .625 + .057 * side;
    disk(mesh, exhaust, -.337, -2.213, .035, .043, "#766e60", MAT.METAL, -1, 32);
    disk(mesh, exhaust, -.337, -2.214, .039, .043, "#a0907e", MAT.METAL, -1, 32);
  }
  for (const x of [-.136, .136]) {
    fastener(mesh, [x, -.040, -2.179], [0, 0, -1], .0048, "#bcb49d", .002);
  }
  // The two endplates are bonded to the original wing with exposed alloy hardware.
  for (const side of [-1, 1]) for (const z of [-2.046, -1.925]) {
    fastener(mesh, [side * .806, .460, z], [side, 0, 0], .007, "#bfaa8f", .0038);
  }
}

function inspectionLampOptics(mesh, clear) {
  for (const side of [-1, 1]) {
    const lenses = [side * .466, side * .630];
    for (const x of lenses) {
      const outer = side * .630 === x;
      const width = outer ? .166 : .151;
      const z = 2.180;
      const y = .022;
      const front = curvedPane([
        [x - width * .47, y - .055, z], [x + width * .47, y - .055, z],
        [x + width * .47, y + .055, z], [x - width * .47, y + .055, z],
      ], .009);
      // Molded prisms use a fine cylindrical ridge in front of the silvered reflector.
      for (let i = 1; i < 16; i++) {
        const u = i / 16;
        smoothGrid(clear, [.10, .26, .50, .74, .92].map(v =>
          [front(u - .009, v, .001), front(u, v, .0032), front(u + .009, v, .001)]),
        [.73, .77, .71, .16], MAT.GLASS, true);
      }
      mappedLetters(mesh, outer ? "S4 L" : "V 04", .007,
        (a, b) => front(.5 + a / width, .12 + b / .11, .0045),
        "#9e9984", [0, 0, 1], MAT.DECAL);
    }
    const tail = side * .574;
    const width = .288;
    const reds = [[.52, .08, .035, .22], [.70, .16, .09, .27], [.33, .065, .036, .17]];
    for (let row = 0; row < 6; row++) {
      const y = -.030 + row * .016;
      const run = Array.from({ length: 9 }, (_, at) => {
        const u = at / 8, x = tail + width * (u - .5);
        const z = -2.181 - .007 * Math.sin(Math.PI * u);
        return [[x, y, z], [x, y + .0067, z - .004], [x, y + .011, z]];
      });
      smoothGrid(clear, run, reds[row % reds.length], MAT.GLASS, true);
    }
    const amber = side * .379;
    for (let rib = 0; rib < 7; rib++) {
      const x = amber - .035 + rib * .0117;
      mesh.quad([x, -.030, -2.184], [x + .003, -.030, -2.185],
        [x + .003, -.013, -2.186], [x, -.013, -2.184], "#cc9850", MAT.LENS, [0, 0, -1]);
    }
  }
}

function inspectionCockpit(mesh) {
  for (const {x, y, z, radius} of [speedDial, rpmDial, boostDial]) {
    for (let i = 0; i < 3; i++) {
      const a = .43 + (i * TAU / 3);
      const center = [x + Math.cos(a) * (radius + .003), y + Math.sin(a) * (radius + .003), z - .006];
      fastener(mesh, center, [0, 0, -1], .0032, "#aaa38a", .0016);
    }
  }
  const x = .471, y = .344, z = .414;
  molding(mesh, x, y, z, .182, .055, .007, .007, "#737169", MAT.METAL, -1);
  strokes(mesh, "VARDEN", x, y + .000, z - .010, .015, "#dfd6bb", -1, MAT.DECAL);
  strokes(mesh, "TYPE S4  004", x, y - .019, z - .010, .0075, "#c6bca6", -1, MAT.DECAL);
  for (const side of [-1, 1]) {
    const latch = [side * .627, .202, .178];
    tube(mesh, add(latch, [0, 0, -.065]), add(latch, [-side * .015, .015, .035]),
      .0066, "#aea698", MAT.METAL, 8, .0054);
    fastener(mesh, add(latch, [-side * .011, -.006, -.060]), [-side, 0, 0], .0034, "#b8a994", .0015);
  }
  for (const x of [.013, .161, .303]) {
    fastener(mesh, [x, .294, .357], [0, 0, -1], .0038, "#918c79", .0018);
  }
  // A striped lug marks the mechanical trip-reset plunger below the speedometer.
  tube(mesh, [-.467, .328, .421], [-.467, .328, .388], .0048, "#79796d", MAT.METAL, 8, .0041);
  tube(mesh, [-.467, .328, .388], [-.467, .328, .375], .0063, "#323633", MAT.RUBBER, 8, .0053);
}

function inspectionHub(mesh) {
  // The small rotor dimples, valve and clip remain attached to the spinning rim.
  for (let i = 0; i < 20; i++) {
    const a = i * TAU / 20;
    for (let j = 0; j < 3; j++) {
      const r = (.143 + .016 * j) * DISC;
      const t = a + .030 * j;
      const p = [.0625, r * Math.cos(t), r * Math.sin(t)];
      const radius = .0032;
      const point = angle => [p[0], p[1] + Math.cos(angle) * radius, p[2] + Math.sin(angle) * radius];
      for (let k = 0; k < 8; k++) {
        mesh.triangle(p, point(k * TAU / 8), point((k + 1) * TAU / 8), "#393e3c",
          MAT.DECAL, [1, 0, 0]);
      }
    }
  }
  const a = .85, r = .224 * RIM;
  const p = (x, rr) => [x, Math.cos(a) * rr, Math.sin(a) * rr];
  tube(mesh, p(.110, r), p(.132, r - .004), .0064, "#45484a", MAT.RUBBER, 10, .0052);
  tube(mesh, p(.132, r - .004), p(.147, r - .008), .0049, "#aaa084", MAT.METAL, 10, .0042);
  const clip = (u, v) => [.118 + .002 * Math.cos(u * Math.PI), Math.cos(a + .81 + u * .133) * v,
    Math.sin(a + .81 + u * .133) * v];
  smoothGrid(mesh, [0, .17, .69, 1].map(u => [clip(u, .230 * RIM), clip(u, .236 * RIM), clip(u, .240 * RIM)]),
    "#877d6f", MAT.METAL);
}

function inspectionCaliper(mesh) {
  caliper(mesh);
  const radial = ([x, y, z]) => [x, y * DISC, z * DISC];
  const cap = radial([.092, .182, -.023]);
  planeBox(mesh, ...cap, .010, .025, .074, "#a57553", MAT.METAL);
  mappedLetters(mesh, "S4", .009, (x, y) => add(cap, [.006, y - .006, x]),
    "#d7ab7e", [1, 0, 0], MAT.METAL);
  for (const z of [-.066, .026]) {
    fastener(mesh, radial([.091, .166, z]), [1, 0, 0], .0079, "#8f8572", .0041);
  }
  tube(mesh, radial([.068, .189, -.059]), radial([.080, .208, -.052]), .0053, "#a6a194", MAT.METAL, 8, .0046);
  tube(mesh, radial([.079, .206, -.053]), radial([.084, .218, -.051]), .0046, "#40453f", MAT.RUBBER, 8, .0040);
}

function inspectionCoilover(mesh) {
  coilover(mesh);
  // Annular threads are enough to read as a threaded spring perch at close range.
  const profiles = Array.from({ length: 7 }, (_, i) => .241 + i * .014);
  for (const y of profiles) tube(mesh, [0, y, 0], [0, y + .006, 0], .0343,
    "#7e7c69", MAT.METAL, 14, .033);
  for (const x of [-.033, .033]) {
    fastener(mesh, [x, .068, .012], [Math.sign(x), 0, 0], .012, "#ac9872", .007);
  }
  tube(mesh, [0, .949, 0], [0, .991, 0], .043, "#4e4940", MAT.RUBBER, 16);
  tube(mesh, [0, .980, 0], [0, 1, 0], .047, "#827361", MAT.METAL, 16);
}

function inspectionTire(mesh, travel, labelSide) {
  tire(mesh, true, travel);
  const surface = (x, a) => {
    const ax = Math.abs(x);
    const upper = UNLOADED_RADIUS;
    const nearShoulder = upper - .00225;
    let radius = upper;
    if (ax > .08) radius = mix(nearShoulder, upper - .0203, (ax - .08) / .024);
    else if (ax > .053) radius = mix(upper, nearShoulder, (ax - .053) / .027);
    radius += .0018;
    return softenContact(x, Math.cos(a) * radius, Math.sin(a) * radius, travel);
  };
  const groups = [
    [[.010, -.009], [.028, .018], [.054, .052], [.087, .078], [.101, .108]],
    [[.022, .079], [.044, .097], [.068, .123], [.085, .157], [.100, .166]],
  ];
  for (let slot = 0; slot < 41; slot++) {
    const angle = slot * TAU / 41 + .003 * Math.sin(slot * 1.28);
    for (const direction of [-1, 1]) {
      groups.forEach((group, index) => {
        const width = index ? .0066 : .0097;
        const rows = group.map(([x, shift]) => {
          const at = angle + shift + (direction < 0 ? -.078 : 0);
          return [surface(x * direction, at - width), surface(x * direction, at),
            surface(x * direction, at + width)];
        });
        smoothGrid(mesh, rows, index ? "#222522" : "#151a19", MAT.TIRE, direction < 0);
      });
    }
  }
  for (let block = 0; block < 22; block++) {
    const a = block * TAU / 22;
    const dots = [[-.014, a - .012], [.014, a + .012], [.014, a + .023], [-.014, a - .001]];
    mesh.quad(...dots.map(([x, theta]) => surface(x, theta)), "#202522", MAT.TIRE);
  }
  tireLettering(mesh, travel, labelSide);
}

function tireLettering(mesh, travel, labelSide) {
  const sideGlyph = (a, lower = false) => (x, y) => {
    const r = lower ? .286 - y : .262 + y;
    const angle = a + (lower ? -1 : 1) * labelSide * x / r;
    const treadFace = .1175 - Math.max(0, r - .278) * .23;
    return softenContact(treadFace + .0022, Math.cos(angle) * r, Math.sin(angle) * r, travel);
  };
  mappedLetters(mesh, "PASS S1", .017, sideGlyph(.03), "#777871", [1, 0, 0], MAT.TIRE);
  mappedLetters(mesh, "215/60 R16", .0105, sideGlyph(Math.PI + .1, true), "#77766d", [1, 0, 0], MAT.TIRE);
  // The stamp and bead line read as separate raised rubber details.
  for (let i = 0; i < 2; i++) {
    const at = 1.50 + i * Math.PI;
    const p = (r, a) => softenContact(.118, Math.cos(a) * r, Math.sin(a) * r, travel);
    mesh.triangle(p(.268, at - .030), p(.268, at + .030), p(.281, at),
      "#5e625a", MAT.TIRE, [1, 0, 0]);
  }
}


// ---- M10e: event livery and exterior rally kit -------------------------------------------------
// All names and marks are invented for the stage (the event, the maker, the crew). The two FIA
// markings are the regulation symbols, not brands. Text runs the way a viewer outside reads it:
// towards the front on the right flank, the rear on the left, -x from the front, +x from behind.
const screenSurface = curvedPane(screen, .038);
const CREW_NAMES = [["A.NORDH", "0+"], ["J.VIKMAN", "A+"]];

function windscreenBanner(mesh, inside = false) {
  const v0 = .868, v1 = .975, rows = 12;
  const band = [v0, v1].map(v => Array.from({ length: rows + 1 }, (_, i) => screenSurface(.02 + .96 * i / rows, v, inside ? .0006 : .0018)));
  smoothGrid(mesh, inside ? [band[1], band[0]] : band, inside ? "#141a26" : "#1f3a74", inside ? MAT.LEATHER : MAT.DECAL);
  if (inside) return;
  const width = v => 1.504 - .328 * v, height = .825;
  const place = (x, y) => screenSurface(.5 - x / width(.92), v0 + .022 / height + y / height, .0026);
  mappedLetters(mesh, "FIRST LIGHT RALLY", .046, place, "#f2eee4", [0, .81, .58]);
}

function crewNames(mesh, quarter, side) {
  // quarter(u, v): u up the window from its sill, v along it (front to rear on the left,
  // rear to front on the right), so the text always advances with +v.
  const probe = quarter(.2, .3), out = quarter(.2, .3, .01);
  const lift = Math.sign(out[0] - probe[0]) === side ? .0022 : -.0022;
  CREW_NAMES.forEach(([name, blood], line) => {
    const u = .25 - line * .12, at = (x, y) => quarter(u + y / .5, .18 + x / .64, lift);
    mappedLetters(mesh, name, .021, at, "#f1ede2", [side, 0, 0]);
    mappedLetters(mesh, blood, .021, (x, y) => at(x + .17, y), "#d9382a", [side, 0, 0]);
  });
}

function eventPlate(mesh, zFront, zBack, front) {
  // Rally plate lying on the bonnet or boot lid: white field, red border, event and number.
  const heightAt = (x, z) => topPoint(z, x / profile(z)[2])[1];
  const half = .175, rows = 6, cols = 8;
  const at = (x, z, lift) => [x, heightAt(x, z) + lift, z];
  const grid = (x0, x1, z0, z1, lift) => Array.from({ length: rows + 1 }, (_, r) =>
    Array.from({ length: cols + 1 }, (_, c) => at(mix(x0, x1, c / cols), mix(z0, z1, r / rows), lift)));
  smoothGrid(mesh, grid(-half, half, zFront, zBack, .0035), "#c4261b", MAT.DECAL);
  smoothGrid(mesh, grid(-half + .012, half - .012, zFront + Math.sign(zBack - zFront) * .012, zBack - Math.sign(zBack - zFront) * .012, .0045),
    "#efe9da", MAT.DECAL);
  // Letters: the top of the text points away from the viewer standing at that end of the car.
  const zc = (zFront + zBack) / 2, away = front ? -1 : 1, dir = front ? -1 : 1;
  const place = (dy, lift = .0055) => (x, y) => at(dir * x, zc + away * (y + dy), lift);
  mappedLetters(mesh, "FIRST LIGHT", .028, place(.018), "#1d2b4d", [0, 1, 0]);
  mappedLetters(mesh, "RALLY", .028, (x, y) => at(dir * (x - .07), zc + away * (y - .045), .0055), "#1d2b4d", [0, 1, 0]);
  mappedLetters(mesh, "04", .05, (x, y) => at(dir * (x + .095), zc + away * (y - .062), .0055), "#c4261b", [0, 1, 0]);
}

function regulationMarks(mesh) {
  // FIA electrical cut-off (white-edged blue triangle, red spark) and extinguisher (red E in a
  // red-ringed white circle), on the scuttle by the driver's lower windscreen corner.
  const heightAt = (x, z) => topPoint(z, x / profile(z)[2])[1];
  const on = (x, z, lift) => [x, heightAt(x, z) + lift, z];
  const tri = (cx, cz, r, lift, color) => mesh.triangle(on(cx, cz + r, lift), on(cx - r * .87, cz - r * .5, lift),
    on(cx + r * .87, cz - r * .5, lift), color, MAT.DECAL, [0, 1, 0]);
  tri(-.60, .905, .042, .004, "#f3f0e6");
  tri(-.60, .905, .034, .005, "#1f4fa6");
  const spark = [[-.010, .020], [.006, .004], [-.004, .002], [.010, -.018]];
  for (let i = 1; i < spark.length; i++) {
    const [ax, az] = spark[i - 1], [bx, bz] = spark[i];
    const a = on(-.60 + ax, .905 + az, .006), b = on(-.60 + bx, .905 + bz, .006);
    mesh.quad(add(a, [-.003, 0, 0]), add(b, [-.003, 0, 0]), add(b, [.003, 0, 0]), add(a, [.003, 0, 0]), "#d42a1c", MAT.DECAL, [0, 1, 0]);
  }
  for (const [r, color, lift] of [[.034, "#d42a1c", .004], [.028, "#f3f0e6", .005]]) {
    for (let i = 0; i < 20; i++) {
      const a = i / 20 * TAU, b = (i + 1) / 20 * TAU;
      mesh.triangle(on(-.48, .905, lift), on(-.48 + Math.cos(b) * r, .905 + Math.sin(b) * r, lift),
        on(-.48 + Math.cos(a) * r, .905 + Math.sin(a) * r, lift), color, MAT.DECAL, [0, 1, 0]);
    }
  }
  mappedLetters(mesh, "E", .03, (x, y) => on(-.48 - x, .905 - (y - .015), .006), "#d42a1c", [0, 1, 0]);
  // External cut-off pull: a red T handle on a cable stub below the triangle.
  const pull = on(-.60, .955, .0);
  tube(mesh, pull, add(pull, [0, .03, .015]), .004, "#8a8a80", MAT.METAL, 6);
  tube(mesh, add(pull, [-.022, .032, .016]), add(pull, [.022, .032, .016]), .007, "#c8291d", MAT.DIFFUSE, 8);
}

function exteriorKit(mesh) {
  const heightAt = (x, z) => topPoint(z, x / profile(z)[2])[1];
  // Roof scoop feeding the cabin (period fresh-air vent), body colour with a dark mouth.
  const roofY = (x, z) => {
    const t = clamp((z + .646) / .842, 0, 1), edge = clamp(Math.abs(x) / mix(.566, .588, t), 0, 1);
    return mix(.778, .817, t) + Math.sqrt(1 - edge * edge) * .039 + .015 * Math.sin(t * Math.PI);
  };
  const scoop = [0, .03, .07, .11, .145].map((z, i) => [-.085, -.06, 0, .06, .085].map(x => {
    const rise = .028 * (i / 4) * Math.sqrt(1 - (x / .09) ** 2);
    return [x, roofY(x, z) + .002 + rise, z];
  }));
  smoothGrid(mesh, scoop, paint, MAT.PAINT);
  const mouth = scoop.at(-1);
  for (let i = 0; i < mouth.length - 1; i++) {
    const a = mouth[i], b = mouth[i + 1];
    mesh.quad([a[0], roofY(a[0], .145) + .002, .145], [b[0], roofY(b[0], .145) + .002, .145], b, a, "#121314", MAT.RUBBER, [0, 0, 1]);
  }
  // Quick-release aero fuel filler on the right rear quarter.
  const filler = sidePoint(-1.06, 1, .07, .004);
  mesh.ellipsoid(filler, [.006, .046, .046], 5, 18, 1, "#b9b8ae", MAT.METAL);
  mesh.ellipsoid(add(filler, [.004, 0, 0]), [.005, .033, .033], 5, 16, 1, "#d6d5cb", MAT.METAL);
  tube(mesh, add(filler, [.009, .02, -.012]), add(filler, [.009, .02, .012]), .004, "#8b8a82", MAT.METAL, 6);
  // Dzus quarter-turn fasteners at the bumper corners.
  for (const side of [-1, 1]) for (const z of [2.02, -1.99]) for (const f of [.45, .62]) {
    fastener(mesh, sidePoint(z, side, f, .003), [side, 0, 0], .007, "#a8a69c", .002);
  }
  // Tow eyes with fabric straps looped through them (red front, yellow rear).
  towEye(mesh, -.354, -.258, 2.229, 1);
  towEye(mesh, -.417, -.279, -2.181, -1);
  for (const [x, y, z, dir, color] of [[-.354, -.258, 2.229, 1, "#c8291d"], [-.417, -.279, -2.181, -1, "#e0b223"]]) {
    const c = z + dir * .05;
    const loop = Array.from({ length: 11 }, (_, i) => {
      const a = i / 10 * TAU;
      return [x, y - .05 - Math.cos(a) * .045, c + dir * Math.sin(a) * .03];
    });
    for (let i = 1; i < loop.length; i++) {
      const a = loop[i - 1], b = loop[i];
      mesh.quad(add(a, [-.017, 0, 0]), add(a, [.017, 0, 0]), add(b, [.017, 0, 0]), add(b, [-.017, 0, 0]), color, MAT.LEATHER, [0, 0, dir]);
    }
  }
}

// The rear rally plate goes on the rear screen, where the chase camera sees it (on the boot
// it hid under the wing).
function screenPlate(mesh, backlight) {
  const probe = backlight(.5, .2), out = backlight(.5, .2, .01);
  const lift = out[2] < probe[2] ? .003 : -.003;   // outward is rearward
  const width = 1.37, height = .99, v0 = .085;
  const at = (x, y, extra = 0) => backlight(.5 - x / width, v0 + y / height, lift * (1 + extra));
  const quad = (x0, x1, y0, y1, extra, color) => smoothGrid(mesh, [y0, y1].map(y =>
    [x0, (x0 + x1) / 2, x1].map(x => at(x, y, extra))), color, MAT.DECAL);
  quad(-.17, .17, 0, .16, 0, "#c4261b");
  quad(-.158, .158, .012, .148, .35, "#efe9da");
  const ink = (dy, dx = 0) => (x, y) => at(x + dx, y + dy, .7);
  mappedLetters(mesh, "FIRST LIGHT", .028, ink(.103), "#1d2b4d", [0, .44, -.9]);
  mappedLetters(mesh, "RALLY", .028, ink(.06, -.07), "#1d2b4d", [0, .44, -.9]);
  mappedLetters(mesh, "04", .05, ink(.028, .095), "#c4261b", [0, .44, -.9]);
}

function livery(mesh, { quarters, backlight }) {
  windscreenBanner(mesh);
  quarters.forEach(([surface, side]) => crewNames(mesh, surface, side));
  eventPlate(mesh, 1.88, 1.68, true);
  screenPlate(mesh, backlight);
  regulationMarks(mesh);
  exteriorKit(mesh);
}

export function createCar(renderer) {
  const upload = build => {
    const mesh = new CarGeometry();
    build(mesh);
    return renderer.uploadCarGeometry(mesh.build());
  };
  const makeBody = detailed => {
    const panes = [];
    const coachwork = upload(mesh => exterior(mesh, panes, detailed));
    return { coachwork, glazing: panes.map(pane => renderer.uploadCarGeometry(pane)) };
  };
  const high = makeBody(true);
  const low = makeBody(false);
  const interior = upload(mesh => { cockpit(mesh); cage(mesh, "cockpit"); dashKit(mesh); });
  const dashGlass = upload(cockpitGlass);
  const sunShade = upload(cabinSunShade);
  // The windscreen seen from inside: alpha ~0 marks it as the inner pane (only the road film shows).
  const innerScreen = upload(mesh => {
    const surface = curvedPane(screen, .038);
    mesh.grid(Array.from({ length: 9 }, (_, j) => Array.from({ length: 13 }, (_, i) =>
      surface(.015 + .97 * i / 12, .015 + .97 * j / 8, -.004))), [.3, .32, .3, .001], MAT.GLASS, true);
  });
  const rollingWheel = upload(wheel);
  const motionWheel = upload(mesh => wheel(mesh, true));
  const lowRolling = upload(mesh => wheel(mesh, false, false));
  const lowMotion = upload(mesh => wheel(mesh, true, false));
  const tireShapes = tireTravel.map(travel => upload(mesh => tire(mesh, true, travel)));
  const reducedTire = upload(mesh => tire(mesh, false, lowTireTravel));
  const sidewalls = [-1, 1].map(side => upload(mesh => tireLettering(mesh, 0, side)));
  const spokeSweeps = wheelExposures.map(sweep => upload(mesh => spokeExposure(mesh, sweep)));
  const brakes = upload(caliper);
  const suspensionMeshes = { strut: upload(coilover), arm: upload(controlArm) };
  const headlamps = upload(runningLights);
  const control = upload(steeringWheel);
  // Lofted sleeves (rally-kit anatomy); each bone keeps the suit stripe on the arm's outer side.
  const upperArm = upload(mesh => armMesh(mesh, UPPER_ARM));
  const forearm = upload(mesh => armMesh(mesh, FOREARM));
  const joint = upload(elbowMesh);
  const boneMatrix = (from, to, outward) => {
    const branch = sub(to, from), along = unit(branch);
    const right = unit(sub(outward, scale(along, outward[0] * along[0] + outward[1] * along[1] + outward[2] * along[2])));
    return new Float32Array([...right, 0, ...branch, 0, ...cross(right, along), 0, ...from, 1]);
  };
  const arms = (body, steer) => [-1, 1].flatMap(side => {
    const { shoulder, elbow, wrist } = armPose(body, steer, side);
    const outward = [body[0] * side, body[1] * side, body[2] * side];
    return [{ mesh: upperArm, model: boneMatrix(shoulder, elbow, outward) },
      { mesh: forearm, model: boneMatrix(elbow, wrist, outward) },
      { mesh: joint, model: modelMatrix(elbow, 0, 0, 0) }];
  });
  const helmets = [upload(mesh => helmet(mesh, paint)), upload(mesh => helmet(mesh, "#2b56a0"))];
  const sway = { cue: [0, 0, 0], time: 0 };
  const heads = (state, body) => {
    const now = (globalThis.performance ?? Date).now() / 1000, dt = Math.min(.1, Math.max(0, now - sway.time));
    sway.time = now;
    const measured = [state.lateralAcceleration, state.verticalAcceleration, state.forwardAcceleration];
    sway.cue = sway.cue.map((value, axis) =>
      value + (clamp(measured[axis] || 0, -24, 24) - value) * (1 - Math.exp(-dt * (axis === 1 ? 14 : 7))));
    const [lateral, vertical, forward] = sway.cue;
    return helmets.map((mesh, index) => {
      const x = (index ? 1 : -1) * CREW_X;
      // The co-driver reads the notes; both heads lean against the corner and nod under braking.
      const pitch = (index ? -.30 : -.02) + clamp(forward * .010 - vertical * .004, -.16, .16);
      const roll = clamp(-lateral * .011, -.18, .18);
      return { mesh, model: multiplyMatrices(body, modelMatrix([x + HEAD_PIVOT[0], HEAD_PIVOT[1], HEAD_PIVOT[2]], 0, pitch, roll)) };
    });
  };
  // Rally controls and the trip meter's seven-segment digits (stage distance in km).
  const levers = { handbrake: upload(handbrakeLever), gear: upload(gearLever) };
  const controls = (state, body) => {
    const [across, along] = gearGate(state.gear ?? 0);
    return [
      { mesh: levers.handbrake, model: multiplyMatrices(body, modelMatrix(HANDBRAKE_PIVOT, 0, .5 * (state.handbrake || 0), 0)) },
      { mesh: levers.gear, model: multiplyMatrices(body, modelMatrix(GEAR_PIVOT, 0, -.16 * along, .14 * across)) },
    ];
  };
  const tripDigits = Array.from({ length: 11 }, (_, d) => upload(mesh => d < 10
    ? strokes(mesh, String(d), 0, 0, 0, TRIP.window.size, "#ff5b32", -1, MAT.EMISSIVE)
    : mesh.quad([-.0016, 0, 0], [.0016, 0, 0], [.0016, .0032, 0], [-.0016, .0032, 0], "#ff5b32", MAT.EMISSIVE, [0, 0, -1])));
  const tripFrame = modelMatrix([0, 0, 0], 0, -TRIP.tilt, 0);
  const trip = (state, body) => {
    const metres = Math.max(0, Math.min(99999, state.s || 0));
    const text = (metres / 1000).toFixed(2).padStart(5, " ");
    const { width, digits, size } = TRIP.window;
    return [...text].flatMap((ch, i) => {
      if (ch === " ") return [];
      const u = -width / 2 + (i + .5) * width / digits - (ch === "." ? 0 : size * .31);
      if (ch === ".") return [{ mesh: tripDigits[10], model: multiplyMatrices(body, multiplyMatrices(modelMatrix(tripPoint(u, -.006 - size / 2, .001)), tripFrame)), noShadow: true }];
      const at = tripPoint(u, -.006 - size / 2, .001);
      return [{ mesh: tripDigits[Number(ch)], model: multiplyMatrices(body, multiplyMatrices(modelMatrix(at), tripFrame)), noShadow: true }];
    });
  };
  const pointer = upload(needle);
  const needles = (state, body) => [
    [speedDial, (state.speed || 0) * 3.6],
    [rpmDial, (state.rpm || 970) * 0.001],
    [boostDial, state.boost || 0],
  ].map(([dial, value]) => {
    const size = (dial.radius - 0.014) / 0.080;
    const local = modelMatrix([dial.x, dial.y, dial.z - 0.007], 0, 0, dialAngle(clamp(value / dial.max, 0, 1)), size);
    return { mesh: pointer, model: multiplyMatrices(body, local), noShadow: true };
  });
  const gears = Array.from({ length: 7 }, (_, gear) => upload(mesh =>
    strokes(mesh, gear < 1 ? "R" : String(gear), -.079, .310, .417, .013, "#aeb987", -1, MAT.EMISSIVE)));
  const shiftLamp = upload(mesh =>
    molding(mesh, -.305, .515, .427, .023, .008, .003, .003, "#e85931", MAT.EMISSIVE, -1));
  const brakeLamps = upload(mesh => {
    for (const side of [-1, 1]) {
      const x = side * 0.575;
      molding(mesh, x, .023, -2.180, .273, .066, .011, .011, "#df4a29", MAT.EMISSIVE, -1);
      for (const y of [0.006, 0.023, 0.040]) {
        mesh.quad([x + 0.119, y, -2.194], [x - 0.119, y, -2.194],
          [x - 0.119, y + 0.007, -2.194], [x + 0.119, y + 0.007, -2.194], "#f76642", MAT.EMISSIVE);
      }
    }
    molding(mesh, 0, .391, -2.122, .193, .010, .004, .003, "#d04432", MAT.EMISSIVE, -1);
  });

  let garage;
  const inspectionGeometry = () => {
    if (!garage) {
      const clear = new CarGeometry();
      const coachwork = upload(mesh => {
        inspectionCoachwork(mesh);
        inspectionLampOptics(mesh, clear);
      });
      garage = {
        coachwork, parkedBody: upload(mesh => exterior(mesh, [], true, false)),
        lens: renderer.uploadCarGeometry(clear.build()), cockpit: upload(inspectionCockpit),
        brakes: upload(inspectionCaliper), hub: upload(inspectionHub),
        suspension: { strut: upload(inspectionCoilover), arm: suspensionMeshes.arm },
        tires: new Map(),
      };
    }
    return garage;
  };
  const garageTire = (detail, index, side) => {
    const key = index * 2 + Number(side > 0);
    if (!detail.tires.has(key)) {
      detail.tires.set(key, upload(mesh => inspectionTire(mesh, tireTravel[index], side)));
    }
    return detail.tires.get(key);
  };

  return {
    wheelRadius,
    eye: state => pointOn(chassisMatrix(state), eyePoint),
    target: state => pointOn(chassisMatrix(state), viewPoint),
    drawables(state, inside = false, view = null) {
      const body = chassisMatrix(state);
      const detail = view?.inspection ? inspectionGeometry() : null;
      const steer = multiplyMatrices(modelMatrix(steeringOrigin, 0, -0.36),
        modelMatrix([0, 0, 0], 0, 0, (state.steer || 0) * 2.75));
      const steerModel = multiplyMatrices(body, steer);
      if (inside) {
        const animated = needles(state, body);
        const gear = gears[clamp(state.gear || 0, 0, gears.length - 1)];
        const dash = [{ mesh: gear, model: body }];
        if ((state.rpm || 0) >= 6400) dash.push({ mesh: shiftLamp, model: body });
        if (detail) dash.push({ mesh: detail.cockpit, model: body, noShadow: true });
        return [{ mesh: interior, model: body }, ...trip(state, body),
          { mesh: control, model: steerModel }, ...arms(body, steerModel), ...animated, ...dash,
          { mesh: dashGlass, model: body, transparent: true },
          { mesh: innerScreen, model: body, transparent: true },
          { mesh: sunShade, model: body, transparent: true }];
      }
      const cameraOffset = view?.eye ? sub(view.eye, [state.x, state.y, state.z]) : [0, 0, 0];
      const projectedDistance = Math.hypot(...cameraOffset) * Math.tan((view?.fov || .82) * .5) / .435;
      const geometry = detail || projectedDistance < 29 ? high : low;
      const detailedWheels = detail || projectedDistance < 18;
      const showArms = detail || (projectedDistance < 10.5 && cameraOffset[1] < 1.46);
      const cameraSide = cameraOffset[0] * body[0] + cameraOffset[1] * body[1] + cameraOffset[2] * body[2];
      const lights = detail ? [{ mesh: detail.coachwork, model: body, noShadow: true },
        { mesh: detail.lens, model: body, transparent: true, noShadow: true }] : [];
      if (state.brake > .12) lights.push({ mesh: brakeLamps, model: body, noShadow: true });
      const beam = vehicleLampLevel(state, view?.fog);
      if (beam > .03) lights.push({ mesh: headlamps, model: body,
        light: mix(.25, 1.22, beam), noShadow: true });
      const crew = geometry === high && !detail
        ? [{ mesh: control, model: steerModel }, ...arms(body, steerModel), ...heads(state, body), ...controls(state, body),
          ...trip(state, body), ...needles(state, body)] : [];
      return [{ mesh: detail?.parkedBody ?? geometry.coachwork, model: body }, ...crew, ...lights, ...restWheelPositions.flatMap((rest, index) => {
        const telemetry = state.wheels?.[index];
        const center = Number.isFinite(telemetry?.y)
          ? [telemetry.x, telemetry.y, telemetry.z] : pointOn(body, rest);
        const side = Math.sign(rest[0]);
        const yaw = state.heading + (telemetry?.steer || 0);
        const spin = telemetry?.spin || 0;
        const camber = telemetry?.camber ?? -side * (.018 + Math.max(0, telemetry?.compression || 0) * .34);
        const carrier = modelMatrix(center, yaw, 0, camber);
        const rotating = modelMatrix([0, 0, 0], 0, -spin, 0, [side, 1, 1]);
        const rollingSpeed = state.forwardSpeed ?? state.speed ?? 0;
        const angularVelocity = telemetry?.angularVelocity ??
          rollingSpeed * (1 + (telemetry?.slipRatio || 0)) / wheelRadius;
        const sweep = Math.abs(angularVelocity) * wheelShutter;
        const turning = multiplyMatrices(carrier, rotating);
        const upright = modelMatrix(center, yaw, 0, camber, [side, 1, 1]);
        if (!detailedWheels) return [{ mesh: reducedTire, model: upright },
          { mesh: sweep < .08 ? lowRolling : lowMotion, model: turning }];
        const deflection = telemetry?.tireDeflection ??
          (telemetry?.contact === false ? 0 : (telemetry?.load ?? 1) * (UNLOADED_RADIUS - wheelRadius));
        const shapeIndex = clamp(Math.round(deflection / .008), 0, tireShapes.length - 1);
        const rubber = { mesh: detail ? garageTire(detail, shapeIndex, side) : tireShapes[shapeIndex],
          model: shapeIndex === 0 ? turning : upright };
        const hardware = { mesh: detail?.brakes ?? brakes, model: upright, noShadow: true };
        const linkage = showArms && (Math.abs(cameraSide) < 2 || Math.sign(cameraSide) === side)
          ? suspension(body, carrier, side, rest[2], detail?.suspension ?? suspensionMeshes) : [];
        if (!detail) linkage.push({ mesh: sidewalls[side > 0 ? 1 : 0], model: turning, noShadow: true });
        if (sweep < .08) {
          if (detail) linkage.push({ mesh: detail.hub, model: turning, noShadow: true });
          return [rubber, { mesh: rollingWheel, model: turning }, hardware, ...linkage];
        }
        const sweepIndex = wheelExposures.findIndex(width => sweep <= width);
        const spokes = spokeSweeps[sweepIndex < 0 ? spokeSweeps.length - 1 : sweepIndex];
        return [rubber, { mesh: motionWheel, model: turning }, hardware,
          { mesh: spokes, model: turning, transparent: true, noShadow: true }, ...linkage];
      }), ...geometry.glazing.map(mesh => ({ mesh, model: body, transparent: true }))];
    },
  };
}

// Test hooks for tools/test-kit.mjs (the fit test): cage-free cabin parts and sight lines.
export const fitting = {
  cockpit, cabinSilhouettes, tubWalls: mesh => tub(mesh, false), eyePoint, dials: [speedDial, rpmDial, boostDial],
  arms(steer) {
    const body = modelMatrix([0, 0, 0]);
    const wheel = multiplyMatrices(modelMatrix(steeringOrigin, 0, -0.36), modelMatrix([0, 0, 0], 0, 0, steer * 2.75));
    return [-1, 1].map(side => armPose(body, wheel, side));
  },
};
