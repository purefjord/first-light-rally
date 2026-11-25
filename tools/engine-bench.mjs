// Runs the engine worklet's DSP in Node (same V8 as Chrome) for fast checks:
//   node tools/engine-bench.mjs              → CPU cost per 128-sample block, stability, DC
//   node tools/engine-bench.mjs --wav OUT.wav --rpm 4500 --load 1 --seconds 3
// The processor source is evaluated with stand-ins for the AudioWorkletGlobalScope.
import { writeFileSync } from 'node:fs';
import { engineWorkletSource } from '../src/engine-voice.js';

export function createEngine(rate = 48000) {
  let Processor;
  const scope = {
    sampleRate: rate,
    AudioWorkletProcessor: class {},
    registerProcessor: (name, type) => { Processor = type; },
  };
  new Function(...Object.keys(scope), engineWorkletSource())(...Object.values(scope));
  const engine = new Processor();
  const defaults = Object.fromEntries(Processor.parameterDescriptors.map(p => [p.name, p.defaultValue]));
  return {
    engine,
    render(seconds, params, block = 128) {
      const total = Math.round(seconds * rate / block);
      const tail = new Float32Array(total * block), bay = new Float32Array(total * block);
      for (let b = 0; b < total; b++) {
        const t = b * block / rate;
        const values = { ...defaults, ...(typeof params === 'function' ? params(t) : params) };
        const parameters = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, new Float32Array([v])]));
        const out = [new Float32Array(block), new Float32Array(block)];
        engine.process([], [out], parameters);
        tail.set(out[0], b * block);
        bay.set(out[1], b * block);
      }
      return { tail, bay, rate };
    },
  };
}

function wav(path, channels, rate) {
  const frames = channels[0].length, data = Buffer.alloc(44 + frames * channels.length * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + frames * channels.length * 2, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(channels.length, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * channels.length * 2, 28);
  data.writeUInt16LE(channels.length * 2, 32); data.writeUInt16LE(16, 34); data.write('data', 36);
  data.writeUInt32LE(frames * channels.length * 2, 40);
  for (let i = 0; i < frames; i++) channels.forEach((channel, c) =>
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, channel[i])) * 32767), 44 + (i * channels.length + c) * 2));
  writeFileSync(path, data);
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/').replace(/^\/?/, '/')}` || process.argv[1]?.endsWith('engine-bench.mjs')) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const lab = createEngine();
  if (args.includes('--wav')) {
    const params = { rpm: +option('--rpm', 4500), load: +option('--load', 1), boost: +option('--boost', 0),
      antilag: +option('--antilag', 0) };
    const { tail, bay, rate } = lab.render(+option('--seconds', 3), params);
    wav(option('--wav'), [tail, bay], rate);
    console.log('wrote', option('--wav'));
  } else {
    // Worst case: full load at the limiter with anti-lag, the busiest event rate.
    const started = process.hrtime.bigint();
    const { tail, bay } = lab.render(10, t => ({ rpm: 900 + 6800 * (t % 5) / 5, load: t < 5 ? 1 : -1, boost: .9, antilag: t < 5 ? 0 : 1 }));
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const blocks = tail.length / 128;
    let peak = 0, mean = 0, finite = true;
    for (const channel of [tail, bay]) for (const v of channel) {
      if (!Number.isFinite(v)) finite = false;
      peak = Math.max(peak, Math.abs(v)); mean += v / channel.length / 2;
    }
    console.log(JSON.stringify({ msPerBlock: +(ms / blocks).toFixed(4), budgetShare: +((ms / blocks) / (128 / 48) ).toFixed(4),
      peak: +peak.toFixed(3), dc: +mean.toFixed(5), finite }));
    if (!finite || peak > 8) process.exit(1);
  }
}
