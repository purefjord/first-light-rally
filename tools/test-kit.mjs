// Fit test for the M10 rally kit (Node, no browser): node --test tools/test-kit.mjs
// Every cage member must sit inside the body shell, stay at least CLEAR clear of every other
// cabin part (seats, crew, dash, trims, the driver's arms at any steering angle), and keep out
// of the driver's sight lines to the dials, the mirror and the road. Parts are decoded from
// the same CarGeometry command streams the GPU expands. Run with --report for every member's margin.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CarGeometry } from '../src/car-geometry.js';
import { fitting } from '../src/car.js';
import { profile } from '../src/car-surface.js';
import { cagePads, cageSegments } from '../src/rally-kit.js';

const CLEAR = .008;
const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const scale = (a, s) => a.map(v => v * s);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.sqrt(dot(a, a));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---- decode CarGeometry commands into distance primitives -------------------------------
const NAMES = ['triangle', 'quad', 'box', 'tube', 'disk', 'grid', 'deck', 'side', 'wheel', 'molding', 'pane', 'torus', 'ellipsoid'];
function decode(build, source) {
  const mesh = new CarGeometry();
  build(mesh);
  const c = mesh.commands, out = [];
  mesh.ranges.forEach(([start], index) => {
    const at = start * 4, end = index + 1 < mesh.ranges.length ? mesh.ranges[index + 1][0] * 4 : c.length;
    const kind = NAMES[c[at]], a = c[at + 2], b = c[at + 3], p = at + 8;
    const v = k => [c[p + 4 * k], c[p + 4 * k + 1], c[p + 4 * k + 2]];
    const label = `${source} ${kind}`;
    if (kind === 'triangle') out.push({ type: 'tri', p: [v(0), v(1), v(2)], label });
    else if (kind === 'quad') out.push({ type: 'tri', p: [v(0), v(1), v(2)], label }, { type: 'tri', p: [v(0), v(2), v(3)], label });
    else if (kind === 'box') out.push({ type: 'box', min: sub(v(0), v(1)), max: add(v(0), v(1)), label });
    else if (kind === 'tube') out.push({ type: 'cylinder', a: v(0), b: v(1), r0: c[p + 3], r1: c[p + 7], label });
    else if (kind === 'disk') {
      const [x, y, z] = v(0), r = c[p + 4];
      out.push({ type: 'box', min: [x - r, y - r, z - .001], max: [x + r, y + r, z + .001], label });
    } else if (kind === 'grid') {
      const rows = a, cols = b, point = (r, k) => v(1 + r * cols + k);
      for (let r = 0; r < rows - 1; r++) for (let k = 0; k < cols - 1; k++) {
        out.push({ type: 'tri', p: [point(r, k), point(r + 1, k), point(r + 1, k + 1)], label },
          { type: 'tri', p: [point(r, k), point(r + 1, k + 1), point(r, k + 1)], label });
      }
    } else if (kind === 'molding') {
      const [x, y, z] = v(0), depth = c[p + 3] * 1.18, width = c[p + 4], height = c[p + 5];
      const z0 = Math.min(z, z + a * depth), z1 = Math.max(z, z + a * depth);
      out.push({ type: 'box', min: [x - width / 2, y - height / 2, z0], max: [x + width / 2, y + height / 2, z1], label });
    } else if (kind === 'ellipsoid') out.push({ type: 'ellipsoid', c: v(0), r: v(1), label });
    else if (kind === 'pane') out.push({ type: 'tri', p: [v(1), v(2), v(3)], label }, { type: 'tri', p: [v(1), v(3), v(4)], label });
    // deck/side (body shell: checked analytically), wheel, torus (steering rim, local space): skipped
    void end;
  });
  return out;
}

function closestOnTriangle(p, [a, b, c]) {
  // Ericson, Real-Time Collision Detection, 5.1.5
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, scale(ab, d1 / (d1 - d3)));
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, scale(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(b, scale(sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6))));
  const denom = 1 / (va + vb + vc);
  return add(a, add(scale(ab, vb * denom), scale(ac, vc * denom)));
}
const pointSegment = (p, a, b) => {
  const ab = sub(b, a), t = clamp(dot(sub(p, a), ab) / (dot(ab, ab) || 1), 0, 1);
  return len(sub(p, add(a, scale(ab, t))));
};
function distance(p, o) {
  if (o.type === 'tri') return len(sub(p, closestOnTriangle(p, o.p)));
  if (o.type === 'capsule') return pointSegment(p, o.a, o.b) - o.r;
  if (o.type === 'cylinder') {
    // Open-ended frustum (the tube primitive): radial distance inside the span, rim beyond it.
    const axis = sub(o.b, o.a), span = len(axis), u = scale(axis, 1 / span);
    const t = dot(sub(p, o.a), u), radial = len(sub(sub(p, o.a), scale(u, t)));
    const r = o.r0 + (o.r1 - o.r0) * clamp(t / span, 0, 1);
    if (t >= 0 && t <= span) return Math.abs(radial - r);
    const over = t < 0 ? -t : t - span;
    return Math.hypot(Math.max(0, radial - r), over);
  }
  if (o.type === 'box') return len(p.map((v, i) => Math.max(o.min[i] - v, 0, v - o.max[i])));
  const q = sub(p, o.c).map((v, i) => v / o.r[i]);
  return (len(q) - 1) * Math.min(...o.r);
}
function segmentSegment(p1, q1, p2, q2) {
  // Closest distance between two segments (Ericson 5.1.9).
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s, t;
  const c = dot(d1, r), b = dot(d1, d2), denom = a * e - b * b;
  s = denom > 1e-12 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
  t = (b * s + f) / e;
  if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); } else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
  return len(sub(add(p1, scale(d1, s)), add(p2, scale(d2, t))));
}

// ---- the cabin envelope -------------------------------------------------------------------
const glassPlanes = (() => {
  const plane = (a, b, c, inside = [0, .45, -.2]) => {
    let n = cross(sub(b, a), sub(c, a));
    n = scale(n, 1 / len(n));
    if (dot(n, sub(inside, a)) < 0) n = scale(n, -1);
    const top = Math.max(a[1], b[1], c[1]);
    // Signed distance to the glass; past its top edge, the distance to that edge.
    return p => {
      const d = dot(n, sub(p, a)), foot = sub(p, scale(n, d));
      if (foot[1] <= top) return d;
      const edge = [p[0], top, foot[2] + (foot[1] - top) * n[1] / (n[2] || 1e-9)];
      return Math.sign(d) * len(sub(p, edge));
    };
  };
  const s = 1;
  return {
    screen: plane([-.752, .317, .854], [.752, .317, .854], [.588, .787, .196]),
    backlight: plane([.729, .29, -1.535], [-.729, .29, -1.535], [-.566, .744, -.646]),
    frontSide: side => plane([side * .754, .307, .852], [side * .588, .824, .191], [side * .779, .288, -.697]),
    rearSide: side => plane([side * .78, .288, -.708], [side * .569, .797, -.541], [side * .797, .278, -1.442]),
    s,
  };
})();
// Inside clearance of the shell at p (metres; negative = outside). Skin and trim allowance included.
function shellClearance(p) {
  const [x, y, z] = p, side = Math.sign(x) || 1, margins = [];
  if (y > .30) {
    // Each glass plane holds only up to its top edge; above that the roof headers bound the cabin.
    margins.push(glassPlanes.screen(p) - .006, glassPlanes.backlight(p) - .006);
    if (y > .744) margins.push(z + .646 - .006);   // rear roof header
    if (y > .787) margins.push(.196 - .006 - z);   // windscreen header
    margins.push((z > -.70 ? glassPlanes.frontSide(side) : glassPlanes.rearSide(side))(p) - .012);
    const t = clamp((z + .646) / .842, 0, 1);
    const edge = clamp(Math.abs(x) / (.566 + .022 * t), 0, 1);
    const roof = .778 + .039 * t + .039 * Math.sqrt(1 - edge * edge) - .012;   // roof skin + headliner
    margins.push(roof - y);
  } else {
    margins.push(profile(z)[0] - .07 - Math.abs(x), y + .291 + .006);   // feet stand on 6 mm plates
    for (const [from, to, top] of [[-1.653, -.827, .176], [.795, 1.685, .20]]) {
      if (z > from && z < to && y < top) margins.push(.563 - Math.abs(x));
    }
  }
  return Math.min(...margins);
}

// ---- test data ------------------------------------------------------------------------------
const obstacles = [
  ...decode(fitting.cockpit, 'cockpit'),
  ...decode(mesh => fitting.cabinSilhouettes(mesh, true), 'cabin'),
  ...decode(fitting.tubWalls, 'tub'),
];
// The cabin floor itself is the shell's floor rule (the cage feet stand on it through their plates).
for (let i = obstacles.length - 1; i >= 0; i--) {
  const o = obstacles[i];
  if (o.type === 'tri' && o.p.every(p => Math.abs(p[1] + .291) < 1e-4)) obstacles.splice(i, 1);
}
for (const steer of [-1, -.5, 0, .5, 1]) for (const { shoulder, elbow, wrist } of fitting.arms(steer)) {
  obstacles.push({ type: 'capsule', a: shoulder, b: elbow, r: .05, label: `upper arm (steer ${steer})` },
    { type: 'capsule', a: elbow, b: wrist, r: .043, label: `forearm (steer ${steer})` });
}
const parts = [...cageSegments(true), ...cagePads().map(pad => ({ ...pad, member: pad.member + ' pad', hidden: false }))];

function survey() {
  const worst = new Map();
  const note = (member, kind, margin, where, what) => {
    const key = member + '|' + kind;
    if (!worst.has(key) || margin < worst.get(key).margin) worst.set(key, { member, kind, margin, where, what });
  };
  for (const part of parts) {
    const steps = Math.max(1, Math.ceil(len(sub(part.to, part.from)) / .005));
    for (let i = 0; i <= steps; i++) {
      const p = add(part.from, scale(sub(part.to, part.from), i / steps));
      note(part.member, 'shell', shellClearance(p) - part.radius, p, 'body shell');
      if (part.hidden) continue;
      for (const o of obstacles) {
        const margin = distance(p, o) - part.radius;
        if (margin < .05) note(part.member, 'parts', margin, p, o.label);
      }
    }
  }
  return [...worst.values()];
}

const report = survey();
if (process.argv.includes('--report')) {
  for (const r of report.sort((a, b) => a.margin - b.margin)) {
    console.log(`${(r.margin * 1000).toFixed(1).padStart(7)} mm  ${r.kind.padEnd(5)} ${r.member.padEnd(32)} ${r.what}  at ${r.where.map(v => v.toFixed(3)).join(', ')}`);
  }
}

test('cage stays inside the body shell with clearance', () => {
  const bad = report.filter(r => r.kind === 'shell' && r.margin < CLEAR);
  assert.deepEqual(bad.map(r => `${r.member}: ${(r.margin * 1000).toFixed(1)} mm at ${r.where.map(v => v.toFixed(3))}`), []);
});

test('cage clears seats, crew, dash, trims and the driver\'s arms at any steering angle', () => {
  const bad = report.filter(r => r.kind === 'parts' && r.margin < CLEAR);
  assert.deepEqual(bad.map(r => `${r.member} vs ${r.what}: ${(r.margin * 1000).toFixed(1)} mm at ${r.where.map(v => v.toFixed(3))}`), []);
});

test('driver sees the dials, the mirror and the road ahead past the cage', () => {
  const eye = fitting.eyePoint, blocked = [];
  const targets = [...fitting.dials.map(d => [d.x, d.y, d.z]), [.084, .691, .285]];
  for (let yaw = -15; yaw <= 15; yaw += 2.5) for (let pitch = -10; pitch <= 3; pitch += 2.6) {
    const a = yaw * Math.PI / 180, b = pitch * Math.PI / 180;
    targets.push(add(eye, scale([Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)], 1.3)));
  }
  for (const target of targets) for (const part of parts) {
    if (segmentSegment(eye, target, part.from, part.to) < part.radius) blocked.push(`${part.member} blocks ${target.map(v => v.toFixed(2))}`);
  }
  assert.deepEqual([...new Set(blocked)], []);
});
