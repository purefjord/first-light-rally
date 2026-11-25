// Tyre-on-snow contact noise as an AudioWorklet (one output channel per wheel).
//
// Stochastic event synthesis after Cook's PhISEM (Physically Informed Stochastic Event
// Modeling, Computer Music Journal 21:3, 1997; "Real Sound Synthesis for Interactive
// Applications", 2002): a sound made of many small collisions is a Poisson stream of impulses
// with a heavy-tailed size distribution, exciting a few fixed resonances. Three layers:
//   crunch  ice-bond fractures as the tread compacts the snow: 2-6 ms bursts through resonances
//           near 1.1 and 3 kHz (cold snow squeaks), event rate rising with speed;
//   spray   snow flung off the tread drumming on the wheel arch: a dense bright patter plus
//           heavy clumps that thud, both driven by tread speed (wheelspin throws more);
//   rumble  low compaction pressure under the contact patch, swelling with the clumps.
// Parameters per wheel i: c<i> crunch, s<i> spray, r<i> rumble (levels 0..~1), v<i> tread speed m/s.

function contactProcessor() {
  class Resonator {
    constructor(frequency, q, type = 'band') {
      const w = 2 * Math.PI * frequency / sampleRate, alpha = Math.sin(w) / (2 * q), cos = Math.cos(w);
      const a0 = 1 + alpha;
      if (type === 'band') this.b = [alpha / a0, 0, -alpha / a0];
      else if (type === 'low') this.b = [(1 - cos) / 2 / a0, (1 - cos) / a0, (1 - cos) / 2 / a0];
      else this.b = [(1 + cos) / 2 / a0, -(1 + cos) / a0, (1 + cos) / 2 / a0];
      this.a = [-2 * cos / a0, (1 - alpha) / a0];
      this.x1 = this.x2 = this.y1 = this.y2 = 0;
    }
    run(x) {
      const y = this.b[0] * x + this.b[1] * this.x1 + this.b[2] * this.x2 - this.a[0] * this.y1 - this.a[1] * this.y2;
      this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
      return y;
    }
  }

  class Wheel {
    constructor(seed) {
      this.seed = seed >>> 0 || 1;
      this.crunchEnv = 0; this.crunchDecay = .99; this.tone = .5;
      this.patterEnv = 0; this.thudEnv = 0;
      this.squeak = new Resonator(1100, 2.2); this.crack = new Resonator(3000, 1.5);
      this.grit = new Resonator(1800, .7, 'high');
      this.patter = new Resonator(2600, .8); this.thud = new Resonator(320, .9, 'low');
      this.rumble = new Resonator(130, .7, 'low'); this.rumble2 = new Resonator(130, .7, 'low');
    }
    random() {
      let x = this.seed;
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      this.seed = x >>> 0;
      return this.seed / 4294967296;
    }
    noise() { return this.random() * 2 - 1; }
    // Heavy-tailed event size (Pareto, alpha 1.6), capped.
    size() { return Math.min(2.5, .25 / Math.pow(1 - this.random() * .999, 1 / 1.6)); }
    sample(crunch, spray, rumble, speed) {
      let out = 0;
      if (crunch > 1e-4) {
        if (this.random() < (250 + 2600 * Math.min(1, crunch)) / sampleRate) {
          this.crunchEnv = Math.max(this.crunchEnv, this.size());
          this.crunchDecay = Math.exp(-1 / ((.002 + .004 * this.random()) * sampleRate));
          this.tone = this.random();
        }
        this.crunchEnv *= this.crunchDecay;
        const n = this.noise() * this.crunchEnv;
        out += crunch * (this.squeak.run(n) * (1.2 - .7 * this.tone) + this.crack.run(n) * (.5 + .9 * this.tone) + this.grit.run(n) * .25);
      }
      if (spray > 1e-4) {
        const flow = Math.min(1, speed / 30);
        if (this.random() < (600 + 5200 * flow) / sampleRate) this.patterEnv = Math.max(this.patterEnv, this.size() * .5);
        if (this.random() < (4 + 46 * flow * Math.min(1, spray * 2)) / sampleRate) this.thudEnv = Math.max(this.thudEnv, this.size());
        this.patterEnv *= .9975;
        this.thudEnv *= .9993;
        out += spray * (this.patter.run(this.noise() * this.patterEnv) * 1.1 + this.thud.run(this.noise() * this.thudEnv) * 1.0);
      }
      if (rumble > 1e-4) {
        out += rumble * this.rumble2.run(this.rumble.run(this.noise())) * (1.6 + 2.2 * this.thudEnv);
      }
      return out;
    }
  }

  const PARAMS = [];
  for (let i = 0; i < 4; i++) for (const p of ['c', 's', 'r', 'v']) {
    PARAMS.push({ name: p + i, defaultValue: 0, minValue: 0, maxValue: p === 'v' ? 200 : 4, automationRate: 'k-rate' });
  }

  class ContactProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() { return PARAMS; }
    constructor() {
      super();
      this.wheels = [0x9e37, 0x51ed, 0x2c1b, 0x7f4a].map(seed => new Wheel(seed));
    }
    process(inputs, outputs, parameters) {
      const out = outputs[0];
      for (let i = 0; i < 4; i++) {
        const channel = out[i];
        if (!channel) continue;
        const c = parameters['c' + i][0], s = parameters['s' + i][0], r = parameters['r' + i][0], v = parameters['v' + i][0];
        const wheel = this.wheels[i];
        if (c + s + r < 1e-4) { channel.fill(0); continue; }
        // Gentle saturation: a pile-up of clumps compresses like a real arch liner, never clips.
        for (let k = 0; k < channel.length; k++) channel[k] = Math.tanh(wheel.sample(c, s, r, v) * .8) * 1.25;
      }
      return true;
    }
  }
  registerProcessor('rally-contact', ContactProcessor);
}

export function contactWorkletSource() {
  return '(' + contactProcessor.toString() + ')();';
}
