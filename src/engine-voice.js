// Physically informed engine voice for the Varden's turbocharged inline-4 (AudioWorklet).
// The worklet runs on the audio thread from source text (no files): `engineWorkletSource()`
// stringifies `engineProcessor`, which registers 'rally-engine'.
//
// Model, per sample:
//  - Crank phase integrates rpm. Each cylinder (firing order 1-3-4-2) opens its exhaust
//    valve once per 720 degrees and injects a blowdown pulse into its own header runner.
//    Pulse energy follows charge (load, boost); cycle-to-cycle variation, timing jitter
//    and overrun afterfire are drawn from a seeded generator. Anti-lag (lift at high rpm
//    with the turbo spooled) fires retarded charges into the manifold: irregular bangs.
//  - Exhaust: four runners of unequal length meet at a scattering junction (digital
//    waveguides, Kelly-Lochbaum style), then downpipe -> turbine (two-port that passes a
//    low-passed share and reflects the rest) -> main pipe with an absorptive silencer
//    loss -> open tail end (frequency-dependent negative reflection). The radiated sound
//    is the transmitted wave through a first-order radiation high-pass. Pipe lengths
//    put resonances at fixed frequencies; harmonics swell as rpm sweeps through them.
//    Gas temperature rises with load and moves those resonances, as on a real car.
//  - Intake: suction pulses 360 degrees after each exhaust event through the airbox
//    Helmholtz resonance and runner resonance, plus throttle-body flow noise.
//  - Mechanism: valve-closure clicks (8 per cycle) through a high band.
// Output channel 0 is the tail pipe, channel 1 the engine bay.
// The `scale` parameter time-scales everything (rpm, delays, filters) for Doppler.
//
// References: Baldan, Lachambre, Delle Monache and Boussard, "Physically informed car
// engine sound synthesis for virtual and augmented environments" (IEEE SIVE 2015);
// Smith, "Physical Audio Signal Processing" (digital waveguides, scattering junctions);
// Heywood, "Internal Combustion Engine Fundamentals" (blowdown, cycle variation).

function engineProcessor() {
  const TAU = Math.PI * 2;
  const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);

  class Line {
    constructor(size) { this.buffer = new Float32Array(size); this.size = size; this.index = 0; }
    write(value) { this.buffer[this.index] = value; this.index = this.index + 1 === this.size ? 0 : this.index + 1; }
    read(delay) {
      let position = this.index - delay;
      while (position < 0) position += this.size;
      const whole = Math.floor(position);
      const fraction = position - whole;
      const next = whole + 1 === this.size ? 0 : whole + 1;
      return this.buffer[whole] * (1 - fraction) + this.buffer[next] * fraction;
    }
  }

  // One-pole low-pass with coefficient from cutoff.
  class Pole {
    constructor() { this.y = 0; this.a = 0; }
    set(cutoff, rate) { this.a = Math.exp(-TAU * cutoff / rate); }
    run(x) { this.y = x + (this.y - x) * this.a; return this.y; }
  }

  // RBJ biquad (band-pass, constant 0 dB peak; or high-pass).
  class Biquad {
    constructor() { this.x1 = this.x2 = this.y1 = this.y2 = 0; this.b0 = this.b1 = this.b2 = this.a1 = this.a2 = 0; }
    band(frequency, q, rate) {
      const w = TAU * Math.min(frequency, rate * .45) / rate, alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
      this.b0 = alpha / a0; this.b1 = 0; this.b2 = -alpha / a0; this.a1 = -2 * Math.cos(w) / a0; this.a2 = (1 - alpha) / a0;
    }
    high(frequency, q, rate) {
      const w = TAU * Math.min(frequency, rate * .45) / rate, alpha = Math.sin(w) / (2 * q), cos = Math.cos(w), a0 = 1 + alpha;
      this.b0 = (1 + cos) / 2 / a0; this.b1 = -(1 + cos) / a0; this.b2 = this.b0; this.a1 = -2 * cos / a0; this.a2 = (1 - alpha) / a0;
    }
    run(x) {
      const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
      return y;
    }
  }

  // Exhaust flow of one cylinder: the blowdown spike when the valve cracks open (~70 crank
  // degrees), then the piston's displacement stroke pushing the rest out (~200 degrees).
  // The displacement hump carries most of the firing-frequency energy.
  class Pulse {
    constructor() { this.age = 1e9; this.length = 1; this.amount = 0; this.rough = 0; this.push = 0; }
    fire(length, amount, rough, push = .25) {
      this.age = 0; this.length = length; this.amount = amount; this.rough = rough; this.push = push;
    }
    run(noise) {
      if (this.age > this.length * 4) return 0;
      const x = this.age++ / this.length;
      const spike = x < .3 ? Math.sin(Math.PI * x / .6) ** 2 : Math.exp(-(x - .3) * 1.7);
      const hump = x < 3.1 ? Math.sin(Math.PI * x / 3.1) ** 2 : 0;
      return this.amount * (spike * (1 + this.rough * noise) + this.push * hump);
    }
  }

  const RUNNERS = [.52, .58, .55, .61];   // header runner lengths (m), unequal like a real manifold
  const DOWNPIPE = .72, MAIN = 3.35;      // turbine inlet pipe, turbine -> tail end (m)
  const ORDER = [0, 2, 3, 1];            // firing order 1-3-4-2 -> runner index
  const BREATHING = [1.06, .93, .97, 1.03]; // cylinder-to-cylinder volumetric efficiency spread (half orders)

  class Engine extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: 'rpm', defaultValue: 950, minValue: 0, maxValue: 12000, automationRate: 'k-rate' },
        { name: 'load', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'k-rate' },
        { name: 'boost', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
        { name: 'antilag', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
        { name: 'scale', defaultValue: 1, minValue: .5, maxValue: 2, automationRate: 'k-rate' },
      ];
    }

    constructor() {
      super();
      const rate = sampleRate;
      this.rate = rate;
      this.phase = 0;
      this.seed = 0x9e3779b9;
      this.rpm = 950;
      this.heat = .3;
      const most = Math.ceil(rate * 1.0 / 380) + 8; // longest runner at the coldest, slowest scale
      this.down = RUNNERS.map(() => new Line(most));
      this.up = RUNNERS.map(() => new Line(most));
      this.d1f = new Line(Math.ceil(rate * DOWNPIPE * 2 / 380) + 8);
      this.d1b = new Line(this.d1f.size);
      this.d2f = new Line(Math.ceil(rate * MAIN * 2 / 300) + 8);
      this.d2b = new Line(this.d2f.size);
      this.pulses = RUNNERS.map(() => new Pulse());
      this.suction = RUNNERS.map(() => new Pulse());
      this.valveLoss = RUNNERS.map(() => new Pole());
      this.turbine = new Pole();
      this.silencer = new Pole();
      this.tail = new Pole();
      this.radiation = new Pole();
      this.flow = new Pole();
      this.airbox = new Biquad();
      this.runner = new Biquad();
      this.throat = new Biquad();
      this.head = [new Biquad(), new Biquad()];
      this.tick = 0;
      this.events = [];
      for (let k = 0; k < 4; k++) {
        this.events.push({ at: k / 4 + .03, kind: 0, cylinder: ORDER[k] });       // exhaust valve opens
        this.events.push({ at: (k / 4 + .53) % 1, kind: 1, cylinder: ORDER[k] }); // intake suction
        this.events.push({ at: (k / 4 + .21) % 1, kind: 2, cylinder: ORDER[k] }); // exhaust valve seats
        this.events.push({ at: (k / 4 + .66) % 1, kind: 2, cylinder: ORDER[k] }); // intake valve seats
      }
    }

    random() {
      let x = this.seed;
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      this.seed = x >>> 0;
      return this.seed / 4294967296;
    }

    gauss() { return (this.random() + this.random() + this.random() + this.random() - 2) * 1.732; }

    process(inputs, outputs, parameters) {
      const output = outputs[0];
      const tailOut = output[0], bayOut = output[1] ?? output[0];
      const rate = this.rate;
      const scale = parameters.scale[0];
      const target = parameters.rpm[0];
      const load = parameters.load[0];
      const boost = parameters.boost[0];
      const antilag = parameters.antilag[0];
      const drive = clamp(load);
      const overrun = clamp(-load);
      this.heat += (clamp(.25 + .75 * drive + .35 * boost) - this.heat) * (1 - Math.exp(-tailOut.length / rate / 2.5));
      const sound = (410 + 210 * this.heat) * scale;       // speed of sound in the hot gas, m/s
      const sound2 = (330 + 140 * this.heat) * scale;      // cooler downstream
      const runnerDelay = RUNNERS.map(length => Math.max(1, length * rate / sound));
      const d1 = Math.max(1, DOWNPIPE * rate / sound);
      const d2 = Math.max(1, MAIN * rate / sound2);
      const idle = 1 - clamp((this.rpm - 900) / 900);
      const charge = load >= 0 ? .2 + .8 * clamp(.18 + .82 * drive + .55 * boost) : .07 + .05 * idle;
      const variation = .03 + .08 * (1 - drive) + .06 * idle;
      const flowNoise = .07 + .09 * drive;
      for (const pole of this.valveLoss) pole.set(3600 * scale, rate);
      this.turbine.set((800 + 500 * (1 - boost)) * scale, rate); // the turbine smooths pulsation
      this.silencer.set(650 * scale, rate);
      this.tail.set(1700 * scale, rate);
      this.radiation.set(1700 * scale, rate); // monopole radiation: far field ~ d/dt flow below ka = 1
      this.flow.set(2600 * scale, rate);
      this.airbox.band(118 * scale, 3.4, rate);
      this.runner.band((430 + 50 * drive) * scale, 2.2, rate);
      this.throat.band((1900 + this.rpm * .25) * scale, .9, rate);
      this.head[0].band(4300 * scale, 9, rate);
      this.head[1].band(7100 * scale, 12, rate);
      const through = .62 - .16 * boost;                   // turbine transmission
      const start = this.rpm, step = (target - start) / tailOut.length;
      for (let n = 0; n < tailOut.length; n++) {
        this.rpm = start + step * (n + 1);
        const advance = this.rpm / 120 / rate * scale;
        const before = this.phase;
        this.phase += advance;
        const wrapped = this.phase >= 1;
        if (wrapped) this.phase -= 1;
        const blowdown = Math.max(8, .19 / (this.rpm / 60) * rate / scale); // ~70 crank degrees
        for (const event of this.events) {
          const crossed = wrapped ? (event.at > before || event.at <= this.phase) : (event.at > before && event.at <= this.phase);
          if (!crossed) continue;
          if (event.kind === 0) {
            let amount = charge * BREATHING[event.cylinder] * (1 + variation * this.gauss());
            let rough = flowNoise;
            let length = blowdown * (1 + .04 * this.gauss());
            // Afterfire: a short, sharp crack, no louder than a firing pulse under power. (At 2-5x a
            // full charge and 1.9x the blowdown length these were boomy sub-bass thumps that hit the
            // limiter on every lift.)
            const popChance = antilag * .22 + overrun * .012 * clamp((this.rpm - 2600) / 2500);
            if (this.random() < popChance) {
              const strength = antilag > .05 ? 1.1 + .9 * this.random() : .9 + .7 * this.random();
              amount = strength * (.35 + .65 * Math.max(antilag, .4));
              rough = 1.1; length *= 1.15;
            }
            this.pulses[event.cylinder].fire(length, Math.max(0, amount), rough);
          } else if (event.kind === 1) {
            const flow = clamp(.12 + .88 * drive + .4 * boost) * (.4 + .6 * clamp(this.rpm / 6000));
            this.suction[event.cylinder].fire(blowdown * .9, -flow * (1 + .03 * this.gauss()), .3, .8);
          } else {
            this.tick = .55 + .45 * this.random();
          }
        }
        const hiss = this.random() * 2 - 1;
        const noise = this.flow.run(hiss) * 2.2; // valve-flow turbulence is band-limited

        // Exhaust waveguide network.
        let sum = 0;
        const arriving = [];
        for (let r = 0; r < 4; r++) {
          const wave = this.down[r].read(runnerDelay[r]) * .985;
          arriving.push(wave);
          sum += wave;
        }
        const fromDownpipe = this.d1b.read(d1) * .98;
        const pipeAdmittance = 1.7;
        const junction = 2 * (sum + pipeAdmittance * fromDownpipe) / (4 + pipeAdmittance);
        for (let r = 0; r < 4; r++) this.up[r].write(junction - arriving[r]);
        this.d1f.write(junction - fromDownpipe);
        for (let r = 0; r < 4; r++) {
          const back = this.up[r].read(runnerDelay[r]) * .985;
          this.down[r].write(.82 * this.valveLoss[r].run(back) + this.pulses[r].run(noise));
        }
        const atTurbine = this.d1f.read(d1);
        const fromTail = this.d2b.read(d2) * .97;
        this.d1b.write(.34 * atTurbine + .18 * fromTail);
        this.d2f.write(through * this.turbine.run(atTurbine) + .55 * fromTail);
        const atTail = this.d2f.read(d2);
        const absorbed = .74 * this.silencer.run(atTail) + .2 * atTail; // absorptive: highs lose ~13 dB
        const reflected = -.95 * this.tail.run(absorbed); // open end, |R| -> 1 at low ka
        this.d2b.write(reflected);
        const flow = absorbed - reflected;              // volume velocity at the open end ~ p+ - p-
        const tail = (flow - this.radiation.run(flow)) * 4;

        // Intake and mechanism (engine bay).
        let suction = 0;
        for (let r = 0; r < 4; r++) suction += this.suction[r].run(noise);
        const flowHiss = hiss * clamp(.05 + .95 * drive) * (.3 + .7 * clamp(this.rpm / 7000)) * (.6 + .6 * boost);
        // Valve seating: an impulse rings the head's metal modes.
        const strike = this.tick * (.5 + .5 * clamp(this.rpm / 6000));
        this.tick = 0;
        const tick = this.head[0].run(strike) + .6 * this.head[1].run(strike);
        const bay = this.airbox.run(suction) * 1.6 + this.runner.run(suction) * .5 + this.throat.run(flowHiss) * .07 + tick * .16;

        tailOut[n] = tail;
        bayOut[n] = bay * .9;
      }
      return true;
    }
  }

  registerProcessor('rally-engine', Engine);
}

export function engineWorkletSource() {
  return '(' + engineProcessor.toString() + ')();';
}
