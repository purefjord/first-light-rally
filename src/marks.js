import { REPLAY_HZ } from './run.js';
import { ROAD_HALF_WIDTH, sample, roadPoint } from './course.js';
import { MAT } from './renderer.js';
import { shoulderLift } from './environment.js';

// Tyre marks laid by the car during the run (and rebuilt for replays).
// Rubber is scrubbed onto dry asphalt when a tyre slides past its peak slip
// angle or spins/locks past its peak slip ratio. Marks are built in road space
// from each wheel's (s, offset) so they lie exactly on the visual road, and
// are written into a ring of segments in one dynamic mesh drawn blended.
// Off the tarmac every rolling tyre leaves a rut in the snow (compaction, not slip): wider marks
// with berms, laid on the visible bank height and flagged for the snow-rut shading.

const SEGMENTS = 16000;
const VERTICES = 6;             // one quad per segment
const STRIDE = 11;
const SEGMENT_FLOATS = VERTICES * STRIDE;
const LIFT = .026;              // above paint (.021) and repairs (.012)
const HALF_WIDTH = .105;        // ~210 mm tread
const RUT_HALF_WIDTH = .165;    // tread plus the berms it pushes up
const RUT_REACH = 8.2;          // beyond this the bank blends into terrain

export function scrub(wheel) {
  if (!wheel.contact || wheel.surface === 'snow' || (wheel.wet ?? 0) > .2) return 0;
  if (Math.abs(wheel.offset) > ROAD_HALF_WIDTH - .05) return 0;
  // Thresholds sit just under the tyre model's peaks: a tidy line leaves
  // faint launch and braking marks, a slide leaves black ones.
  const slide = Math.max(0, Math.abs(wheel.slipAngle || 0) - .045) * 7;
  const spin = Math.max(0, Math.abs(wheel.slipRatio || 0) - .09) * 3.5;
  return Math.min(1, (slide + spin) * Math.min(1.3, Math.max(0, wheel.load || 0)));
}

export class TyreMarks {
  constructor(renderer) {
    this.renderer = renderer;
    this.mesh = renderer?.dynamicMesh ? renderer.dynamicMesh(SEGMENTS * SEGMENT_FLOATS) : null;
    this.data = new Float32Array(SEGMENTS * SEGMENT_FLOATS);
    this.clear();
  }

  clear(time = 0) {
    this.written = 0;
    this.dirtyFrom = Infinity;
    this.dirtyTo = -1;
    this.trail = [null, null, null, null];
    this.tick = Math.floor(time * REPLAY_HZ + .0001);
    this.lo = [Infinity, Infinity, Infinity];
    this.hi = [-Infinity, -Infinity, -Infinity];
    if (this.mesh) this.mesh.count = 0;
  }

  // Live: one call per recorded tick. Replay: pass the tape to fill every tick.
  update(pose, time, tape) {
    const nextTick = Math.floor(time * REPLAY_HZ + .0001);
    if (tape) {
      for (let tick = this.tick + 1; tick <= nextTick; tick++) this.lay(tape.at(tick / REPLAY_HZ));
    } else if (nextTick > this.tick) {
      if (nextTick - this.tick > 2) this.trail.fill(null);
      this.lay(pose);
    }
    this.tick = Math.max(this.tick, nextTick);
  }

  // The car was moved (recovery): keep the marks, start new trails.
  lift() {
    this.trail.fill(null);
  }

  seek(tape, time) {
    this.clear(0);
    this.tick = -1;
    this.update(null, time, tape);
  }

  lay(pose) {
    if (!pose?.wheels) return;
    pose.wheels.forEach((wheel, index) => {
      const snow = wheel.contact && wheel.surface === 'snow' && Math.abs(wheel.offset) < RUT_REACH;
      const strength = snow ? Math.min(1, .55 + .45 * Math.max(0, wheel.load || 0)) : scrub(wheel);
      const point = { s: wheel.s, offset: wheel.offset, strength, snow };
      const last = this.trail[index];
      const onAsphalt = wheel.contact && wheel.surface !== 'snow';
      if (last && (onAsphalt || snow) && last.snow === snow && Math.abs(point.s - last.s) < 3 &&
          Math.max(last.strength, point.strength) > .02) {
        this.segment(last, point);
      }
      this.trail[index] = onAsphalt || snow ? point : null;
    });
  }

  segment(a, b) {
    const ds = b.s - a.s, dl = b.offset - a.offset;
    const length = Math.hypot(ds, dl);
    if (length < .01) return;
    // Across the travel direction in road space.
    const across = [-dl / length, ds / length];
    const half = a.snow ? RUT_HALF_WIDTH : HALF_WIDTH;
    const at = (p, side) => {
      const s = p.s + across[0] * side * half, offset = p.offset + across[1] * side * half;
      return roadPoint(sample(s), offset, LIFT + (a.snow ? shoulderLift(s, offset) : 0));
    };
    const [a0, b0, b1, a1] = [at(a, -1), at(b, -1), at(b, 1), at(a, 1)];
    const e1 = [b0[0] - a0[0], b0[1] - a0[1], b0[2] - a0[2]];
    const e2 = [a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]];
    let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const size = Math.hypot(...n) || 1;
    n = n.map(v => v / size * Math.sign(n[1] || 1));
    // Colour = (position across the tread 0..1, stage distance, snow rut 0/1, opacity);
    // the MARK shader turns these into rubber streaks or a compacted rut with berms.
    const opacity = strength => (a.snow ? .9 : .7) * Math.sqrt(Math.min(1, strength));
    let cursor = (this.written % SEGMENTS) * SEGMENT_FLOATS;
    const d = this.data;
    for (const [point, side, p] of [[a0, 0, a], [b0, 0, b], [b1, 1, b], [a0, 0, a], [b1, 1, b], [a1, 1, a]]) {
      d[cursor++] = point[0]; d[cursor++] = point[1]; d[cursor++] = point[2];
      d[cursor++] = n[0]; d[cursor++] = n[1]; d[cursor++] = n[2];
      d[cursor++] = side; d[cursor++] = p.s; d[cursor++] = a.snow ? 1 : 0; d[cursor++] = opacity(p.strength);
      d[cursor++] = MAT.MARK;
      for (let axis = 0; axis < 3; axis++) {
        this.lo[axis] = Math.min(this.lo[axis], point[axis]);
        this.hi[axis] = Math.max(this.hi[axis], point[axis]);
      }
    }
    const slot = this.written % SEGMENTS;
    this.dirtyFrom = Math.min(this.dirtyFrom, slot);
    this.dirtyTo = Math.max(this.dirtyTo, slot);
    this.written++;
  }

  flush() {
    if (!this.mesh || this.dirtyTo < 0) return;
    const from = this.dirtyFrom * SEGMENT_FLOATS;
    const count = (this.dirtyTo + 1) * SEGMENT_FLOATS - from;
    this.renderer.writeDynamic(this.mesh, this.data, from, count);
    this.dirtyFrom = Infinity;
    this.dirtyTo = -1;
    this.mesh.count = Math.min(this.written, SEGMENTS) * VERTICES;
    this.mesh.center = this.lo.map((v, i) => (v + this.hi[i]) / 2);
    this.mesh.halfSize = this.lo.map((v, i) => (this.hi[i] - v) / 2);
    this.mesh.radius = Math.hypot(...this.mesh.halfSize);
  }

  drawables() {
    this.flush();
    return this.mesh && this.mesh.count ? [{ mesh: this.mesh, transparent: true }] : [];
  }

  stats() {
    return { segments: Math.min(this.written, SEGMENTS), laid: this.written };
  }
}
