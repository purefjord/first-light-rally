import { MeshBuilder, MAT } from './renderer.js';
import { Terrain } from './terrain.js';
import { bakeSprays, growTree } from './forest.js';
import { rock } from './rocks.js';
import { spindriftAnchors } from './spindrift.js';
import {
  COURSE_MIN, COURSE_MAX, COURSE_LENGTH, ROAD_HALF_WIDTH, GALLERY, WET, FENCE, SECTORS,
  ROAD_JOINTS, DRAIN_GRATES, sample, samples, wetEdge, roadHeight, roadPoint, roadJointS, smooth,
} from './course.js';

const CONCRETE = '#a4a6a1';
const WALL = '#919892';
const ROCK = '#666d73';
const PAINT = '#d9d9ce';
const WHITE = '#e2e4de';
const STEEL = '#747f87';
const INK = '#202522';
const POST_RED = '#b93629';
const copy = (v, y) => [v[0], y, v[2]];
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const CLOSE_LAND = { left: -192, right: 1152, back: -192, front: 1152 };
const MIDDLE_LAND = { left: -1536, right: 2304, back: -1536, front: 2304 };
const VIADUCT = { start: 1128, end: 1406 };
const LAND_CUTS = [
  { left: 420, right: 636, back: 756, front: 1032 },
  { left: 360, right: 576, back: 216, front: 564 }
];

function contains(rectangle, x, z) {
  return x >= rectangle.left && x < rectangle.right && z >= rectangle.back && z < rectangle.front;
}

function seeded(seed) {
  return () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

const BUCKET = 96;
const buckets = new Map();
const key = (x, z) => `${x},${z}`;
for (let i = 0; i < samples.length; i += 3) {
  const p = samples[i];
  const bx = Math.floor(p.x / BUCKET);
  const bz = Math.floor(p.z / BUCKET);
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const id = key(bx + dx, bz + dz);
      if (!buckets.has(id)) buckets.set(id, []);
      buckets.get(id).push(p);
    }
  }
}

function nearestRoad(x, z) {
  let best;
  let distanceSquared = Infinity;
  const nearby = buckets.get(key(Math.floor(x / BUCKET), Math.floor(z / BUCKET)));
  if (nearby) {
    for (const p of nearby) {
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < distanceSquared) {
        distanceSquared = d2;
        best = p;
      }
    }
  }
  return { p: best, distance: Math.sqrt(distanceSquared) };
}

// The high and low switchbacks share the same hillside for part of the
// cloud line. Sample their grade envelopes separately so the tessellation
// never has to jump from one elevation to the other at a nearest-road seam.
function cloudLineCut(x, z, height) {
  if (x < 347 || x > 580 || z < 207 || z > 568) return height;
  const nearby = buckets.get(key(Math.floor(x / BUCKET), Math.floor(z / BUCKET)));
  if (!nearby) return height;
  let lower = null, higher = null;
  let lowerDistance2 = Infinity, higherDistance2 = Infinity;
  for (const p of nearby) {
    const dx = x - p.x;
    const dz = z - p.z;
    const distance2 = dx * dx + dz * dz;
    if (p.s >= 1800 && p.s <= 2270 && distance2 < lowerDistance2) {
      lower = p;
      lowerDistance2 = distance2;
    }
    if (p.s >= 1110 && p.s <= 1478 && distance2 < higherDistance2) {
      higher = p;
      higherDistance2 = distance2;
    }
  }
  if (!lower || !higher) return height;
  const lowerAlong = (x - lower.x) * lower.tx + (z - lower.z) * lower.tz;
  const higherAlong = (x - higher.x) * higher.tx + (z - higher.z) * higher.tz;
  const lx = lower.x + lower.tx * lowerAlong;
  const lz = lower.z + lower.tz * lowerAlong;
  const hx = higher.x + higher.tx * higherAlong;
  const hz = higher.z + higher.tz * higherAlong;
  const hxOffset = hx - lx;
  const hzOffset = hz - lz;
  const cross = Math.hypot(hxOffset, hzOffset);
  const u = ((x - lx) * hxOffset + (z - lz) * hzOffset) / Math.max(.01, cross);
  const span = smooth(VIADUCT.start, VIADUCT.start + 21, higher.s) *
    (1 - smooth(VIADUCT.end - 21, VIADUCT.end, higher.s));
  const area = smooth(347, 370, x) * (1 - smooth(553, 580, x)) *
    smooth(207, 228, z) * (1 - smooth(538, 568, z));
  const weight = area * span * smooth(4.7, 7.8, u) * (1 - smooth(cross + 19, cross + 56, u));
  if (weight <= 0) return height;

  // The viaduct carries the original upper road over this lower talus.
  // The toe of the embankment meets the second road at its built-up verge.
  const start = lower.y + lower.grade * lowerAlong - .52;
  const apron = Math.max(0, u - 6.1);
  const behind = u - cross;
  const talus = start + apron * .49 + 42 * smooth(5, 45, behind) +
    21 * smooth(24, 62, behind);
  const rubble = 3.3 * noise(x * .11 + z * .034, z * .086) + 1.15 * noise(x * .26, z * .20);
  return mix(height, Math.min(height, talus + rubble * smooth(2, 12, apron)), weight);
}

function noise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const u = x - ix, v = z - iz;
  const tx = u * u * (3 - 2 * u), tz = v * v * (3 - 2 * v);
  function corner(a, b) {
    const h = Math.imul(a, 374761393) + Math.imul(b, 668265263);
    return ((Math.imul(h ^ (h >>> 13), 1274126177) >>> 8) / 8388608) - 1;
  }
  return mix(mix(corner(ix, iz), corner(ix + 1, iz), tx),
    mix(corner(ix, iz + 1), corner(ix + 1, iz + 1), tx), tz);
}

// Massif centres and the direction of each main arête. Smaller crests create
// the saddles and spurs between the principal summits.
export const summits = [
  [-484, 543, 650, 980, 575, -.98], [-598, 734, 736, 765, 560, -.81],
  [-790, 979, 815, 966, 695, -.77], [-1104, 1321, 711, 952, 807, -.1],
  [-1437, 1703, 825, 1080, 865, -.47], [-769, 1721, 972, 904, 762, .91],
  [-497, 1832, 869, 802, 740, .43], [-194, 1868, 747, 693, 610, .54],
  [69, 2225, 1066, 942, 870, -.44], [210, 2284, 995, 789, 667, -.77],
  [615, 2361, 897, 760, 955, -.68], [935, 2375, 733, 750, 910, .36],
  [1492, 2785, 1129, 1270, 890, .17], [1794, 2671, 1035, 986, 685, .36],
  [2193, 2497, 824, 958, 967, -.71], [2643, 2089, 911, 1132, 851, -.39],
  [2217, 1395, 567, 745, 741, -.2], [2883, 634, 837, 990, 808, .7],
  [2348, -110, 771, 1040, 891, -.82], [2270, -1084, 996, 1280, 1000, .41],
  [930, -1563, 906, 1070, 1025, -.33], [-593, -1271, 813, 1112, 1011, -.35],
  [-967, -232, 832, 1130, 756, -.26], [-1790, 393, 851, 1145, 1010, .57],
].map(([x, z, h, a, b, angle]) => [x, z, h, 1 / a, 1 / b, Math.cos(angle), Math.sin(angle), Math.max(a, b) * 1.24]);

export function mountainHeight(x, z) {
  const displacedX = x + 51 * noise(x * .0043, z * .0043 + 7);
  const displacedZ = z + 48 * noise(x * .0043 - 9, z * .0043);
  const hills = 31 * noise(x * .007, z * .007) + 8.8 * noise(x * .025 - 5, z * .025 + 4);
  let h = Math.max(-69, 245 - .37 * clamp(x, -450, 1050) - .059 * clamp(z, -530, 1560) + hills);
  for (const [px, pz, ph, rx, rz, cos, sin, extent] of summits) {
    const dx = displacedX - px, dz = displacedZ - pz;
    if (Math.abs(dx) > extent || Math.abs(dz) > extent) continue;
    const a = (dx * cos + dz * sin) * rx;
    const b = (dz * cos - dx * sin) * rz - .19 * a * a * Math.sign(a);
    const distance = Math.sqrt(a * a + b * b * (b < 0 ? 1.38 : .84));
    if (distance >= 1) continue;
    const bearing = Math.atan2(b, a);
    const crest = Math.pow(1 - distance, .80);
    const chute = Math.pow(.5 + .5 * Math.sin(6 * bearing + 2.4 * distance), 3);
    const rib = Math.pow(.5 + .5 * Math.sin(11 * bearing - 4.1 * distance), 2);
    const erosion = (.18 * chute + .055 * rib) * smooth(.045, .64, distance);
    h = Math.max(h, -19 + ph * crest * (1 - erosion));
  }
  const fracture = 26 * noise(x * .024 + z * .008, z * .013 - x * .009) +
    13 * noise(x * .049, z * .041) + 6 * noise(x * .11 + 4, z * .086);
  const natural = h + fracture * (.24 + .76 * smooth(90, 460, h));
  const shoulder = Math.hypot((x - 500 + (z - 903) * .25) / 101, (z - 905) / 171);
  const ledge = Math.hypot((x - 457 + (z - 1026) * .28) / 125, (z - 1026) / 239);
  const rawSpur = 237 - 215 * smooth(.05, 1.18, shoulder) + 6.4 * noise(x * .031, z * .023);
  const strata = .5 + .5 * Math.sin((rawSpur + x * .26 - z * .17) * .23 + z * .007);
  const breakage = 26 * noise(x * .042 + z * .01, z * .023) +
    11 * noise(x * .069 - z * .027, z * .064 + x * .02) +
    7 * noise(x * .12 + z * .013, z * .119) + 15 * (smooth(.18, .82, strata) - .5);
  const face = smooth(.14, .57, shoulder) * (1 - smooth(.90, 1.19, shoulder));
  const spur = rawSpur + breakage * face;
  const flank = 193 - 166 * smooth(.09, 1.12, ledge) + 14 * noise(x * .037, z * .026);
  return Math.max(natural, mix(natural, spur, 1 - smooth(.81, 1.17, shoulder)),
    mix(natural, flank, 1 - smooth(.72, 1.12, ledge)));
}

const fenceView = { x: 480, y: 214, z: 896 };

function terrain(x, z, near = nearestRoad(x, z)) {
  return specialCuts(x, z, roadTerrain(x, z, near), near);
}

// The massif with the road's shelf, banks and talus cut into it.
function roadTerrain(x, z, near) {
  let height = mountainHeight(x, z);
  if (near.distance < 110) {
    const p = near.p;
    const distance = near.distance;
    const offset = (x - p.x) * p.rx + (z - p.z) * p.rz;
    const along = (x - p.x) * p.tx + (z - p.z) * p.tz;
    const cut = smooth(483, 551, p.s) * (1 - smooth(706, 755, p.s));
    const gully = noise(x * .063 + 3, z * .063) * 2.2;
    const bank = offset < 0 ? (p.y - 156) * .032 + 22 * cut : -3.4 * cut;
    const shelf = roadHeight(p, offset) + along * p.grade - .62 +
      (bank + gully) * smooth(9.8, 35, distance) * (1 - smooth(38, 61, distance));
    const relief = height - shelf;
    const highCut = smooth(32, 129, relief);
    const blendEnd = 53 + 54 * highCut;
    height = mix(height, shelf, 1 - smooth(8.7, blendEnd, distance));
    if (highCut > 0) {
      // Long talus transition from the plough bank to the glacial rock face.
      // The upper red fence stays anchored in the unaltered spur above it.
      const run = Math.max(0, distance - 9.5);
      const strata = .82 * noise(x * .17 + height * .034, z * .11 - height * .063) +
        .92 * Math.sin((height + x * .27 - z * .13) * .41);
      const talus = shelf + run * 1.19 + run * smooth(16, 63, run) * .91 +
        strata * smooth(4, 23, run);
      height = mix(height, Math.min(height, talus), highCut * (1 - smooth(76, 109, distance)));
    }
  }
  return height;
}

// Cuts that keep sight lines and the lower switchback clear of the hillside.
function specialCuts(x, z, height, near) {
  height = cloudLineCut(x, z, height);
  // The glacial drainage below the gate leaves a view to the lower fence.
  const viewT = (z + 9.6) / (fenceView.z + 9.6);
  if (viewT > .014 && viewT < .89 && near.distance > 6.3) {
    const viewOffset = Math.abs(x - mix(-6.13, fenceView.x, viewT));
    const open = 1 - smooth(10, 31, viewOffset);
    const window = smooth(.014, .044, viewT) * (1 - smooth(.77, .89, viewT));
    const viewHeight = mix(246.0, fenceView.y, viewT) - 2.1 * smooth(6.3, 13, near.distance);
    height = mix(height, Math.min(height, viewHeight), open * window);
  }
  return height;
}

// Exact CPU terrain around the road for the GPU heightfield bake (terrain.js):
// per 2 m texel the cut height, how much of it to use, and how much erosion
// detail the bake may add there (none near the road or in the sight-line cuts).
function bakeCorridor() {
  const step = 2;
  const texels = (CLOSE_LAND.right - CLOSE_LAND.left) / step + 1;
  const data = new Float32Array(texels * texels * 4);
  for (let j = 0, k = 0; j < texels; j++) {
    const z = CLOSE_LAND.back + j * step;
    const viewT = (z + 9.6) / (fenceView.z + 9.6);
    const viewX = mix(-6.13, fenceView.x, viewT);
    for (let i = 0; i < texels; i++, k += 4) {
      const x = CLOSE_LAND.left + i * step;
      const near = nearestRoad(x, z);
      const road = near.distance < 125;
      const special = (x >= 347 && x <= 580 && z >= 207 && z <= 568) ||
        (viewT > .014 && viewT < .89 && Math.abs(x - viewX) < 31);
      let height = 0, weight = 0, cut = 0;
      if (road || special) {
        const shelf = roadTerrain(x, z, near);
        height = specialCuts(x, z, shelf, near);
        cut = Math.abs(height - shelf);
        weight = road ? 1 - smooth(110, 125, near.distance) : 0;
        if (cut > .001) weight = 1;
      }
      data[k] = height;
      data[k + 1] = weight;
      // Cut faces high above the road may erode too, well clear of the shoulders.
      const above = near.p ? height - near.p.y : 0;
      const face = smooth(14, 30, near.distance) * smooth(10, 35, above);
      data[k + 2] = Math.max(smooth(40, 100, near.distance), face) * (1 - smooth(.3, 3, cut));
    }
  }
  return { x: CLOSE_LAND.left, z: CLOSE_LAND.back, step, texels, data };
}

// Ground under scenery: the baked GPU terrain when present, else the mesh.
let groundHeight = (x, z) => terrainMeshHeight(x, z);
let bakedGround = false;

function detailedCell(x, z) {
  return LAND_CUTS.some(rectangle => contains(rectangle, x, z));
}

function stitchedHeight(x, z, rectangle, outerStep) {
  const xEdge = (x === rectangle.left || x === rectangle.right) && z >= rectangle.back && z <= rectangle.front;
  const zEdge = (z === rectangle.back || z === rectangle.front) && x >= rectangle.left && x <= rectangle.right;
  if (xEdge && z % outerStep) {
    const low = Math.floor(z / outerStep) * outerStep;
    return mix(terrain(x, low), terrain(x, low + outerStep), (z - low) / outerStep);
  }
  if (zEdge && x % outerStep) {
    const low = Math.floor(x / outerStep) * outerStep;
    return mix(terrain(low, z), terrain(low + outerStep, z), (x - low) / outerStep);
  }
}

function landMeshY(x, z, step, nearby) {
  if (step === 6) {
    for (const cut of LAND_CUTS) {
      const edge = stitchedHeight(x, z, cut, 12);
      if (edge !== undefined) return edge;
    }
  }
  if (step < 32) {
    const edge = stitchedHeight(x, z, CLOSE_LAND, 32);
    if (edge !== undefined) return edge;
  }
  if (step === 32) {
    const edge = stitchedHeight(x, z, MIDDLE_LAND, 64);
    if (edge !== undefined) return edge;
  }
  return terrain(x, z, nearby);
}

function terrainMeshHeight(x, z) {
  const step = detailedCell(x, z) ? 6 : 12;
  const left = Math.floor(x / step) * step;
  const back = Math.floor(z / step) * step;
  const u = (x - left) / step;
  const v = (z - back) / step;
  const a = landMeshY(left, back, step);
  const c = landMeshY(left + step, back + step, step);
  if (u < v) return a * (1 - v) + landMeshY(left, back + step, step) * (v - u) + c * u;
  return a * (1 - u) + landMeshY(left + step, back, step) * (u - v) + c * v;
}

// Elevation, windward aspect and local shelter make independent deposits
// rather than a single snowline. The colours are baked into terrain vertices.
function groundColor(x, y, z, normal, d, shelter = 0) {
  const [nx, up, nz] = normal;
  const scouring = nx * .77 + nz * .63;
  const drift = noise(x * .062 - z * .019, z * .020 + 17);
  const broad = noise(x * .0128 + 9, z * .0167 - 3);
  const fault = noise(x * .030 + y * .026, z * .025 + 11);
  const sediment = (y + x * .26 - z * .17) * .32 + 2.3 * broad + .61 * fault;
  const beds = .50 + .50 * Math.sin(sediment);
  const quartz = smooth(.84, .98, beds) * smooth(-.39, .52, broad);
  const mottling = .031 * broad + .036 * fault + .057 * beds + .038 * quartz;
  const warming = smooth(-.49, .62, broad - fault * .18);
  const rock = [.228 + mottling + .034 * warming, .251 + mottling + .015 * warming, .276 + mottling];
  const tundra = [.236 + mottling * .72, .266 + mottling * .80, .211 + mottling * .60];
  const snow = [.815 + drift * .049, .854 + drift * .041, .876 + drift * .034];
  const forest = (1 - smooth(52, 256, y)) * smooth(.37, .81, up) * (.79 + drift * .20);
  const spur = Math.hypot((x - 500) / 101, (z - 908) / 171);
  const shoulder = .25 * (1 - smooth(7, 24, d));
  const retained = up - .14 * scouring + .17 * shelter + .17 * drift + .13 * broad - .14 * fault;
  const altitude = smooth(1, 176, y + drift * 54 - scouring * 38);
  const cover = clamp(smooth(.53, .89, retained) * altitude + shoulder +
    .32 * (1 - smooth(.54, 1.02, spur)) * smooth(78, 178, y + 24 * fault), 0, 1);
  const ambient = 1 - .145 * Math.max(0, shelter);
  return rock.map((value, i) => mix(mix(value, tundra[i], forest), snow[i], cover) * ambient);
}

function makeLand(renderer, drawables) {
  const cache = new Map();
  function vertex(x, z, step) {
    const id = key(x, z);
    if (!cache.has(id)) {
      const near = nearestRoad(x, z);
      const height = landMeshY(x, z, step, near);
      const span = Math.max(5, step * .62);
      const east = terrain(x + span, z);
      const west = terrain(x - span, z);
      const north = terrain(x, z + span);
      const south = terrain(x, z - span);
      const dx = (east - west) / (2 * span);
      const dz = (north - south) / (2 * span);
      const grade = 1 / Math.hypot(dx, dz, 1);
      const normal = [-dx * grade, grade, -dz * grade];
      const mean = (east + west + north + south) * .25;
      const shelter = clamp((mean - height) / (span * .41), -1, 1);
      cache.set(id, { position: [x, height, z], normal,
        color: groundColor(x, height, z, normal, near.distance, shelter) });
    }
    return cache.get(id);
  }

  function makeChunk(x0, z0, x1, z1, step, edgeHole) {
    const mesh = new MeshBuilder();
    let ymin = Infinity;
    let ymax = -Infinity;
    let count = 0;
    function joint(x, z, interval) {
      if (!edgeHole) {
        const near = nearestRoad(x + interval * .5, z + interval * .5);
        const s = near.p?.s;
        const lower = s >= 1834 && s <= 2260;
        const underDeck = s >= VIADUCT.start && s <= VIADUCT.end;
        if (!underDeck && near.distance < (lower ? 7.2 : 13.3)) return;
      }
      const patch = [vertex(x, z, interval), vertex(x, z + interval, interval),
        vertex(x + interval, z + interval, interval), vertex(x + interval, z, interval)];
      const [a, b, c, d] = patch.map(v => v.position);
      mesh.quad(a, b, c, d, patch.map(v => v.color), MAT.TERRAIN ?? MAT.ROCK, patch.map(v => v.normal));
      ymin = Math.min(ymin, a[1], b[1], c[1], d[1]);
      ymax = Math.max(ymax, a[1], b[1], c[1], d[1]);
      count++;
    }
    for (let z = z0; z < z1; z += step) {
      for (let x = x0; x < x1; x += step) {
        const inside = contains(CLOSE_LAND, x, z);
        if (edgeHole && inside) continue;
        if (!edgeHole && detailedCell(x, z)) {
          for (let dz = 0; dz < step; dz += 6) {
            for (let dx = 0; dx < step; dx += 6) joint(x + dx, z + dz, 6);
          }
        } else joint(x, z, step);
      }
    }
    if (count) {
      const entry = { mesh: renderer.upload(mesh.build()), bounds: [x0, ymin, z0, x1, ymax, z1] };
      if (edgeHole) {
        entry.noShadow = true;
        entry.farTerrain = true;
      }
      drawables.push(entry);
    }
  }

  for (let z = -192; z < 1152; z += 192) {
    for (let x = -192; x < 1152; x += 192) makeChunk(x, z, x + 192, z + 192, 12, false);
  }
  for (let z = -2304; z < 3840; z += 768) {
    for (let x = -2304; x < 3840; x += 768) {
      makeChunk(x, z, x + 768, z + 768, contains(MIDDLE_LAND, x, z) ? 32 : 64, true);
    }
  }
}

function add(renderer, drawables, builder, bounds, noShadow = false) {
  drawables.push({ mesh: renderer.upload(builder.build()), bounds, noShadow });
}

function band(mesh, a, b, leftA, rightA, leftB, rightB, lift, color, material) {
  mesh.quad(roadPoint(a, leftA, lift), roadPoint(b, leftB, lift),
    roadPoint(b, rightB, lift), roadPoint(a, rightA, lift), color, material);
}

// Road-space vertices carry road coordinates in their colour: alpha holds
// ROAD_SPACE + signed lateral offset (opaque passes never blend, so alpha is
// free) and blue holds the stage distance s. These surfaces are near-grey, so
// the shaders rebuild blue as 2g - r. Used for wheel tracks, cracks, patches,
// slush, salt and the ploughed bank face.
const ROAD_SPACE = 100;
function lane(color, offset, s) {
  const c = typeof color === 'string'
    ? [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16) / 255) : color;
  return [c[0], c[1], s, ROAD_SPACE + offset];
}

function laneBand(mesh, a, b, leftA, rightA, leftB, rightB, lift, color, material) {
  mesh.quad(roadPoint(a, leftA, lift), roadPoint(b, leftB, lift),
    roadPoint(b, rightB, lift), roadPoint(a, rightA, lift),
    [lane(color, leftA, a.s), lane(color, leftB, b.s), lane(color, rightB, b.s), lane(color, rightA, a.s)], material);
}

function availableShoulder(p, side) {
  if (p.s >= VIADUCT.start && p.s <= VIADUCT.end) return 6.6;
  for (let width = 11; width < 26; width += 2.5) {
    const q = roadPoint(p, width * side);
    const nearest = nearestRoad(q[0], q[2]);
    if (nearest.p && Math.abs(nearest.p.s - p.s) > 55 && nearest.distance < width - .8) return width - 1.25;
  }
  return 26;
}

const BANK_EDGE = 11.2;

// Height of the ploughed bank's visible surface above the physics road at a lateral offset: the
// noise bump shoulder() adds between 4.5 and 9 m out. Snow ruts (marks.js) sit on it.
export function shoulderLift(s, offset) {
  const level = Math.abs(offset), side = Math.sign(offset) || 1;
  return noise(s * .39 + side, level * .55) * .18 * smooth(4.53, 5.57, level) * (1 - smooth(6.4, 9.1, level));
}

function shoulder(mesh, a, b, side, widthA, widthB) {
  const levels = [ROAD_HALF_WIDTH, 4.5, 4.61, 4.78, 4.98, 5.2, 5.42, 5.68, 5.94, 6.35, 6.8, 7.6, 8.5, 11.2, 16, 23, 26];
  function point(p, width, level) {
    // One jitter per station, growing with the level, so levels never cross
    // (crossed levels fold the bank into dark stripes).
    const extra = clamp((level - ROAD_HALF_WIDTH) * .23, 0, .28) * noise(p.s * .37 + side * 9, 3.1);
    const offset = Math.min(width + (width >= 22 ? Math.sin(p.s * .26 + level) * .67 : 0), level + extra) * side;
    const q = roadPoint(p, offset);
    q[1] += noise(p.s * .39 + side, level * .55) * .18 *
      smooth(4.53, 5.57, level) * (1 - smooth(6.4, 9.1, level));
    if (Math.abs(offset) > 8.2) {
      const slope = terrain(q[0], q[2]);
      q[1] = mix(q[1] - .03, slope + .13, smooth(8.2, Math.max(8.35, Math.min(17, width - .1)), Math.abs(offset)));
    }
    // With baked ground the bank ends on the terrain itself at 11.2 m.
    if (bakedGround && level >= BANK_EDGE) q[1] = groundHeight(q[0], q[2]) + .04;
    q.lateral = offset;
    return q;
  }
  function normal(p, level) {
    const offset = level * side;
    const transverse = (roadHeight(p, offset + .12) - roadHeight(p, offset - .12)) / .24;
    const dx = p.rx * transverse + p.tx * p.grade;
    const dz = p.rz * transverse + p.tz * p.grade;
    const length = Math.hypot(dx, 1, dz);
    return [-dx / length, 1 / length, -dz / length];
  }
  function tint(p, level) {
    const abrasion = .047 * noise(p.s * .23 + side * 8, level * 1.9);
    const clean = smooth(ROAD_HALF_WIDTH + .05, 5.52, level + abrasion * 4.1);
    const brine = smooth(4.53, 4.77, level) * (1 - smooth(4.84, 5.20, level));
    const packed = smooth(4.94, 5.17, level) * (1 - smooth(5.33, 5.55, level));
    const shade = .34 + .50 * clean + abrasion * (1 - clean * .58) - .072 * packed;
    return [shade + .05 * brine + .028 * (1 - clean), shade + .034, shade + .063 - .019 * brine];
  }
  const bands = bakedGround ? levels.indexOf(BANK_EDGE) : levels.length - 1;
  for (let i = 0; i < bands; i++) {
    if (levels[i] > widthA && levels[i] > widthB) break;
    const a1 = point(a, widthA, levels[i]);
    const a2 = point(a, widthA, levels[i + 1]);
    const b1 = point(b, widthB, levels[i]);
    const b2 = point(b, widthB, levels[i + 1]);
    const [lo, hi] = [levels[i], levels[i + 1]];
    const points = side > 0 ? [a1, b1, b2, a2] : [a2, b2, b1, a1];
    const mapping = side > 0 ? [[a, lo], [b, lo], [b, hi], [a, hi]] : [[a, hi], [b, hi], [b, lo], [a, lo]];
    const shade = mapping.map(([p, level], index) => {
      const color = lane(tint(p, level), points[index].lateral, p.s);
      if (level < 8.5) return color;
      const q = points[index];
      const terrainColor = groundColor(q[0], q[1], q[2], normal(p, level), level);
      const plain = tint(p, level);
      return lane([0, 1, 2].map(j => mix(plain[j], terrainColor[j], smooth(8.5, 17, level))), points[index].lateral, p.s);
    });
    mesh.quad(...points, shade, lo < 8.5 || bakedGround ? MAT.SNOW : (MAT.TERRAIN ?? MAT.ROCK),
      lo < 8.5 ? mapping.map(([p, level]) => normal(p, level)) : undefined);
  }
}

function location(p, offset, forward, y) {
  return [p.x + p.rx * offset + p.tx * forward, y, p.z + p.rz * offset + p.tz * forward];
}

function structure(mesh, p, x0, x1, z0, z1, low, high, color, material) {
  const a = location(p, x0, z0, low);
  const b = location(p, x0, z1, low);
  const c = location(p, x1, z1, low);
  const d = location(p, x1, z0, low);
  const e = copy(a, high);
  const f = copy(b, high);
  const g = copy(c, high);
  const h = copy(d, high);
  mesh.quad(e, f, g, h, color, material);
  mesh.quad(d, c, b, a, color, material);
  mesh.quad(a, b, f, e, color, material);
  mesh.quad(c, d, h, g, color, material);
  mesh.quad(d, a, e, h, color, material);
  mesh.quad(b, c, g, f, color, material);
}

function stringer(mesh, a, b, offset, depth, bottom, top, color, material, sectionPoint = roadPoint) {
  const al = sectionPoint(a, offset - depth * .5, bottom);
  const ar = sectionPoint(a, offset + depth * .5, bottom);
  const bl = sectionPoint(b, offset - depth * .5, bottom);
  const br = sectionPoint(b, offset + depth * .5, bottom);
  const h = top - bottom;
  const alt = copy(al, al[1] + h), art = copy(ar, ar[1] + h);
  const blt = copy(bl, bl[1] + h), brt = copy(br, br[1] + h);
  mesh.quad(alt, blt, brt, art, color, material);
  mesh.quad(al, bl, blt, alt, color, material);
  mesh.quad(br, ar, art, brt, color, material);
  mesh.quad(ar, al, alt, art, color, material);
  mesh.quad(bl, br, brt, blt, color, material);
}

const RAILS = [
  [80, 311, 1], [446, 570, 1], [797, 852, -1], [928, 1067, -1], [1224, 1412, 1],
  [VIADUCT.start, VIADUCT.end, -1], [1550, 1741, 1], [1828, 1988, -1], [2030, 2192, 1], [2270, 2437, 1],
  [2632, 2800, -1], [2898, 3046, -1],
];

const asphaltProfile = [
  [-ROAD_HALF_WIDTH, .323], [-3.15, .348], [-2.72, .323], [-1.43, .350], [0, .367],
  [1.41, .345], [2.72, .319], [3.25, .343], [ROAD_HALF_WIDTH, .320],
];

function pavement(mesh, a, b) {
  function vertex(p, i) {
    const [offset, tone] = asphaltProfile[i];
    const shift = i === 0 || i === 4 || i === asphaltProfile.length - 1 ? 0 :
      Math.sin(p.s * .011 + i * 1.77) * .16;
    const patch = .031 * noise(p.s * .027, i * 1.73);
    const aggregate = tone + patch;
    return [roadPoint(p, offset + shift), lane([aggregate, aggregate + .013, aggregate + .030], offset + shift, p.s)];
  }
  const near = asphaltProfile.map((_, i) => vertex(a, i));
  const far = asphaltProfile.map((_, i) => vertex(b, i));
  for (let i = 0; i < asphaltProfile.length - 1; i++) {
    const strip = [near[i], far[i], far[i + 1], near[i + 1]];
    mesh.quad(...strip.map(v => v[0]), strip.map(v => v[1]), MAT.ROAD);
  }
}

function wetPavement(mesh, a, b) {
  function vertex(p, coverage) {
    const edge = wetEdge(p.s);
    const offset = mix(edge, ROAD_HALF_WIDTH, coverage);
    return roadPoint(p, offset, .012);
  }
  const left = [[.31, .353, .402], [.295, .332, .371]];
  const right = [[.255, .308, .355], [.226, .279, .321]];
  mesh.quad(vertex(a, 0), vertex(b, 0), vertex(b, .24), vertex(a, .24),
    [left[0], left[0], left[1], left[1]], MAT.WET);
  mesh.quad(vertex(a, .24), vertex(b, .24), vertex(b, 1), vertex(a, 1),
    [left[1], left[1], right[1], right[0]], MAT.WET);
}

function pavementRepairs(mesh, sectionStart, sectionEnd) {
  // The re-laid strips sit on the dry side of the real wet contact edge.
  const works = [
    [536, 548, -1.92, 1.06], [583, 595, .33, .63], [634, 647, -2.39, .58],
    [675, 695, 1.63, 1.40], [710, 722, -2.48, .76], [737, 750, -1.57, .34],
    [767, 783, -.88, .54], [798, 811, -2.42, .70], [2524, 2535, 1.44, .52]
  ];
  const side = (p, start, end, middle, width) => {
    const taper = .26 + .74 * smooth(start, start + 2.8, p.s) * (1 - smooth(end - 3.1, end, p.s));
    const shift = noise(p.s * .19, middle * 4.18) * .18;
    return [middle + shift - width * taper, middle + shift + width * taper];
  };
  for (const [start, end, middle, width] of works) {
    for (let s = Math.max(start, sectionStart); s < Math.min(end, sectionEnd); s += 1) {
      const a = sample(s);
      const b = sample(Math.min(s + 1, sectionEnd));
      const [al, ar] = side(a, start, end, middle, width);
      const [bl, br] = side(b, start, end, middle, width);
      const tone = .287 + .016 * noise(s * .17, middle * 2.9);
      laneBand(mesh, a, b, al, ar, bl, br, .012, [tone, tone + .012, tone + .032], MAT.ROAD);
      if (s > start + 1 && s < end - 1) {
        laneBand(mesh, a, b, al - .023, al + .009, bl - .023, bl + .009, .016,
          '#3b4148', MAT.ROAD);
      }
    }
  }
}

function galleryRoadJoints(mesh, sectionStart, sectionEnd) {
  for (const joint of ROAD_JOINTS) {
    if (joint.s < sectionStart || joint.s >= sectionEnd) continue;
    const offsets = [-4.40, -3.15, -2.26, -1.34, 0, 1.12, 2.2, 3.14, 4.40];
    for (let i = 1; i < offsets.length; i++) {
      const left = offsets[i - 1], right = offsets[i];
      const jointPoint = (offset, side) => {
        const p = sample(roadJointS(joint, offset) + side * joint.width * .5);
        return roadPoint(p, offset, .021);
      };
      const tone = .127 + .017 * noise(joint.s * .14, left * 2);
      mesh.quad(jointPoint(left, -1), jointPoint(left, 1), jointPoint(right, 1), jointPoint(right, -1),
        [tone, tone + .012, tone + .017], MAT.DECAL);
    }
  }
}

// W-beam guardrail: a 312 mm two-wave beam, top at ~0.75 m, on C-posts every
// 4 m with spacer blocks. The ends ramp down and flare into the ground.
const BEAM_BACK = 4.84;
const W_PROFILE = Array.from({ length: 13 }, (_, i) => {
  const t = i / 12;
  return [.083 * (.5 - .5 * Math.cos(t * Math.PI * 4)), .312 * t];
});

function railEnds(s, lo, hi) {
  const ramp = Math.min(smooth(lo, lo + 7, s), 1 - smooth(hi - 7, hi, s));
  return { drop: -.78 * (1 - ramp), flare: .7 * (1 - ramp) * (1 - ramp) };
}

function guardrail(mesh, a, b, side, lo, hi) {
  const ends = [railEnds(a.s, lo, hi), railEnds(b.s, lo, hi)];
  const point = (p, end, depth, h) => roadPoint(p, (BEAM_BACK - depth + end.flare) * side, .43 + h + end.drop);
  for (let i = 0; i < W_PROFILE.length - 1; i++) {
    const [d0, h0] = W_PROFILE[i], [d1, h1] = W_PROFILE[i + 1];
    const crest = d0 + d1 > .1;
    // Galvanised steel, greyer and dirtier toward the road spray at the bottom.
    const grime = .78 + .22 * (i / 12) + .05 * noise(a.s * .21 + side, i);
    const tone = (crest ? .64 : .52) * grime;
    const color = [tone * .97, tone, tone * 1.02];
    const points = [point(a, ends[0], d0, h0), point(b, ends[1], d0, h0), point(b, ends[1], d1, h1), point(a, ends[0], d1, h1)];
    mesh.quad(...(side > 0 ? points : points.reverse()), color, MAT.METAL);
  }
  // Rolled top edge and the back of the beam, seen from outside the road.
  const top = [point(a, ends[0], 0, .312), point(b, ends[1], 0, .312)];
  const back = [roadPoint(a, (BEAM_BACK + .004 + ends[0].flare) * side, .43 + ends[0].drop),
    roadPoint(b, (BEAM_BACK + .004 + ends[1].flare) * side, .43 + ends[1].drop)];
  mesh.quad(back[0], back[1], copy(back[1], top[1][1]), copy(back[0], top[0][1]), '#646d72', MAT.METAL);
}

function railPost(mesh, p, side, lo, hi) {
  const { drop, flare } = railEnds(p.s, lo, hi);
  if (drop < -.3) return;
  const base = BEAM_BACK + flare;
  const y = roadHeight(p, base * side) + drop;
  const at = (x0, x1) => side > 0 ? [x0, x1] : [-x1, -x0];
  // Spacer block between beam and post, then a C-post: two flanges and a web.
  const [s0, s1] = at(base, base + .15);
  structure(mesh, p, s0, s1, -.04, .04, y + .47, y + .70, '#5f686d', MAT.METAL);
  const [f0, f1] = at(base + .15, base + .17);
  structure(mesh, p, f0, f1, -.05, .05, y - .35, y + .72, '#59636a', MAT.METAL);
  const [w0, w1] = at(base + .15, base + .27);
  structure(mesh, p, w0, w1, -.05, -.04, y - .35, y + .72, '#4d565b', MAT.METAL);
  structure(mesh, p, w0, w1, .04, .05, y - .35, y + .72, '#4d565b', MAT.METAL);
  // Button-head bolts on the beam's middle fold.
  const [b0, b1] = at(base - .025, base - .002);
  for (const h of [.555, .615]) structure(mesh, p, b0, b1, -.018, .018, y + h, y + h + .03, '#3d4549', MAT.METAL);
}

function cloudLineViaduct(renderer, drawables) {
  const slabPoint = (p, offset, drop) => location(p, offset, 0, p.y + p.bank * offset + drop);
  for (let s0 = VIADUCT.start; s0 < VIADUCT.end; s0 += 48) {
    const end = Math.min(VIADUCT.end, s0 + 48);
    const mesh = new MeshBuilder();
    for (let s = s0; s < end; s += 6) {
      const a = sample(s);
      const b = sample(Math.min(end, s + 6));
      const deck = noise(s * .086, 18);
      const stone = [.47 + .025 * deck, .487 + .021 * deck, .495 + .020 * deck];
      stringer(mesh, a, b, 0, 13.35, -1.65, -.12, stone, MAT.CONCRETE, slabPoint);
      for (const side of [-1, 1]) {
        stringer(mesh, a, b, side * 6.61, .27, -1.51, -.31, '#7a8388', MAT.CONCRETE, slabPoint);
        stringer(mesh, a, b, side * 4.88, .63, -2.03, -1.41, '#626e73', MAT.CONCRETE, slabPoint);
      }
    }
    for (let s = s0 + 6; s < end; s += 12) {
      const p = sample(s);
      const base = groundHeight(p.x, p.z) - 1;
      const deck = p.y - 1.32;
      if (deck - base < 2.8) continue;
      structure(mesh, p, -3.35, 3.35, -1.21, 1.21, deck - 1.0, deck, '#929993', MAT.CONCRETE);
      if (deck - base > 24) {
        const cross = mix(base, deck, .62);
        structure(mesh, p, -3.54, 3.54, -.58, .58, cross - .97, cross, '#818d88', MAT.CONCRETE);
      }
      for (const x of [-2.53, 2.53]) {
        const corner = (side, along) => {
          const at = location(p, x + side * 1.3, along * 1.15, 0);
          return groundHeight(at[0], at[2]);
        };
        const foot = Math.min(corner(-1, -1), corner(-1, 1), corner(1, -1), corner(1, 1)) - .75;
        const toe = Math.min(deck - 1, foot + 2.6);
        if (foot >= deck - .74) continue;
        structure(mesh, p, x - 1.02, x + 1.02, -.79, .79, foot, deck - .65, '#89928f', MAT.CONCRETE);
        structure(mesh, p, x - 1.37, x + 1.37, -1.17, 1.17, foot, toe, '#727f7f', MAT.CONCRETE);
      }
    }
    add(renderer, drawables, mesh);
  }
}

function roadSection(renderer, drawables, start, end) {
  const mesh = new MeshBuilder();
  const props = new MeshBuilder();
  const v = [];
  const first = sample(start);
  let a = first;
  let leftA = availableShoulder(a, -1), rightA = availableShoulder(a, 1);
  for (let s = start; s < end; s += 2) {
    const b = sample(Math.min(end, s + 2));
    v.push([b.x, b.y, b.z]);
    pavement(mesh, a, b);
    const leftB = availableShoulder(b, -1), rightB = availableShoulder(b, 1);
    shoulder(mesh, a, b, -1, leftA, leftB);
    shoulder(mesh, a, b, 1, rightA, rightB);
    if (b.s > WET.start && a.s < WET.end) wetPavement(mesh, a, b);
    for (const side of [-1, 1]) {
      const stripe = (ROAD_HALF_WIDTH - .29) * side;
      const weather = (side > 0 && a.s > WET.start && a.s < WET.end ? .55 : .73) +
        .083 * noise(a.s * .087, side * 3.7);
      const color = [weather, weather * .975, weather * .92];
      const narrow = .046 + .006 * noise(a.s * .36 + side, 19);
      laneBand(mesh, a, b, stripe - narrow, stripe + narrow, stripe - narrow, stripe + narrow, .021, color, MAT.DECAL);
    }
    if (((s + 32) % 17 < 5.8 || Math.abs(a.curvature) > .015) && s > 15 && Math.abs(s - COURSE_LENGTH) > 13) {
      laneBand(mesh, a, b, -.044, .044, -.044, .044, .021, '#c0beb1', MAT.DECAL);
    }
    for (const [lo, hi, side] of RAILS) {
      if (s < lo || s >= hi) continue;
      guardrail(props, a, b, side, lo, hi);
      if (s % 4 === 0) railPost(props, a, side, lo, hi);
    }
    a = b;
    leftA = leftB;
    rightA = rightB;
  }

  pavementRepairs(mesh, start, end);
  galleryRoadJoints(mesh, start, end);
  for (let s = Math.ceil(start / 16) * 16; s < end; s += 16) {
    if (s > GALLERY.start - 9 && s < GALLERY.end + 3) continue;
    const p = sample(s);
    for (const side of [-1, 1]) reflector(props, p, side);
  }
  const bounds = [Math.min(...v.map(p => p[0])) - 28, Math.min(...v.map(p => p[1])) - 13,
    Math.min(...v.map(p => p[2])) - 28, Math.max(...v.map(p => p[0])) + 28,
    Math.max(...v.map(p => p[1])) + 13, Math.max(...v.map(p => p[2])) + 28];
  add(renderer, drawables, mesh, bounds, true);
  add(renderer, drawables, props, bounds);
}

// A post extruded from a superellipse section (half sizes ax across the road,
// az along it; power < 1 squares it off), with smooth normals so it reads as
// moulded plastic rather than a box. top(lateral) sets a sloped cap.
function moulded(mesh, p, offset, ax, az, low, top, color, material, sides = 16, power = .45) {
  const ring = Array.from({ length: sides }, (_, i) => {
    const a = 2 * Math.PI * i / sides;
    const c = Math.cos(a), s = Math.sin(a);
    const x = ax * Math.sign(c) * Math.abs(c) ** power, z = az * Math.sign(s) * Math.abs(s) ** power;
    const nx = Math.sign(c) * Math.abs(c) ** (2 - power) / ax, nz = Math.sign(s) * Math.abs(s) ** (2 - power) / az;
    const length = Math.hypot(nx, nz) || 1;
    return { x, z, n: [(p.rx * nx + p.tx * nz) / length, 0, (p.rz * nx + p.tz * nz) / length] };
  });
  const height = v => typeof top === 'function' ? top(v.x) : top;
  for (let i = 0; i < sides; i++) {
    const a = ring[i], b = ring[(i + 1) % sides];
    mesh.quad(location(p, offset + a.x, a.z, low), location(p, offset + b.x, b.z, low),
      location(p, offset + b.x, b.z, height(b)), location(p, offset + a.x, a.z, height(a)),
      color, material, [a.n, b.n, b.n, a.n]);
  }
  if (top === null) return;
  const center = location(p, offset, 0, height({ x: 0 }));
  const rim = location(p, offset + ax, 0, height({ x: ax }));
  const ahead = location(p, offset, az, height({ x: 0 }));
  const u = [rim[0] - center[0], rim[1] - center[1], rim[2] - center[2]];
  const v = [ahead[0] - center[0], ahead[1] - center[1], ahead[2] - center[2]];
  let up = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const size = Math.hypot(...up) * Math.sign(up[1] || 1);
  up = up.map(c => c / size);
  for (let i = 0; i < sides; i++) {
    const a = ring[i], b = ring[(i + 1) % sides];
    mesh.triangle(center, location(p, offset + b.x, b.z, height(b)), location(p, offset + a.x, a.z, height(a)),
      color, material, up);
  }
}

// Alpine guide post (Leitpflock): white moulded post, black band and sloped
// black cap toward the road, retroreflectors facing both directions of travel
// (amber/white by side), and an orange snow pole every other post.
function reflector(mesh, p, side) {
  const existingRail = RAILS.some(([start, end, sign]) => p.s >= start && p.s < end && side === sign);
  const offset = (existingRail ? 5.29 : 4.85) * side;
  const y = roadHeight(p, offset);
  const lean = .045 * (noise(p.s * .7, side * 3) - .5);
  const cap = x => y + .99 + lean - .07 * (.5 - x * side / .1);
  moulded(mesh, p, offset, .05, .062, y - .19, y + .70, WHITE, MAT.CONCRETE, 16, .45);
  moulded(mesh, p, offset, .0505, .0625, y + .70, cap, INK, MAT.DECAL, 16, .45);
  const lens = side > 0 ? '#e6b152' : '#d7e4e1';
  const bright = side > 0 ? '#ffe3a1' : '#f2faf8';
  for (const face of [-1, 1]) {
    const z = face * .0645;
    for (let n = 0; n < 3; n++) {
      const low = y + .745 + n * .036;
      const color = n === 1 ? bright : lens;
      const quad = [location(p, offset + .03, z, low), location(p, offset - .03, z, low),
        location(p, offset - .03, z, low + .027), location(p, offset + .03, z, low + .027)];
      mesh.quad(...(face < 0 ? quad : quad.reverse()), color, MAT.EMISSIVE);
    }
  }
  if (Math.round(p.s / 16) % 2 === 0) {
    const pole = offset + .44 * side;
    const bottom = roadHeight(p, pole);
    moulded(mesh, p, pole, .013, .013, bottom - .17, bottom + 1.22, '#be5032', MAT.METAL, 8, 1);
    moulded(mesh, p, pole, .0135, .0135, bottom + 1.22, bottom + 1.40, '#e5bed2', MAT.EMISSIVE, 8, 1);
    moulded(mesh, p, pole, .013, .013, bottom + 1.40, bottom + 1.66, '#be5032', MAT.METAL, 8, 1);
  }
}

const GLYPHS = {
  A: '00 16 36 40|13 33', B: '00 06 36 45 44 33 03|33 42 41 30 00',
  C: '45 36 16 05 01 10 30 41', E: '46 06 00 40|03 33', F: '46 06 00|03 33',
  G: '45 36 16 05 01 10 30 41 43 23', H: '06 00|46 40|03 43', I: '06 46|26 20|00 40',
  K: '06 00|46 02|23 40', L: '06 00 40', M: '00 06 24 46 40', N: '00 06 40 46',
  P: '00 06 36 45 44 33 03', R: '00 06 36 45 44 33 03|23 40',
  S: '45 36 16 05 04 13 33 42 41 30 10 01', T: '06 46|26 20',
  W: '06 10 23 30 46', Y: '06 23 46|23 20',
  '0': '16 36 45 41 30 10 01 05 16', '1': '15 26 20|10 30',
};

function letters(mesh, p, text, offset, y, depth, size, color) {
  const unit = size / 6;
  const advance = 5.78 * unit;
  let left = offset - (text.length * advance - 1.78 * unit) * .5;
  for (const character of text) {
    const glyph = GLYPHS[character];
    if (glyph) {
      for (const stroke of glyph.split('|')) {
        const points = stroke.split(' ').map(point => [+point[0] * unit + left, +point[1] * unit + y - size * .5]);
        for (let i = 1; i < points.length; i++) {
          const [ax, ay] = points[i - 1];
          const [bx, by] = points[i];
          const width = unit * .34 / Math.hypot(bx - ax, by - ay);
          const nx = -(by - ay) * width, ny = (bx - ax) * width;
          mesh.quad(location(p, bx - nx, depth, by - ny), location(p, ax - nx, depth, ay - ny),
            location(p, ax + nx, depth, ay + ny), location(p, bx + nx, depth, by + ny), color, MAT.DECAL);
        }
      }
    }
    left += advance;
  }
}

export const TRACKSIDE = { s: 790, offset: -7.2, height: 1.03 };

function galleryColumn(mesh, p) {
  const x = 5.24;
  const y = p.y;
  const points = [
    [-.32, -.24], [-.24, -.34], [.24, -.34], [.34, -.25],
    [.34, .25], [.24, .34], [-.24, .34], [-.32, .24],
  ];
  for (let i = 0; i < points.length; i++) {
    const [ax, az] = points[i], [bx, bz] = points[(i + 1) % points.length];
    const color = i === 1 || i === 5 ? '#848d90' : CONCRETE;
    mesh.quad(location(p, x + ax, az, y + .29), location(p, x + bx, bz, y + .29),
      location(p, x + bx, bz, y + 5.62), location(p, x + ax, az, y + 5.62), color, MAT.CONCRETE);
  }
  structure(mesh, p, 4.77, 5.72, -.48, .48, y - .55, y + .59, WALL, MAT.CONCRETE);
  structure(mesh, p, 4.80, 5.68, -.39, .39, y + 5.26, y + 5.62, '#919895', MAT.CONCRETE);
}

function galleryPoint(p, offset, height) {
  return location(p, offset, 0, p.y + height);
}

function wallPanel(mesh, a, b, low, high, color, offset = -5.37) {
  mesh.quad(galleryPoint(a, offset, low), galleryPoint(a, offset, high),
    galleryPoint(b, offset, high), galleryPoint(b, offset, low), color, MAT.CONCRETE);
}

function wallTie(mesh, p, height) {
  const x = -5.357;
  const center = location(p, x, 0, p.y + height);
  const radius = .052;
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    const b = a + Math.PI / 3;
    const bolt = angle => location(p, x, Math.cos(angle) * radius, p.y + height + Math.sin(angle) * radius);
    const rim = i > 1 && i < 5 ? '#7e847c' : '#a6a69a';
    mesh.triangle(center, bolt(a), bolt(b), [[.227, .252, .248], rim, rim], MAT.CONCRETE);
  }
}

function galleryWallDetails(mesh, p) {
  const a = sample(p.s - .015);
  const b = sample(p.s + .022);
  const lip = sample(p.s + .049);
  wallPanel(mesh, a, b, .31, 5.37, '#535d5e', -5.356);
  wallPanel(mesh, b, lip, .31, 5.37, '#a7aa9f', -5.356);

  for (const h of [1.52, 3.02, 4.54]) {
    for (const advance of [1.54, 4.37, 7.31]) {
      wallTie(mesh, sample(p.s + advance), h);
    }
  }
  const wet = sample(p.s + 6.84);
  const spread = .18 + .10 * noise(p.s * .029, 12);
  const trace = h => location(wet, -5.359, h[0], wet.y + h[1]);
  mesh.quad(trace([-spread, 1.12]), trace([-.054, 4.34]), trace([.028, 4.36]), trace([spread, 1.04]),
    [[.537, .588, .573], [.345, .408, .412], [.412, .467, .459], [.529, .565, .549]], MAT.CONCRETE);
  const marker = p.y + .91;
  structure(mesh, p, -5.22, -5.15, -.28, .28, marker - .13, marker + .18, '#444940', MAT.METAL);
  structure(mesh, p, -5.15, -5.14, -.19, .19, marker - .052, marker + .118, '#d7ad63', MAT.EMISSIVE);
}

function galleryRoofBay(mesh, p) {
  const y = p.y;
  structure(mesh, p, -5.35, 5.91, -.22, .25, y + 5.20, y + 5.47, '#747c78', MAT.CONCRETE);
  structure(mesh, p, -5.35, 5.88, -.204, -.148, y + 5.187, y + 5.218, '#9b9e90', MAT.CONCRETE);
  const lip = location(p, -5.3, .007, y + 4.92);
  const cap = location(p, -5.3, .007, y + 5.41);
  mesh.quad(copy(lip, lip[1]), location(p, -4.82, .007, y + 5.22),
    location(p, -4.73, .007, y + 5.42), cap, '#959b91', MAT.CONCRETE);
}

function galleryRoofDrain(mesh, p) {
  const y = p.y;
  const color = '#646e71';
  structure(mesh, p, 5.74, 5.94, .48, .67, y + .55, y + 5.60, color, MAT.METAL);
  structure(mesh, p, 5.81, 6.10, .48, .67, y + 5.52, y + 5.68, color, MAT.METAL);
  structure(mesh, p, 5.77, 6.11, .47, .68, y + .47, y + .66, color, MAT.METAL);
  for (const h of [1.11, 2.38, 3.65, 4.88]) {
    structure(mesh, p, 5.707, 5.966, .469, .681, y + h, y + h + .042, '#929795', MAT.METAL);
  }
}

function gallery(renderer, drawables) {
  const mesh = new MeshBuilder();
  const start = sample(GALLERY.start);
  const end = sample(GALLERY.end);
  renderer.gallery = {
    start: [start.x, start.y, start.z], end: [end.x, end.y, end.z],
    halfWidth: 5.22, roofHeight: 5.44, openSide: 1, spacing: 9, pillarWidth: .68, pillarOffset: 4.45,
  };
  for (let s = GALLERY.start; s < GALLERY.end; s += 4) {
    const a = sample(s);
    const b = sample(Math.min(s + 4, GALLERY.end));
    const ceiling = 5.44;
    const frostHeight = .17 + Math.sin(s * .1) * .05;
    function q(p, side, height) {
      return location(p, side, 0, p.y + height);
    }
    mesh.quad(q(a, -7.65, 5.94), q(b, -7.65, 5.94), q(b, 6.16, 5.94), q(a, 6.16, 5.94), WALL, MAT.CONCRETE);
    const slab = Math.floor((s - GALLERY.start) / 9) % 2 ? '#899087' : '#7d8886';
    mesh.quad(q(a, 5.98, ceiling), q(b, 5.98, ceiling), q(b, -5.38, ceiling), q(a, -5.38, ceiling), slab, MAT.CONCRETE);
    mesh.quad(q(a, 6.16, ceiling), q(a, 6.16, 5.94), q(b, 6.16, 5.94), q(b, 6.16, ceiling), CONCRETE, MAT.CONCRETE);
    mesh.quad(q(a, 6.21, 5.65), q(a, 6.21, 5.70), q(b, 6.21, 5.70), q(b, 6.21, 5.65), '#626b6a', MAT.CONCRETE);
    wallPanel(mesh, a, b, -.87, .32, '#737e7b');
    wallPanel(mesh, a, b, .32, 1.17, '#84918d');
    wallPanel(mesh, a, b, 1.17, 2.49, '#979d93');
    wallPanel(mesh, a, b, 2.49, 4.03, '#a0a59a');
    wallPanel(mesh, a, b, 4.03, ceiling, '#999f96');
    for (const [h, tone] of [[1.168, '#7a837d'], [2.485, '#899189'], [4.026, '#8c948a']]) {
      wallPanel(mesh, a, b, h, h + .019, tone, -5.365);
    }
    mesh.quad(q(a, -5.365, .38), q(a, -5.365, 1.15), q(b, -5.365, 1.15), q(b, -5.365, .38),
      [[.36, .41, .42], [.53, .56, .54], [.53, .56, .54], [.36, .41, .42]], MAT.CONCRETE);
    mesh.quad(q(a, -7.65, 5.94 + frostHeight), q(b, -7.65, 5.94 + frostHeight),
      q(b, 5.85, 5.94 + frostHeight), q(a, 5.85, 5.94 + frostHeight), '#d7e2e8', MAT.SNOW);
    stringer(mesh, a, b, 5.29, .38, -.38, .47, '#8b9492', MAT.CONCRETE);
    stringer(mesh, a, b, 5.29, .28, .47, .6, CONCRETE, MAT.CONCRETE);
    stringer(mesh, a, b, -5.24, .23, -.24, .42, '#858986', MAT.CONCRETE);
    stringer(mesh, a, b, -5.293, .061, 2.19, 2.25, '#606d70', MAT.METAL);
    band(mesh, a, b, -5.05, -4.69, -5.05, -4.69, .017, '#555e5e', MAT.CONCRETE);
    band(mesh, a, b, -5.005, -4.96, -5.005, -4.96, .029, '#435353', MAT.METAL);
  }
  for (let s = GALLERY.start + 4.45; s < GALLERY.end; s += 9) {
    const p = sample(s);
    galleryColumn(mesh, p);
    galleryRoofBay(mesh, p);
    if (Math.round((s - GALLERY.start - 4.45) / 9) % 3 === 1) galleryRoofDrain(mesh, p);
    if (s < GALLERY.end - 8) galleryWallDetails(mesh, p);
  }
  // Icicles along the open side, where meltwater off the sunlit roof refreezes.
  const ice = new MeshBuilder();
  const drip = seeded(4401);
  for (let s = GALLERY.start + .3; s < GALLERY.end - .3; s += .12 + drip() * .26) {
    const cluster = Math.max(0, noise(s * .37 + 3, 7.1)) ** 1.4;
    const length = .04 + 1.1 * cluster * drip() + .08 * drip();
    const p = sample(s);
    const offset = 6.03 + drip() * .11;
    const radius = .012 + .035 * Math.sqrt(length);
    const top = p.y + 5.44, tip = location(p, offset, 0, top - length);
    const ring = Array.from({ length: 4 }, (_, i) => {
      const a = i * Math.PI / 2 + drip();
      return location(p, offset + Math.cos(a) * radius, Math.sin(a) * radius, top);
    });
    for (let i = 0; i < 4; i++) ice.triangle(ring[i], ring[(i + 1) % 4], tip, [.80, .89, .94, .62], MAT.GLASS);
  }
  drawables.push({ mesh: renderer.upload(ice.build()), transparent: true });
  for (const p of [start, end]) {
    structure(mesh, p, -7.26, 6.25, -.29, .33, p.y + 5.19, p.y + 5.99, CONCRETE, MAT.CONCRETE);
    structure(mesh, p, -6.52, -5.09, -.46, .46, p.y - 1.15, p.y + 5.82, CONCRETE, MAT.CONCRETE);
    structure(mesh, p, 4.92, 6.21, -.44, .44, p.y - 1.15, p.y + 5.67, CONCRETE, MAT.CONCRETE);
    structure(mesh, p, -1.93, 1.93, -.37, .05, p.y + 5.26, p.y + 5.79, '#354641', MAT.METAL);
    letters(mesh, p, 'GALLERY 01', 0, p.y + 5.51, -.392, .29, '#e3e4d9');
    for (const side of [-1, 1]) {
      const off = side * 5.35;
      structure(mesh, p, off - .28, off + .28, -.49, -.45, p.y + .62, p.y + 1.73, '#352d21', MAT.DECAL);
      for (let i = 0; i < 3; i++) {
        const low = p.y + .69 + .30 * i;
        mesh.quad(location(p, off + .26, -.506, low + .15), location(p, off - .26, -.506, low),
          location(p, off - .26, -.506, low + .13), location(p, off + .26, -.506, low + .28),
          '#dbab53', MAT.DECAL);
      }
    }
  }
  add(renderer, drawables, mesh);
}

function stripGrate(mesh, p) {
  const { offset, halfWidth, halfLength } = DRAIN_GRATES;
  const y = roadHeight(p, offset) + .010;
  structure(mesh, p, offset - halfWidth, offset + halfWidth, -halfLength, halfLength,
    y - .022, y, '#333e43', MAT.METAL);
  for (let z = -halfLength + .047; z < halfLength - .018; z += .081) {
    const skew = .027;
    mesh.quad(location(p, offset - halfWidth + .015, z, y + .005),
      location(p, offset - halfWidth + .015, z + .023, y + .005),
      location(p, offset + halfWidth - .015, z + .023 + skew, y + .005),
      location(p, offset + halfWidth - .015, z + skew, y + .005),
      '#879191', MAT.METAL);
  }
}

function runoff(mesh) {
  for (let s = 713; s < 801; s += 2) {
    const a = sample(s), b = sample(s + 2);
    const edge = ROAD_HALF_WIDTH - .028;
    const spread = p => 4.64 + .20 * noise(p.s * .15, 6) + .35 * (1 - smooth(716, 744, p.s));
    const ra = spread(a), rb = spread(b);
    band(mesh, a, b, edge, ra, edge, rb, .027, '#657983', MAT.WET);
    band(mesh, a, b, ra - .016, ra + .095, rb - .016, rb + .095, .018, '#9cabb1', MAT.CONCRETE);
  }
  const p = sample(718.2);
  const y = roadHeight(p, 5.72);
  structure(mesh, p, 5.60, 5.85, -.66, .64, y - .31, y + .35, '#78838a', MAT.CONCRETE);
  structure(mesh, p, 5.56, 5.89, -.71, .69, y + .29, y + .40, '#929b9a', MAT.CONCRETE);
  for (const side of [-1, 1]) {
    const f = side * .53;
    mesh.quad(location(p, 4.97, f + side * .15, y - .32), location(p, 5.62, f, y - .31),
      location(p, 5.62, f, y + .13), location(p, 4.97, f + side * .15, y - .17),
      '#748289', MAT.CONCRETE);
  }
  const outlet = location(p, 5.588, .06, y - .034);
  for (let i = 0; i < 10; i++) {
    const angle = i * Math.PI / 5;
    const next = angle + Math.PI / 5;
    const lip = (radius, bearing) => location(p, 5.584, .06 + radius * Math.cos(bearing),
      y - .034 + radius * Math.sin(bearing));
    mesh.triangle(outlet, lip(.224, angle), lip(.224, next), '#273336', MAT.CONCRETE);
    mesh.quad(lip(.225, angle), lip(.256, angle), lip(.256, next), lip(.225, next),
      i < 5 ? '#667578' : '#a0aba9', MAT.METAL);
  }
  const waterA = sample(718.01), waterB = sample(718.51);
  band(mesh, waterA, waterB, 4.37, 5.61, 4.37, 5.61, .036, '#617981', MAT.WET);
}

function caution(mesh, p) {
  const offset = 5.65;
  const y = roadHeight(p, offset);
  structure(mesh, p, offset - .037, offset + .037, -.04, .04, y - .2, y + 1.86, STEEL, MAT.METAL);
  structure(mesh, p, offset - .78, offset + .78, -.093, -.035, y + 1.31, y + 1.85, '#d8af55', MAT.DECAL);
  letters(mesh, p, 'MELTWATER', offset, y + 1.58, -.104, .162, INK);
}

function beam(renderer, drawables, s, text) {
  const mesh = new MeshBuilder();
  const p = sample(s);
  const line = sample(s + .42);
  const high = p.y + 4.22;
  const black = '#282d30';
  const finish = s > 0;
  band(mesh, p, line, -ROAD_HALF_WIDTH, ROAD_HALF_WIDTH, -ROAD_HALF_WIDTH, ROAD_HALF_WIDTH,
    .027, finish ? '#c0bfb3' : '#d6c5ac', MAT.DECAL);
  for (const side of [-1, 1]) {
    const x = 5.06 * side;
    const bottom = roadHeight(p, x);
    structure(mesh, p, x - .29, x + .29, -.31, .31, bottom - .31, high + .6, black, MAT.METAL);
    structure(mesh, p, x - .37, x + .37, -.37, .37, bottom - .25, bottom + .95, INK, MAT.METAL);
    structure(mesh, p, x - .183, x + .183, -.32, -.315, high - 1.66, high + .42, POST_RED, MAT.PAINT);
    for (let y = high - 1.55; y < high - .37; y += .3) {
      mesh.quad(location(p, x + .183, -.326, y + .105), location(p, x - .183, -.326, y),
        location(p, x - .183, -.326, y + .15), location(p, x + .183, -.326, y + .255),
        '#d3bba0', MAT.DECAL);
    }
    structure(mesh, p, x - .125, x + .125, -.43, -.315, bottom + 1.12, bottom + 1.36, black, MAT.METAL);
    structure(mesh, p, x - .078, x + .078, -.441, -.425, bottom + 1.18, bottom + 1.29,
      '#df9b5b', MAT.EMISSIVE);
  }
  structure(mesh, p, -5.42, 5.42, -.35, .36, high, high + 1.02, black, MAT.METAL);
  structure(mesh, p, -5.42, 5.42, -.36, -.351, high + .879, high + .945, POST_RED, MAT.DECAL);
  letters(mesh, p, text, 0, high + .46, -.367, finish ? .52 : .43, '#e3dfcb');
  if (!finish) {
    for (let i = -1; i <= 1; i++) {
      const x = i * .43;
      structure(mesh, p, x - .14, x + .14, -.31, .30, high - .32, high - .045, INK, MAT.METAL);
      structure(mesh, p, x - .092, x + .092, -.322, -.312, high - .259, high - .095, '#a13328', MAT.EMISSIVE);
    }
  }
  add(renderer, drawables, mesh);
}

function fence(renderer, drawables) {
  const mesh = new MeshBuilder();
  const side = -1;
  for (let s = FENCE.start; s < FENCE.end; s += 3) {
    const a = sample(s);
    const b = sample(Math.min(FENCE.end, s + 3));
    const offset = side * (7.35 + .15 * Math.sin(s * .075));
    const y = roadHeight(a, offset);
    const panel = Math.round((s - FENCE.start) / 3);
    const sunBleach = .042 * noise(s * .031, 16);
    structure(mesh, a, offset - .091, offset + .091, -.104, .104, y - .28, y + 2.6, '#684439', MAT.DIFFUSE);
    structure(mesh, a, offset - .108, offset + .106, -.121, .118, y + 2.51, y + 2.64, '#794e3d', MAT.DIFFUSE);
    for (let level = 0; level < 6; level++) {
      const h = .24 + level * .40;
      const faded = sunBleach + .049 * noise(panel * .72, level * 2.07);
      const lap = .235 + .012 * noise(panel * .36 + 3, level * 1.9);
      const paint = [.69 + faded, .231 + faded * .72, .171 + faded * .49];
      stringer(mesh, a, b, offset + .094, .073, h, h + lap, paint, MAT.DIFFUSE);
      if ((panel + level) % 3 === 0) {
        const face = offset + .134;
        const edgeA = .11 + .21 * noise(panel * .5, level);
        const edgeB = .08 + .13 * noise(panel * .42 + 7, level + .3);
        const slatA = roadHeight(a, face) + h;
        const slatB = roadHeight(b, face) + h;
        mesh.quad(location(a, face, .008, slatA + edgeA * .24),
          location(a, face, .008, slatA + edgeA * .24 + .019),
          location(b, face, -.009, slatB + edgeB * .24 + .013),
          location(b, face, -.009, slatB + edgeB * .24), '#9e3c29', MAT.DIFFUSE);
      }
      if (level === 1 || level === 4) {
        const bolt = y + h + lap * .5;
        mesh.quad(location(a, offset + .136, -.032, bolt - .030),
          location(a, offset + .136, -.032, bolt + .023), location(a, offset + .136, .030, bolt + .023),
          location(a, offset + .136, .030, bolt - .030), '#77736b', MAT.METAL);
      }
    }
    if (Math.round(s / 3) % 2 === 0) {
      const left = roadPoint(a, offset - 1.23);
      const right = roadPoint(a, offset);
      mesh.quad(copy(left, left[1] - .18), copy(right, right[1] + 1.64),
        copy(right, right[1] + 1.78), copy(left, left[1] - .025), '#7d4030', MAT.DIFFUSE);
    }
  }
  // The fence follows the road around the finish approach, then divides the
  // drift on the upper slope. The upper run is visible at the start gate.
  const joint = sample(2540);
  const neck = roadPoint(joint, -(7.35 + .15 * Math.sin(joint.s * .075)) + .094);
  const wing = [
    [neck[0], neck[2]], [564, 848], [553, 853], [541, 858], [527, 863], [513, 868],
    [499, 873], [488, 880], [481, 890], [475, 901], [468, 915],
  ];
  for (let segment = 0; segment < wing.length - 1; segment++) {
    const [x0, z0] = wing[segment];
    const [x1, z1] = wing[segment + 1];
    const length = Math.hypot(x1 - x0, z1 - z0);
    const tx = (x1 - x0) / length;
    const tz = (z1 - z0) / length;
    const spans = Math.ceil(length / 2.7);
    function point(i) {
      const t = i / spans;
      const x = mix(x0, x1, t);
      const z = mix(z0, z1, t);
      const y = segment === 0 ? mix(neck[1], groundHeight(x, z), t) : groundHeight(x, z);
      return { x, y, z, tx, tz, rx: tz, rz: -tx, bank: 0, s: 0 };
    }
    for (let i = 0; i < spans; i++) {
      const a = point(i);
      const b = point(i + 1);
      structure(mesh, a, -.12, .12, -.14, .14, a.y - 1.8, a.y + 2.7, '#793e2e', MAT.DIFFUSE);
      for (let h = .22; h < 2.48; h += .42) {
        stringer(mesh, a, b, 0, .10, h, h + .27, '#b84431', MAT.DIFFUSE);
      }
    }
  }
  add(renderer, drawables, mesh);
}

function boulder(mesh, x, y, z, width, height, depth, random) {
  const base = [], crown = [];
  const count = 6;
  const angle = random() * Math.PI;
  const topX = (random() - .5) * width * .48;
  const topZ = (random() - .5) * depth * .42;
  for (let i = 0; i < count; i++) {
    const a = angle + i / count * Math.PI * 2;
    const side = Math.cos(a) * width, forward = Math.sin(a) * depth;
    base.push([x + side * (.75 + random() * .37), y - height * .18, z + forward * (.75 + random() * .37)]);
    crown.push([x + side * (.39 + random() * .31) + topX, y + height * (.63 + random() * .21),
      z + forward * (.40 + random() * .25) + topZ]);
  }
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    const grey = .29 + random() * .14;
    mesh.quad(base[j], base[i], crown[i], crown[j], [grey, grey + .03, grey + .047], MAT.ROCK);
    const top = [x + topX, y + height, z + topZ];
    mesh.triangle(crown[j], crown[i], top, y > 74 && random() > .35 ? '#b3c4ca' : ROCK,
      y > 74 ? MAT.SNOW : MAT.ROCK);
  }
}

// Compact hierarchical conifer: a tapered stem supports irregular whorls,
// each bough splits into sprays, and snow collects on upper faces.
function conifer(mesh, x, y, z, height, random, proximity) {
  const close = proximity < 29;
  const middle = !close && proximity < 90;
  const leanX = (random() - .42) * height * .16;
  const leanZ = (random() - .45) * height * .12;
  const radius = height * (.175 + random() * .106);
  const angle = random() * Math.PI * 2;
  const tiers = close ? 10 : middle ? 5 : 3;
  const number = close ? 4 : 3;
  const firstBranch = .10 + random() * .16;
  const shade = .105 + random() * .072;
  const snow = y > 133 ? .53 : y > 52 ? .32 : .15;
  const bark = [.184, .137, .100];
  const trunk = h => [x + leanX * h * h, y + height * h, z + leanZ * h * h];
  const dark = [shade * .65, shade * 1.08, shade * .89];
  const mids = [shade * .77, shade * 1.33, shade * 1.08];
  const light = [shade * .91, shade * 1.56, shade * 1.29];
  const coreTiers = close ? [0, .42, .72, .976] : [0, .981];
  const sides = close ? 5 : 3;
  const barkWidth = height * (.014 + random() * .006);
  for (let level = 0; level < coreTiers.length - 1; level++) {
    const lo = coreTiers[level];
    const hi = coreTiers[level + 1];
    const low = trunk(lo);
    const high = trunk(hi);
    for (let i = 0; i < sides; i++) {
      const a = angle + i * Math.PI * 2 / sides;
      const b = a + Math.PI * 2 / sides;
      const point = (at, bearing, h) => {
        const width = barkWidth * Math.pow(1 - h, .87);
        return [at[0] + Math.cos(bearing) * width, at[1], at[2] + Math.sin(bearing) * width];
      };
      mesh.quad(point(low, a, lo), point(low, b, lo), point(high, b, hi), point(high, a, hi), bark, MAT.ROCK);
    }
  }

  // Needle clusters near the leader prevent separated boughs appearing to
  // float against snow and haze. Overlapping outer sprays keep the outline.
  const base = trunk(firstBranch + .055);
  const crown = trunk(.78);
  const tip = trunk(1);
  const girth = radius * (close ? .53 : .56);
  const foliageSides = close ? 5 : 3;
  for (let i = 0; i < foliageSides; i++) {
    const a = angle + i * Math.PI * 2 / foliageSides;
    const b = a + Math.PI * 2 / foliageSides;
    const point = (center, h, r) => [center[0] + Math.cos(h) * r, center[1], center[2] + Math.sin(h) * r];
    const p0 = point(base, a, girth * .69);
    const p1 = point(base, b, girth * .69);
    const p2 = point(crown, b, girth * .21);
    const p3 = point(crown, a, girth * .21);
    mesh.quad(p0, p1, p2, p3, [dark, dark, mids, mids], MAT.TREE);
    mesh.triangle(p3, p2, tip, [mids, mids, light], MAT.TREE);
  }

  for (let level = 0; level < tiers; level++) {
    const t = level / tiers;
    const h = mix(firstBranch, .969, t + (random() - .5) * .24 / tiers);
    const center = trunk(h);
    const length = radius * Math.pow(1 - t, .92) * (.91 + .13 * Math.sin(t * Math.PI));
    const droop = mix(.22, -.075, t);
    for (let i = 0; i < number; i++) {
      const bearing = angle + i * Math.PI * 2 / number + level * 2.39 + (random() - .46) * .72;
      const dx = Math.cos(bearing), dz = Math.sin(bearing);
      const branch = length * (.72 + random() * .55);
      const width = branch * (.18 + random() * .17);
      const ice = random() < snow * (.58 + .62 * Math.max(0, dz));
      function point(run, side, lift) {
        const fall = (droop + (ice ? .085 : 0)) * run * run;
        return [center[0] + dx * run * branch - dz * side * width,
          center[1] + (lift - fall) * branch, center[2] + dz * run * branch + dx * side * width];
      }
      const end = point(1, .13, .01);
      const left = point(.58, -1, -.07);
      const right = point(.55, .95, -.05);
      const rib = point(.52, .03, .135);
      if (!close) {
        const collar = middle ? point(.22, 0, .23) : center;
        mesh.triangle(collar, left, end, [mids, dark, light], MAT.TREE);
        mesh.triangle(collar, end, right, [mids, light, dark], MAT.TREE);
        if (middle && ice) mesh.triangle(point(.29, 0, .215), point(.72, -.36, .075),
          point(.81, .33, .072), '#a8b9bf', MAT.SNOW);
        continue;
      }
      mesh.triangle(center, left, rib, [dark, mids, light], MAT.TREE);
      mesh.triangle(rib, right, center, [light, mids, dark], MAT.TREE);
      mesh.triangle(rib, left, end, [light, mids, dark], MAT.TREE);
      mesh.triangle(rib, end, right, [light, dark, mids], MAT.TREE);
      if (close) {
        const collar = point(.27, 0, .028);
        for (const side of [-1, 1]) {
          const taper = .78 + random() * .30;
          const lowerTip = point(.49, side * (1.47 + random() * .39), -.11 * taper);
          const lowerIn = point(.30, side * .91, -.045);
          const outer = point(.69, side * 1.36, -.15);
          mesh.triangle(collar, lowerIn, lowerTip, [mids, light, dark], MAT.TREE);
          mesh.triangle(collar, lowerTip, rib, [mids, dark, light], MAT.TREE);
          mesh.triangle(rib, outer, point(.90, side * .38, -.045), [light, dark, mids], MAT.TREE);
        }
      }
      if (!ice) continue;
      const ends = [[.43, -.48, .104], [.84, .095, .067], [.51, .52, .11], [.33, .027, .100]];
      const points = ends.map(([run, side, lift]) => point(run, side, lift));
      mesh.quad(...points, [[.67, .76, .79], [.80, .86, .88], [.72, .79, .83], [.63, .73, .77]], MAT.SNOW);
    }
  }
}

// Beyond the road band only the tree's colour and broad outline are legible.
// Three staggered fans retain the profile without rasterizing individual boughs.
function distantConifer(mesh, x, y, z, height, random) {
  const angle = random() * Math.PI;
  const width = height * (.173 + random() * .082);
  const shade = .095 + random() * .056;
  const dark = [shade * .68, shade * 1.14, shade * .99];
  const light = [shade * .96, shade * 1.52, shade * 1.29];
  for (let i = 0; i < 3; i++) {
    const bearing = angle + i * Math.PI / 3;
    const direction = [Math.cos(bearing), Math.sin(bearing)];
    const rung = (spread, h) => [x + direction[0] * width * spread, y + height * h, z + direction[1] * width * spread];
    mesh.triangle(rung(-.095, 0), rung(.083, 0), rung(.013, .60), '#4d4637', MAT.TREE);
    mesh.triangle(rung(-1.02, .24), rung(.93, .27), rung(.04, .79), [dark, dark, light], MAT.TREE);
    mesh.triangle(rung(-.69, .48), rung(.66, .52), rung(.009, 1), [dark, light, light], MAT.TREE);
  }
}

// Treeline vegetation on the baked ground (forest.js). Every 7 m cell draws the
// same number of random values, so placement does not shift when rules change.
export function forestSites() {
  const random = seeded(918273);
  const sites = [];
  for (let z0 = CLOSE_LAND.back + 3; z0 < CLOSE_LAND.front - 10; z0 += 7) {
    for (let x0 = CLOSE_LAND.left + 3; x0 < CLOSE_LAND.right - 10; x0 += 7) {
      const x = x0 + random() * 6, z = z0 + random() * 6;
      const [r1, r2, r3, r4, r5] = [random(), random(), random(), random(), random()];
      const near = nearestRoad(x, z);
      if (near.distance < 9.5) continue;
      const viewT = z / fenceView.z;
      if (viewT > 0 && viewT < 1 && Math.abs(x - viewT * fenceView.x) < 27) continue;
      const y = groundHeight(x, z);
      const slope = Math.hypot(groundHeight(x + 2.5, z) - groundHeight(x - 2.5, z),
        groundHeight(x, z + 2.5) - groundHeight(x, z - 2.5)) / 5;
      // Altitude with a ragged edge: the treeline follows sheltered ground.
      const alt = y + 40 * noise(x * .006 + 3, z * .006 - 8);
      const group = noise(x * .011, z * .014) + .45 * noise(x * .041 - 2, z * .037 + 5);
      const stunt = smooth(60, 300, alt);
      const tree = smooth(-.2, .75, group) * (1 - smooth(110, 300, alt)) *
        (1 - smooth(.6, .9, slope)) * .3;
      const common = { x, y, z, distance: near.distance, snow: .3 + .35 * smooth(0, 250, alt), seed: r5 };
      if (r1 < tree) {
        sites.push({ ...common, kind: r3 < .72 - .3 * stunt ? 'spruce' : 'pine',
          height: (13 - 9.5 * stunt) * (.55 + .6 * r2), flag: .15 + stunt * (.5 + .5 * r4) });
        continue;
      }
      const thicket = smooth(-.2, .7, noise(x * .023 + 7, z * .02 - 1)) * smooth(40, 170, alt) *
        (1 - smooth(360, 470, alt)) * (1 - smooth(.7, 1.05, slope)) * .32;
      if (r4 < thicket) sites.push({ ...common, kind: 'mugo', height: .7 + 1.3 * r2, flag: 0, snow: .6 });
    }
  }
  return sites;
}

// Outcrops set into faces steeper than ~45 degrees, boulders on scree slopes.
// Clear of the carriageway, the gallery, the viaduct piers and the sight line.
export function rockSites() {
  const random = seeded(31337);
  const sites = [];
  const ground = (x, z) => groundHeight(x, z);
  for (let z0 = CLOSE_LAND.back + 3; z0 < CLOSE_LAND.front - 8; z0 += 5) {
    for (let x0 = CLOSE_LAND.left + 3; x0 < CLOSE_LAND.right - 8; x0 += 5) {
      const x = x0 + random() * 4, z = z0 + random() * 4;
      const [r1, r2, r3, r4, r5, r6, r7] = [random(), random(), random(), random(), random(), random(), random()];
      const near = nearestRoad(x, z);
      if (near.distance < 8) continue;
      const s = near.p?.s ?? -1e3;
      if (near.distance < 32 && ((s > GALLERY.start - 12 && s < GALLERY.end + 12) ||
          (s > VIADUCT.start - 12 && s < VIADUCT.end + 12))) continue;
      const viewT = z / fenceView.z;
      if (viewT > 0 && viewT < 1 && Math.abs(x - viewT * fenceView.x) < 22) continue;
      const y = ground(x, z);
      const gx = (ground(x + 2, z) - ground(x - 2, z)) / 4, gz = (ground(x, z + 2) - ground(x, z - 2)) / 4;
      const slope = Math.hypot(gx, gz);
      const tone = [.31 + .07 * r6, .30 + .06 * r6, .285 + .05 * r6];
      const level = near.distance < 30 ? 2 : 1;
      if (slope > 1 && near.distance < 140 && r1 < .22 - .12 * smooth(40, 140, near.distance)) {
        let size = 2.2 + 4.5 * r2;
        size = Math.min(size, near.distance - 6);
        if (size < 1) continue;
        const up = normalized([-gx, 1, -gz]);
        const along = normalized([up[2], 0, -up[0]]);
        const across = cross3(along, up);
        const thick = .28 + .2 * r3;
        const sink = size * thick * .45;
        sites.push({ center: [x - up[0] * sink, y - up[1] * sink, z - up[2] * sink],
          axes: [along, up, across], size: [size * (1.2 + .6 * r4), size * thick, size * (.7 + .4 * r5)], tone, level,
          distance: near.distance, seed: r7 });
      } else if (slope > .3 && slope < 1 && r5 < .008 + .05 * smooth(.6, 1, slope)) {
        const size = (.4 + 1.4 * r2) * (.6 + .6 * r3);
        if (near.distance - size < 7) continue;
        const a = r4 * 6.283;
        const along = [Math.cos(a), 0, Math.sin(a)], up = [0, 1, 0];
        sites.push({ center: [x, y + size * .2, z], axes: [along, up, cross3(along, up)],
          size: [size * (1 + .4 * r1), size * (.55 + .3 * r6), size], tone, level, distance: near.distance, seed: r7 });
      }
    }
  }
  return sites;
}

const normalized = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function makeRocks(renderer, drawables) {
  const CHUNK = 96;
  const chunks = new Map();
  for (const site of rockSites()) {
    const id = key(Math.floor(site.center[0] / CHUNK), Math.floor(site.center[2] / CHUNK));
    if (!chunks.has(id)) chunks.set(id, { mesh: new MeshBuilder(), shadow: false });
    const chunk = chunks.get(id);
    rock(chunk.mesh, MAT.STONE, site.center, site.axes, site.size, site.tone,
      seeded((site.seed * 4294967296) >>> 0), site.level);
    if (site.distance < 60) chunk.shadow = true;
  }
  for (const { mesh, shadow } of chunks.values()) add(renderer, drawables, mesh, undefined, !shadow);
}

function makeForest(renderer, drawables) {
  const CHUNK = 96;
  const chunks = new Map();
  for (const site of forestSites()) {
    const id = key(Math.floor(site.x / CHUNK), Math.floor(site.z / CHUNK));
    if (!chunks.has(id)) chunks.set(id, []);
    chunks.get(id).push(site);
  }
  for (const sites of chunks.values()) {
    const wood = new MeshBuilder(), needles = new MeshBuilder();
    let shadow = false;
    for (const site of sites) {
      growTree(wood, needles, MAT.FOLIAGE, site, seeded((site.seed * 4294967296) >>> 0), site.distance < 75 ? 1 : 0);
      if (site.distance < 60) shadow = true;
    }
    if (wood.vertices.length) add(renderer, drawables, wood, undefined, !shadow);
    if (needles.vertices.length) {
      drawables.push({ mesh: renderer.upload(needles.build()), foliage: true, noShadow: !shadow });
    }
  }
}

function makeTrees(renderer, drawables) {
  const random = seeded(650673);
  for (let blockZ = -144; blockZ < 1200; blockZ += 144) {
    for (let blockX = -144; blockX < 1200; blockX += 144) {
      const mesh = new MeshBuilder();
      let castShadow = false;
      for (let z0 = blockZ; z0 < blockZ + 144; z0 += 12) {
        for (let x0 = blockX; x0 < blockX + 144; x0 += 12) {
          const x = x0 + random() * 11, z = z0 + random() * 11;
          const near = nearestRoad(x, z);
          if (near.distance < 10.2) continue;
          const y = terrain(x, z, near);
          if (y < -41 || y > 317) continue;
          const slope = Math.abs(terrain(x + 3, z) - terrain(x - 3, z)) +
            Math.abs(terrain(x, z + 3) - terrain(x, z - 3));
          if (slope > 7.7) continue;
          const viewT = z / fenceView.z;
          if (viewT > 0 && viewT < 1 && Math.abs(x - viewT * fenceView.x) < 27) continue;
          const cluster = smooth(-.84, .46, noise(x * .012, z * .018) + .36 * noise(x * .035 - 2, z * .036));
          const density = .12 + .60 * (1 - smooth(119, 276, y));
          if (random() > cluster * density) continue;
          const style = seeded((random() * 4294967296) >>> 0);
          const ground = (bakedGround ? groundHeight(x, z) : Math.min(y, terrainMeshHeight(x, z))) - .42;
          const height = 3.0 + Math.pow(random(), .76) * (y > 205 ? 9.8 : 13.5);
          if (near.distance > 130) distantConifer(mesh, x, ground, z, height, style);
          else conifer(mesh, x, ground, z, height, style, near.distance);
          if (near.distance < 54) castShadow = true;
        }
      }
      if (mesh.vertices.length) add(renderer, drawables, mesh, undefined, !castShadow);
    }
  }
}

function chevron(mesh, p, direction, setback = 5.52) {
  const offset = -direction * setback;
  const y = roadHeight(p, offset);
  const front = -.073;
  structure(mesh, p, offset - .057, offset + .057, -.032, .032, y - .24, y + 1.55, STEEL, MAT.METAL);
  structure(mesh, p, offset - .37, offset + .37, front, -.028, y + .91, y + 1.56, '#262b2e', MAT.DECAL);
  function edge(x, h) {
    return location(p, offset + x * direction, front - .009, y + 1.24 + h);
  }
  mesh.quad(edge(-.17, .23), edge(-.086, .23), edge(.17, .005), edge(.078, -.008), '#deb567', MAT.DECAL);
  mesh.quad(edge(.17, .005), edge(-.086, -.23), edge(-.17, -.23), edge(.078, -.008), '#deb567', MAT.DECAL);
}

function roadside(renderer, drawables) {
  const random = seeded(661122);
  for (let start = 0; start < COURSE_MAX; start += 150) {
    const mesh = new MeshBuilder();
    for (let s = start + 2; s < Math.min(start + 150, COURSE_MAX); s += 7 + random() * 10) {
      const p = sample(s);
      if (s > GALLERY.start - 3 && s < GALLERY.end + 8) continue;
      const side = random() > .53 ? 1 : -1;
      let offset = side * (7.1 + random() * 8.8);
      if (s > 720 && s < 820 && side < 0) offset = -11.5 - random() * 4.5;
      const [x, y, z] = roadPoint(p, offset);
      const ground = Math.abs(offset) > 9 ? terrain(x, z) : y;
      if (random() > .31) {
        const w = .35 + random() * 1.1;
        boulder(mesh, x, ground - .04, z, w, w * (.45 + random() * .61), w * (.67 + random() * .54), random);
      }
      for (let i = 0; i < 5; i++) {
        const d = offset + (random() - .5) * 1.25;
        const u = roadPoint(sample(s + random() * 5), d);
        const g = Math.abs(d) > 9 ? terrain(u[0], u[2]) : u[1];
        for (let blade = 0; blade < 4; blade++) {
          const spread = (random() - .5) * .28;
          mesh.triangle([u[0] + spread, g - .02, u[2]],
            [u[0] + spread + .034, g, u[2] + .028],
            [u[0] + spread * 2.95, g + .12 + random() * .34, u[2] + random() * .17],
            '#8d8261', MAT.TREE);
        }
      }
    }
    if (mesh.vertices.length) add(renderer, drawables, mesh);
  }
  const props = new MeshBuilder();
  caution(props, sample(706.5));
  for (const grate of DRAIN_GRATES.positions) stripGrate(props, sample(grate));
  runoff(props);
  for (const [s, sign, n, setback] of [[758, 1, 2, 7.35], [950, 1, 4], [1576, -1, 5], [2658, 1, 5]]) {
    for (let i = 0; i < n; i++) chevron(props, sample(s + i * 13), sign, setback);
  }
  for (const s of SECTORS.slice(0, -1)) {
    const p = sample(s);
    const offset = s === GALLERY.end ? -4.65 : 4.69;
    const y = roadHeight(p, offset);
    structure(props, p, offset - .112, offset + .112, -.07, .07, y - .18, y + 1.28, INK, MAT.CONCRETE);
    structure(props, p, offset - .074, offset + .074, -.081, -.072, y + 1.01, y + 1.22, '#e6bc69', MAT.EMISSIVE);
  }
  add(renderer, drawables, props);
}

// Load-time breakdown for the QA API (the integration sandbox has no performance clock).
const now = () => globalThis.performance?.now() ?? Date.now();

export function buildEnvironment(renderer) {
  const tStart = now();
  const drawables = [];
  // The GPU heightfield replaces the vertex-coloured land where float render
  // targets exist; everything that stands on the ground then reads it back.
  bakedGround = false;
  groundHeight = (x, z) => terrainMeshHeight(x, z);
  if (renderer.terrainSupported) {
    const t0 = now();
    const corridor = bakeCorridor();
    const t1 = now();
    const terrain = new Terrain(renderer.gl, renderer.compile, { summits, corridor });
    const t2 = now();
    renderer.attachTerrain(terrain);
    renderer.attachForest(bakeSprays(renderer.gl, renderer.compile));
    terrain.timing = { corridor: t1 - t0, bake: t2 - t1, compile: now() - t2 };
    groundHeight = (x, z) => terrain.heightAt(x, z);
    bakedGround = true;
    // Summits lie outside the baked corridor readback: the analytic massif gives their height.
    renderer.attachSpindrift?.(spindriftAnchors(summits, (x, z) => Math.max(groundHeight(x, z), mountainHeight(x, z))));
  }
  for (let s = COURSE_MIN; s < COURSE_MAX; s += 140) {
    roadSection(renderer, drawables, s, Math.min(s + 140, COURSE_MAX));
  }
  gallery(renderer, drawables);
  cloudLineViaduct(renderer, drawables);
  beam(renderer, drawables, 0, 'BLACKGLASS PASS');
  beam(renderer, drawables, COURSE_LENGTH, 'FINISH');
  fence(renderer, drawables);
  roadside(renderer, drawables);
  const tTrees = now();
  if (bakedGround) {
    makeForest(renderer, drawables);
    makeRocks(renderer, drawables);
  }
  else makeTrees(renderer, drawables);
  if (renderer.terrain) renderer.terrain.timing.trees = now() - tTrees;
  if (!bakedGround) makeLand(renderer, drawables);
  renderer.mountainHeight = mountainHeight;
  if (renderer.terrain) renderer.terrain.timing.total = now() - tStart;
  return drawables;
}
