// Generated impulse responses for the two acoustic spaces of the stage (no recordings).
//
// valley:  the open pass. Sound returns from rock faces hundreds of metres away as a few
//          discrete, smeared echoes. Each echo's delay is its path length / c; spherical
//          spreading sets its level, rock scatter smears it over tens of milliseconds, and air
//          absorption (ISO 9613-1, cold dry air) dulls it more the farther it travelled.
// gallery: the avalanche gallery, a concrete box open to the valley through its columns.
//          Dense diffuse decay with a wall-ceiling flutter; highs decay faster than lows.
// Both are pure functions of a seed, so they are identical every run.

const SOUND = 331; // m/s near -1 C

function generator(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

// Approximate air absorption in dB per 100 m at about -2 C, 60 % RH (from ISO 9613-1 tables).
function airLoss(frequency) {
  const k = frequency / 1000;
  return .04 * k + .5 * k * k / (1 + .25 * k);
}

// One-pole low-pass whose cutoff gives about the absorption loss of a path at 4 kHz.
function pathCutoff(distance) {
  let cutoff = 16000;
  while (cutoff > 600 && airLoss(cutoff) * distance / 100 > 3) cutoff *= .93;
  return cutoff;
}

export const SPACES = {
  // Rock faces: [path length (m), bearing (-1 left .. 1 right), reflectivity]
  valley: { seconds: 3.2, seed: 0x51f0, faces: [
    [62, -.7, .55], [118, .6, .5], [176, -.2, .45], [241, .85, .42], [318, -.9, .5],
    [402, .3, .38], [488, -.55, .34], [605, .7, .3], [742, -.15, .27], [930, .45, .22],
  ] },
  gallery: { seconds: 1.6, seed: 0x6a11, rt60: .95, flutter: 5.4 * 2 / SOUND },
};

export function impulse(kind, rate) {
  const space = SPACES[kind];
  const length = Math.ceil(space.seconds * rate);
  const left = new Float32Array(length), right = new Float32Array(length);
  const random = generator(space.seed);
  const noise = () => random() * 2 - 1;
  if (kind === 'valley') {
    for (const [distance, bearing, reflectivity] of space.faces) {
      const start = Math.round(distance / SOUND * rate);
      const smear = Math.round((.012 + distance / 30000) * rate);  // rough rock scatters the wavefront
      const level = reflectivity * 18 / distance;                    // spreading relative to 18 m
      const a = Math.exp(-2 * Math.PI * pathCutoff(distance) / rate);
      let lowL = 0, lowR = 0;
      const gainL = Math.sqrt((1 - bearing) / 2), gainR = Math.sqrt((1 + bearing) / 2);
      for (let i = 0; i < smear * 4 && start + i < length; i++) {
        const envelope = (i < smear * .15 ? i / (smear * .15) : Math.exp(-(i - smear * .15) / smear)) * level;
        lowL = noise() * envelope * (1 - a) + lowL * a;
        lowR = noise() * envelope * (1 - a) + lowR * a;
        left[start + i] += lowL * gainL * 3;
        right[start + i] += lowR * gainR * 3;
      }
    }
  } else {
    const decay = 6.91 / space.rt60;      // amplitude e-folding for 60 dB over rt60
    const flutter = Math.round(space.flutter * rate);
    let lowL = 0, lowR = 0;
    for (let i = 0; i < length; i++) {
      const t = i / rate;
      // High frequencies decay about twice as fast: the low-pass closes as the tail ages.
      const cutoff = 7000 * Math.exp(-t * 6) + 500;
      const a = Math.exp(-2 * Math.PI * cutoff / rate);
      const onset = Math.min(1, t / .006);
      const comb = 1 + .55 * Math.exp(-t * 9) * (i % flutter < flutter * .18 ? 1 : -.2);
      const envelope = Math.exp(-decay * t) * onset * comb * .6;
      lowL = noise() * envelope * (1 - a) + lowL * a;
      lowR = noise() * envelope * (1 - a) + lowR * a;
      left[i] = lowL * 2.4;
      right[i] = lowR * 2.4;
    }
  }
  return [left, right];
}

export function impulseBuffer(context, kind) {
  const [left, right] = impulse(kind, context.sampleRate);
  const buffer = context.createBuffer(2, left.length, context.sampleRate);
  buffer.getChannelData(0).set(left);
  buffer.getChannelData(1).set(right);
  return buffer;
}
