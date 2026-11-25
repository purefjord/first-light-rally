// Volumetric cumulus over the pass, ray-marched at half resolution.
// Shape: tileable Perlin–Worley base + Worley fBm erosion (Schneider & Vos,
// "The Real-time Volumetric Cloudscapes of Horizon Zero Dawn", 2015), baked
// into 3D textures at load. Lighting: sun-ward optical depth with Wrenninge's
// multiple-scattering octaves and a dual-lobe Henyey–Greenstein phase; the sun
// colour, ambient sky and haze come from the physical atmosphere tables.
import { atmosphereGLSL } from './atmosphere.js';

export const CLOUD_BOTTOM = 1500;
export const CLOUD_TOP = 2600;
const SHAPE_UNIT = 15;
const DETAIL_UNIT = 9;
const SHAPE = 64;
const DETAIL = 32;

const fullscreen = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const noiseCommon = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 result;
uniform float slice;
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
// Inverted cellular noise, periodic with the given number of cells.
float worley(vec3 p, float period) {
  vec3 id = floor(p), f = fract(p);
  float best = 1.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 o = vec3(x, y, z);
    vec3 r = o + hash33(mod(id + o, period)) - f;
    best = min(best, dot(r, r));
  }
  return 1.0 - sqrt(best);
}
float gradientNoise(vec3 p, float period) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float sum = 0.0;
  for (int z = 0; z <= 1; z++) for (int y = 0; y <= 1; y++) for (int x = 0; x <= 1; x++) {
    vec3 o = vec3(x, y, z);
    vec3 g = normalize(hash33(mod(i + o, period)) * 2.0 - 1.0);
    vec3 w = mix(1.0 - u, u, o);
    sum += dot(g, f - o) * w.x * w.y * w.z;
  }
  return sum;
}
float remap(float v, float a, float b, float c, float d) { return c + (v - a) / (b - a) * (d - c); }
`;

const shapeFragment = `${noiseCommon}
void main() {
  vec3 p = vec3(uv, (slice + 0.5) / ${SHAPE}.0);
  float perlin = 0.0, amplitude = 1.0, total = 0.0;
  for (int o = 0; o < 4; o++) {
    float period = 4.0 * pow(2.0, float(o));
    perlin += gradientNoise(p * period, period) * amplitude;
    total += amplitude;
    amplitude *= 0.5;
  }
  perlin = perlin / total * 0.5 + 0.5;
  float w1 = worley(p * 4.0, 4.0), w2 = worley(p * 8.0, 8.0), w3 = worley(p * 16.0, 16.0), w4 = worley(p * 32.0, 32.0);
  float cells = w1 * 0.625 + w2 * 0.25 + w3 * 0.125;
  float perlinWorley = clamp(remap(perlin, cells - 1.0, 1.0, 0.0, 1.0), 0.0, 1.0);
  result = vec4(perlinWorley, cells, w2 * 0.625 + w3 * 0.25 + w4 * 0.125, w3 * 0.625 + w4 * 0.375);
}
`;

const detailFragment = `${noiseCommon}
void main() {
  vec3 p = vec3(uv, (slice + 0.5) / ${DETAIL}.0);
  float a = worley(p * 4.0, 4.0), b = worley(p * 8.0, 8.0), c = worley(p * 16.0, 16.0);
  result = vec4(a * 0.625 + b * 0.25 + c * 0.125, b, c, 1.0);
}
`;

const marchFragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 result;
uniform vec3 eye;
uniform vec3 sun;
uniform vec3 forward;
uniform vec3 right;
uniform vec3 up;
uniform vec2 field;
uniform float frame;
uniform vec2 wind;
uniform vec4 shapeControl; // coverage, density, unused, unused
uniform highp sampler3D shapeNoise;
uniform highp sampler3D detailNoise;
${atmosphereGLSL}
const float BOTTOM = ${CLOUD_BOTTOM}.0;
const float TOP = ${CLOUD_TOP}.0;
float remap(float v, float a, float b, float c, float d) { return c + (v - a) / (b - a) * (d - c); }
float hash12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float value2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
// Fair-weather cumulus: cells 0.5–2 km across, grouped into loose fields
// with clear lanes between them (a large, gentle cluster modulation).
float weather(vec2 km) {
  vec2 p = km * 0.62 + wind;
  float cells = value2(p) * 0.5 + value2(p * 2.1 + 7.1) * 0.3 + value2(p * 4.7 - 3.3) * 0.2;
  float fields = smoothstep(0.22, 0.62, value2(km * 0.085 + vec2(3.1, -1.7)));
  // Coverage stays below 1 so the shape noise and height profile, not the
  // weather map, carve each cloud (otherwise cells become extruded slabs).
  float threshold = 0.62 - shapeControl.x * 0.3;
  return smoothstep(threshold, threshold + 0.42, cells) * fields * 0.78;
}
float density(vec3 p, bool cheap) {
  float h = (p.y - BOTTOM) / (TOP - BOTTOM);
  if (h <= 0.0 || h >= 1.0) return 0.0;
  vec3 km = p * 0.001;
  float coverage = weather(km.xz);
  if (coverage < 0.01) return 0.0;
  // Cumulus profile: flat-ish base, rounded tops that lean toward the cells.
  // (smoothstep with reversed edges is undefined in GLSL, so invert explicitly.)
  float profile = smoothstep(0.0, 0.10, h) * (1.0 - smoothstep(0.45, 1.0, h));
  // Explicit LOD: inside data-dependent loops implicit derivatives are undefined.
  vec4 s = textureLod(shapeNoise, vec3(km.x, km.y * 1.2, km.z) * 0.36 + vec3(wind * 0.5, 0.0).xzy, 0.0);
  float fbm = s.g * 0.625 + s.b * 0.25 + s.a * 0.125;
  float base = remap(s.r, fbm - 1.0, 1.0, 0.0, 1.0) * profile;
  base = clamp(remap(base, 1.0 - coverage, 1.0, 0.0, 1.0), 0.0, 1.0) * coverage;
  if (base <= 0.0 || cheap) return base * shapeControl.y;
  vec3 d = textureLod(detailNoise, km * 2.4, 0.0).rgb;
  float erode = d.r * 0.625 + d.g * 0.25 + d.b * 0.125;
  erode = mix(erode, 1.0 - erode, clamp(h * 4.0, 0.0, 1.0));
  // Erosion carves the billows; stronger higher up, where cumulus tops boil into cauliflower.
  base = clamp(remap(base, erode * (0.42 + 0.2 * h), 1.0, 0.0, 1.0), 0.0, 1.0);
  return base * shapeControl.y;
}
float hg(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(max(1e-4, 1.0 + g2 - 2.0 * g * c), 1.5));
}
void main() {
  vec2 ndc = uv * 2.0 - 1.0;
  vec3 ray = normalize(forward + ndc.x * field.x * right + ndc.y * field.y * up);
  if (ray.y < 0.005) { result = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float enter = max(0.0, (BOTTOM - eye.y) / ray.y);
  float leave = min((TOP - eye.y) / ray.y, 60000.0);
  if (enter >= leave) { result = vec4(0.0, 0.0, 0.0, 1.0); return; }
  const int STEPS = 56;
  float span = leave - enter;
  float dt = span / float(STEPS);
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy + frame * 5.588, vec2(0.06711056, 0.00583715))));
  float t = enter + dt * noise;
  float c = dot(ray, sun);
  // Dual-lobe phase: bright silver lining toward the sun, some back-scatter.
  float phase = mix(hg(c, -0.25), hg(c, 0.78), 0.72);
  float cloudR = Rg + atmosphereControl.w + (BOTTOM + TOP) * 0.0005;
  vec3 sunIlluminance = atmosphereControl.y * transmittanceTo(cloudR, sun.y);
  vec3 skyTop = skyIrradiance(vec3(0.0, 1.0, 0.0)) * atmosphereControl.y / PI;
  vec3 skyBottom = skyIrradiance(vec3(0.0, -1.0, 0.0)) * atmosphereControl.y / PI;
  const float SIGMA = 0.045; // extinction per metre at unit density
  vec3 light = vec3(0.0);
  float T = 1.0;
  float depthSum = 0.0, weightSum = 0.0;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = eye + ray * t;
    float d = density(p, false);
    float coverage = d > 0.002 ? weather(p.xz * 0.001) : 0.0;
    if (d > 0.002) {
      float od = 0.0;
      float stride = 30.0;
      vec3 q = p;
      for (int j = 0; j < 6; j++) {
        q += sun * stride;
        od += density(q, j > 2) * stride;
        stride *= 1.8;
      }
      od *= SIGMA;
      // Wrenninge multiple-scattering octaves (a = b = c = 0.5).
      float ms = 0.0, a = 1.0, b = 1.0, k = 1.0;
      for (int o = 0; o < 3; o++) {
        ms += a * mix(hg(c, -0.25 * k), hg(c, 0.78 * k), 0.72) * exp(-b * od);
        a *= 0.5; b *= 0.5; k *= 0.5;
      }
      // Deep multiple scattering: three octaves leave a thick cumulus far darker than the ~0.25 E/pi
      // a white cloud returns from its sunlit side (so the blue ambient turned every cloud grey).
      // Light diffusing through the body fades over a longer optical depth than the direct beam.
      ms += 0.16 * exp(-0.22 * od);
      // Beer-powder (Schneider & Vos): in-scattering builds up with depth, so the thin sun-facing
      // skin of each billow is darker than just inside it; this sculpts the cauliflower. Looking
      // into the sun, forward scattering dominates and the edges glow instead.
      float powder = 1.0 - exp(-2.0 * (od + d * SIGMA * 40.0));
      ms *= mix(powder, 1.0, smoothstep(0.2, 0.9, c));
      float h = (p.y - BOTTOM) / (TOP - BOTTOM);
      // Sky light is occluded by the cloud body above: thick bases go dark in the middle and stay
      // light at the thin edges. The local coverage times the cloud depth still above this point
      // stands in for the column's density (no extra 3D-noise density call: link time).
      float open = exp(-coverage * shapeControl.y * clamp((0.75 - h) * 3.0, 0.0, 1.0) * SIGMA * 180.0 * 0.5);
      vec3 ambient = mix(skyBottom * 0.55, skyTop, h) * 0.85 * mix(0.35, 1.0, open);
      vec3 inscatter = sunIlluminance * ms + ambient;
      float extinction = d * SIGMA;
      float stepT = exp(-extinction * dt);
      light += T * inscatter * (1.0 - stepT);
      depthSum += t * T * (1.0 - stepT);
      weightSum += T * (1.0 - stepT);
      T *= stepT;
      if (T < 0.01) break;
    }
    t += dt;
  }
  // Marching stops at 1% transmittance; the rest of a cumulus core transmits nothing. Keeping the
  // 1% let the sun disc (radiance ~3500) burn through as a white dot.
  if (T < 0.01) T = 0.0;
  // Haze between the eye and the cloud, at the cloud's mean depth.
  if (weightSum > 0.0) {
    vec3 airT;
    vec3 air = clearAir(eye, ray, depthSum / weightSum, sun, airT);
    light = light * airT + air * (1.0 - T);
  }
  result = vec4(light, T);
}
`;

export class Clouds {
  constructor(gl, program) {
    this.gl = gl;
    this.available = false;
    try {
      this.shape = program(gl, fullscreen, shapeFragment, ['slice']);
      this.detail = program(gl, fullscreen, detailFragment, ['slice']);
      this.march = program(gl, fullscreen, marchFragment, ['eye', 'sun', 'forward', 'right', 'up', 'field', 'frame',
        'wind', 'shapeControl', 'shapeNoise', 'detailNoise', 'transmittanceLut', 'multiScatterLut', 'skyViewLut',
        'irradianceLut', 'atmosphereControl']);
      for (const shader of [this.shape, this.detail, this.march]) void shader.program;
    } catch (error) {
      console.warn('Volumetric clouds unavailable:', error.message);
      return;
    }
    this.vao = gl.createVertexArray();
    this.shapeTexture = this.bake(this.shape, SHAPE, SHAPE_UNIT);
    this.detailTexture = this.bake(this.detail, DETAIL, DETAIL_UNIT);
    this.coverage = 0.45;
    this.density = 2.2;
    this.width = 0;
    this.height = 0;
    this.frame = 0;
    this.available = true;
  }

  bake(shader, size, unit) {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA8, size, size, size);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, wrap, gl.REPEAT);
    gl.bindTexture(gl.TEXTURE_3D, null);
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.viewport(0, 0, size, size);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(shader.program);
    gl.bindVertexArray(this.vao);
    for (let layer = 0; layer < size; layer++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, layer);
      gl.uniform1f(shader.uniforms.slice, layer);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(buffer);
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.DEPTH_TEST);
    return texture;
  }

  resize(width, height) {
    const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1);
    if (w === this.width && h === this.height) return;
    const { gl } = this;
    if (this.target) {
      gl.deleteFramebuffer(this.target.buffer);
      gl.deleteTexture(this.target.texture);
    }
    this.target = this.makeTarget(w, h);
    this.width = w;
    this.height = h;
  }

  makeTarget(w, h) {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { texture, buffer };
  }

  // March the layer for the current view into the half-resolution target.
  render(view, atmosphere) {
    this.resize(view.width, view.height);
    this.frame++;
    this.marchInto(this.target, this.width, this.height, view, atmosphere);
  }

  // The same clouds for one face of the reflection probe (square, 90 degrees, half resolution),
  // so paint and glass reflect the sky the player sees rather than a flat stand-in layer. Each
  // face is cached and re-marched only when asked (clouds are kilometres away and drift slowly).
  renderProbe(view, atmosphere, size, face, refresh) {
    this.probeTargets ??= [];
    let target = this.probeTargets[face];
    if (!target) {
      target = this.probeTargets[face] = this.makeTarget(size, size);
      refresh = true;
    }
    if (refresh) this.marchInto(target, size, size, view, atmosphere);
    return target.texture;
  }

  marchInto(target, width, height, view, atmosphere) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.buffer);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    const u = this.march.uniforms;
    gl.useProgram(this.march.program);
    gl.uniform3fv(u.eye, view.eye);
    gl.uniform3fv(u.sun, view.sun);
    gl.uniform3fv(u.forward, view.forward);
    gl.uniform3fv(u.right, view.right);
    gl.uniform3fv(u.up, view.up);
    gl.uniform2f(u.field, view.tanWide, view.tanHalf);
    gl.uniform1f(u.frame, this.frame % 64);
    gl.uniform2f(u.wind, 0.37, 0.81);
    gl.uniform4f(u.shapeControl, this.coverage, this.density, 0, 0);
    gl.uniform1i(u.shapeNoise, SHAPE_UNIT);
    gl.uniform1i(u.detailNoise, DETAIL_UNIT);
    atmosphere.apply(u, view.eye[1]);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.DEPTH_TEST);
  }
}
