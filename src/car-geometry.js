import { carSurfaceGLSL } from './car-surface.js';

const TRIANGLE = 0, QUAD = 1, BOX = 2, TUBE = 3, DISK = 4, GRID = 5;
const DECK = 6, SIDE = 7, WHEEL = 8, MOLDING = 9, PANE = 10, TORUS = 11;
const ELLIPSOID = 12;
const WHITE = [1, 1, 1, 1];

function rgba(color) {
  if (typeof color === 'string' || typeof color === 'number') {
    const rgb = typeof color === 'number' ? color : Number.parseInt(color.slice(1), 16);
    return [(rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, 1];
  }
  return [color[0], color[1], color[2], color[3] ?? 1];
}

// Each command describes one primitive or surface. Dispatch supplies only a
// command address and a vertex ordinal to the transform feedback shader.
export class CarGeometry {
  commands = [];
  ranges = [];
  minimum = [Infinity, Infinity, Infinity];
  maximum = [-Infinity, -Infinity, -Infinity];

  bound(point, margin = 0) {
    for (let axis = 0; axis < 3; axis++) {
      this.minimum[axis] = Math.min(this.minimum[axis], point[axis] - margin);
      this.maximum[axis] = Math.max(this.maximum[axis], point[axis] + margin);
    }
  }

  command(kind, material, a, b, color, count) {
    this.ranges.push([this.commands.length / 4, count]);
    this.commands.push(kind, material, a, b, ...rgba(color));
    return this.commands;
  }

  face(kind, points, color, material, normals) {
    const cornerColors = Array.isArray(color?.[0]);
    const normalMode = !normals ? 0 : typeof normals[0] === 'number' ? 1 : 2;
    const out = this.command(kind, material, normalMode, Number(cornerColors),
      cornerColors ? color[0] : color, kind === TRIANGLE ? 3 : 6);
    for (const point of points) {
      this.bound(point);
      out.push(...point, 0);
    }
    if (normalMode === 1) out.push(...normals, 0);
    if (normalMode === 2) for (const normal of normals) out.push(...normal, 0);
    if (cornerColors) for (const tint of color) out.push(...rgba(tint));
    return this;
  }

  triangle(a, b, c, color, material = 0, normals) {
    return this.face(TRIANGLE, [a, b, c], color, material, normals);
  }

  quad(a, b, c, d, color, material = 0, normals) {
    return this.face(QUAD, [a, b, c, d], color, material, normals);
  }

  box(center, size, color, material = 0) {
    const half = size.map(value => value * .5);
    this.bound(center.map((value, axis) => value - half[axis]));
    this.bound(center.map((value, axis) => value + half[axis]));
    this.command(BOX, material, 0, 0, color, 36).push(...center, 0, ...half, 0);
    return this;
  }

  tube(from, to, radius, color, material, steps = 8, endRadius = radius) {
    this.bound(from, radius);
    this.bound(to, endRadius);
    this.command(TUBE, material, steps, 0, color, steps * 6).push(...from, radius, ...to, endRadius);
    return this;
  }

  disk(x, y, z, inner, outer, color, material, side = -1, steps = 28) {
    this.bound([x - outer, y - outer, z]);
    this.bound([x + outer, y + outer, z]);
    this.command(DISK, material, steps, side, color, steps * (inner ? 6 : 3)).push(x, y, z, inner, outer, 0, 0, 0);
    return this;
  }

  grid(rows, color, material, reverse = false) {
    const columns = rows[0]?.length ?? 0;
    if (rows.length < 2 || columns < 2) return this;
    const varying = typeof color === 'function';
    const out = this.command(GRID, material, rows.length, columns, varying ? WHITE : color,
      (rows.length - 1) * (columns - 1) * 6);
    out.push(Number(reverse), Number(varying), 0, 0);
    for (const row of rows) for (const point of row) {
      this.bound(point);
      out.push(...point, 0);
    }
    if (varying) for (const row of rows) for (const point of row) out.push(...rgba(color(point)));
    return this;
  }

  section(kind, samples, fractions, side, offset, color, material, reverse) {
    const out = this.command(kind, material, samples.length, fractions.length, color ?? WHITE,
      (samples.length - 1) * (fractions.length - 1) * 6);
    out.push(Number(reverse), Number(color === null), side, offset);
    for (const z of samples) out.push(z, 0, 0, 0);
    for (const fraction of fractions) out.push(fraction, 0, 0, 0);
    return this;
  }

  deck(samples, fractions, color, material) {
    this.bound([-.86, .08, samples[0]]);
    this.bound([.86, .42, samples.at(-1)]);
    return this.section(DECK, samples, fractions, 0, 0, color, material, false);
  }

  side(samples, fractions, side, skinOffset, color, material, reverse = false) {
    this.bound([side * (.66 + skinOffset), -.42, samples[0]]);
    this.bound([side * (.96 + skinOffset), .41, samples.at(-1)]);
    return this.section(SIDE, samples, fractions, side, skinOffset, color, material, reverse);
  }

  wheelRing(profile, color, material, sections = 36, travel = null) {
    const deformation = travel === null ? 0 : .009;
    const out = this.command(WHEEL, material, sections, travel ?? -1, color, (profile.length - 1) * sections * 6);
    for (const [x, radius] of profile) {
      this.bound([x - deformation, -radius, -radius]);
      this.bound([x + deformation, radius, radius]);
      out.push(x, radius, 0, 0);
    }
    return this;
  }

  molding(x, y, z, width, height, radius, depth, color, material, direction = 1) {
    this.bound([x - width * .5, y - height * .5, z]);
    this.bound([x + width * .5, y + height * .5, z + direction * depth * 1.18]);
    this.command(MOLDING, material, direction, 0, color, 16 * 9).push(x, y, z, depth, width, height, radius, 0);
    return this;
  }

  pane(corners, crown, divisions, edge, inset, lift, color, material, reverse = true) {
    const out = this.command(PANE, material, divisions + 1, divisions + 1, color, divisions * divisions * 6);
    out.push(Number(reverse), crown, edge, inset);
    for (const point of corners) {
      this.bound(point, Math.abs(crown) + Math.abs(lift));
      out.push(...point, 0);
    }
    out.push(lift, 0, 0, 0);
    return this;
  }

  torus(radius, tubeRadius, segments, rings, color, material) {
    const size = radius + tubeRadius;
    this.bound([-size, -size, -tubeRadius]);
    this.bound([size, size, tubeRadius]);
    this.command(TORUS, material, segments, rings, color, segments * rings * 6).push(radius, tubeRadius, 0, 0);
    return this;
  }

  ellipsoid(center, radii, rows, columns, side, color, material) {
    this.bound(center.map((value, axis) => value - radii[axis]));
    this.bound(center.map((value, axis) => value + radii[axis]));
    this.command(ELLIPSOID, material, rows, columns, color, (rows - 1) * (columns - 1) * 6)
      .push(...center, side, ...radii, 0);
    return this;
  }

  build() {
    const count = this.ranges.reduce((sum, [, size]) => sum + size, 0);
    const dispatch = new Uint32Array(count * 2);
    let offset = 0;
    for (const [at, size] of this.ranges) for (let index = 0; index < size; index++) {
      dispatch[offset++] = at;
      dispatch[offset++] = index;
    }
    const center = this.minimum.map((min, axis) => count ? (min + this.maximum[axis]) * .5 : 0);
    const halfSize = this.minimum.map((min, axis) => count ? (this.maximum[axis] - min) * .5 : 0);
    return { commands: new Float32Array(this.commands), dispatch, count, center, halfSize, radius: Math.hypot(...halfSize) };
  }
}

export const carGeometryVertex = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in highp uvec2 dispatch;
uniform highp sampler2D geometryCommands;
out vec3 generatedPosition;
out vec3 generatedNormal;
out vec4 generatedColor;
out float generatedMaterial;

${carSurfaceGLSL}

const float CAR_REVOLUTION = 6.283185307179586;
const int quadOrder[6] = int[6](0, 1, 2, 0, 2, 3);
const int boxCorners[24] = int[24](1,0,2,3, 4,5,7,6, 0,4,6,2, 5,1,3,7, 2,6,7,3, 0,1,5,4);
const vec3 boxNormals[6] = vec3[6](vec3(0,0,-1),vec3(0,0,1),vec3(-1,0,0),
  vec3(1,0,0),vec3(0,1,0),vec3(0,-1,0));

vec4 definition(int address) {
  int width = textureSize(geometryCommands, 0).x;
  return texelFetch(geometryCommands, ivec2(address % width, address / width), 0);
}
vec3 safeNormal(vec3 vector) {
  float magnitude = length(vector);
  return magnitude > 0.0 ? vector / magnitude : vec3(0.0);
}
bool farCorner(int corner) { return corner == 1 || corner == 2; }
float bearing(int index, int divisions) {
  return CAR_REVOLUTION * float(index) / float(divisions);
}

vec3 gridPoint(int kind, int data, int rows, int columns, vec4 options, ivec2 rc) {
  if (kind == ${GRID}) return definition(data + rc.x * columns + rc.y).xyz;
  if (kind == ${PANE}) {
    vec3 a = definition(data).xyz;
    vec3 b = definition(data + 1).xyz;
    vec3 c = definition(data + 2).xyz;
    vec3 d = definition(data + 3).xyz;
    vec3 planeNormal = safeNormal(cross(b - a, c - a));
    float u = options.z + options.w * float(rc.y) / float(columns - 1);
    float v = options.z + options.w * float(rc.x) / float(rows - 1);
    float height = 16.0 * options.y * u * (1.0 - u) * v * (1.0 - v) + definition(data + 4).x;
    return mix(mix(a, b, u), mix(d, c, u), v) + planeNormal * height;
  }
  float z = definition(data + rc.x).x;
  float fraction = definition(data + rows + rc.y).x;
  if (kind == ${DECK}) return carDeckPoint(z, fraction);
  return carSidePoint(z, options.z, fraction, options.w);
}
vec4 coachworkTint(vec3 p) {
  float height = clamp((-p.y - .06) / .37, 0.0, 1.0);
  float wakes = max(0.0, max(1.0 - abs(p.z + 1.69) * 2.2, 1.0 - abs(p.z - .78) * 1.65));
  float grain = .55 + .20 * cos(p.z * 23.4 + p.y * 9.2) + .23 * sin(p.z * 69.0 + p.y * 29.0);
  float dust = height * height * (.04 + wakes * .23) * grain;
  return vec4(mix(vec3(.749, .180, .110), vec3(.53, .44, .37), dust), 1.0);
}
vec2 moldingOutline(int index, vec2 dimensions, float radius) {
  int quadrant = index / 4;
  float angle = (float(quadrant) + float(index % 4) / 3.0) * (CAR_REVOLUTION / 4.0);
  vec2 signOfQuadrant = vec2(quadrant == 0 || quadrant == 3 ? 1.0 : -1.0,
    quadrant < 2 ? 1.0 : -1.0);
  return signOfQuadrant * (dimensions * .5 - radius) + radius * vec2(cos(angle), sin(angle));
}

void main() {
  int address = int(dispatch.x);
  int vertex = int(dispatch.y);
  vec4 header = definition(address);
  int kind = int(header.x);
  int data = address + 2;
  int corner = quadOrder[vertex % 6];
  vec3 p = vec3(0.0);
  vec3 n = vec3(0.0);
  vec4 tint = definition(address + 1);

  if (kind == ${TRIANGLE} || kind == ${QUAD}) {
    int size = kind == ${QUAD} ? 4 : 3;
    int i = kind == ${QUAD} ? corner : vertex;
    int normalMode = int(header.z);
    p = definition(data + i).xyz;
    if (normalMode == 0) {
      // A non-planar quad retains the original two independent face normals.
      int b = vertex < 3 ? 1 : 2;
      vec3 origin = definition(data).xyz;
      n = safeNormal(cross(definition(data + b).xyz - origin, definition(data + b + 1).xyz - origin));
    } else {
      n = definition(data + size + (normalMode == 1 ? 0 : i)).xyz;
    }
    if (header.w > .5) {
      tint = definition(data + size + (normalMode == 2 ? size : normalMode) + i);
    }
  } else if (kind == ${BOX}) {
    int face = vertex / 6;
    int selected = boxCorners[face * 4 + corner];
    vec3 signOfPoint = vec3(float(selected & 1), float((selected >> 1) & 1), float(selected >> 2)) * 2.0 - 1.0;
    p = definition(data).xyz + signOfPoint * definition(data + 1).xyz;
    n = boxNormals[face];
  } else if (kind == ${TUBE}) {
    vec4 a = definition(data);
    vec4 b = definition(data + 1);
    vec3 axis = safeNormal(b.xyz - a.xyz);
    vec3 reference = abs(axis.y) > .85 ? vec3(1,0,0) : vec3(0,1,0);
    vec3 right = safeNormal(cross(reference, axis));
    float angle = bearing(vertex / 6 + int(farCorner(corner)), int(header.z));
    n = right * cos(angle) + cross(axis, right) * sin(angle);
    vec4 tip = corner < 2 ? a : b;
    p = tip.xyz + n * tip.w;
  } else if (kind == ${DISK}) {
    vec4 center = definition(data);
    float outer = definition(data + 1).x;
    float radius;
    int segment;
    if (center.w > 0.0) {
      radius = farCorner(corner) ? outer : center.w;
      segment = vertex / 6 + int(corner > 1);
    } else {
      radius = vertex % 3 == 0 ? 0.0 : outer;
      segment = vertex / 3 + int(vertex % 3 == 2);
    }
    float angle = bearing(segment, int(header.z));
    p = center.xyz + vec3(sin(angle) * radius, cos(angle) * radius, 0.0);
    n = vec3(0,0,header.w);
  } else if (kind == ${WHEEL}) {
    int sides = int(header.z);
    int cell = vertex / 6;
    int row = cell / sides;
    vec2 a = definition(data + row).xy;
    vec2 b = definition(data + row + 1).xy;
    float angle = bearing(cell % sides + int(farCorner(corner)), sides);
    vec2 ring = corner < 2 ? a : b;
    p = carWheelPoint(ring.x, ring.y, angle, header.w);
    n = carWheelNormal(a, b, angle);
  } else if (kind == ${MOLDING}) {
    int facet = vertex / 9;
    int item = vertex % 9;
    vec4 origin = definition(data);
    vec3 dimensions = definition(data + 1).xyz;
    float radius = min(dimensions.z, min(dimensions.x, dimensions.y) * .5);
    float border = min(radius * .9, origin.w * .82);
    n = vec3(0, 0, header.z);
    if (item == 6) {
      p = origin.xyz + vec3(0, 0, header.z * (origin.w + border * .18));
    } else {
      int edge = quadOrder[item % 6];
      bool next = item < 6 ? farCorner(edge) : item == 8;
      vec2 outline = moldingOutline((facet + int(next)) % 16, dimensions.xy, radius);
      if (item >= 6 || edge >= 2) {
        p = origin.xyz + vec3(outline * (1.0 - 2.0 * border / dimensions.xy), header.z * origin.w);
      } else {
        p = origin.xyz + vec3(outline, 0.0);
        n = safeNormal(vec3(outline / dimensions.xy, header.z * .30));
      }
    }
  } else if (kind == ${TORUS}) {
    int rings = int(header.w);
    int cell = vertex / 6;
    vec2 radius = definition(data).xy;
    float major = bearing(cell / rings + int(farCorner(corner)), int(header.z));
    float minor = bearing(cell % rings + int(corner > 1), rings);
    vec3 spoke = vec3(sin(major), cos(major), 0.0);
    n = spoke * cos(minor) + vec3(0, 0, sin(minor));
    p = spoke * radius.x + n * radius.y;
  } else if (kind == ${ELLIPSOID}) {
    int rows = int(header.z), columns = int(header.w);
    int cell = vertex / 6;
    vec4 center = definition(data);
    vec3 radii = definition(data + 1).xyz;
    int c = center.w < 0.0 ? 3 - corner : corner;
    int row = cell / (columns - 1) + int(farCorner(c));
    int column = cell % (columns - 1) + int(c > 1);
    float theta = carPi * float(row) / float(rows - 1);
    float alpha = bearing(column, columns - 1);
    float latitude = row == 0 || row == rows - 1 ? 0.0 : sin(theta);
    vec3 direction = vec3(center.w * latitude * cos(alpha), -cos(theta), latitude * sin(alpha));
    p = center.xyz + radii * direction;
    n = safeNormal(direction / radii);
  } else {
    int rows = int(header.z), columns = int(header.w);
    int cell = vertex / 6;
    vec4 options = definition(data);
    bool reverse = options.x > .5;
    int c = reverse ? 3 - corner : corner;
    ivec2 rc = ivec2(cell / (columns - 1) + int(farCorner(c)),
      cell % (columns - 1) + int(c > 1));
    int points = data + 1;
    p = gridPoint(kind, points, rows, columns, options, rc);
    ivec2 lo = max(ivec2(0), rc - 1);
    ivec2 hi = min(ivec2(rows - 1, columns - 1), rc + 1);
    vec3 along = gridPoint(kind, points, rows, columns, options, ivec2(hi.x, rc.y))
      - gridPoint(kind, points, rows, columns, options, ivec2(lo.x, rc.y));
    vec3 across = gridPoint(kind, points, rows, columns, options, ivec2(rc.x, hi.y))
      - gridPoint(kind, points, rows, columns, options, ivec2(rc.x, lo.y));
    n = safeNormal(reverse ? cross(across, along) : cross(along, across));
    if (options.y > .5 && kind == ${GRID}) {
      tint = definition(points + rows * columns + rc.x * columns + rc.y);
    }
    if (options.y > .5 && kind == ${SIDE}) tint = coachworkTint(p);
  }

  generatedPosition = p;
  generatedNormal = n;
  generatedColor = tint;
  generatedMaterial = header.y;
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
}
`;
