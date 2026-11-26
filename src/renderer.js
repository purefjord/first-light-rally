import { ReflectionProbe } from './reflections.js';
import { GALLERY, smooth } from './course.js';
import { DETAIL_METRES, DETAIL_PAD, DETAIL_SIZE, DETAIL_WIDTH, createMaterialDetail } from './material-detail.js';
import { carGeometryVertex } from './car-geometry.js';
import { PostPipeline } from './post.js';
import { Atmosphere, atmosphereGLSL, atmosphereUniforms } from './atmosphere.js';
import { EnvironmentProbe, FACES, PROBE_UNIT } from './probe.js';
import { Clouds } from './clouds.js';
import { Spindrift } from './spindrift.js';
import { terrainDepthVertex, terrainFieldsGLSL, terrainUniforms, terrainVertex } from './terrain.js';
import { SPRAY_UNIT, foliageAlphaGLSL, foliageDepthFragment, foliageDepthVertex, foliageUniforms } from './forest.js';

// The world uses metres, +Y up and +Z forward. Material IDs are shared by the
// stage and car builders so geometry can stay independent of the renderer.
export const MAT = Object.freeze({
  DIFFUSE: 0, ROAD: 1, WET: 2, SNOW: 3, ROCK: 4, METAL: 5, GLASS: 6,
  EMISSIVE: 7, RUBBER: 8, TREE: 9, CONCRETE: 10, DECAL: 11, PAINT: 12,
  SHADOW: 13, TERRAIN: 14, MIRROR: 15, LENS: 16, LEATHER: 17, TIRE: 18, FOLIAGE: 19, STONE: 20, MARK: 21, CLOTH: 22
});

const STRIDE = 11;
const PARTICLE_STRIDE = 10;
const FOG_CEILING = -10000;
const SUN = [0.61, 0.22, 0.76];
const SHADOW_SIZE = 1024;
const SHADOW_RADIUS = 54;
const HORIZON_SAMPLES = 24;
const HORIZON_STEPS = [48, 78, 120, 180, 260, 365, 505, 690, 920, 1240, 1660, 2180, 2860, 3600];
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const UP = [0, 1, 0];
const EMPTY = [];
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const MESH_UNIFORMS = ['mvp', 'model', 'unjittered', 'previous', 'eye', 'sun', 'fog', 'eyeAir', 'galleryOrigin',
  'galleryAxis', 'galleryRoof', 'galleryPillar', 'mountainShade', 'headLamp', 'rearLamp', 'lampAxis', 'lampRight', 'carFrame', 'brakeGlow',
  'exposure', 'skyline[0]', 'hasSkyline', 'lightMvp', 'sunlightMap', 'castShadows', 'wetMirror', 'wetProbe',
  'materialDetail', 'detailControl', 'occlusionMap', 'screenTexel', 'environmentMap', 'probeReady', 'rearView', 'rearForward', 'rearRight', 'rearUp',
  ...atmosphereUniforms];
const DISTANT_UNIFORMS = ['mvp', 'model', 'unjittered', 'previous', 'eye', 'sun', 'fog', 'eyeAir', ...atmosphereUniforms];

// Winter grime on the car: clean at the start line (gate, inspection), the first spray coats
// it quickly, it keeps building with distance, and the meltwater crossing adds a wet coat.
// Ends the stage where it always did (~0.68).
export function carGrime(pose) {
  const s = clamp(pose.s ?? 0, 0, 3000);
  return 0.42 * (1 - Math.exp(-s / 700)) + 0.12 * s / 3000 + 0.14 * smooth(714, 814, s);
}

// Valley mist: a pool of radiation fog filling the basin the road descends through from ~2000 m
// to ~2550 m. Its top sits at the camera's fogCeiling (100 m), swells gently, fades out over
// ~20 m above, and thins out toward the basin's edge (an ellipse in xz; a sinking top read as a
// wall), so it is a place you see from above, drive down into and leave, not a switch tied to the
// stage distance. Mirrored in GLSL (mistGLSL) from these numbers.
export const MIST = { center: [508, 604], axis: [.32, .947], radii: [330, 165], reach: 1.18,
  fade: .55, falloff: .05, extinction: .0078 };
function mistSpace(x, z) {
  const dx = x - MIST.center[0], dz = z - MIST.center[1];
  return [(dx * MIST.axis[0] + dz * MIST.axis[1]) / MIST.radii[0], (dx * MIST.axis[1] - dz * MIST.axis[0]) / MIST.radii[1]];
}
export function mistTop(x, z, base) {
  return base + 5 * Math.sin(x * .021 + z * .013) + 3.5 * Math.sin(z * .034 - x * .011);
}
// Density (0..1) at a point, and metres below the mist top (negative above), for a camera.
export function mistAt(camera, p) {
  const base = camera.fogCeiling ?? FOG_CEILING;
  if (base < -1000) return { density: 0, below: -1e4 };
  const below = mistTop(p[0], p[2], base) - p[1];
  const edge = 1 - smooth(MIST.fade, MIST.reach, Math.hypot(...mistSpace(p[0], p[2])));
  return { density: Math.exp(-clamp(-below * MIST.falloff, 0, 11)) * edge, below };
}

export function vehicleLampLevel(pose, fog = 0) {
  if (!pose) return 0;
  const distance = pose.s ?? -1;
  const shaded = smooth(GALLERY.start - 13, GALLERY.start + 7, distance) *
    (1 - smooth(GALLERY.end - 3, GALLERY.end + 22, distance));
  const mist = smooth(1780, 2120, distance) * (1 - smooth(2290, 2545, distance));
  return Math.max(shaded, 0.61 * Math.max(mist, fog));
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function unit(a) {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
}

function rgba(color) {
  if (typeof color === 'number' || typeof color === 'string') {
    const packed = typeof color === 'number' ? color : Number.parseInt(color.slice(1), 16);
    return [(packed >> 16) / 255, ((packed >> 8) & 255) / 255, (packed & 255) / 255, 1];
  }
  return color;
}

function writeVertex(target, point, normal, color, material) {
  target.push(
    point[0], point[1], point[2], normal[0], normal[1], normal[2],
    color[0], color[1], color[2], color[3] ?? 1, material
  );
}

export class MeshBuilder {
  vertices = [];

  triangle(a, b, c, color, material = MAT.DIFFUSE, normals) {
    const normal = normals ?? unit(cross(subtract(b, a), subtract(c, a)));
    const vertexNormals = typeof normal[0] === 'number' ? [normal, normal, normal] : normal;
    const colors = Array.isArray(color?.[0]) ? color : [color, color, color];
    writeVertex(this.vertices, a, vertexNormals[0], rgba(colors[0]), material);
    writeVertex(this.vertices, b, vertexNormals[1], rgba(colors[1]), material);
    writeVertex(this.vertices, c, vertexNormals[2], rgba(colors[2]), material);
    return this;
  }

  quad(a, b, c, d, color, material = MAT.DIFFUSE, normals) {
    const perNormal = normals && typeof normals[0] !== 'number';
    const perColor = Array.isArray(color?.[0]);
    this.triangle(a, b, c, perColor ? [color[0], color[1], color[2]] : color, material,
      perNormal ? [normals[0], normals[1], normals[2]] : normals);
    this.triangle(a, c, d, perColor ? [color[0], color[2], color[3]] : color, material,
      perNormal ? [normals[0], normals[2], normals[3]] : normals);
    return this;
  }

  box(center, size, color, material = MAT.DIFFUSE) {
    const [x, y, z] = center;
    const [hx, hy, hz] = size.map(value => value / 2);
    const a = [x - hx, y - hy, z - hz], b = [x + hx, y - hy, z - hz];
    const c = [x + hx, y + hy, z - hz], d = [x - hx, y + hy, z - hz];
    const e = [x - hx, y - hy, z + hz], f = [x + hx, y - hy, z + hz];
    const g = [x + hx, y + hy, z + hz], h = [x - hx, y + hy, z + hz];
    this.quad(b, a, d, c, color, material);
    this.quad(e, f, g, h, color, material);
    this.quad(a, e, h, d, color, material);
    this.quad(f, b, c, g, color, material);
    this.quad(d, h, g, c, color, material);
    this.quad(a, b, f, e, color, material);
    return this;
  }

  build() {
    return new Float32Array(this.vertices);
  }
}

// Positive yaw aims the nose to the right. Positive pitch raises the nose.
// Positive roll lowers the right side.
export function modelMatrix(position, yaw = 0, pitch = 0, roll = 0, scale = 1) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const [sx, syScale, sz] = typeof scale === 'number' ? [scale, scale, scale] : scale;
  return new Float32Array([
    (cy * cr + sy * sp * sr) * sx, -cp * sr * sx, (-sy * cr + cy * sp * sr) * sx, 0,
    (cy * sr - sy * sp * cr) * syScale, cp * cr * syScale, (-sy * sr - cy * sp * cr) * syScale, 0,
    sy * cp * sz, sp * sz, cy * cp * sz, 0,
    position[0], position[1], position[2], 1
  ]);
}

export function multiplyMatrices(a, b) {
  const matrix = new Float32Array(16);
  for (let column = 0; column < 16; column += 4) {
    for (let row = 0; row < 4; row += 1) {
      matrix[column + row] = a[row] * b[column] + a[row + 4] * b[column + 1]
        + a[row + 8] * b[column + 2] + a[row + 12] * b[column + 3];
    }
  }
  return matrix;
}

// Interior-mirror target: 640 x 256 HDR, 38 x 16 degrees, looking straight back.
// Units 0-18 are taken (10-13 are the atmosphere LUTs, 5-9 post, 14 probe, 15-18 clouds,
// terrain and spray); WebGL 2 guarantees at least 32 combined units.
const REAR_VIEW_UNIT = 19;
function createRearView(gl) {
  const width = 640, height = 256;
  const color = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, color);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const depth = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
  gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  const buffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return complete ? { color, buffer, width, height, tanHalf: Math.tan(8 * Math.PI / 180), valid: false } : null;
}

function viewProjection(eye, right, up, forward, tanHalf, aspect, near, far, jitter = [0, 0]) {
  const view = new Float32Array([
    right[0], up[0], forward[0], 0,
    right[1], up[1], forward[1], 0,
    right[2], up[2], forward[2], 0,
    -dot(right, eye), -dot(up, eye), -dot(forward, eye), 1
  ]);
  // The jitter shifts the whole projected image by a sub-pixel amount (TAA).
  const projection = new Float32Array([
    1 / (tanHalf * aspect), 0, 0, 0,
    0, 1 / tanHalf, 0, 0,
    jitter[0], jitter[1], (far + near) / (far - near), 1,
    0, 0, -2 * far * near / (far - near), 0
  ]);
  return multiplyMatrices(projection, view);
}

function sunlightProjection(center, sun, radius) {
  const forward = sun.map(value => -value);
  const right = unit(cross(UP, forward));
  const up = cross(forward, right);
  const texel = radius * 2 / SHADOW_SIZE;
  const x = Math.round(dot(right, center) / texel) * texel;
  const y = Math.round(dot(up, center) / texel) * texel;
  const depth = dot(forward, center);
  const reach = 89;
  return { right, up, forward, x, y, depth, reach, matrix: new Float32Array([
    right[0] / radius, up[0] / radius, forward[0] / reach, 0,
    right[1] / radius, up[1] / radius, forward[1] / reach, 0,
    right[2] / radius, up[2] / radius, forward[2] / reach, 0,
    -x / radius, -y / radius, -depth / reach, 1
  ]) };
}

function shader(gl, type, source) {
  const result = gl.createShader(type);
  gl.shaderSource(result, source);
  gl.compileShader(result);
  return result;
}

// Compile and link without asking for the result: any status query blocks until
// the driver finishes. Programs are checked (and their uniforms looked up) on
// first use, so everything created before the first frame compiles in parallel
// (KHR_parallel_shader_compile lets ANGLE use its worker threads).
function program(gl, vertexSource, fragmentSource, uniforms, feedback) {
  gl.getExtension('KHR_parallel_shader_compile');
  const result = gl.createProgram();
  const vertex = shader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = shader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  gl.attachShader(result, vertex);
  gl.attachShader(result, fragment);
  if (feedback) gl.transformFeedbackVaryings(result, feedback, gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(result);
  let resolved = null;
  const resolve = () => {
    if (resolved) return resolved;
    if (!gl.getProgramParameter(result, gl.LINK_STATUS)) {
      const log = gl.getShaderInfoLog(vertex) || gl.getShaderInfoLog(fragment) || gl.getProgramInfoLog(result);
      throw new Error(log);
    }
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    resolved = { program: result, uniforms: Object.fromEntries(uniforms.map(name => [name, gl.getUniformLocation(result, name)])) };
    return resolved;
  };
  return { get program() { return resolve().program; }, get uniforms() { return resolve().uniforms; } };
}

const sunlightVertex = `#version 300 es
layout(location=0) in vec3 position;
uniform mat4 lightMvp;
uniform mat4 model;
void main() {
  gl_Position = lightMvp * model * vec4(position, 1.0);
}
`;

const sunlightFragment = `#version 300 es
precision mediump float;
void main() {}
`;

function createCarGenerator(gl) {
  const shader = program(gl, carGeometryVertex, sunlightFragment, ['geometryCommands'],
    ['generatedPosition', 'generatedNormal', 'generatedColor', 'generatedMaterial']);
  const vao = gl.createVertexArray();
  const dispatch = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, dispatch);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 0, 0);
  gl.bindVertexArray(null);
  gl.activeTexture(gl.TEXTURE3);
  const commands = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, commands);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0);
  return { shader, vao, dispatch, commands, feedback: gl.createTransformFeedback() };
}

function createSunlightMap(gl) {
  const tex = gl.createTexture();
  const buffer = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE,
    0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  if (!complete) {
    gl.deleteFramebuffer(buffer);
    gl.deleteTexture(tex);
    return null;
  }
  return { tex, buffer, shader: program(gl, sunlightVertex, sunlightFragment, ['lightMvp', 'model']) };
}

const glslNumber = n => (Number.isInteger(n) ? n.toFixed(1) : String(n));
const mistGLSL = `
const vec2 MIST_CENTER = vec2(${MIST.center.map(glslNumber).join(', ')});
const vec2 MIST_AXIS = vec2(${MIST.axis.map(glslNumber).join(', ')});
const vec2 MIST_RADII = vec2(${MIST.radii.map(glslNumber).join(', ')});
const float MIST_REACH = ${glslNumber(MIST.reach)};
const float MIST_FADE = ${glslNumber(MIST.fade)};
const float MIST_FALLOFF = ${glslNumber(MIST.falloff)};
const float MIST_EXTINCTION = ${glslNumber(MIST.extinction)};
vec2 mistSpace(vec2 xz) {
  vec2 d = xz - MIST_CENTER;
  return vec2(dot(d, MIST_AXIS), d.x * MIST_AXIS.y - d.y * MIST_AXIS.x) / MIST_RADII;
}
float mistTop(vec2 xz, float base) {
  return base + 5.0 * sin(xz.x * 0.021 + xz.y * 0.013) + 3.5 * sin(xz.y * 0.034 - xz.x * 0.011);
}
float mistDensity(vec3 p, float base) {
  return exp2(-1.442695 * clamp((p.y - mistTop(p.xz, base)) * MIST_FALLOFF, 0.0, 11.0))
    * (1.0 - smoothstep(MIST_FADE, MIST_REACH, length(mistSpace(p.xz))));
}
// Optical depth of the mist between a and b. The stretch of the segment over the basin is found
// analytically (ray against the ellipse), and the density is sampled at four points inside it, so
// a long ray over the valley cannot step past the pool.
float mistDepth(vec3 a, vec3 b, float base) {
  vec2 qa = mistSpace(a.xz), dq = mistSpace(b.xz) - qa;
  float A = dot(dq, dq), B = dot(qa, dq), C = dot(qa, qa) - MIST_REACH * MIST_REACH;
  float t0 = 0.0, t1 = 1.0;
  if (A > 1e-8) {
    float disc = B * B - A * C;
    if (disc <= 0.0) return 0.0;
    float root = sqrt(disc);
    t0 = max(0.0, (-B - root) / A);
    t1 = min(1.0, (-B + root) / A);
  } else if (C > 0.0) return 0.0;
  if (t1 <= t0) return 0.0;
  float sum = 0.0;
  for (int i = 0; i < 4; i++) sum += mistDensity(mix(a, b, mix(t0, t1, (float(i) + 0.5) * 0.25)), base);
  return length(b - a) * (t1 - t0) * sum * 0.25 * MIST_EXTINCTION;
}
`;

const atmosphere = `${mistGLSL}
#ifdef PHYSICAL_SKY
${atmosphereGLSL}
// Scene units: "illumination" terms are irradiance / pi, so a white
// Lambertian surface's radiance is base * illumination.
vec3 directSunlight() {
  return atmosphereControl.y * transmittanceTo(atmosphereControl.x, sun.y) / PI;
}
// In-scattered radiance of the valley mist: droplets lit by the sun (strong
// forward lobe) and by the open sky and snow from every side.
vec3 mistLight(vec3 ray, vec3 sunDirection) {
  // Inside the layer the direct beam is mostly extinguished, so the mist is
  // lit diffusely; a soft forward glow remains toward the sun.
  float c = dot(ray, sunDirection);
  vec3 sunPart = directSunlight() * PI * (0.35 * miePhase(c, 0.5) + 0.65 / (4.0 * PI));
  vec3 skyPart = (skyIrradiance(vec3(0.0, 1.0, 0.0)) + skyIrradiance(vec3(0.0, -1.0, 0.0))
    + 2.0 * skyIrradiance(normalize(vec3(-sunDirection.x, 0.0, -sunDirection.z))))
    * atmosphereControl.y / (4.0 * PI);
  return (sunPart * 0.30 + skyPart * 1.5) * 0.92;
}
vec3 airColor(vec3 ray, vec3 sun, float fog) {
  return mistLight(ray, sun);
}
vec3 openSkyLight(vec3 n, vec3 sun, float mist) {
  vec3 open = skyIrradiance(n) * atmosphereControl.y / PI;
  vec3 diffuse = (skyIrradiance(vec3(0.0, 1.0, 0.0)) + skyIrradiance(vec3(0.0, -1.0, 0.0)))
    * atmosphereControl.y / (2.0 * PI);
  return mix(open, diffuse, mist * 0.72);
}
vec3 aerialPerspective(vec3 radiance, vec3 world, vec3 view, float distanceToEye, vec2 fog, vec2 eyeAir) {
  vec3 eyePoint = world + view * distanceToEye;
  vec3 clear;
  vec3 inscatter = clearAir(eyePoint, -view, distanceToEye, sun, clear);
  radiance = radiance * clear + inscatter;
  if (fog.y > -1000.0) {
    // The valley mist pool (fog.y = its base top), integrated along the eye ray.
    radiance = mix(mistLight(-view, sun), radiance, exp2(-1.442695 * mistDepth(world, eyePoint, fog.y)));
  }
  return radiance;
}
#else
const float PI = 3.14159265;
vec3 airColor(vec3 ray, vec3 sun, float fog) {
  float scatteringAngle = clamp(dot(ray, sun), -1.0, 1.0);
  float rayleigh = 0.64 + 0.36 * scatteringAngle * scatteringAngle;
  float forward = max(0.0, scatteringAngle);
  float mie = forward * forward;
  mie *= mie * forward;
  vec3 molecular = vec3(0.30, 0.47, 0.64) * rayleigh;
  vec3 aerosol = vec3(0.67, 0.42, 0.22) * mie;
  vec3 mountainAir = molecular + aerosol;
  return mix(mountainAir, vec3(0.50, 0.58, 0.64) + vec3(.18, .105, .041) * mie, fog * 0.84);
}
vec3 openSkyLight(vec3 n, vec3 sun, float mist) {
  float skyView = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
  float dawnHemisphere = 0.5 + 0.5 * dot(n.xz, sun.xz);
  vec3 sky = mix(vec3(0.44, 0.62, 0.88), vec3(0.66, 0.72, 0.83), dawnHemisphere);
  sky = mix(sky, vec3(0.51, 0.57, 0.64), mist * 0.72);
  vec3 ground = vec3(0.27, 0.30, 0.37);
  return mix(ground, sky, skyView);
}
vec3 directSunlight() {
  return vec3(1.39, 1.02, 0.63);
}
vec3 aerialPerspective(vec3 radiance, vec3 world, vec3 view, float distanceToEye, vec2 fog, vec2 eyeAir) {
  float opticalDepth = distanceToEye * 0.00024;
  if (fog.y > -1000.0) opticalDepth += mistDepth(world, world + view * distanceToEye, fog.y);
  float transmission = exp2(-1.442695 * opticalDepth);
  return mix(airColor(-view, sun, fog.x), radiance, transmission);
}
#endif
float hash21(vec2 p) {
  p = fract(p * vec2(0.1031, 0.11369));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}
float noise21(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x),
    mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y);
}
vec3 heightField(vec2 p) {
  // The value and its analytical gradient share the same four lattice samples.
  // Quintic interpolation keeps the gradient continuous at cell boundaries.
  vec2 cell = floor(p), f = fract(p);
  vec2 w = f * f * f * (10.0 + f * (-15.0 + 6.0 * f));
  vec2 dw = 30.0 * f * f * (1.0 - f) * (1.0 - f);
  float a = hash21(cell);
  float b = hash21(cell + vec2(1, 0));
  float c = hash21(cell + vec2(0, 1));
  float d = hash21(cell + vec2(1, 1));
  float lower = mix(a, b, w.x), upper = mix(c, d, w.x);
  return vec3(mix(lower, upper, w.y), mix(b - a, d - c, w.y) * dw.x, (upper - lower) * dw.y);
}
float detailVisibility(vec2 p) {
  vec2 span = fwidth(p);
  return 1.0 - smoothstep(0.35, 1.35, max(span.x, span.y));
}
float fifth(float x) {
  float x2 = x * x;
  return x2 * x2 * x;
}
vec3 skyRamp(vec3 ray, vec3 sun, float fog) {
#ifdef PHYSICAL_SKY
  return skyView(ray, sun) * atmosphereControl.y;
#else
  float elevation = pow(clamp(ray.y, 0.0, 1.0), 0.48);
  vec3 color = mix(airColor(ray, sun, fog), vec3(0.115, 0.29, 0.48), elevation);
  float scatter = max(dot(ray, sun), 0.0);
  color += vec3(0.59, 0.27, 0.085) * pow(scatter, 36.0) * (1.0 - fog * 0.68);
  return color;
#endif
}
vec2 skyCoordinates(vec3 ray) {
  return ray.xz / max(0.15, ray.y + 0.32);
}
vec2 cloudCoordinates(vec2 projectedSky) {
  return projectedSky * vec2(2.85, 1.62) + vec2(9.1, 5.27);
}
vec3 sphericalClouds(vec3 color, vec3 ray, vec3 sun, float detail) {
  if (ray.y < -0.04) return color;
  vec2 q = skyCoordinates(ray);
  vec2 p = cloudCoordinates(q);
  float wind = noise21(p * 0.47 + 3.0);
  p += vec2(wind * 0.73, wind * -0.41);
  float bulk = noise21(p) * 0.59 + noise21(p * 2.14 + 4.0) * 0.29
    + noise21(p * 4.38 - 1.2) * 0.12;
  if (detail > 0.5) {
    bulk += (noise21(p * 8.6 + 3.0) - 0.50) * 0.092;
    bulk += (noise21(p * 17.35) - 0.50) * 0.042;
  }
  float coverage = smoothstep(0.46, 0.64, bulk) * smoothstep(-0.05, 0.14, ray.y);
  float depth = smoothstep(0.50, 0.70, bulk);
  float light = pow(max(0.0, dot(ray, sun)), 6.0);
#ifdef PHYSICAL_SKY
  // Thin sunlit edges forward-scatter strongly; thick bases see mostly sky.
  vec3 skyLit = skyIrradiance(vec3(0.0, 1.0, 0.0)) * atmosphereControl.y / PI;
  vec3 sunLit = directSunlight();
  vec3 silver = sunLit * (0.55 + 1.6 * light) + skyLit * 0.9;
  vec3 low = sunLit * (0.12 + 0.35 * light) + skyLit * 0.75;
#else
  vec3 silver = mix(vec3(0.77, 0.88, 0.92), vec3(1.52, 1.03, 0.62), light);
  vec3 low = mix(vec3(0.24, 0.36, 0.47), vec3(0.39, 0.39, 0.43), light);
#endif
  vec3 cloud = mix(silver, low, depth);
  float cirrus = smoothstep(0.57, 0.76, noise21(q * vec2(3.0, 11.0) - vec2(2.1, 6.5)))
    * smoothstep(0.10, 0.6, ray.y);
  return mix(mix(color, silver, cirrus * 0.19), cloud, coverage * 0.88);
}
vec3 toDisplay(vec3 color) {
  // Display-light colors keep fine shadow contrast with a highlight shoulder
  // that rolls into white rather than clipping individual RGB channels first.
  color = max(color, vec3(0.0));
  float peak = max(color.r, max(color.g, color.b));
  float highlight = max(0.0, peak - 0.72);
  color *= (0.72 + highlight / (1.0 + highlight * 2.9)) / max(0.72, peak);
  return sqrt(color);
}
`;

// With HDR_OUTPUT the scene writes linear radiance and the post pipeline makes
// the picture; otherwise (no float targets) the old display mapping applies.
const output = `
vec4 present(vec3 color, float alpha) {
#ifdef HDR_OUTPUT
  return vec4(max(color, vec3(0.0)), alpha);
#else
  return vec4(toDisplay(color), alpha);
#endif
}
vec4 screenMotion(vec4 current, vec4 previous) {
  if (previous.w <= 1e-4 || current.w <= 1e-4) return vec4(0.0);
  return vec4((current.xy / current.w - previous.xy / previous.w) * 0.5, 0.0, 1.0);
}
`;

const meshVertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 color;
layout(location=3) in float material;
uniform mat4 mvp;
uniform mat4 model;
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
  vec4 point = model * vec4(position, 1.0);
  world = point.xyz;
  local = position;
  norm = mat3(model) * normal;
  tint = color;
  mat = int(material);
  // Static scenery uses the identity transform; anything placed by a model
  // matrix is the car. The post pipeline keeps the hero sharp in motion blur.
  vehicle = dot(abs(model[3].xyz), vec3(1.0)) > 0.0 ? 1.0 : 0.0;
  gl_Position = mvp * point;
  currentClip = unjittered * point;
  previousClip = previous * vec4(position, 1.0);
#ifdef USE_SHADOWS
  sunlightUV = (lightMvp * point).xyz * 0.5 + 0.50;
#endif
}
`;

const materialFields = `
struct SurfaceDetail {
  vec4 field;
  vec3 normal;
  float weight;
};

#ifdef USE_MATERIAL_DETAIL
uniform sampler2D materialDetail;
uniform vec2 detailControl;

SurfaceDetail nearMaterial(vec3 n, float distanceToEye) {
  SurfaceDetail detail = SurfaceDetail(vec4(0.5, 0.5, 0.5, 0.78), n, 0.0);
  if (detailControl.x < 0.015 || distanceToEye > detailControl.y * 1.23) return detail;

  bool pavement = mat == 1 || mat == 2;
  bool cement = mat == 10;
  bool snow = mat == 3;
  bool slate = mat == 4;
  if (!(pavement || cement || snow || slate)) return detail;

  float layer = pavement ? 0.0 : cement ? 1.0 : snow ? 2.0 : 3.0;
  float tileSize = pavement ? ${DETAIL_METRES[0]} : cement ? ${DETAIL_METRES[1]}
    : snow ? ${DETAIL_METRES[2]} : ${DETAIL_METRES[3]};
  vec3 u = vec3(1.0, 0.0, 0.0), v = vec3(0.0, 0.0, 1.0);
  if (cement) {
    vec3 along = vec3(galleryAxis.x, 0.0, galleryAxis.y);
    vec3 across = vec3(galleryAxis.z, 0.0, galleryAxis.w);
    u = abs(dot(n, along)) > abs(dot(n, across)) ? across : along;
    v = abs(n.y) > 0.68 ? across : vec3(0.0, 1.0, 0.0);
    if (abs(dot(u, v)) > 0.8 || dot(u, u) < 0.02) u = vec3(1.0, 0.0, 0.0);
  } else if (!pavement && abs(n.y) < 0.70) {
    u = abs(n.x) > abs(n.z) ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    v = vec3(0.0, 1.0, 0.0);
  }

  vec2 coordinate = vec2(dot(world, u), dot(world, v)) / tileSize;
  vec2 dx = dFdx(coordinate), dy = dFdy(coordinate);
  float pixelSpan = max(length(dx), length(dy));
  float footprint = 1.0 - smoothstep(0.057, 0.18, pixelSpan);
  float reach = distanceToEye / detailControl.y;
  float weight = footprint * (1.0 - smoothstep(0.51, 1.0, reach)) * detailControl.x;
  if (weight < 0.005) return detail;

  vec2 stretch = vec2(${DETAIL_SIZE / DETAIL_WIDTH}, 1.0);
  vec2 atlas = vec2(layer * 0.25 + ${DETAIL_PAD / DETAIL_WIDTH}, 0.0) +
    vec2(fract(coordinate.x), coordinate.y) * stretch;
  vec4 packedSample = textureGrad(materialDetail, atlas, dx * stretch, dy * stretch);
  vec2 slope = packedSample.gb * 2.0 - 1.0;
  vec3 gradient = u * slope.x + v * slope.y;
  detail.normal = normalize(n - weight * (gradient - n * dot(n, gradient)) * (snow ? 0.37 : 0.52));
  detail.field = packedSample;
  detail.weight = weight;
  return detail;
}

vec3 coatTexture(vec3 n, float distanceToEye, out float polish) {
  polish = 0.0;
  if (detailControl.x < 0.015) return n;
  // Orange peel broadens the clear reflection locally instead of stippling the paint color.
  // Planar projection picked by the facing axis, so side panels are not stretched.
  vec3 facing = abs(n);
  vec2 coordinate = (facing.x > 0.6 ? local.zy : facing.y > 0.6 ? local.xz : local.xy) * 150.0;
  float footprint = detailVisibility(coordinate);
  float strength = footprint * (1.0 - smoothstep(2.8, 9.5, distanceToEye)) * detailControl.x;
  if (strength < 0.002) return n;
  vec3 grain = heightField(coordinate);
  vec3 slope = vec3(grain.y, 0.49 * grain.x - 0.245, grain.z);
  polish = strength * (grain.x - 0.5) * 0.023;
  return normalize(n - (slope - n * dot(slope, n)) * strength * 0.012);
}
#endif
`;

const meshFragment = `#version 300 es
precision highp float;
in vec3 world;
in vec3 norm;
in vec3 local;
in vec4 tint;
in vec4 currentClip;
in vec4 previousClip;
#ifdef TERRAIN_MAP
// One material: the other branches fold away at compile time.
const int mat = 14;
const float vehicle = 0.0;
#elif defined(FOLIAGE)
const int mat = 19;
const float vehicle = 0.0;
#else
flat in int mat;
flat in float vehicle;
#endif
uniform vec3 eye;
uniform vec3 sun;
uniform vec2 fog;
uniform vec2 eyeAir;
#ifdef USE_AO
uniform sampler2D occlusionMap;
uniform vec2 screenTexel;
#endif
uniform vec4 galleryOrigin;
uniform vec4 galleryAxis;
uniform vec4 galleryRoof;
uniform vec3 galleryPillar;
uniform vec4 headLamp;
uniform vec4 rearLamp;
uniform vec3 lampAxis;
uniform vec3 lampRight;
uniform vec4 carFrame;
uniform float brakeGlow;
uniform float mountainShade;
uniform float exposure;
uniform float skyline[24];
uniform float hasSkyline;
#ifdef USE_WET_REFLECTION
uniform sampler2D wetMirror;
uniform vec3 wetProbe;
#endif
#ifdef USE_SHADOWS
in vec3 sunlightUV;
uniform highp sampler2DShadow sunlightMap;
uniform float castShadows;
#endif
layout(location=0) out vec4 pixel;
layout(location=1) out vec4 motion;
${atmosphere}
${materialFields}
${terrainFieldsGLSL}
#ifdef FOLIAGE
${foliageAlphaGLSL}
#endif
${output}

vec2 galleryLighting() {
  vec3 delta = world - galleryOrigin.xyz;
  float along = dot(delta.xz, galleryAxis.xy);
  float side = dot(delta.xz, galleryAxis.zw);
  float floorHeight = along * galleryRoof.y;
  if (galleryOrigin.w < 1.0 || along < 0.0 || along > galleryOrigin.w ||
      abs(side) > galleryRoof.x + 0.24 || delta.y > floorHeight + galleryRoof.z ||
      delta.y < floorHeight - 1.5) return vec2(1.0, 0.0);
  float inside = smoothstep(0.0, 7.0, min(along, galleryOrigin.w - along));
  float sunSide = dot(sun.xz, galleryAxis.zw) * galleryRoof.w;
  if (sunSide <= 0.04) return vec2(0.07, inside);
  float sunAlong = dot(sun.xz, galleryAxis.xy);
  float toOpenSide = max(0.0, galleryRoof.x - side * galleryRoof.w) / sunSide;
  float exitAlong = along + toOpenSide * sunAlong;
  float exitHeight = delta.y + sun.y * toOpenSide - exitAlong * galleryRoof.y;
  if (exitAlong < 0.0 || exitAlong > galleryOrigin.w) return vec2(0.90, inside);
  float pillar = abs(mod(exitAlong - galleryPillar.y + galleryPillar.x * 0.5, galleryPillar.x) -
    galleryPillar.x * 0.5);
  float roofLight = 1.0 - smoothstep(galleryRoof.z - 0.11, galleryRoof.z + 0.06, exitHeight);
  float pillarLight = smoothstep(galleryPillar.z - 0.08, galleryPillar.z + 0.10, pillar);
  return vec2(mix(0.06, 1.0, roofLight * pillarLight), inside);
}

float sunVisibility(float direct) {
#ifdef USE_SHADOWS
  if (castShadows < 0.5) return 1.0;
  float border = max(abs(sunlightUV.x - 0.5), abs(sunlightUV.y - 0.5));
  if (border < 0.495 && sunlightUV.z > 0.0 && sunlightUV.z < 0.998) {
    // A low dawn sun gives shallow receivers a larger depth change per texel.
    float slope = sqrt(max(0.0, 1.0 - direct * direct)) / max(0.086, direct);
    float bias = 0.00015 + 0.00043 * slope;
    vec3 samplePoint = vec3(sunlightUV.xy, sunlightUV.z - bias);
    float lit = texture(sunlightMap, samplePoint);
    // Bilinear PCF identifies a penumbra cheaply. Only those edge fragments
    // need a wider filter to soften the transition between shadow texels.
    if (lit > 0.025 && lit < 0.975) {
      vec3 a = vec3(0.00108, 0.00048, 0.0);
      vec3 b = vec3(-0.00048, 0.00108, 0.0);
      float neighbors = texture(sunlightMap, samplePoint + a) + texture(sunlightMap, samplePoint - a) +
        texture(sunlightMap, samplePoint + b) + texture(sunlightMap, samplePoint - b);
      lit = 0.60 * lit + 0.10 * neighbors;
    }
    return mix(lit, 1.0, smoothstep(0.39, 0.494, border));
  }
#endif
  return 1.0;
}

#ifdef USE_IBL
uniform samplerCube environmentMap;
uniform float probeReady;
// Rear view for the interior mirror (cockpit only): direction basis, w = tan of the half-angles.
uniform sampler2D rearView;
uniform vec4 rearForward;
uniform vec4 rearRight;
uniform vec4 rearUp;
#endif
vec3 environmentReflection(vec3 ray, float blur) {
#ifdef USE_IBL
  if (probeReady > 0.5) {
    // Callers pass blur = 0.026 + 0.58 * roughness^2.
    float roughness = sqrt(clamp((blur - 0.026) / 0.58, 0.0, 1.0));
    return textureLod(environmentMap, ray, roughness * 6.0).rgb;   // probe.js LEVELS - 1
  }
  // The probe is captured before the first lit pass, so this only covers a failed
  // capture. A plain horizon gradient keeps fxc from inlining the analytic sky at
  // every reflection call (it cost ~0.45 s of the first-run shader compile).
  return mix(vec3(0.071, 0.086, 0.095), skyRamp(vec3(0.0, 1.0, 0.0), sun, fog.x),
    smoothstep(0.1 - blur, 0.2 + blur, ray.y));
#else
  float crest = 0.15;
  if (hasSkyline > 0.5) {
    float angle = (atan(ray.x, ray.z) + 3.14159265) * (24.0 / 6.28318531);
    int left = min(23, int(angle));
    crest = mix(skyline[left], skyline[left == 23 ? 0 : left + 1], fract(angle));
  }
  float open = smoothstep(crest - blur, crest + blur, ray.y);
  float snow = smoothstep(-0.36, 0.18, ray.y);
  vec3 terrain = mix(vec3(0.071, 0.086, 0.095), vec3(0.32, 0.38, 0.41), snow * 0.79);
  if (open < 0.002) return terrain;
  // The first sky octave gives a deliberately low-pass reflection of the same cloud field.
  vec2 p = cloudCoordinates(skyCoordinates(ray));
  float cloud = noise21(p + vec2(0.35, -0.17));
  float light = fifth(max(dot(ray, sun), 0.0));
  vec3 brightCloud = mix(vec3(0.68, 0.80, 0.88), vec3(1.12, 0.80, 0.54), light);
  vec3 sky = mix(skyRamp(ray, sun, fog.x), brightCloud,
    smoothstep(0.42 - blur, 0.76 + blur, cloud) * 0.68);
  return mix(terrain, sky, open);
#endif
}

vec3 carReflection(vec3 ray, float blur) {
  vec3 distant = environmentReflection(ray, blur);
  vec3 offset = world - galleryOrigin.xyz;
  float along = dot(offset.xz, galleryAxis.xy);
  if (galleryOrigin.w < 1.0 || along < -18.0 || along > galleryOrigin.w + 18.0) return distant;

  // Trace the near surroundings in gallery coordinates, including its grade.
  // Reflected roof bays and columns travel across the body as the car moves.
  float side = dot(offset.xz, galleryAxis.zw) * galleryRoof.w;
  float level = offset.y - along * galleryRoof.y;
  if (abs(side) > galleryRoof.x + 1.1 || level > galleryRoof.z || level < -0.9) return distant;
  float forward = dot(ray.xz, galleryAxis.xy);
  float across = dot(ray.xz, galleryAxis.zw) * galleryRoof.w;
  float rise = ray.y - forward * galleryRoof.y;
  float reach = 44.0;
  vec3 light = distant;
  if (rise > 0.025) {
    float distance = (galleryRoof.z - level) / rise;
    float x = along + distance * forward;
    float z = side + distance * across;
    if (distance < reach && z > -galleryRoof.x - .15 && z < galleryRoof.x + .76) {
      float edge = min(x, galleryOrigin.w - x);
      float softness = clamp(distance * blur * .38, .09, 1.65);
      float roof = smoothstep(-softness, softness, edge);
      float bay = abs(mod(x - galleryPillar.y + .5 * galleryPillar.x, galleryPillar.x)
        - .5 * galleryPillar.x);
      float beam = 1.0 - smoothstep(.10, .30 + softness, bay);
      vec3 concrete = mix(vec3(.153, .171, .164), vec3(.080, .094, .093), beam);
      light = mix(distant, concrete, roof * (1.0 - smoothstep(30.0, 44.0, distance)) * .89);
      if (edge > 0.0) reach = distance;
    }
  }
  if (abs(across) > .045) {
    float boundary = galleryRoof.x - (across > 0.0 ? .31 : -.15);
    float distance = (sign(across) * boundary - side) / across;
    float x = along + distance * forward;
    float y = level + distance * rise;
    if (distance > 0.0 && distance < reach && y > -.35 && y < galleryRoof.z + .13) {
      float softness = clamp(distance * blur * .39, .07, 1.65);
      float edge = smoothstep(-softness, softness, min(x, galleryOrigin.w - x));
      float bay = abs(mod(x - galleryPillar.y + .5 * galleryPillar.x, galleryPillar.x)
        - .5 * galleryPillar.x);
      float column = 1.0 - smoothstep(max(.035, galleryPillar.z - softness), galleryPillar.z + softness, bay);
      float strength = across > 0.0 ? column : 1.0;
      vec3 concrete = across > 0.0 ? vec3(.204, .226, .215) : vec3(.111, .139, .134);
      light = mix(light, concrete, edge * strength * (1.0 - smoothstep(30.0, 44.0, distance)) * .86);
    }
  }
  return light;
}

float normalVariance(vec3 normal) {
  // Isotropic slope-variance approximation to geometric specular filtering.
  vec3 dx = dFdx(normal), dy = dFdy(normal);
  return min(0.085, 0.62 * (dot(dx, dx) + dot(dy, dy)));
}

float filteredAlphaSquared(float roughness, float variance) {
  float alpha = roughness * roughness;
  return min(1.0, alpha * alpha + variance + 0.00016);
}

// Split-sum style Fresnel for rough surfaces: the grazing rise is capped by
// roughness (Fdez-Aguera), so rough asphalt and snow do not mirror the sky.
float roughFresnel(float f0, float roughness, float alignment) {
  return f0 + (max(1.0 - roughness, f0) - f0) * fifth(1.0 - clamp(alignment, 0.0, 1.0));
}

vec3 schlick(vec3 reflectance, float alignment) {
  return mix(reflectance, vec3(1.0), fifth(1.0 - clamp(alignment, 0.0, 1.0)));
}

vec3 specularSun(vec3 n, vec3 v, float alphaSquared, vec3 reflectance) {
  // Cook–Torrance, GGX and height-correlated Smith masking. The final shoulder
  // approximates the finite solar disk at a fraction of the cost of extra samples.
  float nv = max(dot(n, v), 0.001);
  float nl = max(dot(n, sun), 0.0);
  if (nl < 0.001) return vec3(0.0);
  vec3 halfVector = normalize(v + sun + vec3(0.00001, 0.0, 0.0));
  float nh = max(dot(n, halfVector), 0.0);
  float distributionWidth = mix(1.0, alphaSquared, nh * nh);
  float distribution = alphaSquared / (3.14159265 * distributionWidth * distributionWidth);
  float gView = sqrt(mix(nv * nv, 1.0, alphaSquared));
  float gSun = sqrt(mix(nl * nl, 1.0, alphaSquared));
  float visible = 0.5 / max(0.001, nl * gView + nv * gSun);
  vec3 energy = distribution * visible * nl * schlick(reflectance, dot(halfVector, v));
  return energy / (1.0 + 0.45 * max(energy.r, max(energy.g, energy.b)));
}

vec3 vehicleLight(vec3 n) {
  // Photometric approximation for paired period halogens. The horizontal
  // cutoff prevents the low beams from spilling across the gallery ceiling.
  vec3 radiance = vec3(0.0);
  if (headLamp.w > 0.012) {
    vec3 r = world - headLamp.xyz;
    float along = dot(r, lampAxis);
    if (along > 0.24 && along < 58.0) {
      float lane = dot(r, lampRight);
      float vertical = r.y - lampAxis.y * along;
      float spread = 0.24 + along * 0.128;
      float x = abs(abs(lane) - 0.63) / spread;
      float edge = 1.0 - smoothstep(0.48, 1.85, x);
      float cutoff = 1.0 - smoothstep(0.005 * along, 0.024 * along + 0.06, vertical);
      float floor = smoothstep(-0.56 - 0.18 * along, -0.26 - 0.057 * along, vertical);
      float range = 1.0 - smoothstep(39.0, 58.0, along);
      float incidence = max(0.0, dot(n, -r)) * inversesqrt(max(0.25, dot(r, r)));
      float energy = headLamp.w * 315.0 * edge * cutoff * floor * range * (incidence + 0.025);
      radiance += vec3(1.0, 0.82, 0.58) * energy / (4.6 + dot(r, r));
    }
  }
  if (rearLamp.w > 0.012) {
    vec3 r = world - rearLamp.xyz;
    float lengthSquared = dot(r, r);
    if (lengthSquared < 30.0 && dot(r, lampAxis) < 0.10) {
      float incidence = max(0.0, dot(n, -r)) * inversesqrt(max(0.18, lengthSquared));
      float energy = rearLamp.w * 1.42 * (1.0 - smoothstep(3.0, 30.0, lengthSquared)) * incidence;
      radiance += vec3(1.0, 0.073, 0.022) * energy / (1.55 + lengthSquared);
    }
  }
  return radiance;
}

float filteredGrain(vec2 p, float cell) {
  vec2 tile = p * cell;
  float visibility = detailVisibility(tile);
  if (visibility < 0.002) return 0.0;
  return (hash21(floor(tile)) - 0.50) * visibility;
}

float asphaltAggregate(vec2 road) {
  vec2 p = mat2(0.87, -0.49, 0.49, 0.87) * road * 34.0;
  vec2 footprint = fwidth(p);
  float width = max(footprint.x, footprint.y);
  float visibility = 1.0 - smoothstep(0.26, 1.12, width);
  if (visibility < 0.002) return 0.0;
  float seed = hash21(floor(p));
  vec2 chip = fract(p) - vec2(0.40, 0.40) - 0.20 * fract(seed * vec2(17.31, 29.53));
  float outline = max(abs(chip.x), max(abs(chip.y), abs(chip.x + chip.y) * 0.68));
  float radius = 0.19 + fract(seed * 23.71) * 0.13;
  float edge = min(0.28, 0.024 + width * 0.42);
  float body = 1.0 - smoothstep(radius - edge, radius + edge, outline);
  float shoulder = 1.0 - smoothstep(radius + edge, radius + edge * 2.0, outline);
  return visibility * ((0.045 + seed * 0.46) * body - shoulder * 0.11 - 0.045);
}

// Slush and salt grime on the car (carFrame = origin, amount). Masked in the
// car's own frame - low on the body, fanned up behind each wheel, coating the
// tail in the wake - and textured in the part's local frame, so it turns with
// the wheels. Returns coverage 0..1 and the grime albedo.
float carGrimeMask(out vec3 albedo) {
  vec3 f = normalize(lampAxis), r = lampRight, u = normalize(cross(f, r));
  vec3 d = world - carFrame.xyz;
  vec3 p = vec3(dot(d, r), dot(d, u), dot(d, f));
  float h = p.y + 0.56;
  // Nothing inside the cabin collects road grime: crew, cage, seats, levers. (Their separate
  // meshes would otherwise read as wheel parts below and get brake dust.)
  albedo = vec3(0.0);
  if (abs(p.x) < 0.78 && p.y > -0.3 && p.y < 0.86 && p.z > -0.95 && p.z < 0.88) return 0.0;
  bool attached = distance(local, p) > 0.3;   // wheels, hubs, suspension
  // Rotated off the axes: value noise on an aligned lattice reads as squares.
  vec3 q = mat3(0.80, 0.36, -0.48, -0.48, 0.80, -0.36, 0.36, 0.48, 0.80) * (attached ? local * 1.7 : p);
  float amount = carFrame.w;
  bool wheel = attached && length(local) < 0.36 && mat != 18;
  vec2 at = mat2(0.8, -0.6, 0.6, 0.8) * local.yz;
  // Spray streaks run back along the flank, sloping slightly down; sheared off the lattice.
  vec2 streakAt = attached ? vec2(q.z * 2.6, q.y * 17.0) + q.x * 3.0
    : vec2(p.z * 2.6 + p.y * 0.7, p.y * 17.0 + p.z * 0.9) + p.x * 3.0;
  // One two-octave noise serves both the wheel dust and the flank streaks (each pixel needs
  // only one): every noise call is inlined into this giant shader and costs link time.
  float n = noise21(wheel ? at * 34.0 + local.x * 9.0 : streakAt) * 0.6
    + noise21(wheel ? at * 97.0 : streakAt * vec2(2.7, 1.9) + 4.0) * 0.4;
  n = mix(0.5, n, detailVisibility(wheel ? at * 97.0 : streakAt * 2.0));
  if (wheel) {
    // Rims, rotors and calipers: brake dust and dried road film, carried by the
    // (rotating) part itself, heaviest in the barrel and towards the hub face.
    float r = length(local.yz);
    float dust = 0.38 + 0.4 * smoothstep(0.133, 0.2, r) + 0.3 * (1.0 - smoothstep(0.07, 0.112, local.x));
    float cover = clamp((dust * mix(0.75, 1.1, amount) + (n - 0.5) * 0.6) * 0.9, 0.0, 0.9)
      * smoothstep(0.0, 0.2, amount);   // fresh wheels at the start line
    albedo = mix(vec3(0.05, 0.042, 0.035), vec3(0.17, 0.16, 0.15), smoothstep(0.6, 0.85, n));
    return cover;
  }
  float wobble = noise21(q.zy * vec2(2.3, 4.1) + q.x) - 0.5;
  float low = 1.0 - smoothstep(0.08, 0.28 + 0.24 * amount, h + wobble * 0.14);
  float fan = 0.0;
  for (int axle = 0; axle < 2; axle++) {
    vec2 hub = vec2(p.z - (axle == 0 ? 1.24 : -1.24), h - 0.32);
    float reach = length(hub);
    float behind = smoothstep(0.25, -0.35, hub.x / (reach + 0.05));
    fan = max(fan, (1.0 - smoothstep(0.28, 0.58 + 0.2 * amount, reach)) * behind);
  }
  float tail = (1.0 - smoothstep(-2.25, -1.9, p.z)) * (1.0 - smoothstep(0.25, 0.75, h));
  float sideFace = smoothstep(0.55, 0.85, abs(p.x));
  // Wheel spray coats the flanks, not the panels facing the sky.
  float upward = smoothstep(0.35, 0.8, dot(normalize(norm), u));
  float mask = max(low, max(fan * sideFace * (1.0 - upward), tail * 0.85));
  // Droplets speckle the edges.
  float streak = n;
  float speck = noise21(q.zy * 41.0 + q.x * 7.0);
  speck = mix(0.5, speck, detailVisibility(q.zy * 41.0));
  float cover = smoothstep(0.32, 0.62, mask * amount * 1.25 + (streak - 0.5) * 0.55 + (speck - 0.5) * 0.25)
    * smoothstep(0.02, 0.2, mask);   // noise alone must not speckle clean panels
  // Thick, wet slush is dark and brown; thin dried film is pale salt.
  float thick = smoothstep(0.55, 0.95, mask * amount * 1.3 + (streak - 0.5) * 0.4);
  albedo = mix(vec3(0.33, 0.315, 0.29), vec3(0.15, 0.135, 0.115), thick);
  // Thin film dulls the paint; only thick slush hides it.
  // (The noise terms alone pass the threshold, so fade out to a clean car at amount 0.)
  return cover * mix(0.5, 0.9, thick) * (attached ? (mat == 18 ? 0.35 : 0.7) : 1.0)
    * smoothstep(0.0, 0.12, amount);
}

vec3 terrainSurface(vec3 n, out float textureTone, out float exposedRock) {
  vec2 q = vec2(world.x * 0.057 + world.z * 0.038,
    world.y * 0.087 + world.x * 0.021 - world.z * 0.013);
  float crust = noise21(q * 0.67);
  float fissure = noise21(q * vec2(1.62, 0.77) + crust * 2.4);
  float fractured = smoothstep(0.18, 0.47, fissure);
  exposedRock = 1.0 - smoothstep(0.29, 0.78, tint.r);
  textureTone = 0.83 + crust * 0.21 + exposedRock * 0.35 * (fractured - 0.44);
  vec2 strata = q * vec2(0.44, 3.1) + vec2(fissure, crust) * 1.4;
  float visibility = detailVisibility(strata) * exposedRock;
  if (visibility < 0.01) return n;
  vec3 rock = heightField(strata);
  textureTone += visibility * 0.29 * (rock.x - 0.5);
  vec3 incline = rock.y * vec3(0.025, 0.0, 0.017) + rock.z * vec3(0.065, 0.270, -0.040);
  return normalize(n - visibility * 0.58 * (incline - n * dot(n, incline)));
}

void main() {
  motion = screenMotion(currentClip, previousClip);
  motion.z = vehicle;
  if (mat == 13) {
#ifdef HDR_OUTPUT
    pixel = vec4(tint.rgb * tint.rgb, tint.a * exposure);
#else
    pixel = vec4(tint.rgb, tint.a * exposure);
#endif
    return;
  }
  float ao = 1.0;
#ifdef USE_AO
  ao = texture(occlusionMap, gl_FragCoord.xy * screenTexel).r;
#endif
  vec3 toEye = eye - world;
  float distanceToEye = length(toEye);
  vec3 view = toEye / max(0.001, distanceToEye);
  vec3 n = normalize(norm);
  vec3 geometryNormal = n;
#ifdef FOLIAGE
  // Same hashed test as the depth prepass, so the depth-equal pass agrees.
  if (foliageCut(tint.xy)) discard;
  vec4 spray = texture(sprayMap, tint.xy);
#endif
#ifdef TERRAIN_MAP
  Ground ground = terrainGround(world);
  n = ground.normal;
  geometryNormal = ground.macro;
#endif
  SurfaceDetail detail = SurfaceDetail(vec4(0.5, 0.5, 0.5, 0.78), n, 0.0);
  float polish = 0.0;
#ifdef USE_MATERIAL_DETAIL
  if (mat == 12) n = coatTexture(n, distanceToEye, polish);
  else {
    detail = nearMaterial(n, distanceToEye);
    n = detail.normal;
  }
#endif
  float terrainTone = 1.0, exposedRock = 0.0;
#ifndef TERRAIN_MAP
  if (mat == 14) n = terrainSurface(n, terrainTone, exposedRock);
#endif
  // Road-space vertices (environment.js lane()) carry 100 + lateral offset in
  // alpha and the stage distance in blue; their colour is near-grey, b = 2g - r.
  bool roadSpace = tint.a > 50.0;
  float roadLat = tint.a - 100.0;
  float roadS = tint.b;
  vec3 tintColor = roadSpace ? vec3(tint.r, tint.g, 2.0 * tint.g - tint.r) : tint.rgb;
  float incidence = max(dot(n, view), 0.0);
  float skylight = max(0.0, n.y);
  float direct = max(0.0, dot(n, sun));
#ifdef TERRAIN_MAP
  // Light scatters inside snow: its terminator is soft, not a hard n.l edge.
  direct = mix(direct, max(0.0, (dot(n, sun) + 0.28) / 1.28), ground.snow);
#endif
#ifdef FOLIAGE
  // A crown is a cloud of needles: light wraps around it.
  direct = max(0.0, (dot(n, sun) + 0.45) / 1.45);
#endif
  vec2 portal = galleryLighting();
  float gallery = portal.x;
  float receiver = max(0.0, dot(geometryNormal, sun));
#ifdef FOLIAGE
  receiver = max(receiver, 0.25);   // always shadow-test the far side of a crown
#endif
  float visibility = receiver > 0.03 ? sunVisibility(receiver) : 1.0;
  float terrainSun = mix(mountainShade, 1.0, smoothstep(36.0, 175.0, distanceToEye));
  float sunlit = min(gallery, mix(0.038, 1.0, visibility) * terrainSun);
  // Sun and sky are veiled by the mist where the surface is, not where the camera is.
  float localMist = fog.y > -1000.0 ? mistDensity(world, fog.y) : 0.0;
  float warmLight = (1.0 - localMist * 0.84) * sunlit;
  vec3 ambient = openSkyLight(n, sun, localMist);
  float cabinSky = 1.0;
  if (vehicle > 0.5 && mat != 12 && mat != 6 && mat != 7) {
    // Inside the cabin the sky is seen only through the glass: ambient falls towards the floor
    // and the rear. (The IBL probe and openSkyLight assume an open hemisphere.)
    vec3 cabinF = normalize(lampAxis), cabinU = normalize(cross(cabinF, lampRight));
    vec3 cabinD = world - carFrame.xyz;
    vec3 cabinP = vec3(dot(cabinD, lampRight), dot(cabinD, cabinU), dot(cabinD, cabinF));
    float inside = step(abs(cabinP.x), 0.80) * step(-0.33, cabinP.y) * step(cabinP.y, 0.80) * step(-0.95, cabinP.z)
      * step(dot(cabinP - vec3(0.0, 0.317, 0.854), vec3(0.0, 0.814, 0.581)), -0.01);
    float open = mix(0.16, 0.6, smoothstep(-0.30, 0.62, cabinP.y)) * mix(0.75, 1.0, smoothstep(-0.8, 0.6, cabinP.z));
    cabinSky = mix(1.0, open, inside);
  }
  float aperture = galleryRoof.w * dot(n.xz, galleryAxis.zw);
  vec3 room = mix(vec3(0.135, 0.175, 0.211), vec3(0.34, 0.45, 0.55),
    clamp(0.27 + 0.44 * aperture + 0.29 * skylight, 0.0, 1.0));
  ambient = mix(ambient, room, portal.y) * ao * cabinSky;
  vec3 illumination = ambient + directSunlight() * direct * warmLight;
  if ((headLamp.w > .012 || rearLamp.w > .012) &&
      (mat == 1 || mat == 2 || mat == 3 || mat == 10 || mat == 11 || mat == 14)) {
    illumination += vehicleLight(n);
  }
  vec3 base = tintColor * tintColor;
#ifdef TERRAIN_MAP
  base = ground.albedo;
#endif
  float fresnel = fifth(1.0 - incidence);
  vec3 specular = vec3(0.0);
  float alpha = roadSpace ? 1.0 : tint.a;
#ifdef FOLIAGE
  // Vertex colour is (atlas u, atlas v, shade, snow). Snow lies on the upper,
  // outer needles; inner needles are shadowed by the spray itself.
  float lying = clamp(tint.w * smoothstep(0.15, 0.75, n.y) * (0.4 + 0.8 * spray.b) * (1.0 - 0.5 * spray.g), 0.0, 1.0);
  base = mix(vec3(0.020, 0.035, 0.022) * tint.z * spray.g * (0.75 + 0.5 * spray.b),
    vec3(0.72, 0.75, 0.79), lying);
  alpha = 1.0;
#endif

  if (mat == 1 || mat == 2) {
    vec2 road = world.xz;
    float aggregate = detail.weight > 0.99 ? 0.0 : asphaltAggregate(road) * (1.0 - detail.weight);
    aggregate += (detail.field.r - 0.5) * detail.weight * 1.20;
    // Broad repairs sit beneath small, window-filtered chips in the binder.
    float seal = noise21(road * 0.39);
    float broad = noise21(road * vec2(0.037, 0.053) + vec2(5.6, -1.8));
    base *= 0.84 + 0.28 * broad + 0.13 * seal + 0.43 * aggregate;
    if (mat == 1 && roadSpace) {
      // Winter pass road. Traffic keeps two dark, damp, polished wheel tracks
      // per lane; salt dries to a pale haze between them and on the crown;
      // grit and slush gather at the broken edge; old cracks are sealed with
      // glossy bitumen.
      float lateral = abs(roadLat);
      vec2 w = world.xz;
      float wander = (noise21(w * 0.043) - 0.5) * 0.42;
      float t1 = (lateral - 1.36 - wander) / 0.42;
      float t2 = (lateral - 3.04 - wander * 0.7) / 0.46;
      float track = max(exp(-t1 * t1), 0.88 * exp(-t2 * t2));
      float haze = noise21(w * vec2(0.27, 0.19) + 3.1) * 0.65 + noise21(w * 1.9 - 7.0) * 0.35;
      float edge = smoothstep(3.72, 4.34, lateral + (noise21(w * 0.83) - 0.5) * 0.42);
      float salt = clamp((1.0 - track) * smoothstep(0.42, 0.85, haze) * 0.55 + edge * 0.3, 0.0, 1.0);
      float damp = track * smoothstep(0.30, 0.75, 0.7 * noise21(w * 0.11 + 9.0) + 0.3 * haze);
      float slush = edge * smoothstep(0.35, 0.65, noise21(w * vec2(0.9, 1.3) + 1.7));
      float lumps = slush * smoothstep(0.58, 0.72, noise21(w * 4.1 + 2.0) * 0.7 + noise21(w * 13.0) * 0.3)
        * detailVisibility(w * 4.1);

      // Sealed cracks: transverse thermal cracks at irregular spacing, each
      // across part of the width, and the seam between the two paving runs.
      float span = max(max(fwidth(roadS), fwidth(roadLat)), 1e-4);
      float cell = floor(roadS / 6.5);
      vec4 h = vec4(hash21(vec2(cell, 7.0)), hash21(vec2(cell, 3.0)), hash21(vec2(cell, 11.0)), hash21(vec2(cell, 17.0)));
      float crackS = (cell + 0.15 + 0.7 * h.x) * 6.5 + roadLat * (h.y - 0.5) * 0.16
        + (noise21(vec2(roadLat * 1.7, cell * 3.1)) - 0.5) * 0.22 + 0.015 * sin(roadLat * 19.0 + cell * 1.7) * sin(roadLat * 5.3 + cell);
      float reach = step(mix(-4.6, -0.5, h.z), roadLat) * step(roadLat, mix(0.5, 4.6, h.w)) * step(0.3, h.y);
      // Small variations by sine products, not noise: each noise call is inlined (link time).
      float halfWidth = 0.016 + 0.004 * sin(roadLat * 4.6 + cell * 3.7) * sin(roadLat * 1.9 + cell);
      float crack = clamp((halfWidth - abs(roadS - crackS)) / span + 0.5, 0.0, 1.0)
        * min(1.0, 2.0 * halfWidth / span) * reach;
      float seam = abs(roadLat - 0.07 - 0.045 * sin(roadS * 0.59) * sin(roadS * 0.23 + 1.0));
      crack = max(crack, clamp((0.02 - seam) / span + 0.5, 0.0, 1.0) * min(1.0, 0.04 / span)
        * smoothstep(0.35, 0.5, 0.5 + 0.5 * sin(roadS * 0.11 + 4.0) * sin(roadS * 0.047 + 1.3)));

      // Repair patches: a lane-wide rectangle of newer, darker asphalt with a
      // sealed joint all round, a few per kilometre.
      float block = floor(roadS / 23.0);
      vec4 k = vec4(hash21(vec2(block, 23.0)), hash21(vec2(block, 29.0)), hash21(vec2(block, 31.0)), hash21(vec2(block, 37.0)));
      float side = k.y < 0.5 ? -1.0 : 1.0;
      float s0 = block * 23.0 + 2.0 + 9.0 * k.z, s1 = s0 + 3.0 + 9.0 * k.w;
      float l0 = side * (0.1 + 0.25 * k.z), l1 = side * (3.4 + 0.9 * k.w);
      vec2 inside = vec2(min(roadS - s0, s1 - roadS), min(roadLat - min(l0, l1), max(l0, l1) - roadLat));
      float patched = step(0.62, k.x);
      float within = patched * clamp(min(inside.x, inside.y) / span + 0.5, 0.0, 1.0);
      float rim = patched * clamp((0.03 - abs(min(inside.x, inside.y))) / span + 0.5, 0.0, 1.0) * min(1.0, 0.06 / span);
      crack = max(crack * (1.0 - within), rim) * (1.0 - edge);
      track *= 1.0 - 0.45 * within;
      salt *= 1.0 - 0.6 * within;
      base *= mix(1.0, 0.68, within);

      base *= mix(1.0, 0.74, track) * mix(1.0, 0.8, damp);
      base = mix(base, vec3(0.26, 0.26, 0.27), salt * 0.35);
      base = mix(base, vec3(0.16, 0.155, 0.15), slush * 0.8);
      base = mix(base, vec3(0.36, 0.37, 0.39), lumps * 0.6);
      base = mix(base, vec3(0.022, 0.022, 0.024), crack * 0.85);

      float roughness = clamp(0.88 - 0.24 * track - 0.30 * damp - 0.15 * crack - 0.12 * within + 0.1 * salt
        - 0.42 * slush * (1.0 - lumps), 0.14, 0.92);
      float alphaSquared = filteredAlphaSquared(roughness, normalVariance(geometryNormal));
      float f = roughFresnel(0.04, roughness, incidence);
      vec3 ray = reflect(-view, n);
      specular += environmentReflection(ray, 0.026 + 0.58 * roughness * roughness) * f
        * mix(0.57, 1.0, gallery);
      // Dry chip seal scatters most of the low sun; damp tracks and fresh
      // bitumen give the silver glare.
      specular += directSunlight() * specularSun(n, view, alphaSquared, vec3(0.04)) * warmLight
        * mix(0.35, 1.0, max(damp, max(crack, within * 0.6)));
    }
    if (mat == 2) {
      vec2 relative = road - galleryOrigin.xz;
      vec2 across = galleryAxis.zw * 1.28, along = galleryAxis.xy * 0.33;
      vec2 runnel = vec2(dot(relative, across), dot(relative, along));
      vec3 water = heightField(runnel);
      float porosity = (detail.field.a - 0.81) * detail.weight;
      float film = mix(0.28, 0.98, smoothstep(0.22, 0.76, water.x * 0.68 + seal * 0.32 + porosity * 0.22));
      vec2 slope = (water.y * across + water.z * along) * detailVisibility(runnel) * (0.021 - 0.012 * film);
      vec3 filmNormal = mix(n, geometryNormal, film * 0.84);
      vec3 rippled = normalize(filmNormal - vec3(slope.x, 0.0, slope.y));
      vec3 waterRay = reflect(-view, rippled);
      // Water's IOR is about 1.33. Absorption darkens the asphalt seen under the film.
      float f = schlick(vec3(0.020), dot(rippled, view)).r;
      base *= mix(0.78, 0.53, film) * (1.0 - film * f * 0.72);
      float roughness = clamp(mix(0.43, 0.14, film) + porosity * (0.26 - 0.15 * film), 0.12, 0.5);
      float alphaSquared = filteredAlphaSquared(roughness, normalVariance(rippled));
      vec3 reflectedLight = environmentReflection(waterRay, 0.035 + sqrt(alphaSquared) * 0.38);
#ifdef USE_WET_REFLECTION
      if (wetProbe.z > 0.5) {
        vec2 uv = gl_FragCoord.xy * wetProbe.xy + slope * vec2(0.19, 0.10);
        vec4 vehicle = texture(wetMirror, clamp(uv, vec2(0.001), vec2(0.999)));
        float definition = smoothstep(0.31, 0.86, film);
        reflectedLight = reflectedLight * (1.0 - vehicle.a * definition) + vehicle.rgb * definition;
      }
#endif
      specular += reflectedLight * (0.018 + f * 0.82) * film * mix(0.57, 1.0, gallery);
      vec3 glint = specularSun(rippled, view, alphaSquared, vec3(0.020));
      specular += vec3(1.31, 0.86, 0.46) * glint * film * warmLight;
    }
  } else if (mat == 21) {
    // Tyre mark (marks.js): colour = (position across the tread, stage distance, snow rut flag,
    // opacity). One specular evaluation serves both kinds (fxc inlines every call site).
    float across = tint.r, along = tint.g;
    float markRough = 0.45, markSpec = 0.6;
    if (tint.b > 0.5) {
      // Snow rut: a compacted, slightly icy floor printed with the tread's chevrons, between
      // berms of pushed-up snow; ragged where the bank crumbles back in.
      float x = abs(across * 2.0 - 1.0);
      float crumble = 0.12 * (noise21(vec2(along * 4.0, across * 3.0)) - 0.5);
      float floor = 1.0 - smoothstep(0.58, 0.7, x + crumble);
      float chevron = smoothstep(0.35, 0.65, fract(along * 6.5 + x * 0.9 + crumble * 2.0));
      float printed = mix(1.0, 0.86 + 0.14 * chevron, detailVisibility(vec2(along * 6.5, x)));
      float berm = smoothstep(0.62, 0.78, x) * (1.0 - smoothstep(0.86, 1.0, x + crumble));
      // Compacted, wetted floor reads darker than the snow or slush around it; berms blend in.
      base = mix(vec3(0.34, 0.38, 0.43) * printed, vec3(0.82, 0.85, 0.88), berm);
      base *= 0.92 + 0.12 * noise21(vec2(along * 1.7, across * 5.0));
      alpha = tint.a * mix(0.8, 0.45, berm) * (1.0 - smoothstep(0.88, 1.0, x + crumble));
      markRough = mix(0.32, 0.6, berm);
      markSpec = 0.7 * floor;
    } else {
      // Rubber smears in streaks along the travel, with ragged soft edges; slightly polished.
      float streak = noise21(vec2(across * 6.0, along * 0.45)) * 0.55 + noise21(vec2(across * 17.0, along * 2.1)) * 0.45;
      float edge = 1.0 - smoothstep(0.55, 1.0, abs(across * 2.0 - 1.0) + 0.25 * (noise21(vec2(along * 3.0, across)) - 0.5));
      alpha = tint.a * edge * mix(0.45, 1.0, smoothstep(0.3, 0.7, streak));
      base = vec3(0.0032, 0.0031, 0.0033);
    }
    float alphaSquared = filteredAlphaSquared(markRough, normalVariance(geometryNormal));
    specular += directSunlight() * specularSun(n, view, alphaSquared, vec3(0.04)) * warmLight * markSpec;
  } else if (mat == 20) {
    // Gneiss blocks (rocks.js): mottled tone projected on the planes the face
    // looks along, faint dipping strata, and snow lying on the top faces.
    vec3 w3 = pow(abs(n), vec3(4.0));
    w3 /= w3.x + w3.y + w3.z;
    float mott = w3.x * noise21(world.zy * 0.43) + w3.y * noise21(world.xz * 0.43 + 7.0) + w3.z * noise21(world.xy * 0.43 - 3.0);
    float fine = w3.x * noise21(world.zy * 2.3 + 5.0) + w3.y * noise21(world.xz * 2.3 + 3.0) + w3.z * noise21(world.xy * 2.3 - 9.0);
    fine = mix(0.5, fine, detailVisibility(vec2(dot(world, vec3(2.3)), world.y * 2.3)));
    float layer = sin((world.y * 0.9 + dot(world.xz, vec2(0.12, -0.08)) + mott * 2.0) * 6.2831853)
      * (1.0 - smoothstep(0.2, 0.6, fwidth(world.y * 0.9)));
    base *= 0.62 + 0.55 * mott + 0.30 * (fine - 0.5) + 0.08 * layer;
    float cap = smoothstep(0.58, 0.82, n.y + 0.35 * (noise21(world.xz * 0.7) - 0.5));
    base = mix(base, vec3(0.74, 0.77, 0.80), cap);
  } else if (mat == 3 || mat == 4 || mat == 10) {
    vec2 stone = world.xz + world.y * vec2(0.31, 0.86);
    float mottling = noise21(stone * 0.64);
    float grain = detail.weight > 0.99 ? 0.0 : filteredGrain(stone, mat == 3 ? 21.0 : 14.0);
    grain = mix(grain, (detail.field.r - 0.5) * 1.27, detail.weight);
    if (mat == 3) {
      vec2 driven = stone * vec2(0.78, 2.15);
      float wind = noise21(driven * 0.8 + vec2(mottling, -mottling) * 1.86);
      base *= 0.86 + 0.16 * mottling + 0.09 * wind + (0.12 + 0.15 * detail.weight) * grain;
      float sparkle = max(0.0, grain - 0.37) * 0.26 * direct;
      if (roadSpace) {
        // Ploughed bank: a toe of grey slush and grit against the asphalt,
        // traffic spray thinning up the face, clean snow on the crest.
        float outside = abs(roadLat) - 4.4;
        // Noise in road space (along the stage, across + up the bank): world xz smears into
        // vertical teeth on the steep faces under the rails.
        vec2 w = mat2(0.8, -0.6, 0.6, 0.8) * vec2(roadS, (abs(roadLat) + world.y) * 1.6);
        float toe = 0.34 + 0.24 * noise21(w * 0.7) + 0.1 * noise21(w * 3.1);
        float slush = 1.0 - smoothstep(toe - 0.14, toe + 0.06, outside);
        float spray = exp(-outside / 0.7) * (0.5 + 0.5 * noise21(w * vec2(1.3, 0.9) + 4.0))
          * (0.7 + 0.3 * noise21(w * 5.3)) * (1.0 - slush);
        base = mix(base, vec3(0.31, 0.295, 0.27), clamp(spray, 0.0, 1.0) * 0.7);
        float chunks = smoothstep(0.6, 0.72, noise21(w * 6.1 - 1.0) * 0.65 + noise21(w * 17.0) * 0.35)
          * detailVisibility(w * 6.1);
        base = mix(base, mix(vec3(0.15, 0.148, 0.143), vec3(0.34, 0.35, 0.36), chunks), slush);
        sparkle *= 1.0 - max(slush, spray * 0.8);
        float roughness = mix(0.62, 0.2, slush * (1.0 - chunks));
        float alphaSquared = filteredAlphaSquared(roughness, normalVariance(geometryNormal));
        float f = roughFresnel(0.02, roughness, incidence);
        specular += (environmentReflection(reflect(-view, n), 0.026 + 0.58 * roughness * roughness) * f
          + directSunlight() * specularSun(n, view, alphaSquared, vec3(0.02)) * warmLight) * slush;
      }
      specular += vec3(1.04, 0.89, 0.68) * sparkle * warmLight;
    } else if (mat == 4) {
      vec2 veins = vec2(dot(world, vec3(0.69, 1.13, 0.27)), dot(world, vec3(-0.52, 0.22, 0.64)));
      float fault = noise21(veins * vec2(1.11, 0.37) + mottling * 1.75);
      float cleft = smoothstep(0.15, 0.33, abs(fault - 0.47));
      base *= 0.70 + 0.48 * mottling + 0.26 * cleft + (0.33 + 0.15 * detail.weight) * grain;
    } else {
      float runoff = noise21(vec2(stone.x * 3.4, world.y * 0.37) + 0.27);
      float bloom = smoothstep(0.40, 0.77, mottling);
      base *= (0.74 + 0.26 * runoff + 0.23 * bloom + grain * (0.19 + detail.weight * 0.40));
      base += vec3(0.013, 0.011, 0.007) * bloom;
#ifdef USE_MATERIAL_DETAIL
      if (detail.weight > 0.023 && abs(n.y) < 0.62) {
        vec3 offset = world - galleryOrigin.xyz;
        float along = dot(offset.xz, galleryAxis.xy);
        float side = dot(offset.xz, galleryAxis.zw);
        float elevation = offset.y - along * galleryRoof.y;
        if (along > -2.0 && along < galleryOrigin.w + 2.0 && abs(side) < galleryRoof.x + 2.1) {
          float foot = 1.0 - smoothstep(0.18, 1.09 + runoff * 0.29, elevation);
          float capillary = foot * (0.13 + 0.24 * runoff);
          float mineralLip = smoothstep(0.56, 0.78, foot) * (1.0 - smoothstep(0.78, 0.94, foot));
          base *= mix(vec3(1.0), vec3(0.66, 0.79, 0.77), capillary * detail.weight);
          base += vec3(0.055, 0.047, 0.033) * mineralLip * runoff * detail.weight;
        }
      }
#endif
    }
#ifdef FOLIAGE
  } else if (mat == 19) {
    // Low sun behind a crown shines through the needle tips.
    float behind = pow(max(0.0, dot(-view, sun)), 4.0);
    specular += base * directSunlight() * warmLight * behind * (1.0 - lying) * 2.2 * (1.0 - spray.g * 0.5);
#endif
  } else if (mat == 14) {
#ifdef TERRAIN_MAP
    float grain = filteredGrain(world.xz + world.y * vec2(0.31, 0.86), 21.0);
    specular += vec3(1.04, 0.89, 0.68) * max(0.0, grain - 0.37) * 0.26 * direct * warmLight * ground.sparkle;
#else
    base *= terrainTone;
    base += vec3(0.010, 0.015, 0.020) * (1.0 - skylight) * exposedRock;
#endif
  } else if (mat == 5 || mat == 6 || mat == 12 || mat == 15 || mat == 16) {
    float roughness = mat == 12 ? 0.075 + polish : mat == 16 ? 0.31 : mat == 5 ? 0.40 : 0.06;
    vec3 reflectance = mat == 5 ? mix(vec3(0.06), sqrt(base) * 0.64, 0.31)
      : mat == 15 ? vec3(0.62, 0.69, 0.73) : vec3(0.040);
    // Specular antialiasing measures the geometric normal's screen-space change;
    // the orange-peel micro-normal varies every pixel and would blur every reflection.
    float variance = normalVariance(geometryNormal);
    float alphaSquared = filteredAlphaSquared(roughness, variance);
    float reflectionBlur = 0.026 + sqrt(alphaSquared) * 0.58;
    vec3 ray = reflect(-view, n);
    vec3 reflection = (mat == 5 ? environmentReflection(ray, reflectionBlur) * (0.56 + 0.44 * gallery)
      : carReflection(ray, reflectionBlur));
    vec3 interfaceF = schlick(reflectance, incidence);
    vec3 lobe = specularSun(n, view, alphaSquared, reflectance);
    vec3 sunlight = vec3(1.23, 0.91, 0.59) * warmLight;
    vec3 highlight = sunlight * lobe;
    if (mat == 6) {
      // The cockpit's own windscreen pane (alpha ~0) carries only the road film: seen from inside,
      // the glass reflects the dark dash, not the sky.
      float inner = step(tint.a, 0.01);
      base *= 0.43 * (1.0 - interfaceF);
      specular += (reflection * interfaceF * 0.76 + highlight) * (1.0 - inner);
      alpha *= mix(0.78, 1.13, fresnel);
      if (vehicle > 0.5 && carFrame.w > 0.0) {
        // Road film building up over the stage: dried spray droplets and a thin film, streaked up
        // and outwards by the airflow; heaviest low on the glass and by the pillars, where the
        // parked wipers never reach. A dirty screen scatters the low sun into a veiling haze.
        float amount = clamp((carFrame.w - 0.25) * 1.6, 0.0, 1.0);
        float low = 1.0 - smoothstep(0.30, 0.66, local.y);
        // Side glass faces the car's right axis: there only wheel spray reaches, low down.
        float sideGlass = smoothstep(0.55, 0.8, abs(dot(n, lampRight)));
        float pillar = smoothstep(0.40, 0.72, abs(local.x)) * (1.0 - sideGlass);
        // Streaks on rotated axes; droplets as round spots jittered one per cell.
        vec2 at = mat2(0.8, -0.6, 0.6, 0.8) * vec2(local.x * 30.0, local.y * 7.0 - abs(local.x) * 4.0 + local.z * 5.0);
        // Analytic streaks (no noise call: fxc inlines each one into this giant shader).
        float streak = smoothstep(0.55, 0.95, 0.5 + 0.5 * sin(at.x + 2.6 * sin(at.y * 0.9)));
        // Droplets mapped in the glass's own plane (side panes lie in y-z), so they stay round.
        vec2 cell = (sideGlass > 0.5 ? local.zy + local.x * 0.37 : local.xy + local.z * 0.37) * 46.0, id = floor(cell);
        vec2 jitter = vec2(hash21(id), hash21(id + 17.0)) - 0.5;
        float radius = 0.12 + 0.22 * hash21(id + 5.0);
        float spots = (1.0 - smoothstep(radius * 0.6, radius, length(fract(cell) - 0.5 - jitter * 0.5))) * step(mix(0.35, 0.66, sideGlass), hash21(id + 9.0));
        float dirt = amount * clamp((0.2 + 0.8 * max(low, pillar)) * (0.35 * streak * (1.0 - sideGlass) + 0.65 * spots), 0.0, 1.0);
        vec3 film = vec3(0.62, 0.60, 0.56);   // dried road salt
        base = mix(base, film, dirt);
        alpha = max(alpha, dirt * 0.38);
        specular += directSunlight() * warmLight * film * dirt * pow(max(0.0, dot(-view, sun)), 5.0) * 1.6;
      }
    } else if (mat == 15) {
      // Silvered glass (tinted vertex colour) vs chrome lamp reflectors.
      float silvered = step(base.r + 0.04, base.b);
#ifdef USE_IBL
      if (silvered > 0.5 && rearForward.w > 0.5) {
        float depth = dot(ray, rearForward.xyz);
        vec2 uv = vec2(dot(ray, rearRight.xyz) / rearRight.w, dot(ray, rearUp.xyz) / rearUp.w) / max(depth, 1e-3) * 0.5 + 0.5;
        if (depth > 0.2 && all(greaterThan(uv, vec2(0.004))) && all(lessThan(uv, vec2(0.996)))) {
          reflection = texture(rearView, uv).rgb;
        }
      }
#endif
      base *= mix(0.4, 0.02, silvered);
      specular += reflection * mix(interfaceF * 0.89, vec3(0.88), silvered) + highlight;
    } else if (mat == 12) {
      // The clear coat takes the first interface reflection. Light transmitted
      // on entry and exit interacts with a rougher, colored binder underneath.
      vec3 binder = vec3(0.027) + base * 0.20;
      float flake = filteredGrain(local.xz + local.y * vec2(0.43, 0.77), 119.0);
      vec3 substrate = specularSun(n, view, filteredAlphaSquared(0.47, variance), binder)
        * (1.0 + flake * 0.24);
      // Pigmented binder albedo of a red solid paint is ~0.4, well below the
      // vertex tint; the clear coat reflects with its full Fresnel weight.
      vec3 transmission = 1.0 - interfaceF;
      base *= 0.58 * transmission;
      specular += reflection * (interfaceF + binder * transmission * 0.22)
        + highlight + sunlight * substrate * transmission * transmission;
    } else if (mat == 16) {
      float frequency = local.x * 330.0;
      float mould = mix(0.95, 0.87 + 0.13 * abs(sin(frequency)), 1.0 - smoothstep(0.6, 3.1, fwidth(frequency)));
      base *= mould;
      specular += reflection * interfaceF * 0.47 + highlight * 0.68;
    } else {
      base *= 1.0 - interfaceF * 0.42;
      specular += reflection * interfaceF * 0.64 + highlight * 0.74;
    }
  } else if (mat == 8 || mat == 17 || mat == 18 || mat == 22) {
    // Smooth, rotated grain: hashed cells read as hard squares up close. Cloth (22): a fine
    // twill-like weave and a soft grazing sheen, as woven Nomex scatters light near the rim.
    vec2 grainAt = mat2(0.8, -0.6, 0.6, 0.8) * (local.xz + local.y * vec2(0.69, 0.89)) * (mat == 17 ? 260.0 : mat == 22 ? 620.0 : 140.0);
    float grain = (noise21(grainAt) - 0.5) * detailVisibility(grainAt);
    float pores = mat == 17 ? 0.19 : mat == 22 ? 0.10 : 0.24;
    if (mat == 22) {
      float rim = pow(1.0 - incidence, 3.0);
      specular += (base * 0.8 + 0.008) * rim * (0.2 * skylight + 0.45 * direct * warmLight);
    }
    base *= 0.78 + skylight * 0.24 + pores * grain;
    if (mat == 18) {
      float buff = 0.5 + noise21(local.yz * 32.0);
      base *= 0.76 + 0.24 * buff;
    }
    specular += vec3(0.026, 0.032, 0.038) * fresnel * gallery;
  } else if (mat == 9) {
    float needles = hash21(floor(world.xz * 4.7 + world.y * 1.8));
    base *= (0.69 + skylight * 0.24 + needles * 0.18);
    illumination += vec3(0.17, 0.22, 0.11) * (1.0 - direct) * warmLight;
  } else if (mat == 11) {
    float wear = filteredGrain(world.xz + world.y * vec2(0.37, 0.61), 23.0);
    base *= 0.91 + 0.19 * wear;
    if (roadSpace) {
      // Road paint: chipped down to the asphalt in flakes, thinnest where
      // tyres cut the line, dulled by the same salt haze as the road.
      vec2 w = world.xz;
      // Flakes in road space, stretched along the direction of travel (tyres abrade along the
      // line) and rotated off the noise lattice; axis-aligned world noise read as torn chunks.
      vec2 v = mat2(0.8, -0.6, 0.6, 0.8) * vec2(roadS * 0.45, roadLat * 1.6);
      float flakes = noise21(v * 11.0) * 0.5 + noise21(v * 31.0 + 3.0) * 0.5;
      flakes = mix(0.5, flakes, detailVisibility(v * 31.0));
      float worn = smoothstep(0.6, 0.68, flakes + (noise21(w * 0.35) - 0.5) * 0.3);
      float asphalt = 0.1 * (0.84 + 0.28 * noise21(w * vec2(0.037, 0.053) + vec2(5.6, -1.8)));
      base = mix(base, vec3(asphalt, asphalt * 1.03, asphalt * 1.1), worn * 0.85);
      base *= 0.86 + 0.14 * noise21(w * 1.7);
    }
  }

#ifndef TERRAIN_MAP
  if (vehicle > 0.5 && carFrame.w > 0.0 && mat != 7 && mat != 6 && mat != 16 && mat != 15) {
    vec3 grime;
    float cover = carGrimeMask(grime);
    base = mix(base, grime, cover);
    specular *= 1.0 - 0.85 * cover;
  }
#endif
  specular *= mix(1.0, ao, 0.6);
  vec3 color = (base * illumination + specular) * exposure;
  if (mat == 7) color = mix(color, base * (1.69 * exposure), 0.9);
#ifndef TERRAIN_MAP
  if (vehicle > 0.5 && brakeGlow > 0.25 && mat == 5) {
    // Hot rotors: the friction ring glows dull red, then orange (front axle hotter).
    float ring = length(local.yz);
    bool rotor = ring > 0.094 && ring < 0.15 && local.x < 0.066 && local.x > 0.04;
    if (rotor && distance(world, carFrame.xyz) > 0.9) {
      float heat = brakeGlow * (dot(world - carFrame.xyz, lampAxis) > 0.0 ? 1.0 : 0.62);
      float glow = smoothstep(0.3, 1.0, heat);
      vec3 hue = mix(vec3(0.6, 0.035, 0.003), vec3(1.0, 0.26, 0.035), smoothstep(0.65, 1.0, heat));
      float band = smoothstep(0.094, 0.111, ring) * (1.0 - 0.45 * smoothstep(0.137, 0.15, ring));
      color += hue * (glow * glow * 0.8 * band * exposure);
    }
  }
#endif
  color = aerialPerspective(color, world, view, distanceToEye, fog, eyeAir);
  pixel = present(color, alpha);
}
`;

const distantFragment = `#version 300 es
precision highp float;
in vec3 world;
in vec3 norm;
in vec4 tint;
in vec4 currentClip;
in vec4 previousClip;
uniform vec3 eye;
uniform vec3 sun;
uniform vec2 fog;
uniform vec2 eyeAir;
layout(location=0) out vec4 pixel;
layout(location=1) out vec4 motion;
${atmosphere}
${terrainFieldsGLSL}
${output}
void main() {
  motion = screenMotion(currentClip, previousClip);
  vec3 toEye = eye - world;
  float distanceToEye = length(toEye);
  vec3 view = toEye / max(0.001, distanceToEye);
  vec3 n = normalize(norm);
  vec3 tintColor = tint.a > 50.0 ? vec3(tint.r, tint.g, 2.0 * tint.g - tint.r) : tint.rgb;
  vec3 base = tintColor * tintColor;
#ifdef TERRAIN_MAP
  Ground ground = terrainGround(world);
  n = ground.normal;
  base = ground.albedo;
#endif
  float direct = max(dot(n, sun), 0.0) * (tint.a > 50.0 ? 1.0 : tint.a);
  float localMist = fog.y > -1000.0 ? mistDensity(world, fog.y) : 0.0;
  vec3 beam = directSunlight() * direct * (1.0 - localMist * 0.84);
  vec3 radiance = base * (openSkyLight(n, sun, localMist) + beam);
  pixel = present(aerialPerspective(radiance, world, view, distanceToEye, fog, eyeAir), 1.0);
}
`;

const skyVertex = `#version 300 es
out vec2 uv;
void main() {
  uv = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  gl_Position = vec4(uv, 1.0, 1.0);
}
`;

const skyFragment = `#version 300 es
precision highp float;
in vec2 uv;
uniform vec3 forward;
uniform vec3 right;
uniform vec3 up;
uniform vec3 sun;
uniform vec2 field;
uniform float fog;        // mist density at the eye
uniform float mistBelow;  // metres the eye is below the mist top (negative above it)
uniform mat4 unjittered;
uniform mat4 previousSky;
uniform sampler2D cloudMap;
uniform vec3 cloudControl; // enabled, 1 / screen width, 1 / screen height
layout(location=0) out vec4 pixel;
layout(location=1) out vec4 motion;
${atmosphere}
${output}

void main() {
  vec3 ray = normalize(forward + uv.x * field.x * right + uv.y * field.y * up);
  motion = screenMotion(unjittered * vec4(ray, 0.0), previousSky * vec4(ray, 0.0));
  float sunAngle = max(0.0, dot(ray, sun));
  vec3 haze = airColor(ray, sun, fog);
  vec3 color;
  float clearSky = 1.0;
  if (cloudControl.x > 0.5) {
    vec4 cloud = texture(cloudMap, gl_FragCoord.xy * cloudControl.yz);
    color = skyRamp(ray, sun, fog) * cloud.a + cloud.rgb;
    clearSky = cloud.a;
  } else {
    color = sphericalClouds(skyRamp(ray, sun, fog), ray, sun, 1.0);
  }
#ifdef PHYSICAL_SKY
  // Solar disc, drawn at 1.5x its true 0.27 degree radius, with limb
  // darkening. Its radiance is the transmitted illuminance over its solid
  // angle, capped so the half-float targets and bloom stay well behaved.
  const float SUN_RADIUS = 0.0070;
  float angle = acos(min(1.0, dot(ray, sun)));
  if (angle < SUN_RADIUS * 1.2) {
    float x = clamp(angle / SUN_RADIUS, 0.0, 1.0);
    float limb = 1.0 - 0.62 * (1.0 - sqrt(max(0.0, 1.0 - x * x)));
    float edge = 1.0 - smoothstep(0.86, 1.08, angle / SUN_RADIUS);
    vec3 disc = min(directSunlight() * PI / (PI * SUN_RADIUS * SUN_RADIUS), vec3(3500.0));
    color += disc * limb * edge * clearSky;
  }
#else
  float halo = pow(sunAngle, 580.0) * 0.52 + pow(sunAngle, 89.0) * 0.12;
  float disc = smoothstep(0.99982, 0.99996, sunAngle);
  color += vec3(1.78, 0.99, 0.52) * (halo + disc * 6.2);
#endif
  // The mist overhead: the column above the eye seen along this ray, capped at the basin's span.
  // (fog is the density at the eye, edge fade included.)
  float column = mistBelow > 0.0 ? mistBelow + 1.0 / MIST_FALLOFF : 1.0 / MIST_FALLOFF;
  float skyMist = 1.0 - exp2(-1.442695 * MIST_EXTINCTION * fog * min(420.0, column / max(ray.y, 0.002)));
  color = mix(color, haze, skyMist);
#ifdef HDR_OUTPUT
  pixel = present(color, 1.0);
#else
  float dither = hash21(gl_FragCoord.xy) - 0.5;
  pixel = vec4(toDisplay(color) + dither / 255.0, 1.0);
#endif
}
`;

const particleVertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in float width;
layout(location=2) in vec4 color;
layout(location=3) in vec2 shape;
uniform mat4 mvp;
uniform float pixelScale;
out vec4 tint;
out vec3 ellipse;
void main() {
  gl_Position = mvp * vec4(position, 1.0);
  float requested = width * pixelScale / max(0.1, gl_Position.w);
  float stretch = clamp(shape.x, 1.0, 4.0);
  gl_PointSize = clamp(requested * stretch, 1.0, 128.0);
  ellipse = vec3(cos(shape.y), sin(shape.y), stretch);
  tint = color;
  tint.a *= min(1.0, requested) * smoothstep(0.1, 1.0, gl_Position.w)
    * (1.0 - smoothstep(45.0, 175.0, gl_Position.w));
}
`;

const particleFragment = `#version 300 es
precision mediump float;
in vec4 tint;
in highp vec3 ellipse;
out vec4 pixel;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  vec2 q = vec2(dot(p, ellipse.xy), dot(p, vec2(-ellipse.y, ellipse.x)) * ellipse.z);
  float edge = max(0.0, 1.0 - dot(q, q));
#ifdef HDR_OUTPUT
  pixel = vec4(tint.rgb * tint.rgb, tint.a * edge * edge);
#else
  pixel = vec4(tint.rgb, tint.a * edge * edge);
#endif
}
`;

const prepassVertex = `#version 300 es
layout(location=0) in vec3 position;
uniform mat4 mvp;
uniform mat4 model;
invariant gl_Position;
void main() {
  vec4 point = model * vec4(position, 1.0);
  gl_Position = mvp * point;
}
`;

function bounds(vertices) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < vertices.length; index += STRIDE) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = vertices[index + axis];
      lo[axis] = Math.min(lo[axis], value);
      hi[axis] = Math.max(hi[axis], value);
    }
  }
  const halfSize = subtract(hi, lo).map(value => value * 0.5);
  return {
    center: lo.map((value, axis) => (value + hi[axis]) * 0.5),
    halfSize,
    radius: Math.hypot(...halfSize)
  };
}

function axisExtent(axis, halfSize) {
  return Math.abs(axis[0]) * halfSize[0] + Math.abs(axis[1]) * halfSize[1] + Math.abs(axis[2]) * halfSize[2];
}

function matrixPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]
  ];
}

export class Renderer {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    // No multisampling: the HDR pipeline anti-aliases temporally.
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: options.antialias ?? false,
      depth: true,
      stencil: false,
      powerPreference: 'high-performance'
    });
    if (!gl) throw new Error('First Light Rally requires WebGL 2.');
    this.gl = gl;
    this.scale = options.scale ?? 1;
    this.maxPixels = options.maxPixels ?? 1920 * 1080;
    this.shadowMap = options.shadows !== false && typeof gl.DEPTH_COMPONENT24 === 'number'
      ? createSunlightMap(gl) : null;
    this.reflectionProbe = options.reflections === false ? null : new ReflectionProbe(gl, program);
    this.materialDetail = options.detail === false ? null : createMaterialDetail(gl);
    const post = options.post === false ? null : new PostPipeline(gl, program);
    this.post = post?.available ? post : null;
    const atmosphere = this.post ? new Atmosphere(gl, program, unit(SUN)) : null;
    this.atmosphere = atmosphere?.available ? atmosphere : null;
    const probe = this.atmosphere ? new EnvironmentProbe(gl, program) : null;
    this.probe = probe?.available ? probe : null;
    this.rearView = this.probe ? createRearView(gl) : null;
    const hdr = (this.post ? '\n#define HDR_OUTPUT\n#define USE_AO' : '') + (this.atmosphere ? '\n#define PHYSICAL_SKY' : '')
      + (this.probe ? '\n#define USE_IBL' : '');
    const shadows = this.shadowMap ? '\n#define USE_SHADOWS' : '';
    const wetReflection = this.reflectionProbe?.available ? '\n#define USE_WET_REFLECTION' : '';
    const microstructure = this.materialDetail ? '\n#define USE_MATERIAL_DETAIL' : '';
    const variant = source => source.replace('#version 300 es', '#version 300 es' + hdr + shadows + wetReflection + microstructure);
    const plain = source => source.replace('#version 300 es', '#version 300 es' + hdr);
    this.variant = variant;
    this.plain = plain;
    this.compile = program;
    this.meshShader = program(gl, variant(meshVertex), variant(meshFragment), MESH_UNIFORMS);
    this.distantShader = program(gl, plain(meshVertex), plain(distantFragment), DISTANT_UNIFORMS);
    if (hdr) this.prepareVariants();
    // The GPU heightfield needs float render targets (the HDR path) and
    // filterable float textures; environment.js bakes it and attaches it here.
    this.terrain = null;
    this.terrainSupported = options.terrain !== false && Boolean(this.atmosphere) &&
      Boolean(gl.getExtension('OES_texture_float_linear'));
    this.skyShader = program(gl, skyVertex, plain(skyFragment),
      ['forward', 'right', 'up', 'sun', 'field', 'fog', 'mistBelow', 'unjittered', 'previousSky', 'cloudMap', 'cloudControl',
        ...atmosphereUniforms]);
    const clouds = this.atmosphere ? new Clouds(gl, program) : null;
    this.clouds = clouds?.available ? clouds : null;
    this.particleShader = program(gl, particleVertex, plain(particleFragment), ['mvp', 'pixelScale']);
    this.prepassShader = this.post ? program(gl, prepassVertex, sunlightFragment, ['mvp', 'model']) : null;
    this.motionModels = new Map();
    this.previousCamera = null;
    this.skyVAO = gl.createVertexArray();
    this.particleVAO = gl.createVertexArray();
    this.particleBuffer = gl.createBuffer();
    this.particleData = new Float32Array(PARTICLE_STRIDE * 2048);
    this.transparent = [];
    this.opaque = [];
    this.distant = [];
    this.foliage = [];
    this.horizon = new Float32Array(HORIZON_SAMPLES);
    this.horizonTarget = new Float32Array(HORIZON_SAMPLES);
    this.horizonPosition = null;
    gl.bindVertexArray(this.particleVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
    this.attribute(0, 3, PARTICLE_STRIDE, 0);
    this.attribute(1, 1, PARTICLE_STRIDE, 3);
    this.attribute(2, 4, PARTICLE_STRIDE, 4);
    this.attribute(3, 2, PARTICLE_STRIDE, 8);
    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (this.reflectionProbe?.available) this.reflectionProbe.bind();
  }

  // Alpha-tested branch cards (forest.js): their own colour program (the mesh
  // shader folded to MAT.FOLIAGE) and a depth program for prepass and shadows.
  attachForest(sprays) {
    const { gl } = this;
    this.sprays = sprays;
    gl.activeTexture(gl.TEXTURE0 + SPRAY_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, sprays);
    gl.activeTexture(gl.TEXTURE0);
    this.prepareVariants();
  }

  // The foliage and terrain variants are the slowest shaders to compile (~0.5
  // and ~2 s cold on D3D11). Linking them from the constructor lets the driver
  // compile them alongside the main mesh shader instead of after the scenery.
  prepareVariants() {
    if (this.foliageShader) return;
    const { gl } = this;
    const folded = this.variant(meshFragment).replace('#version 300 es', '#version 300 es\n#define FOLIAGE');
    this.foliageShader = program(gl, this.variant(meshVertex), folded, [...MESH_UNIFORMS, ...foliageUniforms]);
    this.foliageDepth = program(gl, foliageDepthVertex, foliageDepthFragment, ['mvp', 'model', ...foliageUniforms]);
    const mapped = (source, defines = '#define TERRAIN_MAP') => source.replace('#version 300 es', '#version 300 es\n' + defines);
    this.terrainShader = program(gl, this.variant(terrainVertex), mapped(this.variant(meshFragment)),
      [...MESH_UNIFORMS, ...terrainUniforms]);
    this.terrainDepth = program(gl, terrainDepthVertex, sunlightFragment, ['mvp', ...terrainUniforms]);
    // The 128-pixel probe faces need neither close-up normals nor detail bumps.
    this.terrainProbe = program(gl, this.plain(terrainVertex),
      mapped(this.plain(distantFragment), '#define TERRAIN_MAP\n#define TERRAIN_COARSE'),
      [...DISTANT_UNIFORMS, ...terrainUniforms]);
  }

  drawFoliageDepth(entries, mvp, alphaFrame) {
    const { gl } = this;
    const u = this.foliageDepth.uniforms;
    gl.useProgram(this.foliageDepth.program);
    gl.uniformMatrix4fv(u.mvp, false, mvp);
    gl.uniformMatrix4fv(u.model, false, IDENTITY);
    gl.uniform1i(u.sprayMap, SPRAY_UNIT);
    gl.uniform1f(u.alphaFrame, alphaFrame);
    for (const { mesh } of entries) {
      gl.bindVertexArray(mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    }
  }

  attachTerrain(terrain) {
    this.prepareVariants();
    this.terrain = terrain;
  }

  // Powder plumes off the high crests (needs the physical atmosphere for light and haze).
  attachSpindrift(anchors) {
    if (!this.atmosphere) return;
    const spindrift = new Spindrift(this.gl, this.compile, anchors);
    this.spindrift = spindrift.available ? spindrift : null;
  }

  attribute(attribute, components, stride, offset) {
    const { gl } = this;
    gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, components, gl.FLOAT, false, stride * 4, offset * 4);
  }

  upload(mesh) {
    const { gl } = this;
    const vertices = mesh instanceof MeshBuilder ? mesh.build() : mesh;
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    this.meshAttributes();
    gl.bindVertexArray(null);
    return { vao, buffer, count: vertices.length / STRIDE, ...bounds(vertices) };
  }

  // A mesh whose vertices are rewritten in place (tyre marks). Bounds are set
  // by the owner; `count` grows as vertices are written.
  dynamicMesh(floats) {
    const { gl } = this;
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, floats * 4, gl.DYNAMIC_DRAW);
    this.meshAttributes();
    gl.bindVertexArray(null);
    return { vao, buffer, count: 0, center: [0, 0, 0], halfSize: [0, 0, 0], radius: 0 };
  }

  writeDynamic(mesh, data, firstFloat, floatCount) {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, firstFloat * 4, data, firstFloat, floatCount);
  }

  meshAttributes() {
    this.attribute(0, 3, STRIDE, 0);
    this.attribute(1, 3, STRIDE, 3);
    this.attribute(2, 4, STRIDE, 6);
    this.attribute(3, 1, STRIDE, 10);
  }

  uploadCarGeometry({ commands, dispatch, count, center, halfSize, radius }) {
    if (!count) return { count, center, halfSize, radius };
    const { gl } = this;
    const generator = this.carGenerator ??= createCarGenerator(gl);
    const width = Math.min(commands.length / 4, 512);
    const height = Math.ceil(commands.length / (width * 4));
    let data = commands;
    if (data.length !== width * height * 4) {
      data = new Float32Array(width * height * 4);
      data.set(commands);
    }
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, generator.commands);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
    gl.bindVertexArray(generator.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, generator.dispatch);
    gl.bufferData(gl.ARRAY_BUFFER, dispatch, gl.STREAM_DRAW);

    // Capture 3D vertices once and draw the resulting buffer directly on the GPU
    // for color, shadow and wet-road passes. JavaScript never reads it back.
    const buffer = gl.createBuffer();
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, generator.feedback);
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, buffer);
    gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, count * STRIDE * 4, gl.STATIC_COPY);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buffer);
    gl.useProgram(generator.shader.program);
    gl.uniform1i(generator.shader.uniforms.geometryCommands, 3);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.TRIANGLES);
    gl.drawArrays(gl.TRIANGLES, 0, count);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.activeTexture(gl.TEXTURE0);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    this.meshAttributes();
    gl.bindVertexArray(null);
    return { vao, buffer, count, center, halfSize, radius };
  }

  dispose(mesh) {
    this.gl.deleteVertexArray(mesh.vao);
    this.gl.deleteBuffer(mesh.buffer);
  }

  resize(scale = this.scale) {
    const { canvas } = this;
    const cssWidth = canvas.clientWidth || canvas.width || 1;
    const cssHeight = canvas.clientHeight || canvas.height || 1;
    const multiplier = Math.min(scale, Math.sqrt(this.maxPixels / (cssWidth * cssHeight)));
    const width = Math.max(1, Math.round(cssWidth * multiplier));
    const height = Math.max(1, Math.round(cssHeight * multiplier));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    this.gl.viewport(0, 0, width, height);
    return [width, height];
  }

  drawGalleryUniforms(uniforms) {
    const { gl, gallery } = this;
    if (!gallery) {
      gl.uniform4f(uniforms.galleryOrigin, 0, 0, 0, 0);
      return;
    }
    const { start, end, halfWidth, roofHeight, openSide, spacing, pillarOffset = 0, pillarWidth = 0.72 } = gallery;
    const delta = subtract(end, start);
    const length = Math.hypot(delta[0], delta[2]);
    const tx = delta[0] / length, tz = delta[2] / length;
    gl.uniform4f(uniforms.galleryOrigin, start[0], start[1], start[2], length);
    gl.uniform4f(uniforms.galleryAxis, tx, tz, tz, -tx);
    gl.uniform4f(uniforms.galleryRoof, halfWidth, delta[1] / length, roofHeight, openSide);
    gl.uniform3f(uniforms.galleryPillar, spacing, pillarOffset, pillarWidth * 0.5);
  }

  drawHorizonUniforms(uniforms, eye, sun, advance = true) {
    const { gl, mountainHeight, horizon, horizonTarget } = this;
    gl.uniform1f(uniforms.hasSkyline, mountainHeight ? 1 : 0);
    if (!mountainHeight) {
      gl.uniform1f(uniforms.mountainShade, 1);
      return;
    }
    if (!advance) {
      gl.uniform1fv(uniforms['skyline[0]'], horizon);
      gl.uniform1f(uniforms.mountainShade, this.mountainShadeValue);
      return;
    }
    const moved = this.horizonPosition ? Math.hypot(...subtract(eye, this.horizonPosition)) : Infinity;
    if (moved > 66) {
      this.horizonPosition = eye.slice();
      for (let i = 0; i < HORIZON_SAMPLES; i++) {
        const angle = (i / HORIZON_SAMPLES * 2 - 1) * Math.PI;
        const dx = Math.sin(angle), dz = Math.cos(angle);
        let highest = -0.4;
        for (const distance of HORIZON_STEPS) {
          const height = mountainHeight(eye[0] + dx * distance, eye[2] + dz * distance);
          highest = Math.max(highest, (height - eye[1]) / distance);
        }
        horizonTarget[i] = highest / Math.hypot(1, highest);
      }
      if (moved > 124) horizon.set(horizonTarget);
    }
    for (let i = 0; i < horizon.length; i++) horizon[i] += (horizonTarget[i] - horizon[i]) * 0.11;
    gl.uniform1fv(uniforms['skyline[0]'], horizon);
    const angle = (Math.atan2(sun[0], sun[2]) / (2 * Math.PI) + 0.5) * horizon.length;
    const lower = Math.floor(angle);
    const blend = angle - lower;
    const skyline = horizon[lower % horizon.length] * (1 - blend) + horizon[(lower + 1) % horizon.length] * blend;
    const visible = smooth(skyline - 0.021, skyline + 0.041, sun[1]);
    this.mountainShadeValue = 0.23 + visible * 0.77;
    gl.uniform1f(uniforms.mountainShade, this.mountainShadeValue);
  }

  drawVehicleUniforms(uniforms, pose, fog) {
    const { gl } = this;
    if (!pose) {
      gl.uniform4f(uniforms.headLamp, 0, 0, 0, 0);
      gl.uniform4f(uniforms.rearLamp, 0, 0, 0, 0);
      gl.uniform4f(uniforms.carFrame, 0, 0, 0, 0);
      gl.uniform1f(uniforms.brakeGlow, 0);
      return;
    }
    const sin = Math.sin(pose.heading), cos = Math.cos(pose.heading);
    const pitch = pose.pitch ?? 0;
    const slope = Math.sin(pitch);
    const positionScale = Math.cos(pitch);
    const strength = vehicleLampLevel(pose, fog);
    const red = smooth(0.10, 0.68, pose.brake ?? 0) * (0.48 + 0.52 * strength);
    gl.uniform4f(uniforms.headLamp, pose.x + sin * 2.18 * positionScale,
      pose.y + 0.022 + slope * 2.18, pose.z + cos * 2.18 * positionScale, strength);
    gl.uniform4f(uniforms.rearLamp, pose.x - sin * 2.16 * positionScale,
      pose.y + 0.03 - slope * 2.16, pose.z - cos * 2.16 * positionScale, red);
    const aimed = pitch - 0.022;
    const horizontal = Math.cos(aimed);
    gl.uniform3f(uniforms.lampAxis, sin * horizontal, Math.sin(aimed), cos * horizontal);
    gl.uniform3f(uniforms.lampRight, cos, 0, -sin);
    gl.uniform4f(uniforms.carFrame, pose.x, pose.y, pose.z, carGrime(pose));
    gl.uniform1f(uniforms.brakeGlow, pose.brakeHeat ?? 0);
  }

  drawSunlightMap(camera, drawables, sun, forward) {
    const { gl, shadowMap } = this;
    const advance = clamp(Math.hypot(...subtract(camera.target, camera.eye)) * 0.77, 9, 23);
    const center = camera.eye.map((value, i) => value + forward[i] * advance);
    const radius = SHADOW_RADIUS;
    const light = sunlightProjection(center, sun, radius);
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowMap.buffer);
    gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(shadowMap.shader.program);
    const uniforms = shadowMap.shader.uniforms;
    gl.uniformMatrix4fv(uniforms.lightMvp, false, light.matrix);
    let lastModel;
    const needles = [];
    for (const entry of drawables) {
      const mesh = entry.mesh ?? entry;
      if (!mesh.count || entry.transparent || entry.noShadow) continue;
      const model = entry.model ?? IDENTITY;
      const center = model === IDENTITY ? mesh.center : matrixPoint(model, mesh.center);
      const projected = axis => model === IDENTITY ? axisExtent(axis, mesh.halfSize) : mesh.radius;
      if (Math.abs(dot(light.right, center) - light.x) > radius + projected(light.right) ||
          Math.abs(dot(light.up, center) - light.y) > radius + projected(light.up) ||
          Math.abs(dot(light.forward, center) - light.depth) > light.reach + projected(light.forward)) continue;
      if (entry.foliage) {
        needles.push(entry);
        continue;
      }
      if (model !== lastModel) {
        gl.uniformMatrix4fv(uniforms.model, false, model);
        lastModel = model;
      }
      gl.bindVertexArray(mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    }
    if (needles.length) this.drawFoliageDepth(needles, light.matrix, -1);
    if (this.terrain) {
      // Same LOD as the eye's view so receivers match their own shadow casters.
      gl.useProgram(this.terrainDepth.program);
      gl.uniformMatrix4fv(this.terrainDepth.uniforms.mvp, false, light.matrix);
      this.terrain.draw(this.terrainDepth.uniforms, camera.eye, 1, (c, half) =>
        Math.abs(dot(light.right, c) - light.x) <= radius + axisExtent(light.right, half) &&
        Math.abs(dot(light.up, c) - light.y) <= radius + axisExtent(light.up, half) &&
        Math.abs(dot(light.forward, c) - light.depth) <= light.reach + axisExtent(light.forward, half));
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return light.matrix;
  }

  // One cube face per frame around the car: static scenery with the cheap
  // distant shader, then the sky. A full cycle triggers the GGX prefilter.
  captureEnvironment(camera, drawables, sun, fog) {
    const { probe } = this;
    const v = camera.vehicle;
    const center = v ? [v.x, (v.y ?? 0) + 1.15, v.z] : camera.eye.slice();
    // The probe's face of the volumetric clouds first (it binds its own framebuffer): half
    // resolution, re-marched every fourth cycle of the cube.
    if (probe.face === 0) this.probeCycle = (this.probeCycle ?? -1) + 1;
    const half = probe.size >> 1;
    const clouds = this.clouds && {
      texture: this.clouds.renderProbe({ eye: center, sun, forward: FACES[probe.face].forward,
        right: FACES[probe.face].right, up: FACES[probe.face].up, tanWide: 1, tanHalf: 1 },
        this.atmosphere, half, probe.face, this.probeCycle % 4 === 0),
      size: probe.size,
    };
    const face = probe.beginFace();
    this.drawDistantView(camera, drawables, sun, fog, center, face, 1, 1, undefined, clouds);
    probe.advance();
  }

  // The interior mirror's view: a small HDR render looking back from the mirror, with the same
  // cheap distant shading as the probe but sharp (the 128 px probe smears a 20 degree mirror).
  // Every frame, frustum-culled: ~0.1 ms on the Arc B580.
  captureRearView(camera, drawables, sun, fog) {
    const { gl } = this, target = this.rearView, v = camera.vehicle;
    target.valid = false;
    if (!camera.cockpit || !v || camera.rearView === false) return;
    const sin = Math.sin(v.heading), cos = Math.cos(v.heading), pitch = v.pitch ?? 0;
    const ahead = [sin * Math.cos(pitch), Math.sin(pitch), cos * Math.cos(pitch)];
    const side = [cos, 0, -sin], lift = unit(cross(ahead, side));
    const at = (x, y, z) => [0, 1, 2].map(i => [v.x, v.y, v.z][i] + side[i] * x + lift[i] * y + ahead[i] * z);
    const forward = ahead.map(value => -value), up = lift, right = unit(cross(up, forward));
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.buffer);
    gl.viewport(0, 0, target.width, target.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.drawDistantView(camera, drawables, sun, fog, at(.084, .69, .27), { forward, right, up }, target.tanHalf, target.width / target.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    target.basis = { forward, right, up };
    target.valid = true;
  }

  drawDistantView(camera, drawables, sun, fog, center, face, tanHalf, aspect, terrainRange = .3, clouds = null) {
    const { gl } = this;
    const vp = viewProjection(center, face.right, face.up, face.forward, tanHalf, aspect, 0.25, 6000);
    // Frustum culling (inward side-plane normals); a box or sphere is out when wholly behind one.
    const planes = [[1, face.right, tanHalf * aspect], [-1, face.right, tanHalf * aspect], [1, face.up, tanHalf], [-1, face.up, tanHalf]]
      .map(([s, axis, t]) => face.forward.map((f, i) => f * t - s * axis[i]));
    planes.push(face.forward);
    const inside = (c, extent) => planes.every(n => dot(n, subtract(c, center)) > -extent(n));
    const visibleBox = (c, half) => inside(c, n => Math.abs(n[0]) * half[0] + Math.abs(n[1]) * half[1] + Math.abs(n[2]) * half[2]);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    const fogHeight = camera.fogCeiling ?? FOG_CEILING;
    const heightInMist = clamp((center[1] - fogHeight) * 0.034, 0, 11);
    const scenery = this.distantShader.uniforms;
    gl.useProgram(this.distantShader.program);
    gl.uniformMatrix4fv(scenery.mvp, false, vp);
    gl.uniformMatrix4fv(scenery.unjittered, false, vp);
    gl.uniformMatrix4fv(scenery.previous, false, vp);
    gl.uniformMatrix4fv(scenery.model, false, IDENTITY);
    gl.uniform3fv(scenery.eye, center);
    gl.uniform3fv(scenery.sun, sun);
    gl.uniform2f(scenery.fog, fog, fogHeight);
    gl.uniform2f(scenery.eyeAir, heightInMist, Math.exp(-heightInMist));
    this.atmosphere.apply(scenery, center[1]);
    for (const entry of drawables) {
      const mesh = entry.mesh ?? entry;
      if (!mesh.count || entry.model || entry.transparent || entry.foliage) continue;
      if (mesh.radius && !inside(mesh.center, n => mesh.radius * Math.hypot(...n))) continue;
      gl.bindVertexArray(mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    }
    if (this.terrain) {
      const u = this.terrainProbe.uniforms;
      gl.useProgram(this.terrainProbe.program);
      gl.uniformMatrix4fv(u.mvp, false, vp);
      gl.uniformMatrix4fv(u.unjittered, false, vp);
      gl.uniformMatrix4fv(u.previous, false, vp);
      gl.uniform3fv(u.eye, center);
      gl.uniform3fv(u.sun, sun);
      gl.uniform2f(u.fog, fog, fogHeight);
      gl.uniform2f(u.eyeAir, heightInMist, Math.exp(-heightInMist));
      this.atmosphere.apply(u, center[1]);
      this.terrain.draw(u, center, terrainRange, visibleBox);
    }
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    const sky = this.skyShader.uniforms;
    gl.useProgram(this.skyShader.program);
    gl.uniform3fv(sky.forward, face.forward);
    gl.uniform3fv(sky.right, face.right);
    gl.uniform3fv(sky.up, face.up);
    gl.uniform3fv(sky.sun, sun);
    gl.uniform2f(sky.field, tanHalf * aspect, tanHalf);
    gl.uniform1f(sky.fog, fog);
    gl.uniform1f(sky.mistBelow, mistAt(camera, center).below);
    gl.uniformMatrix4fv(sky.unjittered, false, IDENTITY);
    gl.uniformMatrix4fv(sky.previousSky, false, IDENTITY);
    gl.uniform1i(sky.cloudMap, 5);
    if (clouds) {
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, clouds.texture);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform3f(sky.cloudControl, 1, 1 / clouds.size, 1 / clouds.size);
    } else gl.uniform3f(sky.cloudControl, 0, 0, 0);
    this.atmosphere.apply(sky, center[1]);
    gl.bindVertexArray(this.skyVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
  }

  render(camera, drawables, particles = EMPTY) {
    const { gl } = this;
    const [width, height] = this.resize(camera.scale);
    const { eye, target, up: worldUp = UP } = camera;
    const forward = unit(subtract(target, eye));
    const right = unit(cross(worldUp, forward));
    const up = cross(forward, right);
    const near = camera.near ?? 0.12;
    const far = camera.far ?? 6400;
    const tanHalf = Math.tan((camera.fov ?? 1.03) / 2);
    const tanWide = tanHalf * width / height;
    const post = this.post;
    if (post) post.resize(width, height);
    const vp = viewProjection(eye, right, up, forward, tanHalf, width / height, near, far);
    const vpJittered = post ? viewProjection(eye, right, up, forward, tanHalf, width / height, near, far, post.jitter()) : vp;
    const before = this.previousCamera;
    if (post && (!before || before.width !== width || before.height !== height ||
        Math.hypot(...subtract(eye, before.eye)) > 4 || dot(forward, before.forward) < 0.94)) {
      post.invalidateHistory();
    }
    const previousVP = before && before.width === width && before.height === height ? before.vp : vp;
    const sun = unit(camera.sun ?? this.sun ?? SUN);
    // Mist density where the camera is (beams, lamps, reflections); surfaces use their own.
    const fog = clamp(camera.fog ?? mistAt(camera, eye).density, 0, 1);

    this.atmosphere?.update(eye[1]);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    const lightMatrix = this.shadowMap && camera.shadows !== false
      ? this.drawSunlightMap(camera, drawables, sun, forward) : null;
    const wetPass = this.reflectionProbe?.draw(camera, drawables, vp, sun);
    if (this.probe) this.captureEnvironment(camera, drawables, sun, fog);
    if (this.rearView) {
      this.captureRearView(camera, drawables, sun, fog);
      gl.viewport(0, 0, width, height);
    }
    if (this.clouds) this.clouds.render({ eye, sun, forward, right, up, tanWide, tanHalf, width, height }, this.atmosphere);
    if (lightMatrix || wetPass) gl.viewport(0, 0, width, height);
    const fogHeight = camera.fogCeiling ?? FOG_CEILING;
    const heightInMist = clamp((eye[1] - fogHeight) * 0.034, 0, 11);
    // Shared by the mesh program and the terrain program (same fragment shader).
    const sceneUniforms = (meshUniforms, advance) => {
      if (this.probe) {
        gl.uniform1i(meshUniforms.environmentMap, PROBE_UNIT);
        gl.uniform1f(meshUniforms.probeReady, this.probe.ready ? 1 : 0);
      }
      // Always give the mirror sampler its own unit: left at 0 it would alias the shadow map's
      // comparison sampler, which invalidates every mesh draw (found while profiling M10d).
      gl.uniform1i(meshUniforms.rearView, REAR_VIEW_UNIT);
      const rear = this.rearView;
      if (rear) {
        gl.activeTexture(gl.TEXTURE0 + REAR_VIEW_UNIT);
        gl.bindTexture(gl.TEXTURE_2D, rear.color);
        gl.activeTexture(gl.TEXTURE0);
        const b = rear.basis ?? { forward: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] };
        gl.uniform4f(meshUniforms.rearForward, ...b.forward, rear.valid ? 1 : 0);
        gl.uniform4f(meshUniforms.rearRight, ...b.right, rear.tanHalf * rear.width / rear.height);
        gl.uniform4f(meshUniforms.rearUp, ...b.up, rear.tanHalf);
      }
      gl.uniformMatrix4fv(meshUniforms.mvp, false, vpJittered);
      gl.uniformMatrix4fv(meshUniforms.unjittered, false, vp);
      this.atmosphere?.apply(meshUniforms, eye[1]);
      if (post) {
        gl.uniform1i(meshUniforms.occlusionMap, 4);
        gl.uniform2f(meshUniforms.screenTexel, 1 / width, 1 / height);
      }
      gl.uniform3fv(meshUniforms.eye, eye);
      gl.uniform3fv(meshUniforms.sun, sun);
      gl.uniform2f(meshUniforms.fog, fog, fogHeight);
      gl.uniform2f(meshUniforms.eyeAir, heightInMist, Math.exp(-heightInMist));
      if (this.materialDetail) {
        gl.uniform1i(meshUniforms.materialDetail, 2);
        gl.uniform2f(meshUniforms.detailControl,
          camera.materialDetail === false ? 0 : 1, camera.inspection ? 54 : 26);
      }
      if (this.reflectionProbe?.available) {
        gl.uniform1i(meshUniforms.wetMirror, 1);
        gl.uniform3f(meshUniforms.wetProbe, 1 / width, 1 / height, wetPass ? 1 : 0);
      }
      if (this.shadowMap) {
        gl.bindTexture(gl.TEXTURE_2D, this.shadowMap.tex);
        gl.uniform1i(meshUniforms.sunlightMap, 0);
        gl.uniform1f(meshUniforms.castShadows, lightMatrix ? 1 : 0);
        gl.uniformMatrix4fv(meshUniforms.lightMvp, false, lightMatrix ?? IDENTITY);
      }
      this.drawGalleryUniforms(meshUniforms);
      this.drawHorizonUniforms(meshUniforms, eye, sun, advance);
      this.drawVehicleUniforms(meshUniforms, camera.vehicle, fog);
    };
    const meshUniforms = this.meshShader.uniforms;
    gl.useProgram(this.meshShader.program);
    sceneUniforms(meshUniforms, true);
    this.transparent.length = 0;
    this.opaque.length = 0;
    this.distant.length = 0;
    this.foliage.length = 0;
    const alphaFrame = this.frameIndex = ((this.frameIndex ?? 0) + 1) % 64;
    const horizontalMargin = Math.hypot(1, tanWide);
    const verticalMargin = Math.hypot(1, tanHalf);
    const planes = [
      forward.map((axis, i) => axis * tanWide + right[i]),
      forward.map((axis, i) => axis * tanWide - right[i]),
      forward.map((axis, i) => axis * tanHalf + up[i]),
      forward.map((axis, i) => axis * tanHalf - up[i]),
    ];
    const visible = (center, half) => {
      const relative = subtract(center, eye);
      const depth = dot(relative, forward);
      const extent = axisExtent(forward, half);
      if (depth + extent < near || depth - extent > far) return false;
      return !planes.some(plane => dot(relative, plane) < -axisExtent(plane, half));
    };
    let lastModel, lastLight, lastPrevious;
    const draw = (mesh, model, light, previous) => {
      if (model !== lastModel) {
        gl.uniformMatrix4fv(meshUniforms.model, false, model);
        lastModel = model;
      }
      if (previous !== lastPrevious) {
        gl.uniformMatrix4fv(meshUniforms.previous, false, previous);
        lastPrevious = previous;
      }
      if (light !== lastLight) {
        gl.uniform1f(meshUniforms.exposure, light);
        lastLight = light;
      }
      gl.bindVertexArray(mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    };

    // Motion vectors need each moving part's transform from the last frame.
    // Parts are matched by mesh and the order in which that mesh appears.
    const motionModels = new Map();
    for (const entry of drawables) {
      const mesh = entry.mesh ?? entry;
      if (!mesh.count) continue;
      const model = entry.model ?? IDENTITY;
      const isStatic = model === IDENTITY;
      let previous = previousVP;
      if (!isStatic && post) {
        const seen = motionModels.get(mesh) ?? [];
        const earlier = this.motionModels.get(mesh)?.[seen.length] ?? model;
        seen.push(model.slice());
        motionModels.set(mesh, seen);
        previous = multiplyMatrices(previousVP, earlier);
      }
      const center = isStatic ? mesh.center : matrixPoint(model, mesh.center);
      const relative = subtract(center, eye);
      const depth = dot(relative, forward);
      let extent;
      if (isStatic) {
        extent = axisExtent(forward, mesh.halfSize);
        if (depth + extent < near || depth - extent > far) continue;
        if (planes.some(plane => dot(relative, plane) < -axisExtent(plane, mesh.halfSize))) continue;
      } else {
        extent = mesh.radius * Math.max(
          Math.hypot(model[0], model[1], model[2]),
          Math.hypot(model[4], model[5], model[6]),
          Math.hypot(model[8], model[9], model[10])
        );
        if (depth + extent < near || depth - extent > far) continue;
        if (Math.abs(dot(relative, right)) > depth * tanWide + extent * horizontalMargin) continue;
        if (Math.abs(dot(relative, up)) > depth * tanHalf + extent * verticalMargin) continue;
      }
      const light = entry.light ?? (isStatic ? 1 : camera.galleryLight ?? 1);
      if (entry.foliage) this.foliage.push({ mesh, depth: depth - extent });
      else if (entry.transparent) this.transparent.push({ mesh, model, light, depth, previous });
      else if (entry.farTerrain && isStatic) this.distant.push({ mesh, depth: depth - extent });
      else this.opaque.push({ mesh, model, light, depth: depth - extent, previous });
    }
    this.motionModels = motionModels;
    // Draw nearby opaque surfaces first so the depth test skips shading the
    // landscape under the vehicle, guardrails and cockpit.
    this.opaque.sort((a, b) => a.depth - b.depth);
    this.distant.sort((a, b) => a.depth - b.depth);

    if (post) {
      // Depth-only prepass: fills the depth buffer for ambient occlusion and
      // lets the expensive material shader run once per visible pixel.
      post.beginScene();
      gl.useProgram(this.prepassShader.program);
      const prepass = this.prepassShader.uniforms;
      gl.uniformMatrix4fv(prepass.mvp, false, vpJittered);
      let prepassModel;
      for (const entry of [...this.opaque, ...this.distant]) {
        const model = entry.model ?? IDENTITY;
        if (model !== prepassModel) {
          gl.uniformMatrix4fv(prepass.model, false, model);
          prepassModel = model;
        }
        gl.bindVertexArray(entry.mesh.vao);
        gl.drawArrays(gl.TRIANGLES, 0, entry.mesh.count);
      }
      if (this.terrain) {
        gl.useProgram(this.terrainDepth.program);
        gl.uniformMatrix4fv(this.terrainDepth.uniforms.mvp, false, vpJittered);
        this.terrain.draw(this.terrainDepth.uniforms, eye, 1, visible);
      }
      if (this.foliage.length) this.drawFoliageDepth(this.foliage, vpJittered, alphaFrame);
      post.occlusion([tanWide, tanHalf, near, far]);
      post.sceneOutputs(true);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(false);
      gl.useProgram(this.meshShader.program);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    for (const entry of this.opaque) draw(entry.mesh, entry.model, entry.light, entry.previous);
    if (this.terrain) {
      const u = this.terrainShader.uniforms;
      gl.useProgram(this.terrainShader.program);
      sceneUniforms(u, false);
      gl.uniformMatrix4fv(u.previous, false, previousVP);
      gl.uniform1f(u.exposure, 1);
      this.terrain.draw(u, eye, 1, visible);
    }
    if (this.foliage.length) {
      const u = this.foliageShader.uniforms;
      gl.useProgram(this.foliageShader.program);
      sceneUniforms(u, false);
      gl.uniformMatrix4fv(u.model, false, IDENTITY);
      gl.uniformMatrix4fv(u.previous, false, previousVP);
      gl.uniform1f(u.exposure, 1);
      gl.uniform1i(u.sprayMap, SPRAY_UNIT);
      gl.uniform1f(u.alphaFrame, alphaFrame);
      this.foliage.sort((a, b) => a.depth - b.depth);
      for (const { mesh } of this.foliage) {
        gl.bindVertexArray(mesh.vao);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      }
    }

    if (this.distant.length) {
      gl.useProgram(this.distantShader.program);
      const uniforms = this.distantShader.uniforms;
      gl.uniformMatrix4fv(uniforms.mvp, false, vpJittered);
      gl.uniformMatrix4fv(uniforms.unjittered, false, vp);
      gl.uniformMatrix4fv(uniforms.previous, false, previousVP);
      gl.uniformMatrix4fv(uniforms.model, false, IDENTITY);
      this.atmosphere?.apply(uniforms, eye[1]);
      gl.uniform3fv(uniforms.eye, eye);
      gl.uniform3fv(uniforms.sun, sun);
      gl.uniform2f(uniforms.fog, fog, fogHeight);
      gl.uniform2f(uniforms.eyeAir, heightInMist, Math.exp(-heightInMist));
      for (const { mesh } of this.distant) {
        gl.bindVertexArray(mesh.vao);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      }
    }

    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.useProgram(this.skyShader.program);
    const sky = this.skyShader.uniforms;
    gl.uniform3fv(sky.forward, forward);
    gl.uniform3fv(sky.right, right);
    gl.uniform3fv(sky.up, up);
    gl.uniform3fv(sky.sun, sun);
    gl.uniform2f(sky.field, tanWide, tanHalf);
    gl.uniform1f(sky.fog, fog);
    gl.uniform1f(sky.mistBelow, mistAt(camera, eye).below);
    this.atmosphere?.apply(sky, eye[1]);
    // Directions at infinity: the sky moves with camera rotation only.
    const rotationOnly = m => { const r = m.slice(); r[12] = r[13] = r[14] = 0; return r; };
    gl.uniformMatrix4fv(sky.unjittered, false, rotationOnly(vp));
    gl.uniformMatrix4fv(sky.previousSky, false, rotationOnly(previousVP));
    gl.uniform1i(sky.cloudMap, 5);
    if (this.clouds) {
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, this.clouds.target.texture);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform3f(sky.cloudControl, 1, 1 / width, 1 / height);
    } else gl.uniform3f(sky.cloudControl, 0, 0, 0);
    gl.bindVertexArray(this.skyVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Blended surfaces keep the motion of whatever opaque surface lies behind.
    if (post) post.sceneOutputs(false);
    if (this.transparent.length) {
      gl.enable(gl.BLEND);
      gl.useProgram(this.meshShader.program);
      lastModel = lastLight = lastPrevious = undefined;
      this.transparent.sort((a, b) => b.depth - a.depth);
      for (const entry of this.transparent) draw(entry.mesh, entry.model, entry.light, entry.previous);
    }
    if (this.spindrift && camera.spindrift !== false) {
      gl.enable(gl.BLEND);
      this.spindrift.draw(vpJittered, eye, sun, this.atmosphere, ((globalThis.performance ?? Date).now() / 1000) % 3600);
    }
    if (particles.length) this.drawParticles(particles, vpJittered, height / (2 * tanHalf));
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    // Headlight beams scattered by the mist, and faintly by the gallery's dust.
    const pose = camera.vehicle;
    if (post && pose && camera.beams !== false) {
      const level = vehicleLampLevel(pose, fog);
      const inGallery = smooth(GALLERY.start - 5, GALLERY.start + 10, pose.s ?? -1) * (1 - smooth(GALLERY.end - 5, GALLERY.end + 15, pose.s ?? -1));
      const density = .045 * fog + .006 * inGallery;
      if (level > .03 && density > .002) {
        const sin = Math.sin(pose.heading), cos = Math.cos(pose.heading), pitch = pose.pitch ?? 0;
        const scale = Math.cos(pitch), aimed = pitch - .022;
        post.beams({ lens: [tanWide, tanHalf, near, far], eye, right, up, forward,
          lamp: [pose.x + sin * 2.18 * scale, pose.y + .022 + Math.sin(pitch) * 2.18, pose.z + cos * 2.18 * scale, level],
          axis: [sin * Math.cos(aimed), Math.sin(aimed), cos * Math.cos(aimed)], lampRight: [cos, 0, -sin], density });
      }
    }
    if (post) {
      // Trackside/replay lenses focus on the car; longer lenses blur more.
      post.focus = camera.focus ? { distance: camera.focus,
        aperture: Math.min(22, height * .0026 / Math.max(.08, tanHalf)) } : null;
      post.finish([tanWide, tanHalf, near, far]);
    }
    this.previousCamera = { eye: eye.slice(), forward, vp, width, height };
  }

  drawParticles(particles, vp, scale) {
    const { gl } = this;
    const count = Math.min(particles.length, this.particleData.length / PARTICLE_STRIDE);
    const data = this.particleData;
    const spray = [0.74, 0.80, 0.84];
    for (let index = 0; index < count; index += 1) {
      const p = particles[index];
      const offset = index * PARTICLE_STRIDE;
      const color = p.color ?? spray;
      data[offset] = p.x;
      data[offset + 1] = p.y;
      data[offset + 2] = p.z;
      data[offset + 3] = p.size;
      data[offset + 4] = color[0];
      data[offset + 5] = color[1];
      data[offset + 6] = color[2];
      data[offset + 7] = p.alpha ?? p.a ?? 1;
      data[offset + 8] = p.stretch ?? 1;
      data[offset + 9] = p.angle ?? 0;
    }
    gl.enable(gl.BLEND);
    gl.useProgram(this.particleShader.program);
    gl.uniformMatrix4fv(this.particleShader.uniforms.mvp, false, vp);
    gl.uniform1f(this.particleShader.uniforms.pixelScale, scale);
    gl.bindVertexArray(this.particleVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * PARTICLE_STRIDE), gl.STREAM_DRAW);
    gl.drawArrays(gl.POINTS, 0, count);
  }
}

function shadowDisc(renderer, opacity) {
  const mesh = new MeshBuilder();
  const count = 20;
  const ring = (i, scale) => {
    const angle = 2 * Math.PI * (i % count) / count;
    const c = Math.cos(angle), s = Math.sin(angle);
    return [Math.sign(c) * Math.abs(c) ** 0.72 * scale, 0, Math.sign(s) * Math.abs(s) ** 0.72 * scale];
  };
  const tint = alpha => [0.049, 0.065, 0.085, alpha * opacity];
  const dark = tint(1), mid = tint(0.62), light = tint(0);
  for (let edge = 0; edge < count; edge += 1) {
    const a = ring(edge, 0.62), b = ring(edge + 1, 0.62);
    const c = ring(edge, 0.84), d = ring(edge + 1, 0.84);
    mesh.triangle([0, 0, 0], a, b, dark, MAT.SHADOW);
    mesh.quad(a, c, d, b, [dark, mid, mid, dark], MAT.SHADOW);
    mesh.quad(c, ring(edge, 1), ring(edge + 1, 1), d, [mid, light, light, mid], MAT.SHADOW);
  }
  return renderer.upload(mesh);
}

function shadowModel(x, z, plane, yaw, width, length, height) {
  const model = modelMatrix([x, height, z], yaw, 0, 0, [width, 1, length]);
  model[1] = model[0] * plane[0] + model[2] * plane[1];
  model[9] = model[8] * plane[0] + model[10] * plane[1];
  return model;
}

export class CarShadow {
  constructor(renderer, contact) {
    this.renderer = renderer;
    this.contact = contact;
    this.occlusion = shadowDisc(renderer, 0.61);
    this.projection = shadowDisc(renderer, 0.29);
  }

  drawables(pose, camera) {
    const { x, y, z, s, heading } = pose;
    const ground = this.contact(x, z, s);
    const plane = [
      ground.grade * ground.tx + ground.bank * ground.rx,
      ground.grade * ground.tz + ground.bank * ground.rz
    ];
    const airborne = clamp(y - ground.y - 0.56, 0, 1);
    const lift = 0.032;
    const contactShade = {
      mesh: this.occlusion,
      model: shadowModel(x, z, plane, heading, 1.17 + airborne * 0.36, 2.43 + airborne * 0.44, ground.y + lift),
      light: 1 - airborne * 0.78,
      transparent: true
    };

    const direct = 1 - (camera.fog ?? 0);
    const castsShadow = this.renderer.shadowMap && camera.shadows !== false && !camera.cockpit;
    if (direct < 0.07 || castsShadow) return [contactShade];
    const sun = camera.sun ?? this.renderer.sun ?? SUN;
    const elevation = Math.max(0.12, sun[1] - sun[0] * plane[0] - sun[2] * plane[1]);
    const reach = Math.min(4.15, (0.70 + airborne) / elevation);
    const dx = -sun[0] * reach * 0.60, dz = -sun[2] * reach * 0.60;
    const angle = Math.atan2(-sun[0], -sun[2]);
    const sunAngle = Math.abs(Math.sin(angle - heading));
    const projectedShade = {
      mesh: this.projection,
      model: shadowModel(x + dx, z + dz, plane, angle,
        1.05 + 0.54 * sunAngle, 1.15 + reach * 0.68,
        ground.y + dx * plane[0] + dz * plane[1] + lift * 0.92),
      light: direct,
      transparent: true
    };
    return [projectedShade, contactShade];
  }
}
