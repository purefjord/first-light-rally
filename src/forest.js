// Treeline vegetation (M4). At 1,850-2,250 m the forest breaks up: groups of
// spruce and Swiss stone pine, stunted and wind-flagged higher up, then only
// dwarf mountain pine (Pinus mugo) half buried in the snow.
//
// Trees are built from branch "cards": quads that carry a needle spray painted
// at load into a small mipmapped atlas (no image assets). The cards are alpha
// tested with a hashed threshold that TAA resolves into soft needle edges.
// Vertex colour carries (atlas u, atlas v, shade, snow).

export const SPRAY_UNIT = 18;
const SPRAY_SIZE = 512;   // per tile; the atlas holds four tiles side by side

// Wind arrives from this horizontal direction (the snow-scoured side in the
// terrain material); branches facing it are short, the crown flags leeward.
const WIND = [0.774, 0.633];

const fullscreen = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

// Tile 0: a spruce branch spray, trunk at u=0, tip at u=1, centred on v=0.5.
// Tile 1: a stone-pine branch end with long needles in brush-like tufts.
// Tiles 2, 3: spruce and stone-pine silhouettes for distant trees.
// R coverage, G self-shadowing (inner needles dark), B per-twig brightness.
const sprayFragment = `#version 300 es
precision highp float;
out vec4 spray;
float hash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
float segment(vec2 p, vec2 a, vec2 b, out float along) {
  vec2 ab = b - a;
  along = clamp(dot(p - a, ab) / dot(ab, ab), 0.0, 1.0);
  return length(p - a - ab * along);
}
// Needles around a twig: dense near it, a fringe of fine strokes outside.
void twig(vec2 p, vec2 a, vec2 b, float radius, float id, inout vec4 best) {
  float along;
  float d = segment(p, a, b, along);
  if (d > radius * 1.6) return;
  vec2 dir = normalize(b - a);
  vec2 rel = p - a;
  float side = sign(dir.x * rel.y - dir.y * rel.x);
  // Needles slant forward along the twig.
  float strokes = 0.5 + 0.5 * sin((dot(rel, dir) * 0.8 + side * d) * 210.0 + id * 7.0);
  float r = radius * (1.0 - 0.55 * along * along);
  float body = 1.0 - smoothstep(r * 0.45, r, d);
  float fringe = (1.0 - smoothstep(r, r * 1.5, d)) * smoothstep(0.35, 0.8, strokes);
  float cover = max(body * (0.75 + 0.25 * strokes), fringe);
  if (cover > best.r) best = vec4(cover, 0.45 + 0.55 * clamp(d / r, 0.0, 1.0), 0.7 + 0.3 * hash(id), 1.0);
}
void main() {
  vec2 pixel = gl_FragCoord.xy / float(${SPRAY_SIZE});
  int tile = int(pixel.x);
  bool pine = tile == 1;
  vec2 p = vec2(fract(pixel.x), pixel.y);
  vec4 best = vec4(0.0, 1.0, 1.0, 1.0);
  if (tile >= 2) {
    // Whole-tree silhouettes for distant trees (x across, y up), drawn on two
    // crossed upright cards. B marks snow on the top of each tier.
    float x = abs(p.x - 0.5), y = p.y;
    float trunk = (1.0 - smoothstep(0.012, 0.02, x)) * step(y, 0.3);
    float cover = 0.0, tierTop = 0.0;
    if (tile == 2) {
      // Spruce: narrow cone of drooping tiers, ragged at the tips.
      float tiers = y * 15.0;
      float phase = fract(tiers);
      float row = floor(tiers);
      float width = 0.47 * pow(max(0.0, 1.0 - y), 0.95) * (0.8 + 0.25 * hash(row)) * (0.55 + 0.45 * phase);
      float rag = 0.85 + 0.15 * sin(y * 173.0 + x * 61.0) * sin(x * 97.0 + row);
      // Tier tips droop: the edge falls with distance from the axis.
      float edge = width * rag;
      cover = (1.0 - smoothstep(edge * 0.85, edge, x)) * step(0.025, y) * step(y, 0.995);
      tierTop = smoothstep(0.75, 0.98, phase) * (0.5 + 0.5 * hash(row + 9.0));
    } else {
      // Stone pine: rounded, clumpy crown on a visible bole.
      for (int c = 0; c < 9; c++) {
        float id = float(c) + 70.0;
        vec2 centre = vec2(0.5 + (hash(id) - 0.5) * 0.48, 0.42 + 0.45 * hash(id + 1.0));
        float radius = 0.13 + 0.09 * hash(id + 2.0);
        vec2 rel = vec2(p.x, y) - centre;
        float angle = atan(rel.y, rel.x);
        float edge = radius * (0.85 + 0.15 * sin(angle * 9.0 + id));
        float clump = 1.0 - smoothstep(edge * 0.8, edge, length(rel));
        if (clump > cover) {
          cover = clump;
          tierTop = smoothstep(0.2, 0.9, rel.y / radius);
        }
      }
    }
    // Needle texture lives in the shading, not the coverage: modulated coverage turns into
    // hatching under the hashed alpha test when a near tree's core card is seen up close.
    float shadeIn = (0.5 + 0.5 * smoothstep(0.0, 0.3, x) * smoothstep(0.0, 0.6, y))
      * (0.86 + 0.14 * sin(x * 150.0 + y * 210.0));
    best = vec4(max(cover, trunk), mix(shadeIn, 0.3, trunk), 0.45 + 0.7 * tierTop, 1.0);
  } else if (!pine) {
    // A dense frond of needles, ragged at the edge: spruce boughs are solid
    // masses from below and from the side, not open twig skeletons.
    float frond = 0.46 * sin(3.14159 * pow(clamp(p.x, 0.0, 1.0), 0.7));
    float across = abs(p.y - mix(0.5, 0.53, p.x)) / max(frond, 1e-3);
    float ragged = 0.5 + 0.5 * sin(p.x * 61.0 + hash(floor(p.x * 15.0)) * 6.0) * sin(p.y * 47.0);
    float mass = (1.0 - smoothstep(0.62 + 0.25 * ragged, 0.95, across)) * step(0.03, p.x);
    float needleGrain = 0.5 + 0.5 * sin((p.x * 0.7 + abs(p.y - 0.5)) * 260.0);
    best = vec4(mass * (0.72 + 0.28 * needleGrain), 0.55 + 0.45 * smoothstep(0.2, 0.95, across), 0.85, 1.0);
    // Main twig with secondary twigs swept forward at ~50 degrees.
    vec2 a = vec2(0.02, 0.5), b = vec2(0.97, 0.5 + 0.03);
    twig(p, a, b, 0.055, 0.0, best);
    for (int i = 0; i < 16; i++) {
      float x = 0.06 + float(i) * 0.056;
      float envelope = 0.46 * sin(3.14159 * pow(x, 0.7));
      for (int s = -1; s <= 1; s += 2) {
        float id = float(i * 2 + (s + 1) / 2) + 1.0;
        float len = envelope * (0.85 + 0.35 * hash(id));
        vec2 root = vec2(x, mix(0.5, 0.53, x));
        vec2 tip = root + vec2(len * 0.62, float(s) * len * 0.78);
        twig(p, root, tip, 0.048, id, best);
      }
    }
  } else {
    // Stone-pine branch end: a bare twig carrying brush-like tufts. Short side twigs end in
    // fascicles of long needles (5-9 cm) fanned forward over a cone, tapering to their tips,
    // with sky between them; dense only at the core of each brush.
    vec2 a = vec2(0.0, 0.5), b = vec2(0.62, 0.52);
    float along;
    float d = segment(p, a, b, along);
    float wood = 1.0 - smoothstep(0.008, 0.014, d);
    if (wood > best.r) best = vec4(wood, 0.35, 0.55, 1.0);
    for (int t = 0; t < 9; t++) {
      float id = float(t) + 40.0;
      vec2 centre = mix(vec2(0.40, 0.51), vec2(0.86, 0.53), float(t) / 8.0)
        + (vec2(hash(id), hash(id + 3.0)) - 0.5) * vec2(0.10, 0.30);
      float twigAlong;
      float dt = segment(p, vec2(centre.x - 0.07, mix(0.5, 0.52, centre.x - 0.07)), centre, twigAlong);
      float twigWood = 1.0 - smoothstep(0.004, 0.008, dt);
      if (twigWood > best.r) best = vec4(twigWood, 0.4, 0.55, 1.0);
      float reach = 0.12 + 0.07 * hash(id + 7.0);
      vec2 rel = p - centre;
      float r = length(rel);
      if (r > reach || r < 1e-4) continue;
      // Needles curve up a little as they leave the twig; the brush points forward.
      float angle = atan(rel.y, rel.x) - r * 1.4;
      float aim = (hash(id + 5.0) - 0.5) * 0.7 + (centre.y - 0.52) * 2.0;
      float fan = 1.0 - smoothstep(1.0, 1.75, abs(angle - aim));
      float k = angle * 30.0 + id * 2.3;
      float needle = floor(k);
      float len = reach * (0.5 + 0.5 * hash(needle * 1.37 + id * 7.0));
      float offAxis = abs(fract(k) - 0.5) / 30.0 * r;
      float thickness = 0.0026 * (1.0 - 0.65 * r / len);
      float stroke = (1.0 - smoothstep(thickness, thickness + 0.0018, offAxis)) * (1.0 - smoothstep(len * 0.9, len, r));
      float core = 1.0 - smoothstep(0.012, 0.028, r);
      float cover = max(stroke, core) * fan;
      if (cover > best.r) best = vec4(cover, 0.45 + 0.55 * r / reach, 0.75 + 0.25 * hash(id + needle * 0.1), 1.0);
    }
  }
  spray = best;
}
`;

export function bakeSprays(gl, program) {
  const width = SPRAY_SIZE * 4, height = SPRAY_SIZE;
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + SPRAY_UNIT);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const buffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  const shader = program(gl, fullscreen, sprayFragment, []);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  gl.viewport(0, 0, width, height);
  gl.useProgram(shader.program);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.enable(gl.DEPTH_TEST);
  gl.bindVertexArray(null);
  gl.deleteVertexArray(vao);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(buffer);
  gl.deleteProgram(shader.program);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.activeTexture(gl.TEXTURE0);
  return tex;
}

// --- Geometry -------------------------------------------------------------

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = a => scale(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));

// One branch card: from origin along 'axis' (unit) for 'length', 'width' wide
// across 'side' (unit). 'centre' is the crown axis point used for the soft,
// volumetric normals that make a crown read as one mass of needles.
function card(mesh, material, origin, axis, side, length, width, tile, shade, snow, centre, tipDrop = 0) {
  const half = scale(side, width / 2);
  const tip = add(add(origin, scale(axis, length)), [0, -tipDrop, 0]);
  const root = add(origin, scale(axis, length * 0.04));
  const corners = [add(root, scale(half, -0.35)), add(root, scale(half, 0.35)), add(tip, half), add(tip, scale(half, -1))];
  const uv = [[0, 0], [0, 1], [1, 1], [1, 0]];
  const face = normalize(cross(axis, side));
  const up = Math.abs(face[1]);
  const normals = corners.map(c => {
    const out = normalize([c[0] - centre[0], (c[1] - centre[1]) * 0.6 + 0.35, c[2] - centre[2]]);
    return normalize(add(out, [0, 0.25, 0]));
  });
  const colors = uv.map(([u, v]) => [tile * 0.25 + u * 0.25, v, shade, snow * up]);
  mesh.quad(corners[0], corners[1], corners[2], corners[3], colors, material, normals);
}

// Distant tree: two crossed upright cards carrying a whole-tree silhouette.
// Crossed upright cards carrying a whole-tree silhouette: the far LOD on its
// own (2 cards + a crown card), and the core of near trees (3 cards), which
// closes the gaps between whorls so the branch cards never read as sheets.
function standing(mesh, material, site, tile, width, random, core = false) {
  const { x, y, z, height: H, snow } = site;
  const turn = random() * Math.PI;
  const count = core ? 3 : 2;
  for (let k = 0; k < count; k++) {
    const a = turn + k * Math.PI / count;
    const side = [Math.cos(a) * width / 2, 0, Math.sin(a) * width / 2];
    const corners = [[x - side[0], y - 0.3, z - side[2]], [x + side[0], y - 0.3, z + side[2]],
      [x + side[0], y + H, z + side[2]], [x - side[0], y + H, z - side[2]]];
    const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const normals = corners.map(c => normalize([c[0] - x, 0.5 * width, c[2] - z]));
    // A near tree's core is the shaded inside of the crown, not a lit outer surface.
    const colors = uv.map(([u, v]) => [tile * 0.25 + u * 0.25, v, (core ? 0.45 : 0.8) + 0.2 * random(), snow * (core ? 0.2 : 0.5)]);
    mesh.quad(corners[0], corners[1], corners[2], corners[3], colors, material, normals);
  }
  if (core) return;
  // Seen from above the crossed cards are lines: a horizontal crown of pine
  // clumps (tile 3, upper half) keeps the tree a dark spot on the snow.
  const r = width * 0.42, h = y + H * 0.38;
  const crown = [[x - r, h, z - r], [x + r, h, z - r], [x + r, h, z + r], [x - r, h, z + r]];
  const uv = [[0.12, 0.45], [0.88, 0.45], [0.88, 0.95], [0.12, 0.95]];
  mesh.quad(crown[0], crown[3], crown[2], crown[1],
    [0, 3, 2, 1].map(i => [0.75 + uv[i][0] * 0.25, uv[i][1], 0.7, snow * 0.15]), material,
    crown.map(() => [0, 1, 0]));
}

function trunk(mesh, bark, base, height, radius, lean, sides) {
  const ring = (h, r) => Array.from({ length: sides }, (_, i) => {
    const a = i * Math.PI * 2 / sides;
    return [base[0] + lean[0] * h * h + Math.cos(a) * r, base[1] + h, base[2] + lean[1] * h * h + Math.sin(a) * r];
  });
  const levels = [0, 0.35, 0.7, 1];
  for (let l = 0; l < levels.length - 1; l++) {
    const lo = ring(height * levels[l], radius * (1 - levels[l] * 0.85));
    const hi = ring(height * levels[l + 1], radius * (1 - levels[l + 1] * 0.85));
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      mesh.quad(lo[i], lo[j], hi[j], hi[i], bark, 4);
    }
  }
}

// Norway spruce: narrow cone, drooping lower boughs, short on the windward side.
// detail: 1 near, 0 far (fewer whorls, single cards).
function spruce(wood, mesh, material, site, random, detail) {
  const { x, y, z, height: H, flag, snow } = site;
  if (detail < 0.5) return standing(mesh, material, site, 2, H * 0.5 * (1 - 0.2 * flag), random);
  const lean = [(random() - 0.5) * 0.02 - WIND[0] * flag * 0.03, (random() - 0.5) * 0.02 - WIND[1] * flag * 0.03];
  const radius = H * (0.2 + random() * 0.07) * (1 - 0.25 * flag);
  const crownBase = H * (0.04 + random() * 0.12);
  trunk(wood, [0.16, 0.12, 0.09], [x, y - 0.3, z], H * 0.8, H * 0.018 + 0.04, lean, detail > 0.5 ? 6 : 4);
  const step = Math.max(0.28, H / (detail > 0.5 ? 26 : 11));
  const perWhorl = detail > 0.5 ? 7 : 4;
  let turn = random() * 6.28;
  for (let h = crownBase; h < H * 0.78; h += step * (0.8 + 0.4 * random())) {
    const t = (h - crownBase) / (H - crownBase);
    const at = [x + lean[0] * h * h / H, y + h, z + lean[1] * h * h / H];
    const reach = radius * Math.pow(1 - t, 1.2) * (0.85 + 0.3 * random()) + 0.15;
    turn += 2.39996;
    for (let b = 0; b < perWhorl; b++) {
      const a = turn + b * Math.PI * 2 / perWhorl + (random() - 0.5) * 0.5;
      const dir = [Math.cos(a), 0, Math.sin(a)];
      const windward = Math.max(0, dir[0] * WIND[0] + dir[2] * WIND[1]);
      const length = reach * (1 - flag * 0.75 * windward) * (0.8 + 0.35 * random());
      if (length < 0.2) continue;
      // Lower boughs hang, upper ones sweep up toward the leader.
      const pitch = (-0.32 + 0.62 * t) + (random() - 0.5) * 0.15;
      const axis = normalize([dir[0] * Math.cos(pitch), Math.sin(pitch), dir[2] * Math.cos(pitch)]);
      const flat = normalize(cross([0, 1, 0], axis));
      const shade = (0.55 + 0.45 * t) * (0.85 + 0.3 * random());
      const lying = snow * (1.15 - 0.6 * t);
      const droop = length * (0.12 + 0.18 * (1 - t));
      if (detail > 0.5) {
        // Two cards in a shallow V give the bough thickness from any side.
        for (const roll of [-0.5, 0.5]) {
          const side = normalize(add(scale(flat, Math.cos(roll)), scale(cross(axis, flat), Math.sin(roll))));
          card(mesh, material, at, axis, side, length, length * 0.58, 0, shade, lying, at, droop);
        }
      } else {
        card(mesh, material, at, axis, flat, length, length * 0.7, 0, shade, lying, at, droop);
      }
    }
  }
  standing(mesh, material, site, 2, radius * 1.7, random, true);
}

// Swiss stone pine: irregular, rounded crown of upturned branches ending in tufts.
function stonePine(wood, mesh, material, site, random, detail) {
  const { x, y, z, height: H, flag, snow } = site;
  if (detail < 0.5) return standing(mesh, material, site, 3, H * 0.62, random);
  const lean = [-WIND[0] * flag * 0.04, -WIND[1] * flag * 0.04];
  trunk(wood, [0.19, 0.15, 0.12], [x, y - 0.3, z], H * 0.9, H * 0.025 + 0.05, lean, detail > 0.5 ? 6 : 4);
  const radius = H * (0.22 + random() * 0.08);
  const crownBase = H * (0.15 + random() * 0.15);
  const step = Math.max(0.4, H / (detail > 0.5 ? 14 : 7));
  let turn = random() * 6.28;
  for (let h = crownBase; h < H * 0.95; h += step * (0.7 + 0.6 * random())) {
    const t = (h - crownBase) / (H - crownBase);
    const at = [x + lean[0] * h * h / H, y + h, z + lean[1] * h * h / H];
    // Rounded, columnar crown: widest in the middle, blunt top.
    const reach = radius * Math.sqrt(Math.max(0.05, Math.sin(Math.PI * Math.min(1, 0.15 + 0.9 * t)))) * (0.7 + 0.5 * random());
    const count = detail > 0.5 ? 6 : 4;
    turn += 2.39996;
    for (let b = 0; b < count; b++) {
      const a = turn + b * Math.PI * 2 / count + (random() - 0.5) * 0.7;
      const dir = [Math.cos(a), 0, Math.sin(a)];
      const windward = Math.max(0, dir[0] * WIND[0] + dir[2] * WIND[1]);
      const length = reach * (1 - flag * 0.7 * windward);
      if (length < 0.3) continue;
      const pitch = 0.25 + 0.35 * random();
      const axis = normalize([dir[0] * Math.cos(pitch), Math.sin(pitch), dir[2] * Math.cos(pitch)]);
      const flat = normalize(cross([0, 1, 0], axis));
      const shade = (0.6 + 0.4 * t) * (0.85 + 0.3 * random());
      // Two smaller tuft clusters along the branch: no single card is big
      // enough to read as a sheet.
      const rolls = detail > 0.5 ? [-0.95, 0.05, 1.05] : [0.2];
      for (const [from, size, twist] of [[0.25, 0.46, 0], [0.5, 0.48, 0.5], [0.72, 0.44, 1.1]]) {
        const tuft = add(at, scale(axis, length * from));
        for (const roll of rolls) {
          const r = roll + twist;
          const side = normalize(add(scale(flat, Math.cos(r)), scale(cross(axis, flat), Math.sin(r))));
          card(mesh, material, tuft, axis, side, length * size, length * size * 0.8, 1, shade, snow * 0.6, at, length * 0.03);
        }
      }
    }
  }
  standing(mesh, material, site, 3, radius * 1.15, random, true);
}

// Dwarf mountain pine: a low mound of stems creeping outward and up.
function mugo(wood, mesh, material, site, random) {
  const { x, y, z, height: H, snow } = site;
  const stems = 5 + Math.floor(random() * 5);
  const spread = H * (1.3 + random() * 0.8);
  for (let s = 0; s < stems; s++) {
    const a = random() * 6.28;
    const dir = [Math.cos(a), 0, Math.sin(a)];
    const pitch = 0.35 + random() * 0.45;
    const axis = normalize([dir[0] * Math.cos(pitch), Math.sin(pitch), dir[2] * Math.cos(pitch)]);
    const flat = normalize(cross([0, 1, 0], axis));
    const origin = [x + dir[0] * spread * 0.15, y - 0.25, z + dir[2] * spread * 0.15];
    const length = spread * (0.6 + 0.5 * random());
    for (const roll of [-0.6, 0.6]) {
      const side = normalize(add(scale(flat, Math.cos(roll)), scale(cross(axis, flat), Math.sin(roll))));
      card(mesh, material, origin, axis, side, length, length * 0.75, 1, 0.7 + 0.3 * random(), snow, [x, y, z], 0);
    }
  }
}

export function growTree(wood, mesh, material, site, random, detail) {
  if (site.kind === 'mugo') mugo(wood, mesh, material, site, random);
  else if (site.kind === 'pine') stonePine(wood, mesh, material, site, random, detail);
  else spruce(wood, mesh, material, site, random, detail);
}

// --- Shading (mesh fragment shader variant FOLIAGE, and the depth passes) --

// Hashed alpha test: compares coverage with interleaved gradient noise that
// changes every frame, so TAA integrates the needle edges into soft coverage.
// Mip levels average coverage away; the lod boost keeps distant crowns solid.
export const foliageAlphaGLSL = `
uniform sampler2D sprayMap;
uniform float alphaFrame;   // frame index (hashed), or -1 for a fixed 0.5 test
float foliageCoverage(vec2 uv) {
  vec2 size = vec2(textureSize(sprayMap, 0));
  vec2 du = dFdx(uv * size), dv = dFdy(uv * size);
  float lod = max(0.0, 0.5 * log2(max(dot(du, du), dot(dv, dv))));
  return texture(sprayMap, uv).r * (1.0 + 0.35 * lod);
}
bool foliageCut(vec2 uv) {
  float threshold = 0.5;
  if (alphaFrame >= 0.0) {
    vec2 p = gl_FragCoord.xy + alphaFrame * vec2(5.588238, 3.247);
    threshold = 0.15 + 0.7 * fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }
  return foliageCoverage(uv) < threshold;
}
`;

export const foliageDepthVertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=2) in vec4 color;
uniform mat4 mvp;
uniform mat4 model;
out vec2 sprayUV;
invariant gl_Position;
void main() {
  sprayUV = color.xy;
  gl_Position = mvp * (model * vec4(position, 1.0));
}
`;

export const foliageDepthFragment = `#version 300 es
precision highp float;
in vec2 sprayUV;
${foliageAlphaGLSL}
void main() {
  if (foliageCut(sprayUV)) discard;
}
`;

export const foliageUniforms = ['sprayMap', 'alphaFrame'];
