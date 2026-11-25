// Spindrift: the wind tearing powder off the high crests into long, thin plumes.
//
// Each plume is an axial billboard: a quad along the wind from a crest, turned about that axis
// to face the camera. The fragment shader draws powder streaks advected downwind (value-noise
// fBm, stretched along the flow), widening and thinning as the plume spreads. Lighting uses the
// physical atmosphere: the sun's transmittance down to the plume's altitude and a Mie phase
// with strong forward scattering (powder glows when backlit by the low sun), plus sky
// irradiance. Aerial perspective is the same clear-air in-scattering the terrain receives, so
// distant plumes fade into the same haze. Depth-tested against the scene, drawn blended.
import { atmosphereGLSL, atmosphereUniforms } from './atmosphere.js';

const vertex = `#version 300 es
precision highp float;
layout(location=0) in vec4 anchor;   // crest x, y, z; seed
layout(location=1) in vec4 shape;    // length, height, strength, gust phase
uniform mat4 mvp;
uniform vec3 eye;
uniform vec2 wind;
out vec2 uv;
out vec3 world;
out vec4 plume;
void main() {
  int i = gl_VertexID;
  vec2 corner = vec2(i == 1 || i == 2 || i == 4 ? 1.0 : 0.0, i == 2 || i == 4 || i == 5 ? 1.0 : -1.0);
  vec3 along = normalize(vec3(wind.x, 0.05, wind.y));
  vec3 middle = anchor.xyz + along * shape.x * 0.5;
  vec3 side = normalize(cross(along, normalize(eye - middle)));
  // The plume sinks a little as it travels: powder falls out of the stream.
  world = anchor.xyz + along * (corner.x * shape.x) + side * (corner.y * shape.y) - vec3(0.0, corner.x * shape.x * 0.08, 0.0);
  uv = corner;
  plume = vec4(anchor.w, shape.xzw);
  gl_Position = mvp * vec4(world, 1.0);
}
`;

const fragment = `#version 300 es
precision highp float;
${atmosphereGLSL}
in vec2 uv;
in vec3 world;
in vec4 plume;        // seed, length, strength, gust phase
uniform vec3 eye;
uniform vec3 sun;
uniform float time;
out vec4 pixel;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), u.x), u.y);
}
float fbm(vec2 p) {
  float sum = 0.0, amp = 0.55;
  for (int k = 0; k < 4; k++) { sum += amp * noise(p); p = p * 2.03 + 7.1; amp *= 0.5; }
  return sum;
}
void main() {
  float u = uv.x, v = uv.y, metres = u * plume.y;
  // Streaks advected downwind at ~14 m/s, stretched along the flow.
  vec2 flow = vec2((metres - time * 14.0) / 110.0, v * 7.0 + plume.x * 13.0);
  float streaks = fbm(flow) * 0.65 + fbm(flow * vec2(2.7, 1.6) + 3.0) * 0.35;
  float width = 0.12 + 0.88 * sqrt(u);
  float profile = exp(-pow(v / width, 2.0) * 2.4);
  float travel = smoothstep(0.0, 0.05, u) * exp(-u * 2.4);
  float gust = 0.55 + 0.45 * sin(time * 0.21 + plume.w);
  float density = plume.z * gust * profile * travel * smoothstep(0.32, 0.8, streaks) / width;
  float alpha = clamp(1.0 - exp(-density * 2.2), 0.0, 0.8);
  if (alpha < 0.003) discard;
  vec3 view = normalize(world - eye);
  float distanceToEye = length(world - eye);
  float c = dot(view, sun);
  float r = worldRadius(world.y);
  vec3 sunlight = transmittanceTo(r, sun.y) * atmosphereControl.y;
  vec3 ambient = skyIrradiance(vec3(0.0, 1.0, 0.0)) * atmosphereControl.y / PI;
  // Ice crystals scatter strongly forward; a little back-scatter keeps the sunward side lit.
  float phase = mix(miePhase(c, 0.72), 1.0 / (4.0 * PI), 0.35) * 4.0 * PI;
  vec3 radiance = 0.9 * (sunlight * phase / PI * 0.85 + ambient * 0.6);
  vec3 clear;
  vec3 inscatter = clearAir(eye, view, distanceToEye, sun, clear);
  radiance = radiance * clear + inscatter;
  pixel = vec4(max(radiance, vec3(0.0)), alpha);
}
`;

export class Spindrift {
  constructor(gl, program, anchors) {
    this.gl = gl;
    this.available = false;
    if (!anchors.length) return;
    try {
      this.shader = program(gl, vertex, fragment, ['mvp', 'eye', 'wind', 'sun', 'time', ...atmosphereUniforms]);
      void this.shader.program;
    } catch (error) {
      console.warn('Spindrift unavailable:', error.message);
      return;
    }
    const data = new Float32Array(anchors.length * 8);
    anchors.forEach((a, i) => data.set([a.x, a.y, a.z, a.seed, a.length, a.height, a.strength, a.phase], i * 8));
    this.count = anchors.length;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
    this.available = true;
  }

  draw(vp, eye, sun, atmosphere, time) {
    if (!this.available) return;
    const { gl, shader } = this, u = shader.uniforms;
    gl.useProgram(shader.program);
    gl.uniformMatrix4fv(u.mvp, false, vp);
    gl.uniform3fv(u.eye, eye);
    gl.uniform2f(u.wind, .37 / .89, .81 / .89);   // the cloud layer's wind (clouds.js)
    gl.uniform3fv(u.sun, sun);
    gl.uniform1f(u.time, time);
    atmosphere.apply(u, eye[1]);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);
    gl.bindVertexArray(null);
  }
}

// Crests that smoke: the higher summits, each nudged onto its local high point on the baked
// terrain. Deterministic (seeded by index), so every run shows the same plumes.
export function spindriftAnchors(summits, heightAt) {
  const tall = summits.map((s, i) => ({ s, i })).filter(({ s }) => s[2] >= 820);
  return tall.map(({ s, i }) => {
    let best = { x: s[0], z: s[1], y: heightAt(s[0], s[1]) };
    for (let dx = -90; dx <= 90; dx += 15) for (let dz = -90; dz <= 90; dz += 15) {
      const y = heightAt(s[0] + dx, s[1] + dz);
      if (y > best.y) best = { x: s[0] + dx, z: s[1] + dz, y };
    }
    const r = k => ((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1;
    return { x: best.x, y: best.y + 4, z: best.z, seed: r(1), length: 300 + 400 * r(2), height: 70 + 70 * r(3),
      strength: .45 + .55 * r(4), phase: r(5) * 6.283 };
  });
}
