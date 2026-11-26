import { VehicleAcoustics } from './acoustics.js';
import { contactWorkletSource } from './contact-voice.js';
import { engineWorkletSource } from './engine-voice.js';
import { impulseBuffer } from './reverb.js';

const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));

function gain(context, output, value = 0) {
  const node = context.createGain();
  node.gain.value = value;
  if (output) node.connect(output);
  return node;
}

function filter(context, type, frequency, output, q = 0.7) {
  const node = context.createBiquadFilter();
  node.type = type;
  node.frequency.value = frequency;
  node.Q.value = q;
  node.connect(output);
  return node;
}

function pan(context, output) {
  if (!context.createStereoPanner) return gain(context, output, 1);
  const node = context.createStereoPanner();
  node.connect(output);
  return node;
}

// Where a sound is: a stereo pan (speakers) or HRTF (headphones: also in front/behind and
// above/below). Sounds feed `input`; only the active panner is connected, so the other costs
// nothing. Positions are in listener space: metres right, up and forward of the camera.
class Spatial {
  constructor(context, output, mode) {
    this.context = context;
    this.output = output;
    this.input = gain(context, null, 1);
    this.stereo = context.createStereoPanner ? context.createStereoPanner() : null;
    this.stereo?.connect(output);
    this.hrtf = null;
    if (context.createPanner) {
      const node = context.createPanner();
      node.panningModel = 'HRTF';
      node.distanceModel = 'linear';
      node.rolloffFactor = 0;      // distance levels come from acoustics.js
      node.refDistance = 1;
      node.maxDistance = 10000;
      // The stereo panner sends a mono source at -3 dB to each side; HRTF at full level, plus ~1 dB
      // from its filters. Trim
      // so switching modes keeps the loudness (cockpit, audio lab: +2.9 LUFS untrimmed).
      node.connect(gain(context, output, .61));
      this.hrtf = node;
    }
    this.mode = null;
    this.setMode(mode);
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.input.disconnect();
    this.input.connect(mode === 'hrtf' && this.hrtf ? this.hrtf : this.stereo ?? this.output);
  }

  place(at, pan, time = .03) {
    const now = this.context.currentTime;
    this.stereo?.pan.setTargetAtTime(pan, now, time);
    if (!this.hrtf || !at) return;
    const [x, y, z] = [at[0], at[1], -at[2]];   // Web Audio's listener faces -z
    if (this.hrtf.positionX) {
      this.hrtf.positionX.setTargetAtTime(x, now, time);
      this.hrtf.positionY.setTargetAtTime(y, now, time);
      this.hrtf.positionZ.setTargetAtTime(z, now, time);
    } else this.hrtf.setPosition?.(x, y, z);
  }

  disconnect() {   // detach from the mix (audio-lab solo renders)
    this.stereo?.disconnect();
    this.hrtf?.disconnect();
  }

  release() {
    this.input.disconnect();
    this.disconnect();
  }
}

function oscillator(context, shape, frequency, output, when = 0) {
  const node = context.createOscillator();
  if (typeof shape === 'string') node.type = shape;
  else node.setPeriodicWave(shape);
  node.frequency.value = frequency;
  node.connect(output);
  node.start(when);
  return node;
}

// Four blowdown pulses per 720 crank degrees. Delays represent pipe reflections
// as fractions of the firing cycle. A second voice models air rushing into the runners.
const engineVoices = {
  power: { phases: [.002, .251, .497, .752], weights: [1, .92, .89, 1.07],
    head: 1, size: 8.6, tail: .24, width: 2.6, pulse: .031, reflected: .36, delay: .059 },
  coast: { phases: [.004, .247, .501, .754], weights: [.80, .57, .77, 1],
    head: .68, size: 5.7, tail: .42, width: 1.8, pulse: .048, reflected: .46, delay: .073 },
  induction: { phases: [.047, .298, .543, .801], weights: [1, .91, .84, .98],
    head: .79, size: 16.0, tail: -.69, width: 4.6, pulse: .060, reflected: -.26, delay: .030 },
  mechanism: { phases: [.116, .368, .613, .873], weights: [.91, 1, 1.07, .87],
    head: .44, size: 26, tail: -.78, width: 10, pulse: .016, reflected: -.47, delay: .041 },
};

function combustion(context, name) {
  const voice = engineVoices[name];
  const real = new Float32Array(97);
  const imaginary = new Float32Array(real.length);
  for (let harmonic = 1; harmonic < real.length; harmonic++) {
    const angle = harmonic * Math.PI * 2;
    const pressure = voice.head / (1 + (harmonic / voice.size) ** 1.42);
    const tail = voice.tail / (1 + (harmonic / voice.width) ** 2);
    const reflected = voice.reflected * pressure / (1 + (harmonic / 28) ** 1.7);
    for (let cylinder = 0; cylinder < 4; cylinder++) {
      const phase = angle * voice.phases[cylinder] + Math.atan(harmonic / 9);
      const trailing = phase + angle * voice.pulse;
      const reflection = phase + angle * voice.delay;
      real[harmonic] += voice.weights[cylinder] *
        (pressure * Math.cos(phase) + tail * Math.cos(trailing) + reflected * Math.cos(reflection));
      imaginary[harmonic] -= voice.weights[cylinder] *
        (pressure * Math.sin(phase) + tail * Math.sin(trailing) + reflected * Math.sin(reflection));
    }
  }
  return context.createPeriodicWave(real, imaginary);
}

function makeNoise(context) {
  const length = 131072;
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const samples = buffer.getChannelData(0);
  let seed = 64553;
  let low = 0;
  for (let index = 0; index < samples.length; index++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const white = seed / 2147483648 - 1;
    low = low * 0.85 + white * 0.15;
    samples[index] = white * 0.66 + low;
  }
  for (let index = 0; index < 512; index++) {
    const mix = index / 512;
    const blend = (samples[index] + samples[length - 512 + index]) / 2;
    samples[index] = blend * (1 - mix) + mix * samples[index];
    samples[length - 512 + index] = blend * mix + (1 - mix) * samples[length - 512 + index];
  }
  return buffer;
}

function loopNoise(context, buffer, output, phase) {
  const node = context.createBufferSource();
  node.buffer = buffer;
  node.loop = true;
  node.connect(output);
  node.start(0, buffer.duration * phase);
  return node;
}

function makeTire(context, output, noise, index, mode) {
  const position = new Spatial(context, output, mode);
  const rolling = gain(context, position.input);
  const grains = gain(context, position.input);
  const crush = gain(context, position.input);
  const wet = gain(context, position.input);
  const scrub = gain(context, position.input);
  const contact = gain(context, position.input, 1);   // snow contact worklet channel (contact-voice.js)
  const tread = filter(context, 'bandpass', 280, rolling, .79);
  const grain = filter(context, 'bandpass', 1050, grains, 1.24);
  const crushing = filter(context, 'bandpass', 355, crush, 2.24);
  const water = filter(context, 'highpass', 2150, wet, .62);
  const squeal = filter(context, 'bandpass', 1200, scrub, 5);
  const source = loopNoise(context, noise, tread, (index + .35) / 4);
  source.connect(grain);
  source.connect(crushing);
  source.connect(water);
  source.connect(squeal);
  return { position, rolling, grains, crush, wet, scrub, contact, tread, grain, crushing, water, squeal, source };
}

function makeGallery(context, input, output) {
  return ['wall', 'ceiling', 'portal', 'scatter'].map((name, index) => {
    const position = pan(context, output);
    const level = gain(context, position);
    const dull = filter(context, 'lowpass', 3400, level);
    const delay = context.createDelay(.3);
    delay.delayTime.value = [.019, .027, .042, .078][index];
    input.connect(delay);
    delay.connect(dull);
    if (name === 'scatter') {
      const feedback = gain(context, delay, .23);
      dull.connect(feedback);
    }
    return { name, position, level, dull, delay };
  });
}

export const audioBursts = {
  shift: { cut: 1140, end: 490, q: 1.31, duration: .058, hit: .003, offset: .17 },
  engage: { cut: 530, end: 155, q: 1.59, duration: .105, hit: .005, offset: .25 },
  crack: { cut: 640, end: 160, q: .79, duration: .10, hit: .0015, offset: .37 },
  water: { cut: 2760, end: 1930, q: .77, duration: .061, hit: .007, offset: .31 },
  bump: { cut: 173, end: 82, q: 1.55, duration: .141, hit: .004, offset: .42 },
  joint: { cut: 750, end: 132, q: 1.54, duration: .085, hit: .0021, offset: .53 },
  snow: { cut: 545, end: 213, q: .89, duration: .148, hit: .012, offset: .67 },
  lash: { cut: 482, end: 129, q: 2.01, duration: .105, hit: .0037, offset: .82 },
  pad: { cut: 1120, end: 590, q: .81, duration: .066, hit: .008, offset: .21 },
  grate: { cut: 2060, end: 420, q: 2.28, duration: .071, hit: .0019, offset: .92 },
  impact: { cut: 300, end: 68, q: .82, duration: .27, hit: .0018, offset: .12 },   // body into a barrier
};

export class RallyAudio {
  constructor() {
    this.muted = false;
    this.volume = 1;
    this.motion = new VehicleAcoustics();
    this.physicalEngine = true;
    this.ready = Promise.resolve(false);
  }

  // An OfflineAudioContext may be passed in (tools/audio-lab.py renders recorded runs).
  createGraph(offline) {
    if (this.context) return true;
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!offline && !Context) return false;
    const context = offline || new Context({ latencyHint: 'interactive' });
    this.offline = Boolean(offline);
    const master = gain(context, context.destination, this.muted ? 0 : .86 * this.volume);
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -11;
    limiter.knee.value = 7;
    limiter.ratio.value = 5;
    limiter.attack.value = .005;
    limiter.release.value = .095;
    limiter.connect(master);

    const stage = gain(context, limiter);
    const spatial = this.spatial ?? 'stereo';
    const tailPan = new Spatial(context, stage, spatial);
    const tailLevel = gain(context, tailPan.input);
    const shell = filter(context, 'lowpass', 5100, tailLevel);
    const chest = filter(context, 'peaking', 148, shell, .83);
    const motor = filter(context, 'highpass', 24, chest);
    const pipeGain = gain(context, chest);
    const pipe = context.createDelay(.015);
    pipe.delayTime.value = .0039;
    motor.connect(pipe);
    pipe.connect(filter(context, 'lowpass', 1480, pipeGain, .68));
    const gallery = makeGallery(context, motor, stage);
    // Late sound from the surroundings, fed before distance attenuation so a far car
    // still excites the valley: generated rock-face echoes outside, a diffuse tail inside.
    const spaces = ['valley', 'gallery'].map(kind => {
      const send = gain(context, null);
      const room = context.createConvolver();
      room.normalize = false;
      room.buffer = impulseBuffer(context, kind);
      shell.connect(send);
      send.connect(room);
      room.connect(stage);
      return { kind, send, room };
    });
    const exhaust = gain(context, motor, 1.8);
    const powerGain = gain(context, motor);
    const coastGain = gain(context, motor);

    const bayPan = new Spatial(context, stage, spatial);
    const bayLevel = gain(context, bayPan.input);
    const intake = gain(context, bayLevel, 1.6);
    const runnerGain = gain(context, bayLevel);
    const runner = filter(context, 'bandpass', 590, runnerGain, .86);
    const valveLevel = gain(context, bayLevel);
    const valveFilter = filter(context, 'highpass', 875, valveLevel, .79);
    const turboGain = gain(context, bayLevel);
    const twinGain = gain(context, turboGain, .10);
    const engineStart = context.currentTime + .024;
    const power = oscillator(context, combustion(context, 'power'), 9, powerGain, engineStart);
    const coast = oscillator(context, combustion(context, 'coast'), 9, coastGain, engineStart);
    const induction = oscillator(context, combustion(context, 'induction'), 9, runner, engineStart);
    const valves = oscillator(context, combustion(context, 'mechanism'), 9, valveFilter, engineStart);
    const turbine = oscillator(context, 'sine', 610, turboGain, engineStart);
    const blades = oscillator(context, 'sine', 3660, twinGain, engineStart);
    const gearGain = gain(context, bayLevel);
    const gearMesh = oscillator(context, 'triangle', 312, gearGain, engineStart);
    const diffGain = gain(context, bayLevel);
    const differential = oscillator(context, 'triangle', 166, diffGain, engineStart);

    const noise = makeNoise(context);
    const airGain = gain(context, bayLevel);
    const airFilter = filter(context, 'bandpass', 2110, airGain, 1.13);
    const air = loopNoise(context, noise, airFilter, .33);
    const absGain = gain(context, bayLevel);
    const absFilter = filter(context, 'bandpass', 291, absGain, 2.6);
    loopNoise(context, noise, absFilter, .16);
    const windPan = pan(context, stage);
    const windGain = gain(context, windPan);
    const wind = filter(context, 'lowpass', 640, windGain);
    loopNoise(context, noise, filter(context, 'highpass', 87, wind), .78);
    const tires = Array.from({ length: 4 }, (_, index) => makeTire(context, stage, noise, index, spatial));

    Object.assign(this, {
      context, master, limiter, stage, tailPan, tailLevel, shell, chest, motor, pipeGain, gallery,
      powerGain, coastGain, power, coast, bayPan, bayLevel, runnerGain, runner, induction, valves,
      valveLevel, turbine, blades, turboGain, gearGain, gearMesh, diffGain, differential,
      noise, airGain, airFilter, air, absGain, windGain, windPan, wind, tires, exhaust, intake, spaces,
    });
    if (this.physicalEngine) this.ready = this.attachEngine(context);
    return true;
  }

  // Swap the periodic-wave engine for the waveguide worklet once its module loads.
  // Without AudioWorklet support the periodic voices simply keep playing.
  async attachEngine(context) {
    if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      this.engineError = 'AudioWorklet unavailable';
      return false;
    }
    try {
      // Both processors (engine voice, snow contact) load as one module.
      const source = engineWorkletSource() + '\n' + contactWorkletSource();
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      try {
        await context.audioWorklet.addModule(url);
      } catch {
        // A file:// page has an opaque origin, so its blob: URLs cannot load modules.
        // The same generated source as a text URL can.
        await context.audioWorklet.addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(source));
      } finally {
        URL.revokeObjectURL(url);
      }
      const node = new AudioWorkletNode(context, 'rally-engine', { numberOfInputs: 0, outputChannelCount: [2] });
      const split = context.createChannelSplitter(2);
      node.connect(split);
      split.connect(this.exhaust, 0);
      split.connect(this.intake, 1);
      for (const voice of [this.power, this.coast, this.induction, this.valves]) {
        voice.stop();
        voice.disconnect();
      }
      this.engine = node;
      const contact = new AudioWorkletNode(context, 'rally-contact', { numberOfInputs: 0, outputChannelCount: [4] });
      const wheels = context.createChannelSplitter(4);
      contact.connect(wheels);
      this.tires.forEach((tire, index) => wheels.connect(tire.contact, index));
      this.contact = contact;
      return true;
    } catch (error) {
      this.engineError = String(error);
      return false;
    }
  }

  unlock() {
    try {
      if (this.createGraph() && this.context.state !== 'running') {
        this.context.resume().catch(() => {});
      }
    } catch {
      // A missing audio device still allows driving and watching replay.
    }
  }

  setMuted(muted) {
    this.muted = muted;
    this.refreshVolume();
  }

  setVolume(volume) {
    if (Number.isFinite(volume)) this.volume = clamp(volume);
    this.refreshVolume();
  }

  refreshVolume() {
    this.master?.gain.setTargetAtTime(this.muted ? 0 : .86 * this.volume, this.context.currentTime, .035);
  }

  captureStream() {
    try {
      if (!this.createGraph() || !this.context.createMediaStreamDestination) return null;
      if (!this.capture) {
        this.capture = this.context.createMediaStreamDestination();
        this.master.connect(this.capture);
      }
      return this.capture.stream;
    } catch {
      return null;
    }
  }

  update(car, camera, dt, options = {}) {
    if (!this.context || (this.context.state !== 'running' && !this.offline)) return;
    const now = this.context.currentTime;
    const set = (parameter, value, time = .045) => parameter?.setTargetAtTime(value, now, time);
    const active = car && options.enabled !== false;
    set(this.stage.gain, active ? 1 : 0, .032);
    if (!active) {
      this.motion.reset();
      return;
    }

    const mix = this.motion.sample(car, camera, dt, now, options);
    const { bay, tail, drive } = mix;
    if (this.engine) {
      const voice = this.engine.parameters;
      set(voice.get('rpm'), mix.rpm, .017);
      set(voice.get('load'), mix.load, .03);
      set(voice.get('boost'), mix.boost, .05);
      set(voice.get('antilag'), mix.antilag, .02);
      set(voice.get('scale'), mix.doppler, .03);
    }
    set(this.power.frequency, mix.crank, .017);
    set(this.coast.frequency, mix.crank, .017);
    set(this.powerGain.gain, mix.power, .018);
    set(this.coastGain.gain, mix.coast, .032);
    set(this.tailLevel.gain, tail.volume, .027);
    this.tailPan.place(tail.at, tail.pan, .027);
    set(this.shell.frequency, tail.shell, .064);
    set(this.chest.gain, tail.chest, .082);
    set(this.pipeGain.gain, tail.pipe, .074);

    set(this.bayLevel.gain, bay.volume, .027);
    this.bayPan.place(bay.at, bay.pan, .033);
    set(this.runnerGain.gain, bay.induction, .027);
    set(this.runner.frequency, bay.runner, .06);
    set(this.induction.frequency, mix.bayCrank, .017);
    set(this.valves.frequency, mix.bayCrank, .017);
    set(this.valveLevel.gain, bay.valves, .044);
    set(this.turbine.frequency, bay.shaft, .043);
    set(this.blades.frequency, Math.min(this.context.sampleRate * .42, bay.blade), .051);
    set(this.turboGain.gain, bay.turbo, .04);
    set(this.airFilter.frequency, bay.airCut, .05);
    set(this.airGain.gain, bay.breeze, .039);
    set(this.air.playbackRate, .81 + bay.shaft / 2700);
    set(this.gearMesh.frequency, drive.mesh, .033);
    set(this.gearGain.gain, drive.meshGain, .024);
    set(this.differential.frequency, drive.diff, .026);
    set(this.diffGain.gain, drive.diffGain, .03);
    set(this.absGain.gain, drive.abs, .024);
    set(this.wind.frequency, mix.turbulence.cutoff, .1);
    set(this.windGain.gain, mix.turbulence.level, .095);
    set(this.windPan.pan, mix.turbulence.pan, .082);

    for (const space of this.spaces) {
      const level = this.reverb === false ? 0 : space.kind === 'gallery' ? mix.reverb.gallery : mix.reverb.valley;
      set(space.send.gain, level, .25);
    }
    for (const tap of this.gallery) {
      const echo = mix.gallery[tap.name];
      set(tap.level.gain, echo?.gain ?? 0, .072);
      if (echo?.gain > .001) {
        set(tap.position.pan, echo.pan, .076);
        set(tap.dull.frequency, echo.cutoff, .079);
        set(tap.delay.delayTime, echo.delay, .11);
      }
    }
    for (let index = 0; index < this.tires.length; index++) {
      const tire = this.tires[index];
      const wheel = mix.tires[index];
      if (!wheel) continue;
      tire.position.place(wheel.at, wheel.pan, .028);
      set(tire.source.playbackRate, wheel.playRate, .024);
      set(tire.tread.frequency, wheel.lowCut);
      set(tire.grain.frequency, wheel.grainCut);
      set(tire.crushing.frequency, wheel.crushCut);
      set(tire.water.frequency, wheel.waterCut);
      set(tire.squeal.frequency, wheel.scrubCut);
      set(tire.squeal.Q, wheel.scrubQ, .056);
      // With the physical snow contact running, the old filtered-noise snow colouring steps back.
      const legacy = this.contact && wheel.surface === 'snow' ? .35 : 1;
      set(tire.rolling.gain, wheel.low * legacy, .035);
      set(tire.grains.gain, wheel.grainNoise * legacy, .038);
      set(tire.crush.gain, wheel.crush * legacy, .038);
      if (this.contact) {
        const voice = this.contact.parameters;
        set(voice.get('c' + index), wheel.snowCrunch, .03);
        set(voice.get('s' + index), wheel.snowSpray, .03);
        set(voice.get('r' + index), wheel.snowRumble, .03);
        set(voice.get('v' + index), wheel.treadSpeed, .05);
      }
      set(tire.wet.gain, wheel.water, wheel.water > 0 ? .013 : .058);
      set(tire.scrub.gain, wheel.scrub, .025);
    }

    for (const event of mix.events) {
      if (event.antilag && this.engine) continue;
      if (event.kind === 'lift') this.lift(now, event.amount, event.pitch);
      else this.transient(now + (event.delay ?? 0), event);
    }
  }

  transient(now, event) {
    if (event.amount < .001) return;
    const context = this.context;
    const shape = audioBursts[event.kind];
    // A sound with its own place (a barrier hit at that corner) gets a panner of its own.
    const own = event.at ? new Spatial(context, this.stage, this.spatial ?? 'stereo') : null;
    own?.place(event.at, event.pan ?? 0, .001);
    const output = own ? own.input : event.wheel !== undefined ? this.tires[event.wheel].position.input
      : event.kind === 'crack' ? this.motor : this.bayPan.input;
    const level = gain(context, output);
    const texture = filter(context, 'bandpass', shape.cut * event.pitch, level, shape.q);
    const source = context.createBufferSource();
    source.buffer = this.noise;
    source.connect(texture);
    level.gain.setValueAtTime(.0001, now);
    level.gain.linearRampToValueAtTime(event.amount, now + shape.hit);
    level.gain.exponentialRampToValueAtTime(.0001, now + shape.duration);
    texture.frequency.exponentialRampToValueAtTime(shape.end * event.pitch, now + shape.duration);
    source.start(now, shape.offset, shape.duration);
    source.onended = () => { texture.disconnect(); level.disconnect(); own?.release(); };
  }

  // 'stereo' (speakers) or 'hrtf' (headphones).
  setSpatial(mode) {
    this.spatial = mode === 'hrtf' ? 'hrtf' : 'stereo';
    if (!this.tailPan) return;
    for (const node of [this.tailPan, this.bayPan, ...this.tires.map(tire => tire.position)]) node.setMode(this.spatial);
  }

  lift(now, magnitude, doppler) {
    if (magnitude < .002) return;
    const context = this.context;
    const air = gain(context, this.bayPan.input);
    const flutter = gain(context, this.bayPan.input);
    const airFilter = filter(context, 'bandpass', 2570 * doppler, air, .78);
    const throat = filter(context, 'bandpass', 1510 * doppler, flutter, 1.65);
    const source = context.createBufferSource();
    source.buffer = this.noise;
    source.connect(airFilter);
    source.connect(throat);
    const duration = .185;
    air.gain.setValueAtTime(.0001, now);
    air.gain.linearRampToValueAtTime(magnitude * .93, now + .016);
    air.gain.exponentialRampToValueAtTime(.0001, now + .163);
    airFilter.frequency.exponentialRampToValueAtTime(1420 * doppler, now + duration);
    throat.frequency.exponentialRampToValueAtTime(695 * doppler, now + .148);
    const offsets = [.009, .057, .107];
    offsets.forEach((offset, index) => {
      const start = now + offset;
      flutter.gain.setValueAtTime(.0001, start);
      flutter.gain.linearRampToValueAtTime(magnitude * .60 / (1 + index * .87), start + .004);
      flutter.gain.exponentialRampToValueAtTime(.0001, start + .036);
    });
    source.start(now, .052, duration);
    source.onended = () => { airFilter.disconnect(); throat.disconnect(); air.disconnect(); flutter.disconnect(); };
  }

  cue(kind) {
    if (!this.context || this.context.state !== 'running') return;
    const notes = { count: [400], go: [735, 985], finish: [587, 740, 985], sector: [580, 765] }[kind];
    if (!notes) return;
    const context = this.context;
    for (let index = 0; index < notes.length; index++) {
      const time = context.currentTime + index * .068;
      const voice = context.createOscillator();
      voice.type = 'triangle';
      voice.frequency.value = notes[index];
      const envelope = gain(context, this.limiter);
      envelope.gain.setValueAtTime(.0001, time);
      envelope.gain.exponentialRampToValueAtTime(kind === 'sector' ? .08 : .17, time + .008);
      envelope.gain.exponentialRampToValueAtTime(.0001, time + (kind === 'finish' ? .155 : .115));
      voice.connect(envelope);
      voice.start(time);
      voice.stop(time + .17);
      voice.onended = () => envelope.disconnect();
    }
  }
}
