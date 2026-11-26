// Rally kit (M10): the safety cage and the crew's equipment, as data tables in car-local metres
// (x to the co-driver's side, y up, z forward; the driver sits at x = -0.364). The same tables
// feed the cockpit mesh, the detailed exterior and the inspection view, and tools/test-kit.mjs
// checks every member against the body shell, the cabin parts and the driver's sight lines.
//
// Cage: mid-1980s layout following FIA Appendix J Art. 253-8. It has a main hoop behind the
// seats with a diagonal, a front hoop that follows the A-pillars, roof longitudinals and rear
// stays. Retrofits are the X roof brace, X door bars, a harness bar and FIA 8857 padding.
// Main hoop and longitudinals use 45 x 2.5 mm tube; braces use 38 x 2.5 mm.
import { MAT } from "./renderer.js";
import { BELT_LIFT, screen } from "./car-surface.js";

const MAIN = .0225, BRACE = .019;
// Satin grey enamel: diffuse. The IBL probe is captured outside the car, so a glossy
// cage would mirror open sky under the roof.
const CAGE_COLOR = "#5f615c";
const PAD_COLOR = "#1c1e1d";

const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const mix = (a, b, t) => a + (b - a) * t;
const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const scale = (a, s) => a.map(v => v * s);
const length = a => Math.hypot(...a);
const unit = a => scale(a, 1 / (length(a) || 1));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// One side's nodes; mirror(s) gives the side at x sign s.
const NODES = {
  mainFoot: [.655, -.262, -.775],   // on the sill/floor junction, just ahead of the rear tub
  mainKnee: [.668, .270, -.735],    // at the waist, behind the B-pillar
  mainShoulder: [.560, .630, -.700], // behind the headrests, inside the rear quarter glass's tumblehome
  mainTop: [.490, .750, -.588],     // under the roof's trailing edge, over the headrests
  frontFoot: [.655, -.262, .630],   // in the footwell, behind the front tub
  frontDash: [.655, .400, .672],    // where the tube leaves the dash top along the A-pillar
  frontTop: [.490, .752, .170],     // under the windscreen header
  stayFoot: [.500, .290, -1.240],   // rear turret, under the parcel shelf
};
const node = (name, s) => { const [x, y, z] = NODES[name]; return [s * x, y, z]; };
const onLine = (a, b, y) => lerp(a, b, (y - a[1]) / (b[1] - a[1]));

function members() {
  const list = [];
  const L = name => node(name, -1), R = name => node(name, 1);
  // Main hoop: one bent tube, foot to foot, with a slight crown across the roof.
  list.push({ name: "main hoop", radius: MAIN, bend: .09, path: [L("mainFoot"), L("mainKnee"), L("mainShoulder"),
    L("mainTop"), [0, .766, -.588], R("mainTop"), R("mainShoulder"), R("mainKnee"), R("mainFoot")] });
  // The lower front-hoop legs run inside the dash and the kick panels.
  list.push({ name: "front hoop", radius: MAIN, bend: .09, path: [L("frontFoot"), L("frontDash"),
    L("frontTop"), [0, .760, .166], R("frontTop"), R("frontDash"), R("frontFoot")] });
  for (const s of [-1, 1]) {
    const side = s < 0 ? "left" : "right";
    list.push({ name: `${side} roof longitudinal`, radius: MAIN, path: [node("frontTop", s), node("mainTop", s)] });
    list.push({ name: `${side} rear stay`, radius: BRACE, path: [node("mainShoulder", s), node("stayFoot", s)] });
    // X door bars; the lower-front bar meets the legs' inboard faces to clear the door cards.
    const front = [node("frontDash", s), node("frontFoot", s)], main = [node("mainFoot", s), node("mainKnee", s)];
    const inboard = (p, by = .012) => [p[0] - s * by, p[1], p[2]];
    list.push({ name: `${side} door bar (upper front)`, radius: BRACE,
      path: [onLine(...front, .22), onLine(...main, -.15)] });
    list.push({ name: `${side} door bar (lower front)`, radius: BRACE,
      path: [inboard(onLine(...front, -.15)), inboard(onLine(...main, .22))] });
  }
  // The diagonal runs from the crossbar 90 mm in from the co-driver's top corner (App. J allows
  // 100 mm) down to the driver's foot, behind both seats and between the shoulder straps.
  const crossbar = (x => [x, .750 + .016 * (1 - x / .49), -.588])(.40);
  list.push({ name: "main hoop diagonal", radius: MAIN, path: [crossbar, L("mainFoot")] });
  list.push({ name: "roof diagonal", radius: BRACE, path: [L("frontTop"), R("mainTop")] });
  list.push({ name: "roof diagonal (cross)", radius: BRACE, path: [R("frontTop"), L("mainTop")] });
  const harness = s => onLine(node("mainKnee", s), node("mainShoulder", s), .50);
  list.push({ name: "harness bar", radius: BRACE, path: [harness(-1), harness(1)] });
  return list;
}

// Rounds every corner of a polyline with a bend of the given centreline radius (a
// mandrel bend). The bend is drawn as a quadratic arc through the corner's tangent points.
function bent(path, radius) {
  if (!radius || path.length < 3) return path;
  const out = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const corner = path[i];
    const toPrev = unit(sub(path[i - 1], corner)), toNext = unit(sub(path[i + 1], corner));
    const cosine = Math.max(-1, Math.min(1, toPrev.reduce((sum, v, k) => sum + v * toNext[k], 0)));
    const angle = Math.acos(cosine);
    const reach = Math.min(radius / Math.tan(angle / 2),
      length(sub(path[i - 1], corner)) * .45, length(sub(path[i + 1], corner)) * .45);
    const a = add(corner, scale(toPrev, reach)), b = add(corner, scale(toNext, reach));
    const steps = Math.max(2, Math.ceil((Math.PI - angle) / .2));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      out.push(add(add(scale(a, (1 - t) ** 2), scale(corner, 2 * t * (1 - t))), scale(b, t * t)));
    }
  }
  out.push(path.at(-1));
  return out;
}

// Inside the dash moulding and its end caps. The front hoop legs and door-bar ends pass
// through cut-outs there, as in the real cars.
export const insideDash = ([x, y, z]) => (y < .44 && z > .45 && Math.abs(x) < .81)
  || (y < .56 && z > .43 && Math.abs(x) > .56);   // the binnacle hood's notched outer end

// Straight pieces of every member, for drawing; split(true) cuts long runs into ~8 cm
// pieces so the fit test can tell which parts disappear into the dash.
export function cageSegments(split = false) {
  return members().flatMap(member => {
    let points = bent(member.path, member.bend);
    if (split) points = points.flatMap((p, i) => {
      if (!i) return [p];
      const pieces = Math.max(1, Math.ceil(length(sub(p, points[i - 1])) / .08));
      return Array.from({ length: pieces }, (_, k) => lerp(points[i - 1], p, (k + 1) / pieces));
    });
    return points.slice(1).map((to, i) => ({ member: member.name, from: points[i], to, radius: member.radius,
      hidden: insideDash(points[i]) || insideDash(to) }));
  });
}

// Foam sleeves where a helmet or knee can strike: [member, from fraction, to fraction].
const PADS = [["left roof longitudinal", .14, .86], ["right roof longitudinal", .14, .86]];

export function cagePads() {
  const byName = Object.fromEntries(members().map(m => [m.name, m]));
  return PADS.map(([name, from, to]) => {
    const [a, b] = byName[name].path;
    return { member: name, from: lerp(a, b, from), to: lerp(a, b, to), radius: .032 };
  });
}

// level: "low" (silhouette through glass at range), "high" (exterior close-up),
// "cockpit" (rounder tubes next to the camera), "inspection" (adds the floor plates' bolts).
export function cage(mesh, level = "high") {
  const steps = level === "low" ? 6 : level === "cockpit" ? 18 : 10;
  for (const segment of cageSegments()) {
    if (level === "low" && segment.to[1] < .28 && segment.from[1] < .28) continue;
    if (level === "low" && segment.radius < MAIN) continue;
    mesh.tube(segment.from, segment.to, segment.radius, CAGE_COLOR, MAT.DIFFUSE, steps);
  }
  if (level === "low") return;
  // Close the wedge gaps on the outside of each bend, where straight pieces meet.
  let previous = null;
  for (const segment of cageSegments()) {
    if (previous?.member === segment.member && length(sub(previous.to, segment.from)) < 1e-6) {
      const r = segment.radius;
      mesh.ellipsoid(segment.from, [r, r, r], 7, steps, 1, CAGE_COLOR, MAT.DIFFUSE);
    }
    previous = segment;
  }
  for (const pad of cagePads()) {
    const axis = unit(sub(pad.to, pad.from));
    // Sleeve with chamfered ends and a split seam strip along the underside.
    mesh.tube(pad.from, add(pad.from, scale(axis, .012)), .025, PAD_COLOR, MAT.RUBBER, 12, pad.radius);
    mesh.tube(add(pad.from, scale(axis, .012)), sub(pad.to, scale(axis, .012)), pad.radius, PAD_COLOR, MAT.RUBBER, 12);
    mesh.tube(sub(pad.to, scale(axis, .012)), pad.to, pad.radius, PAD_COLOR, MAT.RUBBER, 12, .025);
  }
  // Gussets: flat triangular plates welded into the top corners of both hoops.
  // (Only behind the crew: at the front corners they would sit right above the driver's eyes.)
  for (const s of [-1, 1]) {
    for (const [corner, along, across] of [
      [node("mainTop", s), node("frontTop", s), [0, .766, -.588]],
    ]) {
      const a = add(corner, scale(unit(sub(along, corner)), .07));
      const b = add(corner, scale(unit(sub(across, corner)), .07));
      const normal = unit(cross(sub(a, corner), sub(b, corner)));
      for (const offset of [-.0015, .0015]) {
        const shift = p => add(p, scale(normal, offset));
        mesh.triangle(shift(corner), shift(a), shift(b), CAGE_COLOR, MAT.DIFFUSE, scale(normal, Math.sign(offset)));
        mesh.triangle(shift(corner), shift(b), shift(a), CAGE_COLOR, MAT.DIFFUSE, scale(normal, Math.sign(offset)));
      }
    }
  }
  // Harness wraps: the shoulder straps looped round the harness bar with a cam buckle.
  const [hl] = members().filter(m => m.name === "harness bar").map(m => m.path);
  for (const cx of [-CREW_X, CREW_X]) for (const s of [-1, 1]) {
    const x = cx + s * WRAP, at = lerp(hl[0], hl[1], (x - hl[0][0]) / (hl[1][0] - hl[0][0]));
    mesh.tube(add(at, [-.024, 0, 0]), add(at, [.024, 0, 0]), BRACE + .004, "#a8321f", MAT.LEATHER, 10);
    mesh.box(add(at, [0, -.02, .022]), [.05, .03, .008], "#4a4c48", MAT.METAL);
  }
  // Mounting feet: 3 mm plates bolted through the floor and the rear turrets.
  for (const s of [-1, 1]) for (const [name, sizeX, sizeZ] of [["mainFoot", .11, .09], ["frontFoot", .11, .10], ["stayFoot", .09, .09]]) {
    const [x, y, z] = node(name, s);
    const radius = name === "stayFoot" ? BRACE : MAIN;
    const top = y - radius + .004;
    mesh.box([x, top - .003, z], [sizeX, .006, sizeZ], "#6f716b", MAT.METAL);
    if (level !== "inspection") continue;
    for (const [dx, dz] of [[-.035, -.03], [.035, -.03], [0, .035]]) {
      mesh.tube([x + dx, top, z + dz], [x + dx, top + .006, z + dz], .007, "#a3a093", MAT.METAL, 6);
    }
  }
}

// ---- M10b: seats and crew --------------------------------------------------------------------
// The crew sit on the car's centre lines at x = -/+0.364 (driver left, co-driver right).
export const CREW_X = .364;
const SUIT = "#2f4660";
const CLOTH = "#2b3140", SHELL = "#1d1e21", WEBBING = "#a8321f", ALLOY = "#9c9e99";

// Fibreglass bucket (period shape, FIA-retrofit head wings). Spine stations from the front
// lip up to the top of the head wings, fitted around the crew's torso (side view, y/z),
// with the shell's half-width and bolster height at each station.
const SEAT_SPINE = [
  // y,     z,     half-width, bolster
  [-.112, .030, .200, .030],
  [-.128, -.130, .222, .080],
  [-.126, -.300, .226, .098],
  [-.085, -.432, .226, .098],
  [.050, -.458, .222, .090],
  [.200, -.484, .216, .085],
  [.360, -.512, .226, .095],
  [.470, -.523, .234, .090],
  [.560, -.533, .196, .085],
  [.640, -.543, .152, .105],
  [.676, -.547, .138, .092],
];
// Cross-section across the seat: [x fraction, depth fraction] from one bolster lip to the other.
const SEAT_PROFILE = [[-1, 1], [-1.02, .72], [-.98, .36], [-.86, .1], [-.6, 0], [-.28, -.1], [0, -.13],
  [.28, -.1], [.6, 0], [.86, .1], [.98, .36], [1.02, .72], [1, 1]];

function seatFrame(index) {
  const [y, z] = SEAT_SPINE[index];
  const before = SEAT_SPINE[Math.max(0, index - 1)], after = SEAT_SPINE[Math.min(SEAT_SPINE.length - 1, index + 1)];
  const t = unit([0, after[0] - before[0], after[1] - before[1]]);
  return { origin: [0, y, z], normal: [0, -t[2], t[1]] };   // towards the occupant
}

function seatPoint(cx, index, [fx, fd], offset = 0) {
  const [, , width, bolster] = SEAT_SPINE[index];
  const { origin, normal } = seatFrame(index);
  const depth = fd * bolster + offset;
  return [cx + fx * (width + (offset < 0 ? -offset * .8 : 0)), origin[1] + normal[1] * depth, origin[2] + normal[2] * depth];
}

function seat(mesh, cx, level) {
  const inner = SEAT_SPINE.map((_, i) => SEAT_PROFILE.map(p => seatPoint(cx, i, p)));
  const outer = SEAT_SPINE.map((_, i) => SEAT_PROFILE.map(p => seatPoint(cx, i, p, -.012)));
  mesh.grid(inner, CLOTH, MAT.LEATHER, true);
  mesh.grid(outer, SHELL, MAT.RUBBER, false);
  if (level === "low") return;
  // Rolled rim along both bolster lips, the front lip and the top.
  const rim = (a, b) => mesh.tube(a, b, .008, SHELL, MAT.RUBBER, 6);
  for (let i = 1; i < SEAT_SPINE.length; i++) for (const column of [0, SEAT_PROFILE.length - 1]) {
    rim(lerp(inner[i - 1][column], outer[i - 1][column], .5), lerp(inner[i][column], outer[i][column], .5));
  }
  for (const row of [0, SEAT_SPINE.length - 1]) for (let k = 1; k < SEAT_PROFILE.length; k++) {
    rim(lerp(inner[row][k - 1], outer[row][k - 1], .5), lerp(inner[row][k], outer[row][k], .5));
  }
  // Harness slots behind the shoulders, the crotch-strap opening at the front of the cushion.
  for (const dx of [-.075, .075]) {
    const a = seatPoint(cx + dx, 8, [-.12, -.11], .002), b = seatPoint(cx + dx, 8, [.12, -.11], .002);
    const c = seatPoint(cx + dx, 7, [.12, -.12], .002), d = seatPoint(cx + dx, 7, [-.12, -.12], .002);
    mesh.quad(a, b, lerp(b, c, .35), lerp(a, d, .35), "#08090a", MAT.DIFFUSE, [0, .26, .97]);
  }
  mesh.quad(seatPoint(cx, 1, [-.11, -.13], .002), seatPoint(cx, 1, [.11, -.13], .002),
    seatPoint(cx, 2, [.11, -.13], .002), seatPoint(cx, 2, [-.11, -.13], .002), "#0b0c0d", MAT.DIFFUSE, [0, 1, 0]);
  // Side-mount brackets on floor rails.
  for (const s of [-1, 1]) {
    const x = cx + s * .238;
    mesh.box([x, -.205, -.215], [.006, .105, .30], ALLOY, MAT.METAL);
    mesh.box([cx + s * .2, -.276, -.20], [.03, .022, .56], "#3c3e3b", MAT.METAL);
    for (const z of [-.30, -.13]) mesh.tube([x - s * .004, -.19, z], [x + s * .006, -.19, z], .009, "#c5c3b8", MAT.METAL, 8);
  }
}

// Flat 50 mm webbing laid along a polyline; `face` gives the direction the strap faces.
function strap(mesh, points, face, width = .05, color = WEBBING) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const normal = typeof face === "function" ? face(lerp(a, b, .5)) : face;
    const side = scale(unit(cross(sub(b, a), normal)), width / 2);
    mesh.quad(sub(a, side), add(a, side), add(b, side), sub(b, side), color, MAT.LEATHER, normal);
  }
}

// ---- Crew anatomy ----------------------------------------------------------------------------------
// Body parts are lofts: rounded cross-sections swept along a bone, sized from 50th-percentile adult
// male anthropometry (seated), not constant tubes with ball joints. The 1980s race suit is
// two-tone with side stripes and piping, a ribbed waist panel, cuffs, collar and epaulettes.
const SEAM = "#1b2a3b";
const SUIT_DARK = "#22354b", STRIPE = "#b3301e", PIPING = "#dcd6c6", RIB = "#283d56";

// Superellipse ring around `center` in the plane (right, front): half-width w, front depth f,
// back depth b, squareness n (2 = ellipse, larger = boxier). a = 0 faces front, +pi/2 faces right.
// fold(a) in 0..~0.1 pulls the fabric in and darkens the valley (creases at bending joints).
function ring(center, right, front, w, f, b, n, count, tint, fold = () => 0) {
  const e = v => Math.sign(v) * Math.abs(v) ** (2 / n);
  return Array.from({ length: count + 1 }, (_, i) => {
    const a = i / count * TAU, s = Math.sin(a), c = Math.cos(a), d = fold(a);
    const p = add(center, add(scale(right, e(s) * w * (1 - d)), scale(front, e(c) * (c >= 0 ? f : b) * (1 - d))));
    p.tint = shade(tint(a), 1 - 2.2 * d);
    return p;
  });
}
function rgbHex(rgb) {
  return "#" + rgb.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
}
function shade(hex, k) {
  if (k >= .999) return hex;
  const v = parseInt(hex.slice(1), 16), c = i => Math.round(((v >> i) & 255) * Math.max(0, k));
  return "#" + [16, 8, 0].map(i => c(i).toString(16).padStart(2, "0")).join("");
}
// Creases: [t0, t1, count, depth, facing angle] -> pull-in at (a, t).
function creases(list, a, t) {
  let d = 0;
  for (const [t0, t1, count, depth, angle, skew = .9] of list) {
    if (t < t0 || t > t1) continue;
    const facing = Math.max(0, Math.cos(a - angle));
    // Folds run diagonally round the limb (phase skewed with the angle); each one a different depth.
    const phase = Math.PI * count * (t - t0) / (t1 - t0) + skew * Math.sin(a - angle);
    const which = Math.floor(phase / Math.PI);
    const vary = .55 + .45 * Math.abs(Math.sin(which * 2.17 + angle * 3.1));
    d += depth * vary * Math.sin(phase) ** 2 * facing * facing;
  }
  return d;
}
const TAU = Math.PI * 2;
const loft = (mesh, rings, material = MAT.CLOTH, reverse = false) => mesh.grid(rings, p => p.tint, material, reverse);

// A limb from `from` to `to`; profile rows are [t along the bone, half-width, front, back], the
// cross-section's right axis is kept towards `outward`. tint(a, t) colours the suit.
function limb(mesh, from, to, outward, profile, tint, count = 14, folds = []) {
  const along = unit(sub(to, from));
  const right = unit(sub(outward, scale(along, outward[0] * along[0] + outward[1] * along[1] + outward[2] * along[2])));
  const front = cross(along, right);
  // Resample finely where there are folds, so each crease gets its own rings.
  const t0 = profile[0][0], t1 = profile.at(-1)[0];
  const ts = folds.length ? Array.from({ length: Math.ceil((t1 - t0) / .035) + 1 }, (_, i) => Math.min(t1, t0 + i * .035))
    : profile.map(r => r[0]);
  loft(mesh, ts.map(t => {
    let i = 1;
    while (i < profile.length - 1 && profile[i][0] < t) i++;
    const p = profile[i - 1], q = profile[i], u = clamp01((t - p[0]) / (q[0] - p[0] || 1));
    const [, w, f, b, n] = [0, 1, 2, 3, 4].map(j => (p[j] ?? 2.2) + ((q[j] ?? 2.2) - (p[j] ?? 2.2)) * u);
    return ring(lerp(from, to, t), right, front, w, f, b, n, count, a => tint(a, t), a => creases(folds, a, t));
  }));
}
// Where the suit bunches: inside of the elbow (facing the body, a = -pi/2), the seated hip crease,
// above the boot cuff.
const ELBOW_UPPER = [[.70, 1.0, 3, .075, -Math.PI / 2], [-.04, .12, 1, .04, -Math.PI / 2]];
const ELBOW_FORE = [[-.02, .26, 2.5, .07, -Math.PI / 2]];
const HIP_CREASE = [[-.05, .2, 2.5, .05, 0]];
const ANKLE_BUNCH = [[.74, .9, 2, .05, 0], [.74, .9, 2, .05, Math.PI]];

// Suit colouring helpers: a stripe down the outer side (a near +pi/2 on the outward axis).
const sideStripe = (a, base = SUIT) => {
  const s = Math.sin(a);
  return s > .965 ? STRIPE : s > .93 ? PIPING : base;
};
const plain = () => SUIT;

// Upper arm (shoulder to elbow) and forearm (elbow to wrist) along local +y, unit length; car.js
// stretches them onto the IK bones. Deltoid cap, biceps, forearm bulk, wrist, then the cuff.
export const UPPER_ARM = [[-.04, .044, .046, .046], [.02, .058, .055, .056], [.14, .055, .052, .054], [.36, .05, .048, .046],
  [.62, .046, .044, .042], [.86, .041, .039, .039], [1.02, .038, .036, .037]];
export const FOREARM = [[-.02, .037, .035, .036], [.12, .043, .039, .040], [.4, .039, .034, .035], [.7, .032, .028, .028],
  [.84, .029, .025, .026], [.86, .034, .031, .031], [1, .034, .031, .031]];
export function armMesh(mesh, profile, side = 1) {
  const cuffFrom = profile === FOREARM ? .855 : 2;
  limb(mesh, [0, 0, 0], [0, 1, 0], [side, 0, 0], profile, (a, t) => (t >= cuffFrom ? SUIT_DARK : sideStripe(a)), 14,
    profile === FOREARM ? ELBOW_FORE : ELBOW_UPPER);
}
// The elbow is the overlap of the two lofts; a small cap closes the crease without a ball.
export function elbowMesh(mesh) {
  mesh.ellipsoid([0, 0, 0], [.036, .036, .036], 6, 12, 1, SUIT, MAT.CLOTH);
}

// Torso rings, seated and slightly reclined: [y, half-width, front, back, centre z, squareness].
const TORSO = [
  [-.118, .150, .095, .100, -.300, 2.4], [-.080, .172, .115, .118, -.305, 2.6], [-.020, .168, .118, .115, -.318, 2.6],
  [.060, .150, .105, .100, -.338, 2.5], [.140, .148, .108, .098, -.352, 2.5], [.230, .156, .118, .104, -.367, 2.6],
  [.330, .165, .128, .108, -.384, 2.8], [.420, .172, .125, .108, -.398, 2.8], [.480, .178, .110, .102, -.406, 2.7],
  [.520, .168, .092, .092, -.412, 2.5], [.548, .138, .075, .080, -.415, 2.3], [.570, .094, .062, .068, -.414, 2.1],
  [.590, .060, .056, .058, -.410, 2], [.612, .052, .052, .052, -.405, 2],
];
function torsoRing(y) {
  let i = 1;
  while (i < TORSO.length - 1 && TORSO[i][0] < y) i++;
  const a = TORSO[i - 1], b = TORSO[i], t = clamp01((y - a[0]) / (b[0] - a[0]));
  return a.map((v, k) => v + (b[k] - v) * t);
}
function torsoFront(cx, y, dx = 0) {
  // Point on the suit's front at height y, dx off the centre line (inverse of the ring formula).
  const [, w, f, , z, n] = torsoRing(y);
  const s = Math.min(1, Math.abs(dx) / w) ** (n / 2), c = Math.sqrt(Math.max(0, 1 - s * s));
  return [cx + dx, y, z + f * c ** (2 / n) + relief(dx, y, true) + .008];
}
const clamp01 = x => Math.max(0, Math.min(1, x));

// Anatomy under the suit, as bumps on the front (+) and back (-) of the torso rings:
// [front or back, x offset, y, x spread, y spread, height].
const RELIEF = [[1, .074, .405, .052, .05, .016], [1, -.074, .405, .052, .05, .016], [1, 0, .40, .016, .08, -.006],
  [1, 0, .07, .085, .075, .009], [1, .0, .5, .12, .02, .004], [-1, .085, .42, .048, .075, .012],
  [-1, -.085, .42, .048, .075, .012], [-1, 0, .25, .014, .3, -.006]];
function relief(x, y, front) {
  let d = 0;
  for (const [f, x0, y0, sx, sy, h] of RELIEF) {
    if ((f > 0) !== front) continue;
    d += h * Math.exp(-(((x - x0) / sx) ** 2 + ((y - y0) / sy) ** 2));
  }
  // Loose suit fabric between the straps and the lap belt: shallow diagonal drape folds.
  if (front && y > .12 && y < .34) d += .0045 * Math.sin((x * .8 + (y - .12) * 1.6) * 52) * Math.sin((y - .12) / .22 * Math.PI);
  return d;
}

function torso(mesh, cx, level) {
  const count = level === "low" ? 12 : 24;
  const rows = level === "low" ? TORSO.map(r => r[0]) : Array.from({ length: 38 }, (_, i) => -.118 + i * .73 / 37);
  const belly = [[.0, .2, 4, .03, 0], [.38, .48, 2, .03, Math.PI / 2], [.38, .48, 2, .03, -Math.PI / 2]];
  const rings = rows.map(torsoRing).map(([y, w, f, b, z, n]) => ring([cx, y, z], [1, 0, 0], [0, 0, 1], w, f, b, n, count, a => {
    if (y >= .57) return SUIT_DARK;                                    // collar and neck
    const side = Math.abs(Math.sin(a));
    if (y > -.03 && y < .44 && side > .965) return STRIPE;              // side stripes, armpit to hip
    if (y > -.03 && y < .44 && side > .935) return PIPING;
    if (y > .05 && y < .15 && Math.cos(a) > -.2) return RIB;            // ribbed stretch waist panel
    return SUIT;
  }, a => (level === "low" ? 0 : creases(belly, a, y))));
  if (level !== "low") for (const row of rings) for (const p of row) {
    const front = p[2] > torsoRing(p[1])[4];
    p[2] += (front ? 1 : -1) * relief(p[0] - cx, p[1], front);
  }
  loft(mesh, rings);
  if (level === "low") return;
  // Seams, stitched proud of the cloth: front princess seams, back panel seams, and the edges of
  // the ribbed waist panel. They follow the lofted surface (with its anatomy relief).
  const seam = points => {
    const lifted = points.map(p => {
      const centre = [cx, p[1], torsoRing(p[1])[4]];
      return add(p, scale(unit([p[0] - centre[0], 0, p[2] - centre[2]]), .0012));
    });
    for (let i = 1; i < lifted.length; i++) mesh.tube(lifted[i - 1], lifted[i], .0011, SEAM, MAT.CLOTH, 4);
  };
  const rowsAt = (y0, y1) => rings.filter(r => r[0][1] > y0 && r[0][1] < y1);
  for (const k of [2, 22, 10, 14]) seam(rowsAt(-.02, k === 2 || k === 22 ? .5 : .55).map(r => r[k]));
  for (const y of [.05, .15]) {
    const row = rings.reduce((best, r) => Math.abs(r[0][1] - y) < Math.abs(best[0][1] - y) ? r : best);
    seam([...row.slice(19), ...row.slice(0, 6)]);
  }
  // Deltoid caps blend the sleeves into the shoulders.
  for (const s of [-1, 1]) mesh.ellipsoid([cx + s * .178, .532, -.392], [.06, .057, .062], 8, 14, 1, SUIT, MAT.CLOTH);
  // Stand-up collar, chest zip, name and maker patches, shoulder epaulettes with buttons.
  for (let i = 0; i < 14; i++) {
    const a = i / 14 * TAU, b = (i + 1) / 14 * TAU;
    const collar = t => [cx + Math.sin(t) * .058, .596, -.405 + Math.cos(t) * .057];
    mesh.tube(collar(a), collar(b), .011, SUIT_DARK, MAT.CLOTH, 6);
  }
  strap(mesh, [.575, .5, .4, .3, .2, .12].map(y => torsoFront(cx, y, .001)), [0, 0, 1], .005, "#141c27");
  const patch = (dx, y, w, h, color) => {
    const p = torsoFront(cx, y, dx);
    mesh.quad(add(p, [-w, -h, .002]), add(p, [w, -h, .002]), add(p, [w, h, .002]), add(p, [-w, h, .002]), color, MAT.DECAL, [0, 0, 1]);
  };
  patch(-.085, .40, .032, .010, "#d8d3c2");
  patch(.085, .40, .03, .014, "#d8d3c2");
  patch(.085, .40, .024, .008, STRIPE);
  for (const s of [-1, 1]) {
    const from = [cx + s * .062, .578, -.412], to = [cx + s * .165, .546, -.404];
    strap(mesh, [add(from, [0, .006, 0]), add(lerp(from, to, .5), [0, .012, 0]), add(to, [0, .008, 0])], [s * .3, 1, 0], .034, SUIT_DARK);
    mesh.ellipsoid(add(from, [s * .012, .012, 0]), [.007, .004, .007], 4, 8, 1, "#9b9a91", MAT.METAL);
  }
}

// Thigh and shin with knee and calf, then a laced race boot with a darker sole.
const THIGH = [[-.05, .078, .074, .076], [.05, .085, .080, .078], [.3, .079, .074, .072], [.62, .068, .062, .062],
  [.86, .058, .055, .054], [1.03, .053, .052, .050]];
const SHIN = [[-.04, .052, .052, .048], [.08, .053, .051, .052], [.24, .055, .046, .060], [.48, .049, .040, .050],
  [.76, .040, .034, .036], [.92, .036, .031, .032], [1, .036, .031, .032]];
function legs(mesh, cx, feet, footAxis) {
  for (const s of [-1, 1]) {
    const hip = [cx + s * .092, -.045, -.305], knee = [cx + s * .11, .11, .13], ankle = [cx + s * feet[0], feet[1], feet[2]];
    const out = [s, 0, 0];
    limb(mesh, hip, knee, out, THIGH, a => sideStripe(a), 14, HIP_CREASE);
    limb(mesh, knee, ankle, out, SHIN, (a, t) => (t > .9 ? SUIT_DARK : sideStripe(a)), 14, ANKLE_BUNCH);
    mesh.ellipsoid(knee, [.05, .05, .05], 6, 12, 1, SUIT, MAT.CLOTH);
    // Boot: heel to toe along the foot, flat sole underneath, ankle cuff on top.
    const axis = unit(footAxis), up = unit(cross(cross(axis, [0, 1, 0]), axis)).map(v => -v);
    const heel = add(ankle, add(scale(up, -.055), scale(axis, -.045)));
    const toe = add(heel, scale(axis, .27));
    const BOOT = [[0, .036, .05, .022, 2.6], [.12, .042, .062, .024, 2.8], [.4, .045, .05, .024, 2.8],
      [.72, .043, .036, .024, 2.6], [.92, .034, .024, .022, 2.3], [1, .018, .012, .014, 2]];
    const right = unit(cross(axis, up));
    loft(mesh, BOOT.map(([t, w, f, b, n]) => ring(lerp(heel, toe, t), right, up, w, f, b, n, 14,
      a => (Math.cos(a) < -.55 ? "#0d0d0e" : "#1b1c1f"))));
    limb(mesh, add(ankle, scale(up, -.035)), add(ankle, scale(up, .045)), out,
      [[0, .046, .046, .046], [1, .040, .040, .040]], () => "#1b1c1f", 12);
    for (let i = 0; i < 4; i++) {
      const p = add(lerp(heel, toe, .24 + i * .1), scale(up, .058 - i * .006));
      mesh.box(p, [.03, .003, .004], "#55565a", MAT.RUBBER);
    }
  }
}

// Shoulder straps wrap the harness bar this far either side of each seat's centre line.
const WRAP = .075;

// Six-point harness: shoulder straps from the harness bar through the seat slots and over
// the shoulders, laps from the seat-side anchors, and the two crotch straps, all into a cam lock.
function harness(mesh, cx, level) {
  const buckle = torsoFront(cx, .10);
  for (const s of [-1, 1]) {
    const slot = seatPoint(cx + s * .075, 8, [0, -.11], .004);
    const bar = [cx + s * WRAP, .505, -.700];
    const over = [cx + s * .088, .585, -.455];
    strap(mesh, [add(bar, [0, .012, .03]), add(slot, [0, .012, -.012]), over], [0, 1, .25]);
    strap(mesh, [over, add(torsoFront(cx, .52, s * .085), [0, .02, 0]), torsoFront(cx, .38, s * .07),
      torsoFront(cx, .22, s * .04), add(buckle, [s * .02, .03, 0])], [0, .2, 1]);
    const anchor = [cx + s * .215, -.07, -.33];
    strap(mesh, [anchor, add(torsoFront(cx, -.02, s * .13), [0, 0, -.02]), add(buckle, [s * .03, -.01, 0])],
      p => unit([s * .3, .8, .5]));
    strap(mesh, [[cx + s * .035, -.115, -.06], add(buckle, [s * .012, -.03, 0])], [0, -.3, 1], .045);
  }
  mesh.ellipsoid(add(buckle, [0, 0, .008]), [.042, .042, .014], 6, 16, 1, "#a9aba6", MAT.METAL);
  mesh.ellipsoid(add(buckle, [0, 0, .02]), [.022, .022, .006], 5, 12, 1, "#47494a", MAT.METAL);
}

// HANS (retrofit): the yoke over the shoulders and the collar behind the helmet.
function hans(mesh, cx) {
  const black = "#141516";
  const pts = [[-.11, .545, -.32], [-.115, .585, -.40], [-.07, .62, -.47], [0, .632, -.485],
    [.07, .62, -.47], [.115, .585, -.40], [.11, .545, -.32]].map(([x, y, z]) => [cx + x, y, z]);
  for (let i = 1; i < pts.length; i++) mesh.tube(pts[i - 1], pts[i], .016, black, MAT.RUBBER, 8);
  mesh.box([cx, .655, -.488], [.11, .07, .014], black, MAT.RUBBER);
  for (const s of [-1, 1]) mesh.tube([cx + s * .05, .675, -.485], [cx + s * .088, .69, -.40], .005, "#3d3f3e", MAT.RUBBER, 5);
}


// Full-face helmet in a local frame on the neck pivot (y up, z forward). A shell, not a ball: rings
// from the trim to the crown with separate side, front and back radii, the bottom edge rising
// from the chin bar to the nape, a recessed eye port with a proud tinted visor, pivot plates,
// a rubber edge trim and the crew colour as a crown stripe and a lower band.
export const HEAD_PIVOT = [0, .60, -.40];
const HEAD_CENTER = [0, .075, .05];
// [height above centre, side, front, back, front drop of the lower edge]
const HELMET_SHELL = [[-.118, .086, .122, .094, -.034], [-.09, .097, .13, .106, -.025], [-.05, .106, .129, .116, -.01],
  [0, .111, .127, .122, 0], [.04, .106, .122, .121, 0], [.075, .092, .108, .110, 0], [.10, .079, .090, .094, 0],
  [.118, .058, .063, .066, 0], [.128, .030, .032, .034, 0], [.131, .003, .003, .003, 0]];
export const HELMET_EXTENT = { center: HEAD_CENTER, side: .111, front: .128, back: .122, top: .131 };
function shellPoint(h, a, lift = 0) {
  // Interpolate the ring table at height h and the angle a (0 front, +pi/2 right).
  let i = 1;
  while (i < HELMET_SHELL.length - 1 && HELMET_SHELL[i][0] < h) i++;
  const p = HELMET_SHELL[i - 1], q = HELMET_SHELL[i], t = clamp01((h - p[0]) / (q[0] - p[0]));
  const [, side, front, back, drop] = p.map((v, k) => v + (q[k] - v) * t);
  const s = Math.sin(a), c = Math.cos(a), e = v => Math.sign(v) * Math.abs(v) ** (2 / 2.15);
  const radial = [e(s) * (side + lift), e(c) * ((c >= 0 ? front : back) + lift)];
  return add(HEAD_CENTER, [radial[0], h + drop * Math.max(0, c) ** 2, radial[1]]);
}
export function helmet(mesh, stripe) {
  const columns = 28, heights = HELMET_SHELL.map(r => r[0]);
  mesh.grid(heights.map(h => Array.from({ length: columns + 1 }, (_, i) => {
    const a = i / columns * TAU, p = shellPoint(h, a);
    p.tint = h > -.09 && h < -.055 && Math.cos(a) < .35 ? stripe : "#e6e2d8";
    return p;
  })), p => p.tint, MAT.DIFFUSE);   // gelcoat: the clear-coat paint model turned white shells to chrome
  // Crown stripe, brow to nape.
  mesh.grid(Array.from({ length: 16 }, (_, k) => {
    const u = k / 15, h = u < .5 ? mix(.055, .131, u * 2) : mix(.131, -.02, (u - .5) * 2), a = u < .5 ? 0 : Math.PI;
    return [-.03, .03].map(x => {
      const p = shellPoint(h, a, .0035);
      return [x * (1 - .55 * Math.max(0, (h - .1) / .031)), p[1], p[2]];
    });
  }), stripe, MAT.DIFFUSE);
  // Eye port: dark rubber gasket, then the visor standing proud of it.
  const port = (h0, h1, a0, lift, rows, cols) => Array.from({ length: rows + 1 }, (_, r) =>
    Array.from({ length: cols + 1 }, (_, c) => {
      const u = c / cols, a = -a0 + 2 * a0 * u;
      const arch = .006 * Math.sin(u * Math.PI);
      return shellPoint(mix(h0, h1 + arch, r / rows), a, lift);
    }));
  mesh.grid(port(-.05, .031, 1.22, .0025, 2, 16), "#101112", MAT.RUBBER);
  // Smoked visor, glossy and dark, with the face faintly through it: the Nomex balaclava filling
  // the port, the skin of its eye slot and the eyes (about a fifth of the light gets through the
  // tint, and the inside of a helmet is in shade; darker towards the port's edges).
  const visor = port(-.043, .026, 1.12, .006, 10, 32);
  visor.forEach((row, r) => row.forEach((p, c) => {
    const u = c / 32 - .5, v = r / 10;
    const inside = Math.min(1, Math.min(v, 1 - v) * 4) * Math.min(1, (.5 - Math.abs(u)) * 6);
    const slot = Math.abs(u) < .29 && v > .36 && v < .78;
    const eye = Math.hypot((Math.abs(u) - .135) / .075, (v - .56) / .16) < 1;
    const face = eye ? [10, 9, 9] : slot ? [64, 45, 37] : [58, 57, 55];   // sRGB: ~0.05 linear
    p.tint = rgbHex([6, 8, 10].map((k, i) => k + (face[i] - k) * inside));
  }));
  mesh.grid(visor, p => p.tint, MAT.PAINT, true);
  const lip = port(.026, .03, 1.14, .0085, 1, 18)[0];
  for (let i = 1; i < lip.length; i++) mesh.tube(lip[i - 1], lip[i], .0035, "#0d0e0f", MAT.RUBBER, 5);
  for (const s of [-1, 1]) {
    const p = shellPoint(-.005, s * 1.32, .006);
    mesh.ellipsoid(p, [.004, .017, .017], 4, 12, 1, "#7a7b74", MAT.METAL);
  }
  // Rubber edge trim around the opening.
  for (let i = 0; i < 28; i++) {
    const a = i / 28 * TAU, b = (i + 1) / 28 * TAU;
    mesh.tube(shellPoint(-.118, a, .001), shellPoint(-.118, b, .001), .0065, "#141515", MAT.RUBBER, 6);
  }
  mesh.tube(shellPoint(-.112, .5), add(shellPoint(-.112, .5), [.02, -.05, -.06]), .004, "#111", MAT.RUBBER, 5);
}


// ---- Hands: articulated race gloves -----------------------------------------------------------------
// 50th-percentile male hand in a glove: phalanx lengths, finger radii and knuckle spacing from
// anthropometric tables. A grip wraps the fingers round a cylinder (steering rim, book edge): each
// finger's joints sit on a circle round the cylinder's axis at chord lengths equal to the phalanges.
// Gloves: coloured back, grey suede palm and finger fronts, gauntlet cuff with a strap.
const FINGERS = [   // [offset along the knuckle line (thumb side negative), lengths prox/mid/dist, radius]
  [-.031, .040, .024, .020, .0098], [-.010, .045, .028, .021, .0102],
  [.011, .042, .027, .021, .0097], [.030, .034, .020, .019, .0088],
];
const GLOVE = "#0f1722", SUEDE = "#47433c", STRAP = "#090c10";

// Ring loft along a polyline with radii; frames carried along the path (no twisting), rings at
// joints mitred between segments. tint(point, ringCentre) colours each vertex.
function tubePath(mesh, points, radii, tint, reverse, count = 10, steps = 3) {
  const path = [], rad = [];
  for (let i = 1; i < points.length; i++) for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
    path.push(lerp(points[i - 1], points[i], k / steps));
    rad.push(radii[i - 1] + (radii[i] - radii[i - 1]) * k / steps);
  }
  let normal = null;
  const rings = path.map((c, i) => {
    const tangent = unit(sub(path[Math.min(path.length - 1, i + 1)], path[Math.max(0, i - 1)]));
    if (!normal) normal = unit(cross(tangent, Math.abs(tangent[1]) < .9 ? [0, 1, 0] : [1, 0, 0]));
    normal = unit(sub(normal, scale(tangent, normal[0] * tangent[0] + normal[1] * tangent[1] + normal[2] * tangent[2])));
    const binormal = cross(tangent, normal);
    return Array.from({ length: count + 1 }, (_, j) => {
      const a = j / count * TAU, p = add(c, add(scale(normal, Math.cos(a) * rad[i]), scale(binormal, Math.sin(a) * rad[i])));
      p.tint = tint(p, c);
      return p;
    });
  });
  // Rings run normal -> binormal, the opposite way round to ring() whatever the hand's side,
  // so the grid is always flipped to keep normals outward.
  void reverse;
  mesh.grid(rings, p => p.tint, MAT.LEATHER, true);
}

// A power grip round a thin cylinder (steering rim, book edge). P: point on the cylinder's axis at
// the middle of the hand; T: axis direction (thumb side to little finger); out, across: unit
// vectors of the cross-section plane; rho: cylinder radius. The palm lies tangent to the cylinder
// at angle phiPalm; the fingers run on from the knuckles and wrap round in the +phi direction
// (PIP, DIP and tip on a circle round the axis, at chord lengths equal to the phalanges), the
// thumb wraps the other way. The wrist follows from the palm, so the arm reaches for it.
const PALM_LENGTH = .1, PALM_THICK = .026;
function gripFrame({ P, out, across, rho, phiPalm }) {
  const radial = add(scale(out, Math.cos(phiPalm)), scale(across, Math.sin(phiPalm)));
  const f = add(scale(out, -Math.sin(phiPalm)), scale(across, Math.cos(phiPalm)));   // towards +phi
  const center = add(P, scale(radial, rho + PALM_THICK * .5));
  return { radial, f, center, wrist: add(center, scale(f, -PALM_LENGTH * .55)) };
}
function grippingHand(mesh, grip) {
  const { P, T, out, across, rho, phiPalm, thumbSweep = 1 } = grip;
  const { radial, f, center, wrist } = gripFrame(grip);
  const onCircle = (s, phi, r) => add(add(P, scale(T, s)), add(scale(out, Math.cos(phi) * r), scale(across, Math.sin(phi) * r)));
  const toAxis = (p, s) => unit(sub(add(P, scale(T, s)), p));
  const facing = s => (p, c) => {
    const n = unit(sub(p, c)), d = toAxis(c, s);
    return n[0] * d[0] + n[1] * d[1] + n[2] * d[2] > .25 ? SUEDE : GLOVE;
  };
  // Palm: a flattened loft from the wrist to the knuckle line, lying on the cylinder; thicker on the
  // thumb side (thenar pad). up = back of the hand, away from the cylinder.
  const up = radial, side = unit(T);
  const PALM = [[0, .028, .016, .012, 0], [.22, .036, .016, .013, .006], [.5, .043, .015, .012, .008],
    [.8, .046, .013, .011, .003], [1, .045, .012, .010, 0]];
  const knuckleLine = add(center, scale(f, PALM_LENGTH * .45));
  const rings = PALM.map(([t, w, top, bottom, thenar]) => {
    const c = lerp(wrist, knuckleLine, t);
    return Array.from({ length: 17 }, (_, j) => {
      const a = j / 16 * TAU, sa = Math.sin(a), ca = Math.cos(a);
      const e = v => Math.sign(v) * Math.abs(v) ** .7;
      const bulge = ca < 0 && sa < 0 ? thenar * -sa : 0;
      const p = add(c, add(scale(side, e(sa) * w), scale(up, ca >= 0 ? e(ca) * top : e(ca) * (bottom + bulge))));
      p.tint = ca < -.3 ? SUEDE : GLOVE;
      return p;
    });
  });
  // Outward when up = cross(f, side).
  const handed = cross(f, side), flip = handed[0] * up[0] + handed[1] * up[1] + handed[2] * up[2] < 0;
  mesh.grid(rings, p => p.tint, MAT.LEATHER, flip);
  // Fingers: from the knuckles round the cylinder.
  for (const [s, l1, l2, l3, r] of FINGERS) {
    const wrap = rho + r * .9;
    const mcp = add(add(knuckleLine, scale(side, s)), scale(up, .002));
    let phi = phiPalm;
    while (phi < phiPalm + 2 * Math.PI && Math.hypot(...sub(onCircle(s, phi, wrap), mcp)) < l1) phi += .01;
    const pip = onCircle(s, phi, wrap);
    const phiDip = phi + 2 * Math.asin(Math.min(1, l2 / (2 * wrap)));
    const dip = onCircle(s, phiDip, wrap);
    const phiTip = phiDip + 2 * Math.asin(Math.min(1, (l3 - r * .6) / (2 * wrap)));
    const tip = onCircle(s, phiTip, wrap - r * .1);
    const cap = add(tip, scale(unit(sub(tip, dip)), r * .55));
    tubePath(mesh, [mcp, pip, dip, tip, cap], [r * 1.12, r * 1.04, r * .96, r * .86, r * .25], facing(s));
  }
  // Thumb: from the base of the palm on the thumb side, round the other way.
  const base = add(lerp(wrist, knuckleLine, .25), add(scale(side, -.032), scale(up, -.006)));
  const sT = -.036, wrapT = rho + .011;
  const a0 = phiPalm - .55 * thumbSweep, a1 = phiPalm - 1.35 * thumbSweep, a2 = phiPalm - 2.0 * thumbSweep;
  const tMcp = onCircle(sT, a0, wrapT + .012), tIp = onCircle(sT, a1, wrapT), tTip = onCircle(sT, a2, wrapT);
  tubePath(mesh, [base, tMcp, tIp, tTip, add(tTip, scale(unit(sub(tTip, tIp)), .006))],
    [.016, .0125, .0115, .0102, .003], facing(sT));
  // Gauntlet cuff with a strap, flaring back over the sleeve.
  const cuffBack = add(wrist, scale(f, -.05));
  tubePath(mesh, [add(wrist, scale(f, .012)), wrist, cuffBack], [.03, .033, .038], () => GLOVE, false, 14, 2);
  const strapAt = add(wrist, scale(f, -.017));
  tubePath(mesh, [add(strapAt, scale(f, -.007)), add(strapAt, scale(f, .007))], [.0355, .0355], () => STRAP, false, 14, 1);
  return wrist;
}

// Driver's hands on the rim at ~77 degrees each side, in the steering wheel's frame (rim radius
// .176 in the x-y plane, driver on -z): palms on the rim's outer face, fingers round the front,
// thumbs round the driver's side. wheelWrist(side) is where the IK arms reach.
const WHEEL = { radius: .176, rim: .021, theta: 1.34 };
function wheelGrip(side) {
  const { radius, rim, theta } = WHEEL;
  return {
    P: [side * Math.sin(theta) * radius, Math.cos(theta) * radius, 0],
    T: [side * Math.cos(theta), -Math.sin(theta), 0], out: [side * Math.sin(theta), Math.cos(theta), 0],
    across: [0, 0, 1], rho: rim, phiPalm: -.2,
  };
}
export function wheelWrist(side) {
  return gripFrame(wheelGrip(side)).wrist;
}
export function wheelHands(mesh) {
  for (const side of [-1, 1]) grippingHand(mesh, wheelGrip(side));
}

// Pace-note book frame, shared by the book and the co-driver's hands.
function bookFrame(cx) {
  // Held at reading distance over the lap, tilted towards the co-driver's eyes.
  const c = [cx, .31, -.02], right = [1, 0, 0], up = unit([0, .62, .78]), face = unit(cross(up, right));
  return (u, v, lift = 0) => add(add(add(c, scale(right, u)), scale(up, v)), scale(face, lift));
}

// Co-driver's arms reach the book's lower corners; gloved hands hold its bottom edge, fingers
// curled round to the page side, thumbs on the pages.
function coDriverArms(mesh, cx) {
  const page = bookFrame(cx);
  const up = unit([0, .62, .78]), face = unit(cross(up, [1, 0, 0])), down = scale(up, -1);
  for (const s of [-1, 1]) {
    // Palm under the corner on the reader's side, fingers round the bottom edge onto the cover,
    // thumb on the pages.
    const grip = { P: page(s * .118, -.105, .003), T: [s, 0, 0], out: down, across: scale(face, -1), rho: .007, phiPalm: 0 };
    const wrist = gripFrame(grip).wrist;
    const shoulder = [cx + s * .175, .535, -.39], elbow = [cx + s * .2, .225, -.40];
    const out = [s, 0, 0];
    limb(mesh, shoulder, elbow, out, UPPER_ARM, a => sideStripe(a), 14, ELBOW_UPPER);
    limb(mesh, elbow, wrist, out, FOREARM, (a, t) => (t >= .855 ? SUIT_DARK : sideStripe(a)), 14, ELBOW_FORE);
    mesh.ellipsoid(elbow, [.036, .036, .036], 6, 12, 1, SUIT, MAT.CLOTH);
    grippingHand(mesh, grip);
  }
}

// Pace-note book held open in both hands, pages towards the co-driver's face.
function notes(mesh, cx) {
  const page = bookFrame(cx), face = unit(cross(unit([0, .62, .78]), [1, 0, 0]));
  mesh.quad(page(-.155, -.105, -.006), page(.155, -.105, -.006), page(.155, .105, -.006), page(-.155, .105, -.006),
    "#4b1f1a", MAT.LEATHER, face);
  for (const s of [-1, 1]) {
    const edge = s * .148;
    mesh.quad(page(0, -.1), page(edge, -.1, .012), page(edge, .1, .012), page(0, .1), "#e9e5d9", MAT.DIFFUSE, face);
    let seed = s > 0 ? 7 : 3;
    for (let line = 0; line < 9; line++) {
      const v = .082 - line * .02, length = .04 + ((seed = seed * 16807 % 2147483647) % 1000) / 1000 * .085;
      const from = s * .014, to = s * (.014 + length);
      const lift = u => .001 + .012 * Math.abs(u) / .148;
      mesh.quad(page(from, v - .0017, lift(from)), page(to, v - .0017, lift(to)), page(to, v + .0017, lift(to)),
        page(from, v + .0017, lift(from)), "#28303c", MAT.DECAL, face);
    }
  }
  for (let i = 0; i < 9; i++) mesh.tube(page(0, -.09 + i * .0225, .004), page(0, -.083 + i * .0225, .004), .005, "#9a9a92", MAT.METAL, 6);
}

// Seats, harnesses and the crew's bodies (helmets are drawn separately so they can move).
// crew: false for the parked inspection car.
export function cabin(mesh, crew = true, level = "high") {
  for (const s of [-1, 1]) seat(mesh, s * CREW_X, level);
  if (level !== "low") { tub(mesh); footwells(mesh, crew); dashKit(mesh); }
  if (!crew) return;
  for (const s of [-1, 1]) {
    const cx = s * CREW_X;
    torso(mesh, cx, level);
    if (level !== "low") {
      legs(mesh, cx, s < 0 ? [.10, -.16, .30] : [.09, -.19, .36], s < 0 ? [0, .3, 1] : [0, .55, .84]);
      hans(mesh, cx);
    }
    harness(mesh, cx, level);
  }
  if (level !== "low") {
    coDriverArms(mesh, CREW_X);
    notes(mesh, CREW_X);
  }
}

// ---- M10c: footwell, controls and safety kit ---------------------------------------------------
// Box with its own axes (right, up, normal = face direction), for parts that sit at an angle.
function orientedBox(mesh, center, [right, up, normal], [w, h, d], color, material) {
  const corner = (sx, sy, sz) => add(center, add(scale(right, sx * w / 2), add(scale(up, sy * h / 2), scale(normal, sz * d / 2))));
  const faces = [
    [normal, [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]],
    [scale(normal, -1), [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]]],
    [up, [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]]],
    [scale(up, -1), [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]]],
    [right, [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]]],
    [scale(right, -1), [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]]],
  ];
  for (const [n, quad] of faces) mesh.quad(...quad.map(c => corner(...c)), color, material, n);
}

// Digital trip meter (retrofit) on the dash top in front of the co-driver, tilted to their eyes.
// Car.js draws its distance digits into the window with TRIP.matrix-style placement.
const TILT = .25;
export const TRIP = { center: [.30, .468, .515], tilt: TILT, window: { width: .118, height: .03, digits: 5, size: .02 } };
const tripAxes = () => [[1, 0, 0], [0, Math.cos(TILT), Math.sin(TILT)], [0, Math.sin(TILT), -Math.cos(TILT)]];
export function tripPoint(u, v, out = 0) {
  const [right, up, normal] = tripAxes();
  return add(TRIP.center, add(scale(right, u), add(scale(up, v), scale(normal, .046 + out))));
}

export function dashKit(mesh) {
  const [right, up, normal] = tripAxes();
  orientedBox(mesh, TRIP.center, [right, up, normal], [.17, .075, .09], "#1b1c1e", MAT.RUBBER);
  // Recessed window, buttons and the bracket screwed to the dash top.
  const { width, height } = TRIP.window;
  mesh.quad(tripPoint(-width / 2 - .006, -.006 - height / 2), tripPoint(width / 2 + .006, -.006 - height / 2),
    tripPoint(width / 2 + .006, -.006 + height / 2), tripPoint(-width / 2 - .006, -.006 + height / 2), "#0b0f0d", MAT.LENS, normal);
  for (const [u, color] of [[-.05, "#b9b4a6"], [-.025, "#b9b4a6"], [0, "#c8402e"], [.025, "#b9b4a6"], [.05, "#b9b4a6"]]) {
    mesh.ellipsoid(tripPoint(u, .024, .002), [.007, .006, .004], 4, 8, 1, color, MAT.RUBBER);
  }
  mesh.box([.30, .432, .52], [.06, .012, .05], "#3a3c39", MAT.METAL);
  // Gooseneck map light, aimed at the pace notes.
  const neck = [[.43, .432, .50], [.44, .48, .49], [.435, .53, .46], [.41, .565, .41], [.38, .575, .36]];
  for (let i = 1; i < neck.length; i++) mesh.tube(neck[i - 1], neck[i], .006, "#2c2d2c", MAT.RUBBER, 6);
  mesh.tube([.38, .575, .36], [.37, .55, .31], .018, "#262725", MAT.METAL, 10, .022);
  mesh.disk(.37, .55, .31, 0, .016, "#e9dfb8", MAT.LENS, -1, 12);
  // Kill switch and plumbed-extinguisher pull on the centre console face.
  mesh.disk(.02, .232, .44, .012, .028, "#d8b21f", MAT.DIFFUSE, -1, 18);
  mesh.tube([.02, .232, .44], [.02, .232, .41], .012, "#b8261c", MAT.DIFFUSE, 10);
  mesh.box([.02, .232, .405], [.034, .008, .008], "#b8261c", MAT.DIFFUSE);
  mesh.tube([-.06, .215, .44], [-.06, .215, .41], .005, "#c4c4bc", MAT.METAL, 6);
  mesh.box([-.06, .215, .405], [.05, .012, .012], "#c8291d", MAT.DIFFUSE);
}

function footwells(mesh, crew = true) {
  // Floor-hinged pedals (clutch, brake, throttle) for the driver.
  for (const [x, w] of [[-.464, .055], [-.34, .06], [-.25, .045]]) {
    const pivot = [x, -.27, .555], pad = [x, -.125, .455];
    mesh.tube(pivot, pad, .009, "#4c4e4b", MAT.METAL, 6);
    orientedBox(mesh, pad, [[1, 0, 0], unit([0, .57, .82]), unit([0, .82, -.57])], [w, .085, .012], "#7b7d78", MAT.METAL);
    for (let i = -1; i <= 1; i++) mesh.box(add(pad, [0, i * .025, -.009 + i * .017]), [w * .9, .004, .004], "#2a2b2a", MAT.RUBBER);
  }
  // Co-driver's footrest: a drilled alloy plate under the toes.
  const a = [.215, -.268, .40], b = [.505, -.268, .40], c = [.505, -.165, .49], d = [.215, -.165, .49];
  mesh.quad(a, b, c, d, "#9b9d98", MAT.METAL, unit([0, .66, -.75]));
  for (let i = 0; i < 6; i++) for (let j = 0; j < 2; j++) {
    const p = lerp(lerp(a, b, (i + .5) / 6), lerp(d, c, (i + .5) / 6), .3 + j * .4);
    mesh.disk(p[0], p[1] + .003, p[2] - .002, 0, .011, "#1d1e1d", MAT.RUBBER, -1, 10);
  }
  // Plumbed extinguisher bottle between the seats, with lines to the cabin and engine bay.
  const y = -.142;   // strapped to the top of the tunnel
  mesh.tube([0, y, -.50], [0, y, -.20], .055, "#b5281d", MAT.DIFFUSE, 16);
  mesh.ellipsoid([0, y, -.50], [.055, .055, .03], 6, 16, 1, "#b5281d", MAT.DIFFUSE);
  mesh.ellipsoid([0, y, -.20], [.055, .055, .03], 6, 16, 1, "#b5281d", MAT.DIFFUSE);
  mesh.tube([0, y, -.17], [0, y, -.14], .02, "#a3a296", MAT.METAL, 10);
  for (const s of [-1, 1]) mesh.box([0, y - .05, -.43 + (s + 1) * .085], [.13, .012, .025], "#2a2b2a", MAT.METAL);
  mesh.tube([0, y, -.14], [-.02, -.19, .0], .006, "#b9b7ad", MAT.METAL, 6);
  mesh.tube([-.02, -.19, .0], [-.06, -.20, .70], .006, "#b9b7ad", MAT.METAL, 6);
  // Hand extinguisher strapped down in front of the co-driver's seat.
  mesh.tube([.24, -.222, .105], [.47, -.222, .105], .042, "#c22b1f", MAT.DIFFUSE, 14);
  mesh.ellipsoid([.47, -.222, .105], [.02, .042, .042], 5, 14, 1, "#c22b1f", MAT.DIFFUSE);
  mesh.tube([.20, -.222, .105], [.24, -.222, .105], .022, "#1c1d1e", MAT.RUBBER, 10);
  for (const x of [.29, .42]) mesh.tube([x, -.222, .105], [x + .012, -.222, .105], .045, "#3a3b3a", MAT.METAL, 14);
  // Intercom on the tunnel, leads up to both helmets. In the empty car (inspection) the leads are
  // unplugged: they drop over the inboard bolster and lie on the cushion, ending in a jack plug.
  mesh.box([.169, .113, .02], [.10, .04, .075], "#1f2021", MAT.RUBBER);
  for (const x of [.135, .203]) mesh.tube([x, .135, .02], [x, .143, .02], .007, "#a7a69c", MAT.METAL, 8);
  for (const s of [-1, 1]) {
    const from = [s < 0 ? .135 : .203, .143, .02];
    if (crew) {
      const to = [s * CREW_X + .04, .52, -.31];
      const mid = [lerp(from, to, .5)[0], .30, -.08];
      mesh.tube(from, mid, .004, "#141414", MAT.RUBBER, 5);
      mesh.tube(mid, to, .004, "#141414", MAT.RUBBER, 5);
      continue;
    }
    const cx = s * CREW_X, inboard = -s;
    // Over the console's rear top edge (it ends at z -.103, top y .093), then down to the seat.
    const path = [from, add(from, [0, .022, -.02]), [from[0], .104, -.114],
      seatPoint(cx, 1, [inboard * 1.02, 1], .006), seatPoint(cx, 1, [inboard * .7, .1], .005),
      seatPoint(cx, 2, [inboard * .45, -.06], .005), seatPoint(cx, 2, [inboard * .2, -.12], .005)];
    for (let i = 1; i < path.length; i++) mesh.tube(path[i - 1], path[i], .004, "#141414", MAT.RUBBER, 5);
    const end = path[path.length - 1], along = unit(sub(end, path[path.length - 2]));
    mesh.tube(end, add(end, scale(along, .035)), .007, "#1a1a1a", MAT.RUBBER, 8);
    mesh.tube(add(end, scale(along, .035)), add(end, scale(along, .05)), .0035, "#b5b3a8", MAT.METAL, 6);
  }
}

// Moving controls in local frames around their pivots (car.js rotates them).
export const HANDBRAKE_PIVOT = [.025, .04, .07];
export const GEAR_PIVOT = [.115, .095, .26];
export function handbrakeLever(mesh) {
  mesh.tube([0, 0, 0], [-.012, .36, -.035], .011, "#2e302e", MAT.METAL, 10);
  mesh.tube([-.012, .36, -.035], [-.016, .46, -.045], .016, "#1a1b1c", MAT.RUBBER, 12);
  mesh.ellipsoid([-.016, .465, -.046], [.017, .012, .017], 5, 10, 1, "#1a1b1c", MAT.RUBBER);
  mesh.box([0, 0, 0], [.03, .05, .05], "#8f918b", MAT.METAL);
  mesh.box([.0, -.02, -.07], [.034, .034, .09], "#6d1f1a", MAT.METAL);   // master cylinder
}
export function gearLever(mesh) {
  mesh.tube([0, 0, 0], [-.04, .29, -.02], .009, "#a9aaa4", MAT.METAL, 10);
  mesh.ellipsoid([-.042, .305, -.021], [.022, .026, .022], 6, 12, 1, "#141516", MAT.RUBBER);
  mesh.tube([0, -.01, 0], [0, .06, 0], .035, "#1c1c1d", MAT.RUBBER, 12, .016);   // gaiter
}
// H-pattern dogbox: [across (-1 left .. 1 right), along (1 forward)] per gear; R is -1.
export function gearGate(gear) {
  const slots = { [-1]: [1, -1], 0: [0, 0], 1: [-1, 1], 2: [-1, -1], 3: [0, 1], 4: [0, -1], 5: [1, 1] };
  return slots[gear] ?? [0, 0];
}

// The cabin's inner shell, seen through the glass in exterior views. The old exterior closed the
// cabin with a flat deck at waist height; car.js now keeps that deck only under the dash and over
// the rear shelf. Floor and door cards stand clear of the cage feet and door bars (fit test).
export const TUB = { front: .72, rear: -.86, floor: -.291 };
export function tub(mesh, floor = true) {
  const paintGrey = "#3b3d3b", vinyl = "#2c2f2e";
  if (floor) {
    mesh.quad([-.70, TUB.floor, TUB.rear], [.70, TUB.floor, TUB.rear], [.70, TUB.floor, TUB.front], [-.70, TUB.floor, TUB.front],
      paintGrey, MAT.DIFFUSE, [0, 1, 0]);
    // Rubber mats in both footwells.
    for (const x of [-CREW_X, CREW_X]) mesh.box([x, TUB.floor + .003, .44], [.30, .006, .30], "#1c1d1d", MAT.RUBBER);
  }
  mesh.box([0, -.245, -.07], [.20, .09, 1.56], paintGrey, MAT.DIFFUSE);           // transmission tunnel
  mesh.box([.169, -.018, .252], [.242, .222, .71], "#282c30", MAT.RUBBER);         // centre console
  for (const s of [-1, 1]) {
    mesh.box([s * .715, BELT_LIFT / 2 - .01, -.12], [.03, .56 + BELT_LIFT, 1.56], vinyl, MAT.LEATHER);           // door cards
    // Fabric door pull (the armrest went for the door bars).
    const a = [s * .698, .19, .05], b = [s * .694, .12, .12], c = [s * .698, .19, .19];
    mesh.tube(a, b, .009, "#a8321f", MAT.LEATHER, 6);
    mesh.tube(b, c, .009, "#a8321f", MAT.LEATHER, 6);
  }
  mesh.box([0, 0, TUB.rear - .01], [1.40, .58, .02], paintGrey, MAT.DIFFUSE);      // rear bulkhead
  mesh.box([0, 0, TUB.front + .01], [1.40, .58, .02], paintGrey, MAT.DIFFUSE);     // firewall
}

// ---- M10d: wipers and the interior mirror -------------------------------------------------------
// Windscreen frame: bottom edge on the belt (car-surface screen), rising along `along` to the header.
const SCREEN_ALONG = unit([0, .47, -.658]), SCREEN_OUT = unit([0, .658, .47]);
const onScreen = (x, v, lift) => add(add([x, screen[1][1], screen[1][2]], scale(SCREEN_ALONG, v)), scale(SCREEN_OUT, lift));

// Tandem wipers parked along the bottom of the screen, both sweeping towards the co-driver.
export function wipers(mesh, level = "high") {
  const black = "#151617";
  for (const pivotX of [-.585, .075]) {
    const pivot = onScreen(pivotX, -.035, .02);
    mesh.tube(add(pivot, scale(SCREEN_OUT, -.02)), add(pivot, scale(SCREEN_OUT, .012)), .017, black, MAT.RUBBER, 10);
    const tip = onScreen(pivotX + .45, .035, .024);
    if (level === "low") { mesh.tube(pivot, tip, .006, black, MAT.RUBBER, 5); continue; }
    // Spring housing, then the flat arm, then the blade's frame with three yokes and its rubber.
    const housingEnd = onScreen(pivotX + .075, -.025, .024);
    mesh.tube(pivot, housingEnd, .011, black, MAT.RUBBER, 8, .008);
    mesh.tube(housingEnd, tip, .0045, black, MAT.METAL, 6);
    const bladeFrom = onScreen(pivotX + .03, .045, .012), bladeTo = onScreen(pivotX + .45, .045, .012);
    mesh.tube(bladeFrom, bladeTo, .0055, black, MAT.METAL, 6);
    for (const t of [.2, .5, .8]) {
      const p = lerp(bladeFrom, bladeTo, t);
      mesh.tube(p, add(p, scale(SCREEN_OUT, -.009)), .004, black, MAT.METAL, 5);
    }
    const r0 = onScreen(pivotX + .03, .045, .002), r1 = onScreen(pivotX + .45, .045, .002);
    mesh.quad(add(r0, scale(SCREEN_ALONG, -.004)), add(r1, scale(SCREEN_ALONG, -.004)),
      add(r1, scale(SCREEN_ALONG, .004)), add(r0, scale(SCREEN_ALONG, .004)), "#0d0e0e", MAT.RUBBER, SCREEN_OUT);
  }
}

// Interior mirror, aimed so the driver's eye sees straight back through the rear window. The probe
// it reflects is captured outside the car, so the cabin that frames the rear window in a real
// mirror is traced here once from the fixed cockpit eye and laid over the glass as a mask: cage
// tubes, seat backs, the co-driver's helmet and the dark pillars and headliner.
export function interiorMirror(mesh, eye) {
  const center = [.084, .691, .272];
  // Set like a driver sets it: the rear window centred, the horizon a little above the middle.
  const toEye = unit(sub(eye, center)), toRear = unit(sub([0, .64, -1.2], center));
  const normal = unit(add(toEye, toRear));
  const right = unit(cross([0, 1, 0], normal)), up = cross(normal, right);
  const at = (u, v, lift = 0) => add(center, add(scale(right, u), add(scale(up, v), scale(normal, lift))));
  orientedBox(mesh, at(0, 0, -.016), [right, up, normal], [.275, .084, .028], "#2f3432", MAT.LEATHER);
  mesh.tube([.083, .779, .231], at(0, .02, -.03), .011, "#292f33", MAT.RUBBER, 6);   // stalk to the roof
  const W = .243, H = .055;
  mesh.quad(at(-W / 2, -H / 2, .0005), at(W / 2, -H / 2, .0005), at(W / 2, H / 2, .0005), at(-W / 2, H / 2, .0005),
    "#6b7c84", MAT.MIRROR, normal);
  // Trace each cell of the glass.
  const segments = cageSegments();
  const rear = [[.729, .29, -1.535], [-.729, .29, -1.535], [-.566, .744, -.646], [.566, .744, -.646]];
  const quarter = s => [[s * .78, .288, -.708], [s * .569, .797, -.541], [s * .567, .770, -.675], [s * .797, .278, -1.442]];
  const throughPane = (origin, ray, corners) => {
    const n = unit(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0])));
    const denom = n[0] * ray[0] + n[1] * ray[1] + n[2] * ray[2];
    if (Math.abs(denom) < 1e-6) return Infinity;
    const t = (n[0] * (corners[0][0] - origin[0]) + n[1] * (corners[0][1] - origin[1]) + n[2] * (corners[0][2] - origin[2])) / denom;
    if (t <= 0) return Infinity;
    const p = add(origin, scale(ray, t));
    for (let i = 0; i < 4; i++) {
      const a = corners[i], b = corners[(i + 1) % 4], e = cross(sub(b, a), sub(p, a));
      if (e[0] * n[0] + e[1] * n[1] + e[2] * n[2] < -1e-9) return Infinity;
    }
    return t;
  };
  const hitSphere = (origin, ray, c, r) => {
    const o = sub(origin, c), b = o[0] * ray[0] + o[1] * ray[1] + o[2] * ray[2];
    const disc = b * b - (o[0] * o[0] + o[1] * o[1] + o[2] * o[2] - r * r);
    return disc < 0 ? Infinity : (-b - Math.sqrt(disc) > 0 ? -b - Math.sqrt(disc) : Infinity);
  };
  const hitBox = (origin, ray, min, max) => {
    let near = 0, far = Infinity;
    for (let k = 0; k < 3; k++) {
      if (Math.abs(ray[k]) < 1e-9) { if (origin[k] < min[k] || origin[k] > max[k]) return Infinity; continue; }
      const t0 = (min[k] - origin[k]) / ray[k], t1 = (max[k] - origin[k]) / ray[k];
      near = Math.max(near, Math.min(t0, t1)); far = Math.min(far, Math.max(t0, t1));
    }
    return near <= far ? near : Infinity;
  };
  const hitTube = (origin, ray, { from, to, radius }) => {
    // Closest approach between the ray (as a 2.6 m segment) and the tube's axis (Ericson 5.1.9).
    const d1 = scale(ray, 2.6), d2 = sub(to, from), r = sub(origin, from);
    const dot3 = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const a = dot3(d1, d1), e = dot3(d2, d2), f = dot3(d2, r), c = dot3(d1, r), bb = dot3(d1, d2);
    const denom = a * e - bb * bb;
    let s = denom > 1e-12 ? Math.max(0, Math.min(1, (bb * f - c * e) / denom)) : 0;
    let t = (bb * s + f) / e;
    if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); } else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (bb - c) / a)); }
    const gap = sub(add(origin, scale(d1, s)), add(from, scale(d2, t)));
    return Math.hypot(...gap) < radius && s > .02 ? s * 2.6 : Infinity;
  };
  const columns = 30, rows = 7;
  for (let j = 0; j < rows; j++) {
    const colors = [];
    for (let i = 0; i < columns; i++) {
      const p = at(-W / 2 + (i + .5) * W / columns, -H / 2 + (j + .5) * H / rows);
      const view = unit(sub(p, eye));
      const ray = sub(view, scale(normal, 2 * (view[0] * normal[0] + view[1] * normal[1] + view[2] * normal[2])));
      const hits = [
        [Math.min(throughPane(p, ray, rear), throughPane(p, ray, quarter(1)), throughPane(p, ray, quarter(-1))), null],
        [Math.min(...segments.map(s => hitTube(p, ray, s))), "#4c4e4a"],
        [hitSphere(p, ray, [CREW_X, .675, -.35], .12), "#bdb9ad"],
        [hitSphere(p, ray, [-CREW_X, .675, -.35], .12), "#bdb9ad"],
        [Math.min(...[-1, 1].map(s => hitBox(p, ray, [s * CREW_X - .15, .25, -.60], [s * CREW_X + .15, .676, -.50]))), "#18191b"],
      ];
      const [t, color] = hits.reduce((a, b) => (b[0] < a[0] ? b : a));
      colors.push(t === Infinity ? "#141516" : color);
    }
    // Run-length merge each row into quads lying just in front of the glass.
    for (let i = 0; i < columns;) {
      let k = i;
      while (k + 1 < columns && colors[k + 1] === colors[i]) k++;
      if (colors[i]) {
        const u0 = -W / 2 + i * W / columns, u1 = -W / 2 + (k + 1) * W / columns;
        const v0 = -H / 2 + j * H / rows, v1 = v0 + H / rows;
        mesh.quad(at(u0, v0, .0012), at(u1, v0, .0012), at(u1, v1, .0012), at(u0, v1, .0012), colors[i], MAT.DIFFUSE, normal);
      }
      i = k + 1;
    }
  }
}
