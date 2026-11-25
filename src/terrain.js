// GPU terrain (M3). The landscape is one heightfield baked at load:
//  1. base: the massif function (environment.js mountainHeight, ported to GLSL)
//     blended with an exact CPU corridor texture that holds the road cuts,
//     fills and shoulders, so the road stays exactly where physics expects;
//  2. erosion: octaves of slope-steered gully noise (after Clay John's
//     "eroded terrain noise") plus ridged crags on the high faces, masked
//     away from the road;
//  3. a min/max pyramid for culling and a CPU copy of the road area, so trees,
//     piers and fences stand on the baked ground.
// It is drawn as an instanced CDLOD quadtree with geomorphing (no cracks), and
// shaded per pixel by the mesh shader compiled with TERRAIN_MAP.

export const TERRAIN = { x: -2304, z: -2304, size: 6144, texels: 4097, texel: 1.5 };
export const TERRAIN_HEIGHT_UNIT = 16;
export const TERRAIN_FIELD_UNIT = 17;
const GRID = 64;              // quads per node side
const LEAF = 96;              // metres per leaf node: 1.5 m vertex spacing
const TOP = 6;                // root level: 96 * 2^6 = 6144 m
const LEAVES = 64;            // leaf nodes per side
const RANGE = 300;            // leaf LOD range; doubles per level
const READ = { x: -192, z: -192, size: 1344 };

const glslFloat = v => {
  const text = String(+v.toPrecision(9));
  return /[.e]/.test(text) ? text : text + '.0';
};

// Must stay in step with mountainHeight() in environment.js. The lattice hash
// uses 32-bit wrapping arithmetic in both, so the noise matches exactly.
function massifGLSL(summits) {
  const flat = summits.flat().map(glslFloat).join(', ');
  return `
const float SUMMITS[${summits.length * 8}] = float[${summits.length * 8}](${flat});
float massifCorner(int a, int b) {
  uint h = uint(a) * 374761393u + uint(b) * 668265263u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return float(h >> 8u) / 8388608.0 - 1.0;
}
float massifNoise(float x, float z) {
  float fx = floor(x), fz = floor(z);
  int ix = int(fx), iz = int(fz);
  float u = x - fx, v = z - fz;
  float tx = u * u * (3.0 - 2.0 * u), tz = v * v * (3.0 - 2.0 * v);
  return mix(mix(massifCorner(ix, iz), massifCorner(ix + 1, iz), tx),
    mix(massifCorner(ix, iz + 1), massifCorner(ix + 1, iz + 1), tx), tz);
}
float mountainHeight(float x, float z) {
  float displacedX = x + 51.0 * massifNoise(x * .0043, z * .0043 + 7.0);
  float displacedZ = z + 48.0 * massifNoise(x * .0043 - 9.0, z * .0043);
  float hills = 31.0 * massifNoise(x * .007, z * .007) + 8.8 * massifNoise(x * .025 - 5.0, z * .025 + 4.0);
  float h = max(-69.0, 245.0 - .37 * clamp(x, -450.0, 1050.0) - .059 * clamp(z, -530.0, 1560.0) + hills);
  for (int i = 0; i < ${summits.length}; i++) {
    int k = i * 8;
    float dx = displacedX - SUMMITS[k], dz = displacedZ - SUMMITS[k + 1];
    float extent = SUMMITS[k + 7];
    if (abs(dx) > extent || abs(dz) > extent) continue;
    float c = SUMMITS[k + 5], s = SUMMITS[k + 6];
    float a = (dx * c + dz * s) * SUMMITS[k + 3];
    float b = (dz * c - dx * s) * SUMMITS[k + 4] - .19 * a * a * sign(a);
    float distance = sqrt(a * a + b * b * (b < 0.0 ? 1.38 : .84));
    if (distance >= 1.0) continue;
    float bearing = a == 0.0 && b == 0.0 ? 0.0 : atan(b, a);
    float crest = pow(1.0 - distance, .80);
    float chute = .5 + .5 * sin(6.0 * bearing + 2.4 * distance);
    float rib = .5 + .5 * sin(11.0 * bearing - 4.1 * distance);
    float erosion = (.18 * chute * chute * chute + .055 * rib * rib) * smoothstep(.045, .64, distance);
    h = max(h, -19.0 + SUMMITS[k + 2] * crest * (1.0 - erosion));
  }
  float fracture = 26.0 * massifNoise(x * .024 + z * .008, z * .013 - x * .009) +
    13.0 * massifNoise(x * .049, z * .041) + 6.0 * massifNoise(x * .11 + 4.0, z * .086);
  float natural = h + fracture * (.24 + .76 * smoothstep(90.0, 460.0, h));
  float shoulder = length(vec2((x - 500.0 + (z - 903.0) * .25) / 101.0, (z - 905.0) / 171.0));
  float ledge = length(vec2((x - 457.0 + (z - 1026.0) * .28) / 125.0, (z - 1026.0) / 239.0));
  float rawSpur = 237.0 - 215.0 * smoothstep(.05, 1.18, shoulder) + 6.4 * massifNoise(x * .031, z * .023);
  float strata = .5 + .5 * sin((rawSpur + x * .26 - z * .17) * .23 + z * .007);
  float breakage = 26.0 * massifNoise(x * .042 + z * .01, z * .023) +
    11.0 * massifNoise(x * .069 - z * .027, z * .064 + x * .02) +
    7.0 * massifNoise(x * .12 + z * .013, z * .119) + 15.0 * (smoothstep(.18, .82, strata) - .5);
  float face = smoothstep(.14, .57, shoulder) * (1.0 - smoothstep(.90, 1.19, shoulder));
  float spur = rawSpur + breakage * face;
  float flank = 193.0 - 166.0 * smoothstep(.09, 1.12, ledge) + 14.0 * massifNoise(x * .037, z * .026);
  return max(max(natural, mix(natural, spur, 1.0 - smoothstep(.81, 1.17, shoulder))),
    mix(natural, flank, 1.0 - smoothstep(.72, 1.12, ledge)));
}
`;
}

const fullscreen = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const bakeHeader = `#version 300 es
precision highp float;
precision highp int;
uniform vec4 terrainFrame;
uniform sampler2D corridorMap;
uniform vec4 corridorFrame;
// (cut height, weight of the cut, erosion allowance, unused)
vec4 corridor(vec2 xz) {
  vec2 t = (xz - corridorFrame.xy) / corridorFrame.z;
  if (any(lessThan(t, vec2(0.0))) || any(greaterThan(t, vec2(corridorFrame.w - 1.0)))) return vec4(0.0, 0.0, 1.0, 0.0);
  return textureLod(corridorMap, (t + 0.5) / corridorFrame.w, 0.0);
}
vec2 lattice() { return terrainFrame.xy + floor(gl_FragCoord.xy) * terrainFrame.z; }
`;

const baseFragment = summits => `${bakeHeader}
${massifGLSL(summits)}
out vec4 height;
void main() {
  vec2 xz = lattice();
  vec4 cut = corridor(xz);
  height = vec4(mix(mountainHeight(xz.x, xz.y), cut.r, cut.g), 0.0, 0.0, 1.0);
}
`;

const erosionFragment = `${bakeHeader}
uniform sampler2D baseMap;
layout(location=0) out vec4 height;
layout(location=1) out vec4 fields;

vec2 cellHash(vec2 c) {
  uvec2 q = uvec2(ivec2(c)) * uvec2(1597334673u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334673u;
  return vec2(uvec2(n, n * 48271u) >> 8u) / 16777216.0 * 2.0 - 1.0;
}
float valueNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(cellHash(i).x, cellHash(i + vec2(1, 0)).x, f.x),
    mix(cellHash(i + vec2(0, 1)).x, cellHash(i + vec2(1, 1)).x, f.x), f.y);
}
// Stripes running along 'dir' through jittered cells, gaussian-blended.
// Returns the value and its derivative in cell units (without the 2 pi).
vec3 gullies(vec2 p, vec2 dir) {
  vec2 ip = floor(p), fp = fract(p);
  vec3 sum = vec3(0.0);
  float weight = 0.0;
  for (int j = -2; j <= 1; j++) {
    for (int i = -2; i <= 1; i++) {
      vec2 o = vec2(i, j);
      vec2 pp = fp + o - cellHash(ip - o) * 0.5;
      float w = exp(-2.0 * dot(pp, pp));
      float phase = dot(pp, dir) * 6.2831853;
      sum += vec3(cos(phase), -sin(phase) * dir) * w;
      weight += w;
    }
  }
  return sum / weight;
}
float baseAt(vec2 xz, float lod) {
  return textureLod(baseMap, ((xz - terrainFrame.xy) / terrainFrame.z + 0.5) / terrainFrame.w, lod).r;
}
void main() {
  vec2 xz = lattice();
  float base = texelFetch(baseMap, ivec2(gl_FragCoord.xy), 0).r;
  // Gullies follow the 12 m-scale fall line, not every bump on it.
  const float E = 12.0;
  vec2 grad = vec2(baseAt(xz + vec2(E, 0.0), 3.0) - baseAt(xz - vec2(E, 0.0), 3.0),
    baseAt(xz + vec2(0.0, E), 3.0) - baseAt(xz - vec2(0.0, E), 3.0)) / (2.0 * E);
  float allowance = corridor(xz).b;
  float slope = length(grad);
  // Valley floors: drifted snow fills the dunes of the massif noise. Flatness
  // is judged at 48 m, where the dunes average out but real slopes do not.
  const float F = 48.0;
  float wide = length(vec2(baseAt(xz + vec2(F, 0.0), 5.0) - baseAt(xz - vec2(F, 0.0), 5.0),
    baseAt(xz + vec2(0.0, F), 5.0) - baseAt(xz - vec2(0.0, F), 5.0))) / (2.0 * F);
  float floorFill = (1.0 - smoothstep(0.05, 0.20, wide)) * allowance;
  base = mix(base, baseAt(xz, 4.5), floorFill * 0.85);
  float strength = smoothstep(0.12, 0.75, slope) * allowance * (1.0 - floorFill);
  float amplitude = 30.0 * strength * (0.55 + 0.45 * smoothstep(40.0, 420.0, base));
  float sum = 0.0, a = 1.0, cell = 150.0;
  vec2 steer = grad;
  for (int i = 0; i < 5; i++) {
    float s = length(steer);
    vec2 dir = vec2(steer.y, -steer.x) / max(s, 0.3);
    vec3 g = gullies(xz / cell, dir);
    sum += g.x * a;
    // Earlier octaves bend the fall line of later ones: dendritic branching.
    steer += g.yz * (6.2831853 * a * amplitude / cell) * 0.35;
    a *= 0.5;
    cell *= 0.5;
  }
  float ridge = clamp(sum / 1.4, -1.0, 1.0);
  // Gullies cut deeper than ridges stand proud.
  float carve = amplitude * (sum * 0.5 - 0.28 - 0.18 * max(0.0, -ridge));
  // A gully cannot cut below the ground it drains to: near a slope's foot the
  // drop over the next 40 m runs out, and the gully ends in a fan.
  vec2 downhill = -grad / max(slope, 1e-4);
  float drop = max(0.0, base - baseAt(xz + downhill * 40.0, 2.0));
  carve = clamp(carve, -0.55 * drop, 0.30 * drop);
  // Frost-shattered crags on the high faces.
  vec2 q = xz / 46.0;
  float crag = 0.0, ca = 1.0;
  for (int i = 0; i < 3; i++) {
    crag += (1.0 - abs(valueNoise(q))) * ca;
    q = mat2(1.6, 1.2, -1.2, 1.6) * q + 3.7;
    ca *= 0.5;
  }
  float high = smoothstep(220.0, 640.0, base) * smoothstep(0.35, 0.9, slope) * allowance;
  height = vec4(base + carve + high * 11.0 * (crag - 1.1), 0.0, 0.0, 1.0);
  fields = vec4(ridge * 0.5 + 0.5, strength, high * clamp(crag / 1.75, 0.0, 1.0), 1.0);
}
`;

const minmaxFragment = `#version 300 es
precision highp float;
uniform sampler2D heightMap;
out vec4 result;
void main() {
  ivec2 origin = ivec2(gl_FragCoord.xy) * ${LEAF / TERRAIN.texel};
  float lo = 1e9, hi = -1e9;
  for (int j = 0; j <= ${LEAF / TERRAIN.texel}; j++) {
    for (int i = 0; i <= ${LEAF / TERRAIN.texel}; i++) {
      float h = texelFetch(heightMap, origin + ivec2(i, j), 0).r;
      lo = min(lo, h);
      hi = max(hi, h);
    }
  }
  result = vec4(lo, hi, 0.0, 1.0);
}
`;

const copyFragment = `#version 300 es
precision highp float;
uniform sampler2D heightMap;
uniform ivec2 offset;
out vec4 result;
void main() {
  result = vec4(texelFetch(heightMap, offset + ivec2(gl_FragCoord.xy), 0).r, 0.0, 0.0, 1.0);
}
`;

// Shared by the colour, depth, shadow and probe vertex shaders so that every
// pass places the same vertex at bit-identical positions.
const vertexChunk = `
layout(location=0) in vec2 grid;
layout(location=4) in vec4 node;   // origin x, origin z, size, level
uniform sampler2D heightMap;
uniform vec4 terrainFrame;         // origin x, origin z, texel metres, texels
uniform vec4 terrainMorph;         // morph eye xyz, leaf range
float terrainSample(vec2 xz) {
  return textureLod(heightMap, ((xz - terrainFrame.xy) / terrainFrame.z + 0.5) / terrainFrame.w, 0.0).r;
}
vec3 terrainPoint(out float spacing) {
  spacing = node.z / ${GRID}.0;
  vec2 xz = node.xy + grid * spacing;
  float d = distance(terrainMorph.xyz, vec3(xz.x, terrainSample(xz), xz.y));
  float end = terrainMorph.w * exp2(node.w);
  float morph = node.w > ${TOP - 0.5} ? 0.0 : clamp((d - end * 0.7) / (end * 0.3), 0.0, 1.0);
  xz -= mod(grid, 2.0) * spacing * morph;
  return vec3(xz.x, terrainSample(xz), xz.y);
}
`;

export const terrainVertex = `#version 300 es
precision highp float;
${vertexChunk}
uniform mat4 mvp;
uniform mat4 unjittered;
uniform mat4 previous;
#ifdef USE_SHADOWS
uniform mat4 lightMvp;
out vec3 sunlightUV;
#endif
out vec3 world;
out vec3 norm;
out vec3 local;
out vec4 tint;
out vec4 currentClip;
out vec4 previousClip;
flat out int mat;
flat out float vehicle;
invariant gl_Position;
void main() {
  float spacing;
  world = terrainPoint(spacing);
  local = world;
  vec2 xz = world.xz;
  norm = normalize(vec3(terrainSample(xz - vec2(spacing, 0.0)) - terrainSample(xz + vec2(spacing, 0.0)),
    2.0 * spacing, terrainSample(xz - vec2(0.0, spacing)) - terrainSample(xz + vec2(0.0, spacing))));
  tint = vec4(1.0);
  mat = 14;
  vehicle = 0.0;
  vec4 point = vec4(world, 1.0);
  gl_Position = mvp * point;
  currentClip = unjittered * point;
  previousClip = previous * point;
#ifdef USE_SHADOWS
  sunlightUV = (lightMvp * point).xyz * 0.5 + 0.50;
#endif
}
`;

export const terrainDepthVertex = `#version 300 es
precision highp float;
${vertexChunk}
uniform mat4 mvp;
invariant gl_Position;
void main() {
  float spacing;
  gl_Position = mvp * vec4(terrainPoint(spacing), 1.0);
}
`;

// Per-pixel ground for the mesh and distant fragment shaders (TERRAIN_MAP).
// Needs noise21 / heightField / detailVisibility from the atmosphere chunk.
export const terrainFieldsGLSL = `
#ifdef TERRAIN_MAP
uniform sampler2D heightMap;
uniform sampler2D fieldMap;
uniform vec4 terrainFrame;
struct Ground { vec3 normal; vec3 macro; vec3 albedo; float snow; float sparkle; };

vec2 terrainUV(vec2 xz) { return ((xz - terrainFrame.xy) / terrainFrame.z + 0.5) / terrainFrame.w; }
float groundHeight(vec2 xz, float lod) { return textureLod(heightMap, terrainUV(xz), lod).r; }
vec3 groundNormal(vec2 xz, float spacing) {
  float lod = max(0.0, log2(spacing / terrainFrame.z));
  float dx = groundHeight(xz + vec2(spacing, 0.0), lod) - groundHeight(xz - vec2(spacing, 0.0), lod);
  float dz = groundHeight(xz + vec2(0.0, spacing), lod) - groundHeight(xz - vec2(0.0, spacing), lod);
  return normalize(vec3(-dx, 2.0 * spacing, -dz));
}
// Bilinear heights have C0 gradients: lighting creases on the texel grid up
// close. A cubic B-spline gradient over 4x4 texels is smooth.
vec3 cubicNormal(vec2 xz) {
  vec2 t = (xz - terrainFrame.xy) / terrainFrame.z;
  vec2 cell = floor(t), f = t - cell;
  vec2 g = 1.0 - f;
  vec2 w0 = g * g * g / 6.0, w1 = (3.0 * f * f * f - 6.0 * f * f + 4.0) / 6.0;
  vec2 w2 = (-3.0 * f * f * f + 3.0 * f * f + 3.0 * f + 1.0) / 6.0, w3 = f * f * f / 6.0;
  vec2 d0 = -0.5 * g * g, d1 = (3.0 * f * f - 4.0 * f) * 0.5;
  vec2 d2 = (-3.0 * f * f + 2.0 * f + 1.0) * 0.5, d3 = 0.5 * f * f;
  vec4 wx = vec4(w0.x, w1.x, w2.x, w3.x), wz = vec4(w0.y, w1.y, w2.y, w3.y);
  vec4 dx = vec4(d0.x, d1.x, d2.x, d3.x), dz = vec4(d0.y, d1.y, d2.y, d3.y);
  ivec2 origin = ivec2(cell) - 1;
  vec2 slope = vec2(0.0);
  for (int j = 0; j < 4; j++) {
    vec4 row = vec4(texelFetch(heightMap, origin + ivec2(0, j), 0).r, texelFetch(heightMap, origin + ivec2(1, j), 0).r,
      texelFetch(heightMap, origin + ivec2(2, j), 0).r, texelFetch(heightMap, origin + ivec2(3, j), 0).r);
    slope += vec2(dot(dx, row) * wz[j], dot(wx, row) * dz[j]);
  }
  return normalize(vec3(-slope.x, terrainFrame.z, -slope.y));
}
// Perturb n by a gradient field projected on the plane facing it most.
vec3 bump(vec3 n, vec3 p, float frequency, float strength, out float value) {
  vec3 u = vec3(1.0, 0.0, 0.0), v = vec3(0.0, 0.0, 1.0);
  if (abs(n.y) < 0.7) {
    u = abs(n.x) > abs(n.z) ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    v = vec3(0.0, 1.0, 0.0);
  }
  // Two rotated lattices so no grid axis survives in the lighting.
  const mat2 R1 = mat2(0.80, 0.60, -0.60, 0.80), R2 = mat2(0.28, -0.96, 0.96, 0.28);
  vec2 c = R1 * vec2(dot(p, u), dot(p, v)) * frequency;
  float visible = detailVisibility(c);
  value = 0.0;
  if (visible < 0.01) return n;
  vec3 a = heightField(c);
  vec3 b = heightField(R2 * c * 1.71 + 5.3);
  value = ((a.x - 0.5) * 0.6 + (b.x - 0.5) * 0.4) * visible;
  // Back to (u, v): the transpose of a rotation is its inverse.
  vec2 slope = (a.yz * 0.6 * R1 + (b.yz * 0.4 * 1.71 * R2) * R1) * strength * visible;
  vec3 g = u * slope.x + v * slope.y;
  return normalize(n - (g - n * dot(n, g)));
}

// Fractured rock: every Voronoi cell is a flat plate with its own tilt, and
// the cell borders are cracks. Returns the tilt (cell plane units) and the
// approximate distance to the nearest border in cells.
vec3 facets(vec2 c) {
  vec2 cell = floor(c), f = c - cell;
  float d1 = 8.0, d2 = 8.0;
  vec2 id = cell;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 o = cell + vec2(i, j);
      vec2 r = vec2(i, j) + vec2(hash21(o), hash21(o + 17.31)) * 0.9 - f;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; id = o; }
      else if (d < d2) d2 = d;
    }
  }
  vec2 tilt = vec2(hash21(id + 3.7), hash21(id - 5.1)) * 2.0 - 1.0;
  return vec3(tilt, 0.5 * (sqrt(d2) - sqrt(d1)));
}
// Plates and cracks at one scale, on the plane (u, v); darkens rock in cracks.
vec3 fracture(vec3 n, vec3 p, vec3 u, vec3 v, float size, float strength, float footprint,
    float cracks, inout float shade) {
  float fade = 1.0 - smoothstep(0.06, 0.22, footprint / size);
  if (fade < 0.01) return n;
  // Joint sets: plates are long along the gently dipping strata, short across.
  const mat2 R = mat2(0.97, 0.24, -0.24, 0.97);
  vec2 c = R * vec2(dot(p, u), dot(p, v)) / size * vec2(0.26, 1.0);
  vec3 plate = facets(c);
  float width = 0.03 + 1.2 * footprint / size;
  // Only some borders open into cracks; the rest are tight seams.
  float open = cracks * smoothstep(0.55, 0.78, noise21(c * vec2(0.9, 0.3) + 9.1));
  shade *= 1.0 - 0.34 * open * (1.0 - smoothstep(0.0, width, plate.z)) * fade;
  vec2 tilt = plate.xy * vec2(0.26, 1.0) * R;
  vec3 g = (u * tilt.x + v * tilt.y) * strength * fade;
  return normalize(n - (g - n * dot(n, g)));
}

// Two octaves of rotated value noise on each projection plane, faded out as
// the pixel footprint approaches the wavelength (returns 0.5 when filtered).
float planeNoise(vec2 c, float f, float footprint) {
  float fade = 1.0 - smoothstep(0.3, 0.9, footprint * f);
  if (fade < 0.01) return 0.5;
  vec2 a = c * f;
  vec2 b = mat2(0.80, 0.60, -0.60, 0.80) * a * 2.03 + 17.3;
  float fadeB = 1.0 - smoothstep(0.3, 0.9, footprint * f * 2.03);
  return 0.5 + fade * (0.67 * (noise21(a) - 0.5) + 0.33 * fadeB * (noise21(b) - 0.5));
}
float projectedNoise(vec3 p, vec3 w, float f, float footprint) {
  float sum = w.y * planeNoise(p.xz, f, footprint);
  if (w.x > 0.01) sum += w.x * planeNoise(p.zy + 31.0, f, footprint);
  if (w.z > 0.01) sum += w.z * planeNoise(p.xy - 57.0, f, footprint);
  return sum;
}

Ground terrainGround(vec3 p) {
  vec3 dpx = dFdx(p), dpy = dFdy(p);
  float footprint = max(length(dpx), length(dpy));
  float spacing = max(terrainFrame.z, footprint * 1.4);
  float lod = max(0.0, log2(spacing / terrainFrame.z));
  vec3 n = groundNormal(p.xz, spacing);
#ifndef TERRAIN_COARSE
  float far = smoothstep(1.0, 2.2, spacing / terrainFrame.z);
  if (far < 1.0) n = normalize(mix(cubicNormal(p.xz), n, far));
#endif
  vec3 broad = groundNormal(p.xz, max(spacing, 10.0));
  vec4 field = textureLod(fieldMap, terrainUV(p.xz), lod);
  float ridge = field.r * 2.0 - 1.0;
  float relief = field.g;
  float crag = field.b;
  float surround = groundHeight(p.xz, lod + 3.0);
  float hollow = clamp((surround - groundHeight(p.xz, lod)) / 5.0, -1.0, 1.0);

  // Noise is projected on the planes the broad surface faces, so steep cuts
  // are not smeared by a vertical projection of ground-plane noise.
  vec3 w = pow(abs(broad), vec3(4.0));
  w /= w.x + w.y + w.z;
  float n1 = projectedNoise(p, w, 0.0093, footprint);
  float n2 = projectedNoise(p, w, 0.043, footprint);
  float n3 = projectedNoise(p, w, 0.19, footprint);
  float n4 = projectedNoise(p, w, 0.73, footprint);

  // Snow holds on slopes gentler than ~45 degrees, fills gullies and hollows,
  // is scoured from ridges, crags and the windward side.
  float hold = smoothstep(0.58, 0.80, broad.y);
  float windward = dot(broad.xz, vec2(0.774, 0.633));
  float steep = 1.0 - smoothstep(0.55, 0.85, broad.y);
  float gully = max(0.0, -ridge) * relief;
  // On steep faces snow lies in runnels down the fall line, not in round patches: noise on the
  // dominant side plane, stretched ~7x vertically (planeNoise's two octaves give the fine runnels).
  // No direction field, so no swirls where the fall line turns around a knoll; one call keeps
  // the terrain shader's compile time in budget.
  vec2 side = w.x > w.z ? vec2(p.z + 31.0, p.y * 0.14) : vec2(p.x - 57.0, p.y * 0.14);
  float streak = steep > 0.02 ? planeNoise(side, 0.07, footprint) : 0.5;
  float iso = 1.0 - 0.85 * steep;
  float cover = hold - 0.26 * max(0.0, ridge) * relief
    + 0.26 * hollow * (1.0 - 0.6 * steep) - 0.14 * windward - 0.45 * crag
    + iso * (0.18 * (n1 - 0.5) + 0.14 * (n2 - 0.5) + 0.10 * (n3 - 0.5)) + 0.05 * (n4 - 0.5)
    + steep * 0.55 * (streak - 0.5);
  // Couloirs: avalanche snow fills the gullies even on steep faces.
  cover += gully * (0.30 + 0.55 * steep * smoothstep(0.35, 0.7, n2 * 0.6 + n1 * 0.4));
  // Ledges on steep faces: where the fine normal is flatter, snow sticks.
  cover += 0.12 * smoothstep(0.80, 0.95, n.y) * (1.0 - hold);
  // Steep faces hold a thinner, patchier cover: a softer edge reads as dusting, not a cut-out.
  float snow = smoothstep(0.45 - 0.05 * steep, 0.55 + 0.10 * steep, cover);

  // Gneiss: gently dipping, strongly warped layers that show mostly on faces,
  // filtered by their own screen-space frequency so they never alias.
  float layer = p.y * 0.17 + dot(p.xz, vec2(0.023, -0.015)) + 3.2 * n1 + 1.1 * n2;
  float bands = (smoothstep(0.2, 0.8, 0.5 + 0.5 * sin(layer * 6.2831853)) - 0.5)
    * (1.0 - smoothstep(0.15, 0.45, fwidth(layer))) * steep;
  float tone = clamp(0.5 + 0.55 * (n2 - 0.5) + 0.18 * bands + 0.35 * (n3 - 0.5), 0.0, 1.0);
  vec3 rock = mix(vec3(0.046, 0.047, 0.050), vec3(0.150, 0.145, 0.136), tone);
  // Iron staining and lichen-dark streaks.
  rock = mix(rock, rock * vec3(1.25, 0.95, 0.72), smoothstep(0.58, 0.80, n1) * 0.6);
  rock *= 0.86 + 0.28 * n4;
  // Scree and talus collect at the foot of faces and in hollows.
  float scree = smoothstep(0.60, 0.74, broad.y) * (1.0 - smoothstep(0.82, 0.95, broad.y))
    * smoothstep(-0.15, 0.35, hollow - 0.4 * ridge);
  rock = mix(rock, vec3(0.150, 0.146, 0.138) * (0.85 + 0.3 * n4), scree * 0.75);
  // Below ~300 m the wind strips gentle slopes down to dry alpine grass, not rock.
  float meadow = (1.0 - smoothstep(180.0, 330.0, p.y + 60.0 * (n1 - 0.5)))
    * smoothstep(0.66, 0.84, broad.y) * (1.0 - crag);
  vec3 grass = mix(vec3(0.085, 0.070, 0.040), vec3(0.150, 0.125, 0.072), n3) * (0.8 + 0.4 * n4);
  rock = mix(rock, grass, meadow);

  float value = 0.0;
  vec3 detail = n;
#ifndef TERRAIN_COARSE
  float rockDetail = (1.0 - snow) * (1.0 - meadow);
  if (rockDetail > 0.01) {
    detail = bump(detail, p, 0.23, 0.20 * rockDetail, value);
    rock *= 0.92 + 0.30 * value;
    // Plates and cracks on the plane the surface faces most.
    vec3 u = vec3(1.0, 0.0, 0.0), v = vec3(0.0, 0.0, 1.0);
    if (broad.y < 0.7) {
      u = abs(broad.x) > abs(broad.z) ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
      v = vec3(0.0, 1.0, 0.0);
    }
    float shade = 1.0;
    // Joint plates belong to faces; gentle rock is glacier-smoothed slab.
    float joints = rockDetail * (0.2 + 0.8 * steep);
    detail = fracture(detail, p, u, v, 3.4, 0.40 * joints, footprint, steep, shade);
    detail = fracture(detail, p + 7.7, u, v, 0.95, 0.24 * joints, footprint, 0.0, shade);
    rock *= mix(1.0, shade, rockDetail);
  }
  // Wind ripples on the snow, elongated across the prevailing wind.
  vec3 ripple = vec3(dot(p.xz, vec2(0.633, -0.774)) * 0.35, p.y, dot(p.xz, vec2(0.774, 0.633)) * 1.6);
  float drift;
  detail = bump(detail, ripple, 1.0, 0.10 * snow, drift);
  value += drift * snow;
#endif
  vec3 snowColor = vec3(0.80, 0.82, 0.85) * (0.95 + 0.05 * n2 + 0.04 * value);
  vec3 albedo = mix(rock, snowColor, snow);
  float sparkle = snow * (1.0 - smoothstep(0.03, 0.09, footprint));
  return Ground(detail, n, albedo, snow, sparkle);
}
#endif
`;

function texture(gl, unit, internal, format, type, width, height, data = null, filter = gl.LINEAR) {
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, type, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === gl.NEAREST ? gl.NEAREST : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function target(gl, attachments) {
  const buffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
  attachments.forEach((tex, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex, 0));
  gl.drawBuffers(attachments.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Terrain bake target incomplete');
  return buffer;
}

export class Terrain {
  // corridor: { x, z, step, texels, data: Float32Array RGBA } from environment.js
  constructor(gl, program, { summits, corridor }) {
    this.gl = gl;
    const started = performance.now();
    const { texels, texel } = TERRAIN;
    const frame = [TERRAIN.x, TERRAIN.z, texel, texels];
    const vao = gl.createVertexArray();
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(vao);

    const corridorTex = texture(gl, TERRAIN_HEIGHT_UNIT, gl.RGBA32F, gl.RGBA, gl.FLOAT,
      corridor.texels, corridor.texels, corridor.data);
    const bindBake = shader => {
      gl.useProgram(shader.program);
      gl.uniform4f(shader.uniforms.terrainFrame, ...frame);
      gl.uniform4f(shader.uniforms.corridorFrame, corridor.x, corridor.z, corridor.step, corridor.texels);
      gl.uniform1i(shader.uniforms.corridorMap, TERRAIN_HEIGHT_UNIT);
    };
    const bakeUniforms = ['terrainFrame', 'corridorFrame', 'corridorMap'];

    // 1. Base heights (massif + road corridor), mipmapped for smooth slopes.
    const base = texture(gl, TERRAIN_FIELD_UNIT, gl.R32F, gl.RED, gl.FLOAT, texels, texels, null, gl.LINEAR_MIPMAP_LINEAR);
    const baseShader = program(gl, fullscreen, baseFragment(summits), bakeUniforms);
    let buffer = target(gl, [base]);
    gl.viewport(0, 0, texels, texels);
    bindBake(baseShader);
    gl.activeTexture(gl.TEXTURE0 + TERRAIN_HEIGHT_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, corridorTex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0 + TERRAIN_FIELD_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, base);
    gl.generateMipmap(gl.TEXTURE_2D);

    // 2. Erosion into the final height and the material fields.
    this.height = texture(gl, 15, gl.R32F, gl.RED, gl.FLOAT, texels, texels, null, gl.LINEAR_MIPMAP_LINEAR);
    this.fields = texture(gl, 15, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, texels, texels, null, gl.LINEAR_MIPMAP_LINEAR);
    gl.deleteFramebuffer(buffer);
    buffer = target(gl, [this.height, this.fields]);
    const erosionShader = program(gl, fullscreen, erosionFragment, [...bakeUniforms, 'baseMap']);
    bindBake(erosionShader);
    gl.uniform1i(erosionShader.uniforms.baseMap, TERRAIN_FIELD_UNIT);
    gl.activeTexture(gl.TEXTURE0 + TERRAIN_HEIGHT_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, corridorTex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.deleteFramebuffer(buffer);
    gl.deleteTexture(base);
    gl.deleteTexture(corridorTex);
    for (const tex of [this.height, this.fields]) {
      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.bindMaps();

    // 3. Min/max per leaf, and a CPU copy of the road area.
    const read = (fragment, width, height, setup) => {
      const shader = program(gl, fullscreen, fragment, ['heightMap', 'offset']);
      const out = texture(gl, 15, gl.RGBA32F, gl.RGBA, gl.FLOAT, width, height, null, gl.NEAREST);
      const fb = target(gl, [out]);
      gl.viewport(0, 0, width, height);
      gl.useProgram(shader.program);
      gl.uniform1i(shader.uniforms.heightMap, TERRAIN_HEIGHT_UNIT);
      setup?.(shader.uniforms);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const pixels = new Float32Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels);
      gl.deleteFramebuffer(fb);
      gl.deleteTexture(out);
      gl.deleteProgram(shader.program);
      return pixels;
    };
    const minmax = read(minmaxFragment, LEAVES, LEAVES);
    this.levels = [];
    let lo = new Float32Array(LEAVES * LEAVES), hi = new Float32Array(LEAVES * LEAVES);
    for (let i = 0; i < lo.length; i++) {
      lo[i] = minmax[i * 4];
      hi[i] = minmax[i * 4 + 1];
    }
    for (let n = LEAVES; n >= 1; n >>= 1) {
      this.levels.push({ n, lo, hi });
      if (n === 1) break;
      const m = n >> 1;
      const nlo = new Float32Array(m * m), nhi = new Float32Array(m * m);
      for (let j = 0; j < m; j++) {
        for (let i = 0; i < m; i++) {
          const a = 2 * j * n + 2 * i, b = a + n;
          nlo[j * m + i] = Math.min(lo[a], lo[a + 1], lo[b], lo[b + 1]);
          nhi[j * m + i] = Math.max(hi[a], hi[a + 1], hi[b], hi[b + 1]);
        }
      }
      lo = nlo;
      hi = nhi;
    }
    const first = Math.round((READ.x - TERRAIN.x) / texel);
    const count = READ.size / texel + 1;
    const copy = read(copyFragment, count, count, u => gl.uniform2i(u.offset, first, Math.round((READ.z - TERRAIN.z) / texel)));
    this.ground = new Float32Array(count * count);
    for (let i = 0; i < this.ground.length; i++) this.ground[i] = copy[i * 4];
    this.groundCount = count;
    gl.deleteProgram(baseShader.program);
    gl.deleteProgram(erosionShader.program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
    gl.deleteVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.DEPTH_TEST);

    // Node grid: (GRID+1)^2 vertices, shared by every instance.
    const side = GRID + 1;
    const vertices = new Float32Array(side * side * 2);
    for (let j = 0, k = 0; j < side; j++) {
      for (let i = 0; i < side; i++, k += 2) {
        vertices[k] = i;
        vertices[k + 1] = j;
      }
    }
    const indices = new Uint16Array(GRID * GRID * 6);
    for (let j = 0, k = 0; j < GRID; j++) {
      for (let i = 0; i < GRID; i++) {
        const a = j * side + i, b = a + 1, c = a + side, d = c + 1;
        // Alternate the diagonal so morphing never folds a quad.
        if ((i + j) & 1) indices.set([a, c, b, b, c, d], k);
        else indices.set([a, c, d, a, d, b], k);
        k += 6;
      }
    }
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const gridBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, gridBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.instanceBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(4, 1);
    const indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.indexCount = indices.length;
    this.nodes = new Float32Array(4 * 1024);
    this.bakeMilliseconds = performance.now() - started;
  }

  bindMaps() {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + TERRAIN_HEIGHT_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.height);
    gl.activeTexture(gl.TEXTURE0 + TERRAIN_FIELD_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.fields);
    gl.activeTexture(gl.TEXTURE0);
  }

  // Baked height at (x, z) inside the road area, bilinear like the GPU sample.
  heightAt(x, z) {
    const n = this.groundCount;
    const u = Math.min(n - 1.000001, Math.max(0, (x - READ.x) / TERRAIN.texel));
    const v = Math.min(n - 1.000001, Math.max(0, (z - READ.z) / TERRAIN.texel));
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
    const g = this.ground, k = j * n + i;
    return (g[k] * (1 - fu) + g[k + 1] * fu) * (1 - fv) + (g[k + n] * (1 - fu) + g[k + n + 1] * fu) * fv;
  }

  // CDLOD selection. A node is split while its box lies inside the next finer
  // range; morphing in the vertex shader then closes every level seam.
  select(eye, rangeScale, visible) {
    let count = 0;
    const range = RANGE * rangeScale;
    const visit = (level, i, j) => {
      const { n, lo, hi } = this.levels[level];
      const size = LEAF * 2 ** level;
      const x0 = TERRAIN.x + i * size, z0 = TERRAIN.z + j * size;
      const ymin = lo[j * n + i], ymax = hi[j * n + i];
      const center = [x0 + size / 2, (ymin + ymax) / 2, z0 + size / 2];
      const half = [size / 2, (ymax - ymin) / 2 + 0.5, size / 2];
      if (visible && !visible(center, half)) return;
      if (level > 0) {
        const dx = Math.max(x0 - eye[0], 0, eye[0] - x0 - size);
        const dy = Math.max(ymin - eye[1], 0, eye[1] - ymax);
        const dz = Math.max(z0 - eye[2], 0, eye[2] - z0 - size);
        const reach = range * 2 ** (level - 1);
        if (dx * dx + dy * dy + dz * dz < reach * reach) {
          for (let c = 0; c < 4; c++) visit(level - 1, 2 * i + (c & 1), 2 * j + (c >> 1));
          return;
        }
      }
      if (count * 4 >= this.nodes.length) {
        const grown = new Float32Array(this.nodes.length * 2);
        grown.set(this.nodes);
        this.nodes = grown;
      }
      this.nodes.set([x0, z0, size, level], count * 4);
      count++;
    };
    visit(TOP, 0, 0);
    return count;
  }

  // Draws the selected nodes with an already bound program that uses the
  // terrain vertex chunk (heightMap, terrainFrame, terrainMorph).
  draw(uniforms, eye, rangeScale = 1, visible = null) {
    const { gl } = this;
    const count = this.select(eye, rangeScale, visible);
    if (!count) return 0;
    gl.uniform1i(uniforms.heightMap, TERRAIN_HEIGHT_UNIT);
    if (uniforms.fieldMap) gl.uniform1i(uniforms.fieldMap, TERRAIN_FIELD_UNIT);
    gl.uniform4f(uniforms.terrainFrame, TERRAIN.x, TERRAIN.z, TERRAIN.texel, TERRAIN.texels);
    gl.uniform4f(uniforms.terrainMorph, eye[0], eye[1], eye[2], RANGE * rangeScale);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.nodes.subarray(0, count * 4), gl.STREAM_DRAW);
    gl.drawElementsInstanced(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0, count);
    gl.bindVertexArray(null);
    return count;
  }
}

export const terrainUniforms = ['heightMap', 'fieldMap', 'terrainFrame', 'terrainMorph'];
