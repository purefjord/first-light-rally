// Image-based lighting: an HDR cube map of the surroundings, captured around
// the car one face per frame (scenery + sky with the cheap distant shader),
// then prefiltered with GGX importance sampling into roughness mips (Karis,
// "Real Shading in Unreal Engine 4", 2013; filtered importance sampling after
// Křivánek & Colbert 2008). Glossy paint, glass, chrome and meltwater sample it.

export const PROBE_UNIT = 14;
// 256 px faces: the clear coat samples mip ~0.4-1, and at 128 px the horizon, rails and cloud
// edges in the paint were ~1.4 degrees per texel (soft). Seven levels keep the roughest at 4 px.
const SIZE = 256;
const LEVELS = 7;

// GL cube-face orientation: forward axis, then the world directions of +x and
// +y in normalised device coordinates for that face (from the cube-map spec).
export const FACES = [
  { forward: [1, 0, 0], right: [0, 0, -1], up: [0, -1, 0] },
  { forward: [-1, 0, 0], right: [0, 0, 1], up: [0, -1, 0] },
  { forward: [0, 1, 0], right: [1, 0, 0], up: [0, 0, 1] },
  { forward: [0, -1, 0], right: [1, 0, 0], up: [0, 0, -1] },
  { forward: [0, 0, 1], right: [1, 0, 0], up: [0, -1, 0] },
  { forward: [0, 0, -1], right: [-1, 0, 0], up: [0, -1, 0] },
];

const fullscreen = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  uv = p * 2.0 - 1.0;
  gl_Position = vec4(uv, 0.0, 1.0);
}
`;

const prefilter = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 result;
uniform samplerCube source;
uniform vec3 forward;
uniform vec3 right;
uniform vec3 up;
uniform float roughness;
uniform float sourceSize;
const float PI = 3.14159265;
vec2 hammersley(int i, int n) {
  uint b = uint(i);
  b = (b << 16u) | (b >> 16u);
  b = ((b & 0x55555555u) << 1u) | ((b & 0xAAAAAAAAu) >> 1u);
  b = ((b & 0x33333333u) << 2u) | ((b & 0xCCCCCCCCu) >> 2u);
  b = ((b & 0x0F0F0F0Fu) << 4u) | ((b & 0xF0F0F0F0u) >> 4u);
  b = ((b & 0x00FF00FFu) << 8u) | ((b & 0xFF00FF00u) >> 8u);
  return vec2(float(i) / float(n), float(b) * 2.3283064365386963e-10);
}
void main() {
  vec3 n = normalize(forward + uv.x * right + uv.y * up);
  if (roughness < 0.01) { result = vec4(textureLod(source, n, 0.0).rgb, 1.0); return; }
  vec3 t = abs(n.y) < 0.999 ? normalize(cross(vec3(0.0, 1.0, 0.0), n)) : vec3(1.0, 0.0, 0.0);
  vec3 b = cross(n, t);
  float a = roughness * roughness;
  float a2 = a * a;
  vec3 sum = vec3(0.0);
  float weight = 0.0;
  const int COUNT = 48;
  float texelAngle = 4.0 * PI / (6.0 * sourceSize * sourceSize);
  for (int i = 0; i < COUNT; i++) {
    vec2 xi = hammersley(i, COUNT);
    float phi = 2.0 * PI * xi.x;
    float cosT = sqrt((1.0 - xi.y) / (1.0 + (a2 - 1.0) * xi.y));
    float sinT = sqrt(1.0 - cosT * cosT);
    vec3 h = t * (sinT * cos(phi)) + b * (sinT * sin(phi)) + n * cosT;
    vec3 l = 2.0 * dot(n, h) * h - n;
    float nl = dot(n, l);
    if (nl <= 0.0) continue;
    float d = a2 / (PI * pow(cosT * cosT * (a2 - 1.0) + 1.0, 2.0));
    float pdf = d * 0.25;
    float sampleAngle = 1.0 / (float(COUNT) * pdf + 1e-4);
    float lod = max(0.0, 0.5 * log2(sampleAngle / texelAngle) + 1.0);
    sum += textureLod(source, l, lod).rgb * nl;
    weight += nl;
  }
  result = vec4(sum / max(weight, 1e-4), 1.0);
}
`;

export class EnvironmentProbe {
  constructor(gl, program) {
    this.gl = gl;
    this.available = false;
    try {
      this.filter = program(gl, fullscreen, prefilter, ['source', 'forward', 'right', 'up', 'roughness', 'sourceSize']);
      void this.filter.program;
    } catch (error) {
      console.warn('Environment probe unavailable:', error.message);
      return;
    }
    this.raw = this.cube(true);
    this.filtered = this.cube(true);
    gl.activeTexture(gl.TEXTURE0 + PROBE_UNIT);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.filtered);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAX_LEVEL, LEVELS - 1);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
    gl.activeTexture(gl.TEXTURE0);
    this.depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, SIZE, SIZE);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.buffer = gl.createFramebuffer();
    this.vao = gl.createVertexArray();
    this.face = 0;
    this.ready = false;
    this.size = SIZE;
    this.levels = LEVELS;
    this.available = true;
  }

  cube(mips) {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + PROBE_UNIT);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, mips ? Math.log2(SIZE) + 1 : 1, gl.RGBA16F, SIZE, SIZE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
    gl.activeTexture(gl.TEXTURE0);
    return texture;
  }

  // Bind the next face of the raw cube as the render target. The caller draws
  // the scene with FACES[face] and a 90 degree projection, then calls advance().
  beginFace() {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + PROBE_UNIT);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + this.face, this.raw, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.viewport(0, 0, SIZE, SIZE);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    return FACES[this.face];
  }

  // After the sixth face: build the raw mip chain and prefilter every level.
  advance() {
    const { gl } = this;
    this.face = (this.face + 1) % 6;
    if (this.face === 0) {
      gl.activeTexture(gl.TEXTURE0 + PROBE_UNIT);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.raw);
      gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
      gl.useProgram(this.filter.program);
      const u = this.filter.uniforms;
      gl.uniform1i(u.source, PROBE_UNIT);
      gl.uniform1f(u.sourceSize, SIZE);
      gl.disable(gl.DEPTH_TEST);
      gl.bindVertexArray(this.vao);
      for (let level = 0; level < LEVELS; level++) {
        const size = SIZE >> level;
        gl.viewport(0, 0, size, size);
        gl.uniform1f(u.roughness, level / (LEVELS - 1));
        for (let face = 0; face < 6; face++) {
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, this.filtered, level);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, null);
          gl.uniform3fv(u.forward, FACES[face].forward);
          gl.uniform3fv(u.right, FACES[face].right);
          gl.uniform3fv(u.up, FACES[face].up);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      }
      gl.enable(gl.DEPTH_TEST);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.filtered);
      gl.activeTexture(gl.TEXTURE0);
      this.ready = true;
    } else {
      gl.activeTexture(gl.TEXTURE0 + PROBE_UNIT);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.ready ? this.filtered : null);
      gl.activeTexture(gl.TEXTURE0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
}
