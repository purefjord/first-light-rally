// The wet patch needs the car silhouette in addition to the distant skyline.
// Capture just the vehicle into a small target using a reflection across the
// local road plane. Projected coordinates line up with the eye's color pass.
const WIDTH = 480;
const HEIGHT = 270;

const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 color;
layout(location=3) in float material;
uniform mat4 viewProjection;
uniform mat4 model;
uniform vec4 plane;
out vec3 point;
out vec3 surfaceNormal;
out vec4 tint;
out float height;
flat out float kind;
void main() {
  point = (model * vec4(position, 1.0)).xyz;
  surfaceNormal = mat3(model) * normal;
  tint = color;
  kind = material;
  height = dot(plane.xyz, point) + plane.w;
  gl_Position = viewProjection * vec4(point - 2.0 * height * plane.xyz, 1.0);
}
`;

const fragment = `#version 300 es
precision highp float;
in vec3 point;
in vec3 surfaceNormal;
in vec4 tint;
in float height;
flat in float kind;
uniform vec3 sun;
uniform vec3 eye;
out vec4 pixel;
void main() {
  if (height < -0.042) discard;
  vec3 n = normalize(surfaceNormal);
  vec3 v = normalize(eye - point);
  vec3 base = tint.rgb * tint.rgb;
  float sky = 0.5 + 0.5 * n.y;
  float direct = max(dot(n, sun), 0.0);
  vec3 skyLight = mix(vec3(0.17, 0.19, 0.20), vec3(0.58, 0.68, 0.76), sky);
  vec3 radiance = base * (skyLight + vec3(0.92, 0.76, 0.59) * direct);
  float coverage = tint.a;
  if (kind == 6.0 || kind == 15.0) {
    float grazing = 1.0 - abs(dot(n, v));
    float glint = grazing * grazing;
    float reflectedSky = max(reflect(-v, n).y, 0.0);
    radiance = mix(base * 0.62, vec3(0.30, 0.42, 0.55) * (0.32 + 0.64 * reflectedSky),
      0.16 + 0.68 * glint);
    coverage = max(coverage, 0.72);
  } else if (kind == 12.0 || kind == 5.0) {
    float grazing = 1.0 - abs(dot(n, v));
    radiance += vec3(0.31, 0.39, 0.48) * (0.052 + 0.18 * grazing * grazing) * sky;
  } else if (kind == 7.0 || kind == 16.0) {
    radiance += base * 0.41;
  }
  pixel = vec4(min(radiance, vec3(1.0)) * coverage, coverage);
}
`;

function bufferTexture(gl, internalFormat, format, type, filter) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, WIDTH, HEIGHT, 0, format, type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

const distance = (point, normal) => point[0] * normal[0] + point[1] * normal[1] + point[2] * normal[2];

export function reflectPoint(point, { origin, normal }) {
  const signedHeight = distance(point, normal) - distance(origin, normal);
  return point.map((value, axis) => value - 2 * signedHeight * normal[axis]);
}

export class ReflectionProbe {
  constructor(gl, program) {
    this.gl = gl;
    this.available = false;
    if (typeof gl.RGBA8 !== 'number' || typeof gl.TEXTURE1 !== 'number') return;

    const color = bufferTexture(gl, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
    const depth = bufferTexture(gl, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, gl.NEAREST);
    const target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!complete) {
      gl.deleteFramebuffer(target);
      gl.deleteTexture(color);
      gl.deleteTexture(depth);
      return;
    }

    this.color = color;
    this.target = target;
    this.shader = program(gl, vertex, fragment, ['viewProjection', 'model', 'plane', 'sun', 'eye']);
    this.available = true;
  }

  draw(camera, drawables, viewProjection, sun) {
    const plane = camera.waterPlane;
    if (!this.available || !plane || camera.reflections === false || camera.cockpit) return false;
    const { gl, shader } = this;
    const { normal, origin } = plane;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.viewport(0, 0, WIDTH, HEIGHT);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(shader.program);
    const uniforms = shader.uniforms;
    gl.uniformMatrix4fv(uniforms.viewProjection, false, viewProjection);
    gl.uniform4f(uniforms.plane, normal[0], normal[1], normal[2], -distance(origin, normal));
    gl.uniform3fv(uniforms.sun, sun);
    gl.uniform3fv(uniforms.eye, reflectPoint(camera.eye, plane));

    let previousModel;
    for (const entry of drawables) {
      if (!entry.model || !entry.mesh?.count || entry.transparent || entry.reflect === false) continue;
      if (entry.model !== previousModel) {
        gl.uniformMatrix4fv(uniforms.model, false, entry.model);
        previousModel = entry.model;
      }
      gl.bindVertexArray(entry.mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, entry.mesh.count);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }

  bind() {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.color);
    gl.activeTexture(gl.TEXTURE0);
  }
}
