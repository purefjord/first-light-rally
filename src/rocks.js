// Rocks (M4b): outcrops set into the steep cuts and faces, and boulders on
// scree. Each rock is an icosphere roughened by noise and chiselled by a few
// random planes, which gives the flat fracture faces of real gneiss blocks.
// Geometry only; the stone material (MAT.STONE) adds tone, strata and snow.

const ICOSAHEDRON = (() => {
  const t = (1 + Math.sqrt(5)) / 2;
  const v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(p => { const l = Math.hypot(...p); return p.map(c => c / l); });
  const f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6],
    [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  return { v, f };
})();

const SPHERES = [];
function sphere(level) {
  if (SPHERES[level]) return SPHERES[level];
  let { v, f } = ICOSAHEDRON;
  v = v.map(p => p.slice());
  for (let l = 0; l < level; l++) {
    const cache = new Map();
    const middle = (a, b) => {
      const id = a < b ? a * 65536 + b : b * 65536 + a;
      if (!cache.has(id)) {
        const p = v[a].map((c, i) => c + v[b][i]);
        const len = Math.hypot(...p);
        v.push(p.map(c => c / len));
        cache.set(id, v.length - 1);
      }
      return cache.get(id);
    };
    const next = [];
    for (const [a, b, c] of f) {
      const ab = middle(a, b), bc = middle(b, c), ca = middle(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    f = next;
  }
  return (SPHERES[level] = { v, f });
}

function lattice(x, y, z) {
  const h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647);
  return ((Math.imul(h ^ (h >>> 13), 1274126177) >>> 8) / 8388608) - 1;
}
function noise3(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const s = t => t * t * (3 - 2 * t);
  const u = s(fx), w = s(fy), q = s(fz);
  const lerp = (a, b, t) => a + (b - a) * t;
  const plane = dz => lerp(
    lerp(lattice(ix, iy, iz + dz), lattice(ix + 1, iy, iz + dz), u),
    lerp(lattice(ix, iy + 1, iz + dz), lattice(ix + 1, iy + 1, iz + dz), u), w);
  return lerp(plane(0), plane(1), q);
}

// center: world position; axes: three orthonormal world vectors; size: radii
// along them; tone: [r, g, b] colour; level: 1 (far) or 2 (near).
export function rock(mesh, material, center, axes, size, tone, random, level = 2) {
  const { v, f } = sphere(level);
  const seed = random() * 100;
  // Chisel planes: points beyond a plane are pushed back onto it.
  const cuts = Array.from({ length: 6 + Math.floor(random() * 5) }, () => {
    const n = [random() - 0.5, random() - 0.5, random() - 0.5];
    const l = Math.hypot(...n) || 1;
    return { n: n.map(c => c / l), d: 0.5 + random() * 0.32 };
  });
  const local = v.map(p => {
    let r = 1 + 0.22 * noise3(p[0] * 1.7 + seed, p[1] * 1.7, p[2] * 1.7) +
      0.08 * noise3(p[0] * 4.3, p[1] * 4.3 + seed, p[2] * 4.3);
    let q = p.map(c => c * r);
    for (const { n, d } of cuts) {
      const k = q[0] * n[0] + q[1] * n[1] + q[2] * n[2];
      if (k > d) q = q.map((c, i) => c - n[i] * (k - d));
    }
    return q;
  });
  const world = local.map(q => [0, 1, 2].map(i =>
    center[i] + axes[0][i] * q[0] * size[0] + axes[1][i] * q[1] * size[1] + axes[2][i] * q[2] * size[2]));
  // Crease-angle normals: each corner averages only the faces around its
  // vertex that bend less than ~35 degrees, so fracture edges stay sharp.
  const faceNormals = f.map(([a, b, c]) => {
    const e1 = world[b].map((x, i) => x - world[a][i]), e2 = world[c].map((x, i) => x - world[a][i]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const l = Math.hypot(...n) || 1;
    return n.map(c => c / l);
  });
  const around = world.map(() => []);
  f.forEach((face, i) => face.forEach(v => around[v].push(i)));
  f.forEach((face, i) => {
    const own = faceNormals[i];
    const corner = face.map(v => {
      const sum = [0, 0, 0];
      for (const j of around[v]) {
        const n = faceNormals[j];
        if (n[0] * own[0] + n[1] * own[1] + n[2] * own[2] > 0.82) for (let k = 0; k < 3; k++) sum[k] += n[k];
      }
      const l = Math.hypot(...sum) || 1;
      return sum.map(c => c / l);
    });
    mesh.triangle(world[face[0]], world[face[1]], world[face[2]], tone, material, corner);
  });
}
