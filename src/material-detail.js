// Four periodic surface samples share one sampler. Each tile carries diffuse
// variation, two slopes and dry roughness. Its repeated shoulders protect the
// first usable mip levels from filtering into the adjacent material.
export const DETAIL_SIZE = 256;
export const DETAIL_PAD = 24;
export const DETAIL_WIDTH = (DETAIL_SIZE + DETAIL_PAD * 2) * 4;
export const DETAIL_METRES = [1.28, 1.60, 1.36, 2.56];

const SIDE = DETAIL_SIZE;
const MASK = SIDE - 1;
const AREA = SIDE * SIDE;
const TWO_PI = Math.PI * 2;
const clamp = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));
const byte = n => Math.round(clamp(n) * 255);
const wrap = (x, y) => (y & MASK) * SIDE + (x & MASK);
const smooth = n => {
  const t = clamp(n);
  return t * t * (3 - 2 * t);
};

function seeded(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// Small overlapping pieces produce a distribution of shapes, shadows and
// slopes. A concrete pore has a concave lip, unlike a convex asphalt chip.
function deposit(height, tone, x, y, size, aspect, angle, relief, tint, angular) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const u = size * aspect, v = size;
  const extent = Math.ceil(Math.max(u, v)) + 2;
  for (let py = Math.floor(y) - extent; py <= y + extent; py++) {
    for (let px = Math.floor(x) - extent; px <= x + extent; px++) {
      const dx = px + 0.5 - x, dy = py + 0.5 - y;
      const a = (dx * c + dy * s) / u;
      const b = (dy * c - dx * s) / v;
      const outline = angular
        ? Math.max(Math.abs(a), Math.abs(b), Math.abs(a + b) * 0.75)
        : Math.hypot(a, b);
      if (outline > 1.1) continue;
      const t = 1 - smooth((outline - 0.26) / 0.84);
      const i = wrap(px, py);
      height[i] += relief * t;
      tone[i] += tint * t;
    }
  }
}

function surface(layer) {
  const height = new Float32Array(AREA);
  const tone = new Float32Array(AREA).fill(.5);
  const random = seeded([93541, 513720, 116903, 704351][layer]);
  const units = DETAIL_METRES[layer];

  if (layer === 1 || layer === 3) {
    for (let y = 0; y < SIDE; y++) {
      const v = y / SIDE * TWO_PI;
      for (let x = 0; x < SIDE; x++) {
        const u = x / SIDE * TWO_PI;
        // Flat-sawn timber leaves close fibers in cast cement. Slate bedding
        // is broader with shallow steps and slightly cooler dark troughs.
        const wood = Math.sin(v * 42 + .72 * Math.sin(u * 3 + v * 2)) *
          (.53 + .47 * Math.sin(v * 15 + .5 * Math.sin(u)));
        const seam = Math.sin(v * 9 + 1.18 * Math.sin(u) + .32 * Math.sin(u * 3 - v));
        const i = wrap(x, y);
        if (layer === 1) {
          tone[i] += wood * .085 + seam * .045;
          height[i] += wood * .00014 + seam * .00016;
        } else {
          const step = smooth((seam + .23) * 1.45) - .5;
          tone[i] += step * .22 + wood * .047;
          height[i] += step * .0019 + wood * .00031;
        }
      }
    }
  }

  const distributions = [
    { count: 2250, size: 1.45, spread: 2.75, aspect: .77, shape: true, relief: .0022, tint: .40 },
    { count: 980, size: .88, spread: 2.75, aspect: .72, shape: false, relief: -.0019, tint: -.42 },
    { count: 3600, size: .90, spread: 2.95, aspect: .81, shape: false, relief: .0010, tint: .23 },
    { count: 480, size: 1.22, spread: 4.25, aspect: 1.26, shape: true, relief: .0028, tint: .27 },
  ];
  const d = distributions[layer];
  for (let i = 0; i < d.count; i++) {
    const x = random() * SIDE, y = random() * SIDE;
    const radial = d.size + d.spread * random() ** 2.6;
    const tint = layer === 1 ? .35 + .60 * random() : random() * 1.55 - .46;
    deposit(height, tone, x, y, radial, d.aspect + random() * .51, random() * TWO_PI,
      d.relief * (.33 + .73 * random()), d.tint * tint, d.shape);
  }

  let mean = 0;
  for (const value of tone) mean += value;
  mean /= AREA;
  const field = new Uint8Array(AREA * 4);
  const metreSlope = SIDE / (2 * units);
  const dryRoughness = [.81, .73, .90, .65][layer];
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const i = wrap(x, y);
      const dx = (height[wrap(x + 1, y)] - height[wrap(x - 1, y)]) * metreSlope;
      const dy = (height[wrap(x, y + 1)] - height[wrap(x, y - 1)]) * metreSlope;
      field[i * 4] = byte(.5 + tone[i] - mean);
      field[i * 4 + 1] = byte(.5 + dx * .5);
      field[i * 4 + 2] = byte(.5 + dy * .5);
      field[i * 4 + 3] = byte(dryRoughness - (tone[i] - mean) * .29 + Math.hypot(dx, dy) * .095);
    }
  }
  return field;
}

export function createMaterialDetail(gl) {
  if (typeof gl.TEXTURE2 !== 'number' || typeof gl.LINEAR_MIPMAP_LINEAR !== 'number') return null;

  const strip = SIDE + 2 * DETAIL_PAD;
  const pixels = new Uint8Array(DETAIL_WIDTH * SIDE * 4);
  for (let layer = 0; layer < 4; layer++) {
    const tile = surface(layer);
    for (let y = 0; y < SIDE; y++) {
      for (let x = 0; x < strip; x++) {
        const from = wrap(x - DETAIL_PAD, y) * 4;
        const to = (y * DETAIL_WIDTH + strip * layer + x) * 4;
        pixels[to] = tile[from];
        pixels[to + 1] = tile[from + 1];
        pixels[to + 2] = tile[from + 2];
        pixels[to + 3] = tile[from + 3];
      }
    }
  }

  const texture = gl.createTexture();
  if (!texture) return null;
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, DETAIL_WIDTH, SIDE,
    0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  const anisotropic = gl.getExtension('EXT_texture_filter_anisotropic');
  if (anisotropic) {
    gl.texParameterf(gl.TEXTURE_2D, anisotropic.TEXTURE_MAX_ANISOTROPY_EXT,
      Math.min(4, gl.getParameter(anisotropic.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  }
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.activeTexture(gl.TEXTURE0);
  return texture;
}
