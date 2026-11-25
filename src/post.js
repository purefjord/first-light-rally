// HDR image pipeline: the scene renders linear radiance into float targets,
// then a camera model turns it into a picture.
//   depth prepass → GTAO → lit scene (+ motion vectors) → TAA → motion blur
//   → auto-exposure → bloom → AgX tonemap, grade, lens → canvas
// Texture units 5–9 belong to this module; units 0–4 are the scene's.

const UNIT = 5;
const BLOOM_LEVELS = 6;
const LUM_W = 64;
const LUM_H = 36;

const fullscreen = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const common = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 result;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

// Ground-truth-based ambient occlusion (Jimenez et al. 2016), following the
// structure of Intel's XeGTAO. View space: x right, y up, z forward.
const gtao = `${common}
uniform sampler2D depthMap;
uniform vec2 texel;
uniform vec4 lens;      // tanHalf * aspect, tanHalf, near, far
uniform float frame;
const float PI = 3.14159265;
const float RADIUS = 1.35;
float viewDepth(float d) {
  float z = d * 2.0 - 1.0;
  return 2.0 * lens.z * lens.w / ((lens.w + lens.z) - z * (lens.w - lens.z));
}
vec3 viewPoint(vec2 p) {
  float z = viewDepth(texture(depthMap, p).r);
  return vec3((p * 2.0 - 1.0) * lens.xy * z, z);
}
float fastAcos(float x) {
  float a = abs(x);
  float r = (-0.156583 * a + PI * 0.5) * sqrt(1.0 - a);
  return x >= 0.0 ? r : PI - r;
}
void main() {
  float raw = texture(depthMap, uv).r;
  if (raw >= 0.99999) { result = vec4(1.0); return; }
  vec3 p = viewPoint(uv);
  if (p.z > 260.0) { result = vec4(1.0); return; }
  vec3 l = viewPoint(uv - vec2(texel.x, 0.0)), r = viewPoint(uv + vec2(texel.x, 0.0));
  vec3 d = viewPoint(uv - vec2(0.0, texel.y)), u = viewPoint(uv + vec2(0.0, texel.y));
  vec3 dx = abs(r.z - p.z) < abs(p.z - l.z) ? r - p : p - l;
  vec3 dy = abs(u.z - p.z) < abs(p.z - d.z) ? u - p : p - d;
  vec3 n = normalize(cross(dx, dy));
  vec3 v = normalize(-p);
  if (dot(n, v) < 0.0) n = -n;
  float pixels = RADIUS / (p.z * lens.y) * 0.5 / texel.y;
  pixels = min(pixels, 0.12 / texel.y);
  if (pixels < 1.5) { result = vec4(1.0); return; }
  float noise = ign(gl_FragCoord.xy + frame * 5.588238);
  float jitter = fract(noise * 1.618034 + 0.31);
  const int SLICES = 2;
  const int STEPS = 6;
  float falloffRange = 0.6 * RADIUS;
  float falloffMul = -1.0 / falloffRange;
  float falloffAdd = (RADIUS - falloffRange) / falloffRange + 1.0;
  float visibility = 0.0;
  for (int slice = 0; slice < SLICES; slice++) {
    float phi = (float(slice) + noise) * PI / float(SLICES);
    vec2 omega = vec2(cos(phi), sin(phi));
    vec3 direction = vec3(omega, 0.0);
    vec3 ortho = direction - dot(direction, v) * v;
    vec3 axis = normalize(cross(ortho, v));
    vec3 projected = n - axis * dot(n, axis);
    float projectedLength = length(projected);
    float cosN = clamp(dot(projected, v) / max(projectedLength, 1e-4), 0.0, 1.0);
    float angleN = sign(dot(ortho, projected)) * fastAcos(cosN);
    float low0 = cos(angleN + PI * 0.5), low1 = cos(angleN - PI * 0.5);
    float h0 = low0, h1 = low1;
    for (int step = 0; step < STEPS; step++) {
      float s = (float(step) + jitter) / float(STEPS);
      s *= s;
      vec2 offset = omega * max(s * pixels, float(step) + 1.0) * texel;
      vec3 a = viewPoint(uv + offset) - p;
      vec3 b = viewPoint(uv - offset) - p;
      float la = length(a), lb = length(b);
      float wa = clamp(la * falloffMul + falloffAdd, 0.0, 1.0);
      float wb = clamp(lb * falloffMul + falloffAdd, 0.0, 1.0);
      h0 = max(h0, mix(low0, dot(a / la, v), wa));
      h1 = max(h1, mix(low1, dot(b / lb, v), wb));
    }
    float a0 = -fastAcos(h1);
    float a1 = fastAcos(h0);
    a0 = angleN + clamp(a0 - angleN, -PI * 0.5, PI * 0.5);
    a1 = angleN + clamp(a1 - angleN, -PI * 0.5, PI * 0.5);
    float arc0 = (cosN + 2.0 * a0 * sin(angleN) - cos(2.0 * a0 - angleN)) * 0.25;
    float arc1 = (cosN + 2.0 * a1 * sin(angleN) - cos(2.0 * a1 - angleN)) * 0.25;
    visibility += projectedLength * (arc0 + arc1);
  }
  visibility /= float(SLICES);
  float fade = smoothstep(200.0, 260.0, p.z);
  result = vec4(mix(clamp(visibility, 0.0, 1.0), 1.0, fade), p.z, 0.0, 1.0);
}
`;

// Depth-aware 4×4 blur. The rotation noise is spatially decorrelated, so a
// small cross-bilateral filter plus TAA accumulation removes it.
const aoBlur = `${common}
uniform sampler2D aoMap;
uniform vec2 texel;
void main() {
  vec2 centre = texture(aoMap, uv).rg;
  float sum = 0.0, weight = 0.0;
  for (int y = -1; y <= 2; y++) for (int x = -1; x <= 2; x++) {
    vec2 s = texture(aoMap, uv + (vec2(x, y) - 0.5) * texel).rg;
    float w = max(0.0, 1.0 - abs(s.y - centre.y) / (0.04 * centre.y + 0.05));
    sum += s.r * w;
    weight += w;
  }
  result = vec4(weight > 0.0 ? sum / weight : centre.r);
}
`;

// Temporal anti-aliasing: reprojection by dilated motion vectors, history
// sampled with Catmull-Rom, clipped to the YCoCg neighbourhood variance box.
const taa = `${common}
uniform sampler2D current;
uniform sampler2D history;
uniform sampler2D motion;
uniform sampler2D depthMap;
uniform vec2 texel;
uniform float reset;
vec3 toYCoCg(vec3 c) { return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
vec3 fromYCoCg(vec3 c) { return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }
vec3 compress(vec3 c) { return c / (1.0 + luma(c)); }
vec3 expand(vec3 c) { return c / max(1e-4, 1.0 - luma(c)); }
vec3 catmullRom(vec2 p) {
  vec2 size = 1.0 / texel;
  vec2 position = p * size;
  vec2 centre = floor(position - 0.5) + 0.5;
  vec2 f = position - centre;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (centre - 1.0) * texel, t3 = (centre + 2.0) * texel;
  vec2 t12 = (centre + w2 / w12) * texel;
  vec3 c = texture(history, vec2(t12.x, t0.y)).rgb * w12.x * w0.y
    + texture(history, vec2(t0.x, t12.y)).rgb * w0.x * w12.y
    + texture(history, t12).rgb * w12.x * w12.y
    + texture(history, vec2(t3.x, t12.y)).rgb * w3.x * w12.y
    + texture(history, vec2(t12.x, t3.y)).rgb * w12.x * w3.y;
  float total = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return max(c / total, vec3(0.0));
}
void main() {
  float closest = 1.0;
  vec2 nearest = uv;
  vec3 m1 = vec3(0.0), m2 = vec3(0.0);
  vec3 lo = vec3(1e9), hi = vec3(-1e9);
  vec3 centre = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 p = uv + vec2(x, y) * texel;
    vec3 c = toYCoCg(compress(texture(current, p).rgb));
    if (x == 0 && y == 0) centre = c;
    m1 += c; m2 += c * c;
    lo = min(lo, c); hi = max(hi, c);
    float d = texture(depthMap, p).r;
    if (d < closest) { closest = d; nearest = p; }
  }
  vec2 velocity = texture(motion, nearest).xy;
  vec2 previous = uv - velocity;
  if (reset > 0.5 || any(lessThan(previous, vec2(0.0))) || any(greaterThan(previous, vec2(1.0)))) {
    result = vec4(expand(fromYCoCg(centre)), 1.0);
    return;
  }
  vec3 mean = m1 / 9.0;
  vec3 sigma = sqrt(abs(m2 / 9.0 - mean * mean));
  vec3 boxLo = max(lo, mean - sigma * 1.25), boxHi = min(hi, mean + sigma * 1.25);
  vec3 past = toYCoCg(compress(catmullRom(previous)));
  vec3 toPast = past - mean;
  vec3 extent = max(boxHi - mean, vec3(1e-4));
  vec3 units = abs(toPast / extent);
  float outside = max(units.x, max(units.y, units.z));
  if (outside > 1.0) past = mean + toPast / outside;
  float speed = length(velocity / texel);
  float feedback = mix(0.93, 0.84, clamp(speed / 24.0, 0.0, 1.0));
  vec3 blended = mix(centre, past, feedback);
  result = vec4(expand(fromYCoCg(blended)), 1.0);
}
`;

// Camera motion blur along each pixel's motion vector, scaled to a fixed
// shutter so the streak length does not depend on frame rate. Samples that sit
// in front of the centre are rejected unless they move like it, so the hero car
// does not smear over the road it is moving across.
const motionBlur = `${common}
uniform sampler2D colorMap;
uniform sampler2D motion;
uniform sampler2D depthMap;
uniform vec2 texel;
uniform vec3 shutter;   // shutter seconds / frame seconds, near, far
uniform float frame;
float viewDepth(float d) {
  float z = d * 2.0 - 1.0;
  return 2.0 * shutter.y * shutter.z / ((shutter.z + shutter.y) - z * (shutter.z - shutter.y));
}
void main() {
  vec3 centre = texture(colorMap, uv).rgb;
  vec3 m = texture(motion, uv).xyz;
  // The camera pans with the hero car, so it keeps only a trace of blur.
  vec2 v = m.xy * shutter.x * mix(1.0, 0.18, m.z);
  float pixels = length(v / texel);
  if (pixels < 0.75) { result = vec4(centre, 1.0); return; }
  float limit = 48.0;
  if (pixels > limit) { v *= limit / pixels; pixels = limit; }
  float depth = viewDepth(texture(depthMap, uv).r);
  float noise = ign(gl_FragCoord.xy + frame * 7.31) - 0.5;
  const int TAPS = 12;
  vec3 sum = centre;
  float weight = 1.0;
  for (int i = 0; i < TAPS; i++) {
    float t = (float(i) + 0.5 + noise) / float(TAPS) - 0.5;
    vec2 p = uv + v * t;
    float sampleDepth = viewDepth(texture(depthMap, p).r);
    vec2 sampleVelocity = texture(motion, p).xy * shutter.x;
    float behind = smoothstep(-0.25, 0.25, sampleDepth - depth);
    float alike = clamp(length(sampleVelocity / texel) / pixels, 0.0, 1.0);
    float w = max(behind, alike);
    sum += texture(colorMap, p).rgb * w;
    weight += w;
  }
  result = vec4(sum / weight, 1.0);
}
`;

// Log-average scene luminance with centre weighting, reduced through mips.
const meter = `${common}
uniform sampler2D colorMap;
void main() {
  vec2 o = vec2(0.25 / ${LUM_W}.0, 0.25 / ${LUM_H}.0);
  float l = luma(texture(colorMap, uv + o).rgb) + luma(texture(colorMap, uv - o).rgb)
    + luma(texture(colorMap, uv + vec2(o.x, -o.y)).rgb) + luma(texture(colorMap, uv + vec2(-o.x, o.y)).rgb);
  vec2 c = (uv - vec2(0.5, 0.52)) * vec2(1.6, 2.0);
  float w = exp(-2.2 * dot(c, c)) + 0.08;
  result = vec4(log2(max(l * 0.25, 1e-4)) * w, w, 0.0, 1.0);
}
`;

const adapt = `${common}
uniform sampler2D meterMap;
uniform sampler2D previous;
uniform vec4 control;   // dt, reset, compensation EV, unused
void main() {
  vec2 m = textureLod(meterMap, vec2(0.5), 12.0).rg;
  float average = m.x / max(m.y, 1e-4);
  // Partial compensation, as a photographer would meter snow: keep bright
  // scenes bright and open up only part of the way in the gallery's shade.
  float ev = clamp(-0.62 * (average - log2(0.42)), -1.2, 2.3) + control.z;
  float target = exp2(ev);
  float prior = texture(previous, vec2(0.5)).r;
  float rate = target > prior ? 1.1 : 2.6;
  float value = control.y > 0.5 || prior <= 0.0 ? target : prior + (target - prior) * (1.0 - exp(-control.x * rate));
  result = vec4(value, 0.0, 0.0, 1.0);
}
`;

// Bloom: 13-tap downsample (Jimenez 2014) with Karis averaging on the first
// level to suppress single-pixel fireflies, then 3×3 tent upsampling.
const bloomDown = `${common}
uniform sampler2D source;
uniform vec2 texel;
uniform float first;
vec3 karis(vec3 a, vec3 b, vec3 c, vec3 d) {
  float wa = 1.0 / (1.0 + luma(a)), wb = 1.0 / (1.0 + luma(b)), wc = 1.0 / (1.0 + luma(c)), wd = 1.0 / (1.0 + luma(d));
  return (a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd);
}
void main() {
  vec3 a = texture(source, uv + texel * vec2(-2, 2)).rgb, b = texture(source, uv + texel * vec2(0, 2)).rgb;
  vec3 c = texture(source, uv + texel * vec2(2, 2)).rgb, d = texture(source, uv + texel * vec2(-2, 0)).rgb;
  vec3 e = texture(source, uv).rgb, f = texture(source, uv + texel * vec2(2, 0)).rgb;
  vec3 g = texture(source, uv + texel * vec2(-2, -2)).rgb, h = texture(source, uv + texel * vec2(0, -2)).rgb;
  vec3 i = texture(source, uv + texel * vec2(2, -2)).rgb;
  vec3 j = texture(source, uv + texel * vec2(-1, 1)).rgb, k = texture(source, uv + texel * vec2(1, 1)).rgb;
  vec3 l = texture(source, uv + texel * vec2(-1, -1)).rgb, m = texture(source, uv + texel * vec2(1, -1)).rgb;
  vec3 color;
  if (first > 0.5) {
    color = karis(j, k, l, m) * 0.5 + karis(a, b, d, e) * 0.125 + karis(b, c, e, f) * 0.125
      + karis(d, e, g, h) * 0.125 + karis(e, f, h, i) * 0.125;
  } else {
    color = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  result = vec4(min(color, vec3(6.0e4)), 1.0);
}
`;

const bloomUp = `${common}
uniform sampler2D source;
uniform vec2 texel;
uniform float spread;
void main() {
  vec2 t = texel * spread;
  vec3 c = texture(source, uv).rgb * 4.0
    + (texture(source, uv + vec2(-t.x, 0.0)).rgb + texture(source, uv + vec2(t.x, 0.0)).rgb
      + texture(source, uv + vec2(0.0, -t.y)).rgb + texture(source, uv + vec2(0.0, t.y)).rgb) * 2.0
    + texture(source, uv - t).rgb + texture(source, uv + t).rgb
    + texture(source, uv + vec2(t.x, -t.y)).rgb + texture(source, uv + vec2(-t.x, t.y)).rgb;
  result = vec4(c / 16.0, 1.0);
}
`;

// Depth of field for the replay/trackside lenses: a scatter-as-gather disc over
// a golden-angle spiral. Circle of confusion ~ aperture * |1 - focus / z|;
// farther samples may not bleed over a sharper nearer pixel.
const depthOfField = `${common}
uniform sampler2D colorMap;
uniform sampler2D depthMap;
uniform vec2 texel;
uniform vec4 lens;      // tanHalf * aspect, tanHalf, near, far
uniform vec2 focus;     // distance (m), aperture (px of blur at infinity)
const float MAX_COC = 14.0;
float viewDepth(float d) {
  float z = d * 2.0 - 1.0;
  return 2.0 * lens.z * lens.w / ((lens.w + lens.z) - z * (lens.w - lens.z));
}
float coc(float z) { return min(MAX_COC, focus.y * abs(1.0 - focus.x / z)); }
void main() {
  float centerZ = viewDepth(texture(depthMap, uv).r);
  float centerCoc = coc(centerZ);
  vec3 sum = texture(colorMap, uv).rgb;
  float total = 1.0;
  float spin = ign(gl_FragCoord.xy) * 6.2831853;
  for (int i = 0; i < 40; i++) {
    float r = sqrt((float(i) + 0.5) / 40.0) * MAX_COC;
    float a = float(i) * 2.39996323 + spin;
    vec2 at = uv + vec2(cos(a), sin(a)) * r * texel;
    float z = viewDepth(texture(depthMap, at).r);
    float c = coc(z);
    float reach = z > centerZ ? min(c, centerCoc) : c;
    float w = clamp(reach - r + 1.0, 0.0, 1.0);
    sum += texture(colorMap, at).rgb * w;
    total += w;
  }
  result = vec4(sum / total, 1.0);
}
`;

// AgX (Sobotka) via Wrensch's fitted polynomial, with an ASC CDL-style look.

// Volumetric headlight beams: light from the car's low beams scattered towards the eye by the
// mist (and a trace of dust in the gallery). Per pixel, 12 jittered samples along the view ray
// up to the depth buffer (or the lamps' 58 m range); at each, the same paired-halogen beam
// model the surfaces use (spread, sharp upper cutoff, range, inverse square), a
// Henyey-Greenstein phase for droplet forward scattering, and Beer-Lambert transmittance.
// Added to the HDR scene before TAA, which resolves the sampling noise.
const beams = `${common}
uniform sampler2D depthMap;
uniform vec4 lens;        // tanHalf * aspect, tanHalf, near, far
uniform vec3 eye;
uniform vec3 camRight;
uniform vec3 camUp;
uniform vec3 camForward;
uniform vec4 headLamp;    // position, strength
uniform vec3 lampAxis;
uniform vec3 lampRight;
uniform float density;    // scattering coefficient per metre
uniform float frame;
float viewDepth(float d) {
  float z = d * 2.0 - 1.0;
  return 2.0 * lens.z * lens.w / ((lens.w + lens.z) - z * (lens.w - lens.z));
}
float beam(vec3 p) {
  vec3 r = p - headLamp.xyz;
  float along = dot(r, lampAxis);
  if (along < 0.3 || along > 58.0) return 0.0;
  float lane = dot(r, lampRight);
  float vertical = r.y - lampAxis.y * along;
  float spread = 0.24 + along * 0.128;
  float x = abs(abs(lane) - 0.63) / spread;
  float edge = 1.0 - smoothstep(0.48, 1.85, x);
  float cutoff = 1.0 - smoothstep(0.005 * along, 0.024 * along + 0.06, vertical);
  float floor = smoothstep(-0.56 - 0.18 * along, -0.26 - 0.057 * along, vertical);
  float range = 1.0 - smoothstep(39.0, 58.0, along);
  return headLamp.w * 315.0 * edge * cutoff * floor * range / (4.6 + dot(r, r));
}
void main() {
  vec2 ndc = uv * 2.0 - 1.0;
  vec3 ray = normalize(camForward + camRight * ndc.x * lens.x + camUp * ndc.y * lens.y);
  float raw = texture(depthMap, uv).r;
  float metres = raw >= 1.0 ? 60.0 : viewDepth(raw) / max(0.05, dot(ray, camForward));
  float end = min(metres, 60.0);
  const int STEPS = 12;
  float dt = end / float(STEPS);
  float jitter = fract(ign(gl_FragCoord.xy) + frame * 0.618034);
  float light = 0.0;
  for (int i = 0; i < STEPS; i++) {
    float t = (float(i) + jitter) * dt;
    vec3 p = eye + ray * t;
    float b = beam(p);
    if (b <= 0.0) continue;
    vec3 toLamp = normalize(headLamp.xyz - p);
    float c = dot(-ray, toLamp);
    const float g = 0.55;
    float phase = (1.0 - g * g) / (4.0 * 3.14159265 * pow(1.0 + g * g - 2.0 * g * c, 1.5));
    light += b * phase * exp(-density * (t + length(p - headLamp.xyz))) * dt;
  }
  result = vec4(vec3(1.0, 0.82, 0.58) * light * density, 1.0);
}
`;

const finalPass = `${common}
uniform sampler2D colorMap;
uniform sampler2D bloomMap;
uniform sampler2D exposureMap;
uniform vec2 texel;
uniform vec4 look;      // bloom, sharpen, vignette, grain
uniform vec4 grade;     // slope, power, saturation, frame
uniform sampler2D motionMap;
uniform sampler2D aoMap;
uniform float debugView; // 0 picture, 1 motion vectors (px), 2 ambient occlusion
uniform vec3 balance;    // white balance gains (camera "daylight" setting at dawn)
uniform samplerCube probeMap;
uniform sampler2D flareMap;  // a coarse bloom level: only the sun survives the threshold
uniform float flare;
// Lens ghosts and halo (Chapman's screen-space flare): reflections between lens
// elements image the brightest sources mirrored through the optical centre.
// Sampling the blurred scene keeps them occluded exactly like the sun is.
vec3 lensFlare(vec2 uv, float exposure) {
  vec2 mirrored = vec2(1.0) - uv;
  vec2 step = (vec2(0.5) - mirrored) * 0.38;
  vec3 tints[5] = vec3[](vec3(1.0, 0.62, 0.30), vec3(0.35, 0.75, 1.0), vec3(0.75, 0.45, 1.0),
    vec3(0.45, 1.0, 0.65), vec3(1.0, 0.85, 0.55));
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    vec2 at = mirrored + step * (float(i) + 0.35);
    float weight = pow(max(0.0, 1.0 - length(vec2(0.5) - at) / 0.75), 2.0);
    vec2 spread = (at - 0.5) * 0.012;
    vec3 s = vec3(texture(flareMap, at - spread).r, texture(flareMap, at).g, texture(flareMap, at + spread).b);
    sum += max(s * exposure - 1.5, vec3(0.0)) * tints[i] * weight * (i == 2 ? 0.4 : 1.0);
  }
  vec2 ring = normalize(vec2(0.5) - mirrored + 1e-5) * 0.42;
  vec2 at = mirrored + ring;
  float weight = pow(max(0.0, 1.0 - length(vec2(0.5) - at) / 0.75), 2.0);
  sum += max(texture(flareMap, at).rgb * exposure - 1.5, vec3(0.0)) * vec3(0.9, 0.85, 1.0) * weight * 0.5;
  // Soft limit: a ghost is a broad, dim disc, never a second sun.
  return sum / (1.0 + luma(sum) * 0.08);
}
vec3 agxContrast(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
vec3 agx(vec3 c) {
  const mat3 inset = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 outset = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  const float lo = -12.47393, hi = 4.026069;
  c = inset * max(c, vec3(1e-10));
  c = clamp(log2(c), lo, hi);
  c = (c - lo) / (hi - lo);
  c = agxContrast(c);
  c = pow(max(c * grade.x, vec3(0.0)), vec3(grade.y));
  float l = luma(c);
  c = l + grade.z * (c - l);
  return clamp(outset * c, 0.0, 1.0);
}
void main() {
  if (debugView > 0.5) {
    if (debugView < 1.5) {
      vec2 px = texture(motionMap, uv).xy / texel;
      result = vec4(clamp(abs(px) / 8.0, 0.0, 1.0), length(px) < 0.25 ? 0.25 : 0.0, 1.0);
    } else if (debugView < 2.5) result = vec4(vec3(texture(aoMap, uv).r), 1.0);
    else {
      // Environment probe as an equirectangular panorama (debug 3 = sharp, 4 = mip 3).
      float phi = (uv.x - 0.5) * 6.2831853, theta = (1.0 - uv.y) * 3.14159265;
      vec3 d = vec3(sin(theta) * cos(phi), cos(theta), sin(theta) * sin(phi));
      vec3 c = textureLod(probeMap, d, debugView > 3.5 ? 3.0 : 0.0).rgb * texture(exposureMap, vec2(0.5)).r;
      result = vec4(agx(c), 1.0);
    }
    return;
  }
  vec3 c = texture(colorMap, uv).rgb;
  vec3 n = texture(colorMap, uv + vec2(texel.x, 0.0)).rgb + texture(colorMap, uv - vec2(texel.x, 0.0)).rgb
    + texture(colorMap, uv + vec2(0.0, texel.y)).rgb + texture(colorMap, uv - vec2(0.0, texel.y)).rgb;
  vec3 detail = c - n * 0.25;
  c = max(c + detail * look.y / (1.0 + luma(abs(detail)) * 4.0), vec3(0.0));
  c = mix(c, texture(bloomMap, uv).rgb, look.x);
  float exposure = texture(exposureMap, vec2(0.5)).r;
  c *= exposure * balance;
  if (flare > 0.0) c += lensFlare(uv, exposure) * flare;
  vec2 q = uv - 0.5;
  c *= 1.0 - look.z * smoothstep(0.18, 0.85, dot(q, q) * 2.2);
  vec3 display = agx(c);
  float g = ign(gl_FragCoord.xy + grade.w * 13.7) - 0.5;
  display += g * look.w * (0.35 + 0.65 * (1.0 - luma(display)));
  display += (ign(gl_FragCoord.yx + grade.w * 3.1) - 0.5) / 255.0;
  result = vec4(display, 1.0);
}
`;

function halton(index, base) {
  let f = 1, r = 0;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    f /= base;
    r += f * (i % base);
  }
  return r;
}

export class PostPipeline {
  constructor(gl, program) {
    this.gl = gl;
    this.available = false;
    if (typeof gl.RGBA16F !== 'number' || !gl.getExtension('EXT_color_buffer_float')) return;
    gl.getExtension('OES_texture_float_linear');
    const make = (source, uniforms) => program(gl, fullscreen, source, uniforms);
    try {
      this.programs = {
        gtao: make(gtao, ['depthMap', 'texel', 'lens', 'frame']),
        aoBlur: make(aoBlur, ['aoMap', 'texel']),
        taa: make(taa, ['current', 'history', 'motion', 'depthMap', 'texel', 'reset']),
        motionBlur: make(motionBlur, ['colorMap', 'motion', 'depthMap', 'texel', 'shutter', 'frame']),
        depthOfField: make(depthOfField, ['colorMap', 'depthMap', 'texel', 'lens', 'focus']),
        meter: make(meter, ['colorMap']),
        adapt: make(adapt, ['meterMap', 'previous', 'control']),
        bloomDown: make(bloomDown, ['source', 'texel', 'first']),
        bloomUp: make(bloomUp, ['source', 'texel', 'spread']),
        beams: make(beams, ['depthMap', 'lens', 'eye', 'camRight', 'camUp', 'camForward', 'headLamp', 'lampAxis',
          'lampRight', 'density', 'frame']),
        final: make(finalPass, ['colorMap', 'bloomMap', 'exposureMap', 'texel', 'look', 'grade', 'flareMap', 'flare',
          'motionMap', 'aoMap', 'debugView', 'balance', 'probeMap']),
      };
      for (const shader of Object.values(this.programs)) void shader.program;   // surface compile errors here
    } catch (error) {
      console.warn('HDR pipeline unavailable:', error.message);
      return;
    }
    this.vao = gl.createVertexArray();
    this.width = 0;
    this.height = 0;
    this.frame = 0;
    this.historyIndex = 0;
    this.historyValid = false;
    this.exposureIndex = 0;
    this.exposureValid = false;
    this.lastTime = 0;
    this.settings = { bloom: 0.055, flare: 0.03, sharpen: 0.22, vignette: 0.22, grain: 0.018,
      slope: 1.05, power: 1.4, saturation: 1.2, compensation: -0.1, shutter: 1 / 90,
      balance: [0.9, 1.0, 1.16] };
    this.meterTarget = this.target(LUM_W, LUM_H, gl.RG16F, gl.RG, gl.HALF_FLOAT, gl.LINEAR, true);
    this.exposureTargets = [0, 1].map(() => this.target(1, 1, gl.R16F, gl.RED, gl.HALF_FLOAT, gl.NEAREST));
    this.available = true;
  }

  texture(width, height, internal, format, type, filter, mips = false) {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + UNIT);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
    return texture;
  }

  target(width, height, internal, format, type, filter, mips = false) {
    const { gl } = this;
    const texture = this.texture(width, height, internal, format, type, filter, mips);
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { texture, buffer, width, height };
  }

  release() {
    const { gl } = this;
    for (const item of this.owned ?? []) {
      if (item.buffer) gl.deleteFramebuffer(item.buffer);
      if (item.texture) gl.deleteTexture(item.texture);
    }
    this.owned = [];
  }

  resize(width, height) {
    if (width === this.width && height === this.height) return;
    const { gl } = this;
    this.release();
    this.width = width;
    this.height = height;
    const hdr = (w, h, filter = gl.LINEAR) => this.target(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, filter);
    const color = this.texture(width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const motion = this.texture(width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST);
    const depth = this.texture(width, height, gl.DEPTH_COMPONENT32F, gl.DEPTH_COMPONENT, gl.FLOAT, gl.NEAREST);
    const scene = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, motion, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) {
      this.available = false;
      return;
    }
    // Colour only: passes that add light to the scene while reading its depth (beams).
    const colorOnly = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, colorOnly);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.owned.push({ buffer: colorOnly });
    this.scene = { buffer: scene, color, motion, depth, colorOnly };
    this.aoRaw = this.target(width, height, gl.RG16F, gl.RG, gl.HALF_FLOAT, gl.NEAREST);
    this.ao = this.target(width, height, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR);
    this.history = [hdr(width, height), hdr(width, height)];
    this.blurred = hdr(width, height);
    this.focused = hdr(width, height);
    this.bloom = [];
    let w = width, h = height;
    for (let level = 0; level < BLOOM_LEVELS; level++) {
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
      this.bloom.push(hdr(w, h));
    }
    this.owned = [{ buffer: scene, texture: color }, { texture: motion }, { texture: depth },
      this.aoRaw, this.ao, ...this.history, this.blurred, this.focused, ...this.bloom];
    this.historyValid = false;
  }

  // Sub-pixel projection offset in clip units (Halton 2,3; 16-frame cycle).
  jitter() {
    this.frame++;
    const i = (this.frame % 16) + 1;
    return [(halton(i, 2) - 0.5) * 2 / this.width, (halton(i, 3) - 0.5) * 2 / this.height];
  }

  invalidateHistory() { this.historyValid = false; }

  beginScene() {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.buffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 1]);
    gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.drawBuffers([gl.NONE, gl.NONE]);
  }

  bind(name, unit, texture) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    return unit;
  }

  pass(name, target, setup) {
    const { gl } = this;
    const shader = this.programs[name];
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.buffer : null);
    gl.viewport(0, 0, target ? target.width : this.width, target ? target.height : this.height);
    gl.useProgram(shader.program);
    setup(shader.uniforms);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // Headlight beams in mist: added to the scene colour (before TAA) while reading its depth.
  beams({ lens, eye, right, up, forward, lamp, axis, lampRight, density }) {
    const { gl } = this;
    const shader = this.programs.beams, u = shader.uniforms;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.colorOnly);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(shader.program);
    gl.uniform1i(u.depthMap, this.bind('depth', UNIT + 3, this.scene.depth));
    gl.uniform4fv(u.lens, lens);
    gl.uniform3fv(u.eye, eye);
    gl.uniform3fv(u.camRight, right);
    gl.uniform3fv(u.camUp, up);
    gl.uniform3fv(u.camForward, forward);
    gl.uniform4fv(u.headLamp, lamp);
    gl.uniform3fv(u.lampAxis, axis);
    gl.uniform3fv(u.lampRight, lampRight);
    gl.uniform1f(u.density, density);
    gl.uniform1f(u.frame, this.frame % 64);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
  }

  // Ambient occlusion from the prepass depth; result bound to unit 4 for the lit pass.
  occlusion(lens) {
    const { gl } = this;
    gl.disable(gl.DEPTH_TEST);
    const texel = [1 / this.width, 1 / this.height];
    this.pass('gtao', this.aoRaw, u => {
      gl.uniform1i(u.depthMap, this.bind('depth', UNIT, this.scene.depth));
      gl.uniform2fv(u.texel, texel);
      gl.uniform4fv(u.lens, lens);
      gl.uniform1f(u.frame, this.frame % 64);
    });
    this.pass('aoBlur', this.ao, u => {
      gl.uniform1i(u.aoMap, this.bind('ao', UNIT, this.aoRaw.texture));
      gl.uniform2fv(u.texel, texel);
    });
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.ao.texture);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.buffer);
    gl.viewport(0, 0, this.width, this.height);
  }

  sceneOutputs(motion) {
    const { gl } = this;
    gl.drawBuffers(motion ? [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1] : [gl.COLOR_ATTACHMENT0, gl.NONE]);
  }

  finish(lens) {
    const { gl, settings } = this;
    const now = performance.now();
    const dt = this.lastTime ? Math.min(0.25, Math.max(1e-3, (now - this.lastTime) / 1000)) : 1 / 60;
    this.lastTime = now;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.depthMask(false);
    const texel = [1 / this.width, 1 / this.height];

    const read = this.history[this.historyIndex];
    const write = this.history[1 - this.historyIndex];
    this.pass('taa', write, u => {
      gl.uniform1i(u.current, this.bind('current', UNIT, this.scene.color));
      gl.uniform1i(u.history, this.bind('history', UNIT + 1, read.texture));
      gl.uniform1i(u.motion, this.bind('motion', UNIT + 2, this.scene.motion));
      gl.uniform1i(u.depthMap, this.bind('depth', UNIT + 3, this.scene.depth));
      gl.uniform2fv(u.texel, texel);
      gl.uniform1f(u.reset, this.historyValid ? 0 : 1);
    });
    this.historyIndex = 1 - this.historyIndex;
    this.historyValid = true;
    let resolved = write;

    if (settings.shutter > 0) {
      this.pass('motionBlur', this.blurred, u => {
        gl.uniform1i(u.colorMap, this.bind('color', UNIT, write.texture));
        gl.uniform1i(u.motion, this.bind('motion', UNIT + 2, this.scene.motion));
        gl.uniform1i(u.depthMap, this.bind('depth', UNIT + 3, this.scene.depth));
        gl.uniform2fv(u.texel, texel);
        gl.uniform3f(u.shutter, Math.min(1.5, settings.shutter / dt), lens[2], lens[3]);
        gl.uniform1f(u.frame, this.frame % 64);
      });
      resolved = this.blurred;
    }

    if (this.focus && this.focus.aperture > 0.5) {
      const input = resolved;
      this.pass('depthOfField', this.focused, u => {
        gl.uniform1i(u.colorMap, this.bind('color', UNIT, input.texture));
        gl.uniform1i(u.depthMap, this.bind('depth', UNIT + 3, this.scene.depth));
        gl.uniform2fv(u.texel, texel);
        gl.uniform4fv(u.lens, lens);
        gl.uniform2f(u.focus, this.focus.distance, this.focus.aperture);
      });
      resolved = this.focused;
    }

    this.pass('meter', this.meterTarget, u => {
      gl.uniform1i(u.colorMap, this.bind('color', UNIT, resolved.texture));
    });
    gl.activeTexture(gl.TEXTURE0 + UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.meterTarget.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    const exposureRead = this.exposureTargets[this.exposureIndex];
    const exposureWrite = this.exposureTargets[1 - this.exposureIndex];
    this.pass('adapt', exposureWrite, u => {
      gl.uniform1i(u.meterMap, this.bind('meter', UNIT, this.meterTarget.texture));
      gl.uniform1i(u.previous, this.bind('exposure', UNIT + 1, exposureRead.texture));
      gl.uniform4f(u.control, dt, this.exposureValid ? 0 : 1, settings.compensation, 0);
    });
    this.exposureIndex = 1 - this.exposureIndex;
    this.exposureValid = true;

    let source = resolved;
    for (let level = 0; level < BLOOM_LEVELS; level++) {
      const destination = this.bloom[level];
      this.pass('bloomDown', destination, u => {
        gl.uniform1i(u.source, this.bind('source', UNIT, source.texture));
        gl.uniform2f(u.texel, 1 / source.width, 1 / source.height);
        gl.uniform1f(u.first, level === 0 ? 1 : 0);
      });
      source = destination;
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let level = BLOOM_LEVELS - 1; level > 0; level--) {
      const from = this.bloom[level];
      this.pass('bloomUp', this.bloom[level - 1], u => {
        gl.uniform1i(u.source, this.bind('source', UNIT, from.texture));
        gl.uniform2f(u.texel, 1 / from.width, 1 / from.height);
        gl.uniform1f(u.spread, 1);
      });
    }
    gl.disable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    this.pass('final', null, u => {
      gl.uniform1i(u.colorMap, this.bind('color', UNIT, resolved.texture));
      gl.uniform1i(u.bloomMap, this.bind('bloom', UNIT + 1, this.bloom[0].texture));
      gl.uniform1i(u.exposureMap, this.bind('exposure', UNIT + 2, exposureWrite.texture));
      gl.uniform2fv(u.texel, texel);
      gl.uniform4f(u.look, settings.bloom / BLOOM_LEVELS, settings.sharpen, settings.vignette, settings.grain);
      gl.uniform4f(u.grade, settings.slope, settings.power, settings.saturation, this.frame % 64);
      gl.uniform1i(u.motionMap, this.bind('motion', UNIT + 3, this.scene.motion));
      gl.uniform1i(u.aoMap, this.bind('ao', UNIT + 4, this.ao.texture));
      gl.uniform1f(u.debugView, settings.debugView ?? 0);
      gl.uniform3fv(u.balance, settings.balance);
      gl.uniform1i(u.probeMap, 14);
      gl.uniform1i(u.flareMap, this.bind('flare', 19, this.bloom[4].texture));
      gl.uniform1f(u.flare, settings.flare ?? 0);
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
  }
}
