// Physically based sky and aerial perspective after Hillaire, "A Scalable and
// Production Ready Sky and Atmosphere Rendering Technique" (EGSR 2020).
// Lookup tables live on the GPU and are generated here at load:
//   transmittance 256×64 · multiple scattering 32×32 (once — the sun is fixed)
//   sky view 192×108 · ambient irradiance 32×16 (whenever the eye altitude moves)
// Distances inside the model are kilometres; world y = 0 sits at BASE_ALTITUDE.
// Radiance is per unit of solar illuminance; SUN_ILLUMINANCE scales to scene units.

export const BASE_ALTITUDE = 1.9;
export const SUN_ILLUMINANCE = 6.2;
export const ATMOSPHERE_UNITS = Object.freeze({ transmittance: 10, multiScatter: 11, skyView: 12, irradiance: 13 });

const constants = `
const float PI = 3.14159265;
const float Rg = 6360.0;
const float Rt = 6460.0;
const vec3 RAYLEIGH = vec3(5.802, 13.558, 33.1) * 1e-3;
const float MIE_SCATTER = 3.996e-3;
const float MIE_EXTINCTION = 4.40e-3;
const vec3 OZONE = vec3(0.650, 1.881, 0.085) * 1e-3;
const float GROUND_ALBEDO = 0.55;
struct Medium { vec3 rayleigh; float mie; vec3 extinction; };
Medium medium(float h, float haze) {
  float r = exp(-max(h, 0.0) / 8.0);
  float m = exp(-max(h, 0.0) / 1.2) * haze;
  float o = max(0.0, 1.0 - abs(h - 25.0) / 15.0);
  return Medium(RAYLEIGH * r, MIE_SCATTER * m, RAYLEIGH * r + vec3(MIE_EXTINCTION * m) + OZONE * o);
}
float raySphere(vec3 o, vec3 d, float radius) {
  float b = dot(o, d);
  float c = dot(o, o) - radius * radius;
  float h = b * b - c;
  if (h < 0.0) return -1.0;
  h = sqrt(h);
  float near = -b - h, far = -b + h;
  if (far < 0.0) return -1.0;
  return near > 0.0 ? near : far;
}
float rayleighPhase(float c) { return 3.0 / (16.0 * PI) * (1.0 + c * c); }
float miePhase(float c, float g) {
  // Cornette–Shanks
  float k = 3.0 / (8.0 * PI) * (1.0 - g * g) / (2.0 + g * g);
  return k * (1.0 + c * c) / pow(max(1e-4, 1.0 + g * g - 2.0 * g * c), 1.5);
}
vec2 transmittanceUv(float r, float mu) {
  float H = sqrt(Rt * Rt - Rg * Rg);
  float rho = sqrt(max(0.0, r * r - Rg * Rg));
  float d = max(0.0, -r * mu + sqrt(max(0.0, r * r * (mu * mu - 1.0) + Rt * Rt)));
  float dMin = Rt - r, dMax = rho + H;
  return vec2((d - dMin) / max(1e-4, dMax - dMin), rho / H);
}
`;

// Sampling functions for scene shaders (declares the LUT samplers).
export const atmosphereGLSL = `
${constants}
uniform sampler2D transmittanceLut;
uniform sampler2D multiScatterLut;
uniform sampler2D skyViewLut;
uniform sampler2D irradianceLut;
uniform vec4 atmosphereControl; // eye radius km, sun illuminance, haze, base altitude km
vec3 transmittanceTo(float r, float mu) {
  return texture(transmittanceLut, transmittanceUv(r, mu)).rgb;
}
vec3 multiScatter(float r, float mu) {
  return texture(multiScatterLut, vec2(mu * 0.5 + 0.5, (r - Rg) / (Rt - Rg))).rgb;
}
float worldRadius(float y) { return Rg + atmosphereControl.w + y * 0.001; }
// Unit-illuminance sky radiance seen from the eye in direction ray.
vec3 skyView(vec3 ray, vec3 sunDirection) {
  float r = atmosphereControl.x;
  float horizon = sqrt(max(0.0, r * r - Rg * Rg));
  float beta = acos(clamp(horizon / r, -1.0, 1.0));
  float zenithHorizon = PI - beta;
  float zenith = acos(clamp(ray.y, -1.0, 1.0));
  vec2 uv;
  if (zenith < zenithHorizon) {
    float c = clamp(zenith / zenithHorizon, 0.0, 1.0);
    uv.y = (1.0 - sqrt(max(0.0, 1.0 - c))) * 0.5;
  } else {
    float c = clamp((zenith - zenithHorizon) / beta, 0.0, 1.0);
    uv.y = sqrt(c) * 0.5 + 0.5;
  }
  vec2 a = ray.xz, b = sunDirection.xz;
  float la = length(a), lb = length(b);
  float lightView = la > 1e-4 && lb > 1e-4 ? dot(a / la, b / lb) : 1.0;
  uv.x = sqrt(clamp(-lightView * 0.5 + 0.5, 0.0, 1.0));
  uv.y = clamp(uv.y, 0.5 / 108.0, 1.0 - 0.5 / 108.0);
  return texture(skyViewLut, uv).rgb;
}
vec3 skyIrradiance(vec3 n) {
  vec2 uv = vec2(atan(n.z, n.x) / (2.0 * PI) + 0.5, acos(clamp(n.y, -1.0, 1.0)) / PI);
  return texture(irradianceLut, uv).rgb;
}
// Clear-air in-scattering and transmittance between the eye and a surface.
vec3 clearAir(vec3 eyePoint, vec3 ray, float metres, vec3 sunDirection, out vec3 transmittance) {
  transmittance = vec3(1.0);
  if (metres < 20.0) return vec3(0.0);
  float d = metres * 0.001;
  vec3 origin = vec3(0.0, worldRadius(eyePoint.y), 0.0);
  float c = dot(ray, sunDirection);
  float pr = rayleighPhase(c), pm = miePhase(c, 0.76);
  vec3 light = vec3(0.0);
  const int STEPS = 6;
  float dt = d / float(STEPS);
  for (int i = 0; i < STEPS; i++) {
    vec3 p = origin + ray * ((float(i) + 0.5) * dt);
    float r = length(p);
    float mu = dot(p / r, sunDirection);
    Medium m = medium(r - Rg, atmosphereControl.z);
    vec3 sunT = transmittanceTo(r, mu);
    vec3 ms = multiScatter(r, mu);
    vec3 scatter = m.rayleigh * (sunT * pr + ms) + m.mie * (sunT * pm + ms);
    vec3 stepT = exp(-m.extinction * dt);
    light += transmittance * (scatter - scatter * stepT) / max(m.extinction, vec3(1e-7));
    transmittance *= stepT;
  }
  return light * atmosphereControl.y;
}
`;

const fullscreen = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const header = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 result;
uniform float haze;
${constants}
`;

const transmittanceFragment = `${header}
void main() {
  float H = sqrt(Rt * Rt - Rg * Rg);
  float rho = H * uv.y;
  float r = sqrt(rho * rho + Rg * Rg);
  float dMin = Rt - r, dMax = rho + H;
  float d = dMin + uv.x * (dMax - dMin);
  float mu = d < 1e-4 ? 1.0 : clamp((H * H - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0);
  vec3 o = vec3(0.0, r, 0.0), dir = vec3(sqrt(max(0.0, 1.0 - mu * mu)), mu, 0.0);
  float t = raySphere(o, dir, Rt);
  vec3 depth = vec3(0.0);
  const int STEPS = 48;
  float dt = max(t, 0.0) / float(STEPS);
  for (int i = 0; i < STEPS; i++) {
    vec3 p = o + dir * ((float(i) + 0.5) * dt);
    depth += medium(length(p) - Rg, haze).extinction * dt;
  }
  result = vec4(exp(-depth), 1.0);
}
`;

const lutSampling = `
uniform sampler2D transmittanceLut;
vec3 transmittanceTo(float r, float mu) { return texture(transmittanceLut, transmittanceUv(r, mu)).rgb; }
`;

const multiScatterFragment = `${header}
${lutSampling}
void main() {
  float cosS = uv.x * 2.0 - 1.0;
  float r = Rg + max(0.01, uv.y * (Rt - Rg));
  vec3 o = vec3(0.0, r, 0.0);
  vec3 sunDirection = vec3(sqrt(max(0.0, 1.0 - cosS * cosS)), cosS, 0.0);
  vec3 second = vec3(0.0), transfer = vec3(0.0);
  const int N = 8;
  const int STEPS = 20;
  for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) {
    float cosT = 1.0 - 2.0 * (float(i) + 0.5) / float(N);
    float sinT = sqrt(max(0.0, 1.0 - cosT * cosT));
    float phi = 2.0 * PI * (float(j) + 0.5) / float(N);
    vec3 dir = vec3(sinT * cos(phi), cosT, sinT * sin(phi));
    float top = raySphere(o, dir, Rt);
    float ground = raySphere(o, dir, Rg);
    float tMax = ground > 0.0 ? ground : top;
    float dt = max(tMax, 0.0) / float(STEPS);
    vec3 T = vec3(1.0), L = vec3(0.0), F = vec3(0.0);
    for (int s = 0; s < STEPS; s++) {
      vec3 p = o + dir * ((float(s) + 0.5) * dt);
      float pr = length(p);
      Medium m = medium(pr - Rg, haze);
      vec3 sunT = transmittanceTo(pr, dot(p / pr, sunDirection));
      float lit = raySphere(p, sunDirection, Rg) > 0.0 ? 0.0 : 1.0;
      vec3 scatter = m.rayleigh + vec3(m.mie);
      vec3 stepT = exp(-m.extinction * dt);
      vec3 integral = (1.0 - stepT) / max(m.extinction, vec3(1e-7));
      L += T * lit * sunT * scatter * (1.0 / (4.0 * PI)) * integral;
      F += T * scatter * integral;
      T *= stepT;
    }
    if (ground > 0.0) {
      vec3 p = o + dir * ground;
      vec3 n = normalize(p);
      L += T * transmittanceTo(Rg, dot(n, sunDirection)) * max(dot(n, sunDirection), 0.0) * GROUND_ALBEDO / PI;
    }
    second += L;
    transfer += F;
  }
  second /= float(N * N);
  transfer /= float(N * N) * 4.0 * PI;
  result = vec4(second / max(vec3(1e-4), 1.0 - transfer), 1.0);
}
`;

const skyViewFragment = `${header}
${lutSampling}
uniform sampler2D multiScatterLut;
uniform vec4 view; // eye radius, sun cos zenith, unused, unused
vec3 multiScatter(float r, float mu) {
  return texture(multiScatterLut, vec2(mu * 0.5 + 0.5, (r - Rg) / (Rt - Rg))).rgb;
}
void main() {
  float r = view.x;
  float horizon = sqrt(max(0.0, r * r - Rg * Rg));
  float beta = acos(clamp(horizon / r, -1.0, 1.0));
  float zenithHorizon = PI - beta;
  float zenith;
  if (uv.y < 0.5) {
    float c = 1.0 - 2.0 * uv.y;
    zenith = zenithHorizon * (1.0 - c * c);
  } else {
    float c = 2.0 * uv.y - 1.0;
    zenith = zenithHorizon + beta * c * c;
  }
  float lightView = -(uv.x * uv.x * 2.0 - 1.0);
  float sinZ = sin(zenith);
  vec3 dir = vec3(sinZ * lightView, cos(zenith), sinZ * sqrt(max(0.0, 1.0 - lightView * lightView)));
  float cosS = view.y;
  vec3 sunDirection = vec3(sqrt(max(0.0, 1.0 - cosS * cosS)), cosS, 0.0);
  vec3 o = vec3(0.0, r, 0.0);
  float top = raySphere(o, dir, Rt);
  float ground = raySphere(o, dir, Rg);
  float tMax = ground > 0.0 ? ground : top;
  const int STEPS = 40;
  float c = dot(dir, sunDirection);
  float pr = rayleighPhase(c), pm = miePhase(c, 0.76);
  vec3 T = vec3(1.0), L = vec3(0.0);
  float previous = 0.0;
  for (int s = 0; s < STEPS; s++) {
    float f = (float(s) + 0.3) / float(STEPS);
    float t = tMax * f * f;
    float dt = t - previous;
    previous = t;
    vec3 p = o + dir * t;
    float pr2 = length(p);
    Medium m = medium(pr2 - Rg, haze);
    float mu = dot(p / pr2, sunDirection);
    vec3 sunT = transmittanceTo(pr2, mu);
    float lit = raySphere(p, sunDirection, Rg) > 0.0 ? 0.0 : 1.0;
    vec3 ms = multiScatter(pr2, mu);
    vec3 scatter = m.rayleigh * (lit * sunT * pr + ms) + m.mie * (lit * sunT * pm + ms);
    vec3 stepT = exp(-m.extinction * dt);
    L += T * (scatter - scatter * stepT) / max(m.extinction, vec3(1e-7));
    T *= stepT;
  }
  result = vec4(L, 1.0);
}
`;

// Cosine-weighted irradiance for every normal direction: open sky above the
// local horizon, sunlit snow below it.
const irradianceFragment = `${header}
${lutSampling}
uniform sampler2D skyViewLut;
uniform vec4 view; // eye radius, sun cos zenith, sun azimuth x, sun azimuth z
vec3 sky(vec3 ray) {
  float r = view.x;
  float horizon = sqrt(max(0.0, r * r - Rg * Rg));
  float beta = acos(clamp(horizon / r, -1.0, 1.0));
  float zenithHorizon = PI - beta;
  float zenith = acos(clamp(ray.y, -1.0, 1.0));
  vec2 st;
  if (zenith < zenithHorizon) st.y = (1.0 - sqrt(max(0.0, 1.0 - zenith / zenithHorizon))) * 0.5;
  else st.y = sqrt(clamp((zenith - zenithHorizon) / beta, 0.0, 1.0)) * 0.5 + 0.5;
  vec2 a = ray.xz;
  float la = length(a);
  float lightView = la > 1e-4 ? dot(a / la, view.zw) : 1.0;
  st.x = sqrt(clamp(-lightView * 0.5 + 0.5, 0.0, 1.0));
  return texture(skyViewLut, st).rgb;
}
void main() {
  float phi = (uv.x - 0.5) * 2.0 * PI;
  float theta = uv.y * PI;
  vec3 n = vec3(sin(theta) * cos(phi), cos(theta), sin(theta) * sin(phi));
  vec3 sunDirection = vec3(view.z * sqrt(max(0.0, 1.0 - view.y * view.y)), view.y, view.w * sqrt(max(0.0, 1.0 - view.y * view.y)));
  const int A = 24, B = 12;
  float cell = 4.0 * PI / float(A * B * 2);
  vec3 skyDown = vec3(0.0);
  for (int i = 0; i < B; i++) for (int j = 0; j < A; j++) {
    float y = (float(i) + 0.5) / float(B);
    float s = sqrt(max(0.0, 1.0 - y * y));
    float p = 2.0 * PI * (float(j) + 0.5) / float(A);
    vec3 w = vec3(s * cos(p), y, s * sin(p));
    skyDown += sky(w) * w.y * cell;
  }
  vec3 sunT = transmittanceTo(view.x, view.y);
  const float SNOW = 0.82;
  vec3 ground = SNOW / PI * (sunT * max(view.y, 0.0) + skyDown);
  // The valley's horizon is not open sky: up to ~20 degrees it is mostly
  // snow-covered mountainside, about half of it in sun. Those slopes light
  // each other's shadows (first-bounce terrain interreflection).
  vec3 slopes = SNOW / PI * (sunT * 0.5 * 0.55 + skyDown * 0.8);
  vec3 total = vec3(0.0);
  for (int i = 0; i < B * 2; i++) for (int j = 0; j < A; j++) {
    float y = 1.0 - 2.0 * (float(i) + 0.5) / float(B * 2);
    float s = sqrt(max(0.0, 1.0 - y * y));
    float p = 2.0 * PI * (float(j) + 0.5) / float(A);
    vec3 w = vec3(s * cos(p), y, s * sin(p));
    float k = max(0.0, dot(n, w));
    if (k <= 0.0) continue;
    float enclosed = 0.72 * (1.0 - smoothstep(0.0, 0.34, y));
    vec3 radiance = y > -0.02 ? mix(sky(w), slopes, enclosed) : ground;
    total += radiance * k * cell;
  }
  result = vec4(total, 1.0);
}
`;

export class Atmosphere {
  constructor(gl, program, sun) {
    this.gl = gl;
    this.available = false;
    this.sun = sun;
    this.haze = 2.2;
    this.altitude = null;
    const make = (source, uniforms) => program(gl, fullscreen, source, uniforms);
    try {
      this.programs = {
        transmittance: make(transmittanceFragment, ['haze']),
        multiScatter: make(multiScatterFragment, ['haze', 'transmittanceLut']),
        skyView: make(skyViewFragment, ['haze', 'transmittanceLut', 'multiScatterLut', 'view']),
        irradiance: make(irradianceFragment, ['haze', 'transmittanceLut', 'skyViewLut', 'view']),
      };
      for (const shader of Object.values(this.programs)) void shader.program;
    } catch (error) {
      console.warn('Atmosphere unavailable:', error.message);
      return;
    }
    this.vao = gl.createVertexArray();
    this.targets = {
      transmittance: this.target(256, 64, ATMOSPHERE_UNITS.transmittance),
      multiScatter: this.target(32, 32, ATMOSPHERE_UNITS.multiScatter),
      skyView: this.target(192, 108, ATMOSPHERE_UNITS.skyView),
      irradiance: this.target(32, 16, ATMOSPHERE_UNITS.irradiance),
    };
    this.run('transmittance', u => gl.uniform1f(u.haze, this.haze));
    this.run('multiScatter', u => {
      gl.uniform1f(u.haze, this.haze);
      gl.uniform1i(u.transmittanceLut, ATMOSPHERE_UNITS.transmittance);
    });
    this.available = true;
  }

  target(width, height, unit) {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, unit === ATMOSPHERE_UNITS.irradiance ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { texture, buffer, width, height, unit };
  }

  run(name, setup) {
    const { gl } = this;
    const target = this.targets[name];
    const shader = this.programs[name];
    // A LUT may not be sampled while it is the render target: unbind it first.
    gl.activeTexture(gl.TEXTURE0 + target.unit);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.buffer);
    gl.viewport(0, 0, target.width, target.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(shader.program);
    setup(shader.uniforms);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.DEPTH_TEST);
  }

  radius(y) { return 6360 + BASE_ALTITUDE + y * 0.001; }

  // Re-derive the sky view and ambient tables when the eye has climbed or
  // descended noticeably (the stage spans ~210 m of altitude).
  update(eyeY) {
    if (!this.available) return;
    if (this.altitude !== null && Math.abs(eyeY - this.altitude) < 6) return;
    this.altitude = eyeY;
    const { gl, sun } = this;
    const r = this.radius(eyeY);
    const flat = Math.hypot(sun[0], sun[2]) || 1;
    this.run('skyView', u => {
      gl.uniform1f(u.haze, this.haze);
      gl.uniform1i(u.transmittanceLut, ATMOSPHERE_UNITS.transmittance);
      gl.uniform1i(u.multiScatterLut, ATMOSPHERE_UNITS.multiScatter);
      gl.uniform4f(u.view, r, sun[1], 0, 0);
    });
    this.run('irradiance', u => {
      gl.uniform1f(u.haze, this.haze);
      gl.uniform1i(u.transmittanceLut, ATMOSPHERE_UNITS.transmittance);
      gl.uniform1i(u.skyViewLut, ATMOSPHERE_UNITS.skyView);
      gl.uniform4f(u.view, r, sun[1], sun[0] / flat, sun[2] / flat);
    });
  }

  // QA: read back a texel of a table (unit-illuminance values).
  probe(name, x, y) {
    const { gl } = this;
    const target = this.targets[name];
    const out = new Float32Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.buffer);
    gl.readPixels(Math.floor(x * (target.width - 1)), Math.floor(y * (target.height - 1)), 1, 1, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return Array.from(out.slice(0, 3), v => +v.toFixed(4));
  }

  // Point a scene program's samplers at the tables and set the controls.
  apply(uniforms, eyeY) {
    const { gl } = this;
    gl.uniform1i(uniforms.transmittanceLut, ATMOSPHERE_UNITS.transmittance);
    gl.uniform1i(uniforms.multiScatterLut, ATMOSPHERE_UNITS.multiScatter);
    gl.uniform1i(uniforms.skyViewLut, ATMOSPHERE_UNITS.skyView);
    gl.uniform1i(uniforms.irradianceLut, ATMOSPHERE_UNITS.irradiance);
    gl.uniform4f(uniforms.atmosphereControl, this.radius(eyeY), SUN_ILLUMINANCE, this.haze, BASE_ALTITUDE);
  }
}

export const atmosphereUniforms = ['transmittanceLut', 'multiScatterLut', 'skyViewLut', 'irradianceLut', 'atmosphereControl'];
