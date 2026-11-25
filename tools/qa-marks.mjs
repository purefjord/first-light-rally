// Where would the car scrub rubber? Runs the fixed-step QA lines and reports
// per-wheel slip statistics and the stretches where marks.js would lay marks.
import { COURSE_LENGTH, sample } from '../src/course.js';
import { STEP, createCar, stepCar } from '../src/physics.js';
import { drive } from './qa-driver.mjs';
import { scrub } from '../src/marks.js';

for (const line of process.argv.slice(2).length ? process.argv.slice(2) : ['dry', 'wide']) {
  const car = createCar(-5);
  let input;
  const angles = [], ratios = [];
  const spans = [];
  let open = null, laid = 0;
  for (let i = 0; i < 240 / STEP && car.s < COURSE_LENGTH; i++) {
    input = drive(car, line, sample);
    stepCar(car, input, STEP);
    if (i % 2) continue;
    let tick = 0;
    for (const wheel of car.wheels) {
      if (!wheel.contact) continue;
      angles.push(Math.abs(wheel.slipAngle)); ratios.push(Math.abs(wheel.slipRatio));
      tick = Math.max(tick, scrub(wheel));
    }
    if (tick > .02) { laid++; if (!open) open = { from: car.s, peak: 0 }; open.peak = Math.max(open.peak, tick); open.to = car.s; }
    else if (open) { spans.push(open); open = null; }
  }
  const q = (a, p) => a.sort((x, y) => x - y)[Math.floor(a.length * p)];
  console.log(line, { slipAngleP50: q(angles, .5).toFixed(3), p90: q(angles, .9).toFixed(3), p99: q(angles, .99).toFixed(3),
    slipRatioP50: q(ratios, .5).toFixed(3), p90: q(ratios, .9).toFixed(3), p99: q(ratios, .99).toFixed(3), markingTicks: laid });
  console.log(spans.map(s => `${s.from.toFixed(0)}-${s.to.toFixed(0)}@${s.peak.toFixed(2)}`).join(' '));
}
