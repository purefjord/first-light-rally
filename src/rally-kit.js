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

const MAIN = .0225, BRACE = .019;
// Satin grey enamel: diffuse. The IBL probe is captured outside the car, so a glossy
// cage would mirror open sky under the roof.
const CAGE_COLOR = "#5f615c";
const PAD_COLOR = "#1c1e1d";

const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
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
  // The diagonal runs from the co-driver's shoulder corner down to the driver's foot, behind both seats.
  list.push({ name: "main hoop diagonal", radius: MAIN, path: [R("mainShoulder"), L("mainFoot")] });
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
