#!/usr/bin/env python3
"""Offline audio lab: render the game's real Web Audio graph from recorded runs and measure it.

    node tools/audio-trace.mjs TRACE.json dry
    uv run --with playwright --with numpy --with scipy --with matplotlib --with pyloudnorm \
        python tools/audio-lab.py TRACE.json OUT_DIR [--view chase|cockpit|trackside] [--sweep] [--start S --seconds N]

Runs src/audio.js inside installed Chrome against an OfflineAudioContext, stepping
RallyAudio.update at 60 Hz with ctx.suspend(), so the render is deterministic and
faster than real time. Writes 16-bit WAVs to audition plus a report:
  - EBU R128 / BS.1770 integrated loudness, short-term range, sample + true peak (4x)
  - clipping, DC offset, click detector (high-pass residual outliers)
  - spectrogram with the firing-order line overlaid
  - order map (angle-domain resampling, the NVH "Campbell" view): which engine orders
    carry the energy at each rpm. An inline-4 four-stroke should be led by order 2.
--sweep renders a synthetic dyno pull (900->7600 rpm at full load, lift, idle).
"""
import argparse
import json
import time
import wave
from pathlib import Path

import numpy as np
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
RATE = 48000
PAGE = """<!doctype html><meta charset=utf-8><script type=module>
import { RallyAudio } from '/src/audio.js';
window.renderTrace = async (trace, options) => {
  const frames = trace.frames, count = frames.length;
  const context = new OfflineAudioContext(2, Math.ceil((count / 60 + .6) * %d), %d);
  const audio = new RallyAudio();
  audio.physicalEngine = !options.legacy;
  audio.setSpatial(options.spatial);
  if (options.dry) audio.reverb = false;
  audio.createGraph(context);
  const engine = (await audio.ready) || audio.engineError || false;
  if (options.solo === 'engine') {
    // Keep only the engine voices (exhaust, intake, turbo); cut tyres, wind and driveline.
    for (const node of [...audio.tires.map(tire => tire.position), audio.windPan, audio.gearGain,
      audio.diffGain, audio.absGain]) node.disconnect();
  }
  if (options.solo === 'tires') {
    for (const node of [audio.tailPan, audio.bayPan, audio.windPan]) node.disconnect();
    for (const space of audio.spaces) space.room.disconnect();
  }
  // Cockpit: the driver's eye (left seat), looking along the car.
  const seat = frame => {
    const s = Math.sin(frame.heading), c = Math.cos(frame.heading);
    return { eye: [frame.x - .36 * c - .3 * s, frame.y + .65, frame.z + .36 * s - .3 * c],
      rightX: c, rightZ: -s, forwardX: s, forwardY: 0, forwardZ: c };
  };
  const listener = frame => options.view === 'trackside'
    ? { eye: options.post, rightX: options.right[0], rightZ: options.right[1] }
    : options.view === 'cockpit' ? seat(frame) : { eye: frame.eye, rightX: frame.rightX, rightZ: frame.rightZ };
  const settings = { trackside: options.view === 'trackside', cockpit: options.view === 'cockpit' };
  const quantum = 128 / context.sampleRate;
  let previous = -1;
  frames.forEach((frame, index) => {
    const at = Math.ceil(index / 60 / quantum) * quantum;
    if (at <= previous) return;
    previous = at;
    const run = () => { audio.update(frame, listener(frame), 1 / 60, settings); context.resume(); };
    if (index === 0) audio.update(frame, listener(frame), 1 / 60, settings);
    else context.suspend(at).then(run);
  });
  const started = performance.now();
  const buffer = await context.startRendering();
  const seconds = (performance.now() - started) / 1000;
  const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
  const interleaved = new Float32Array(left.length * 2);
  for (let i = 0; i < left.length; i++) { interleaved[2 * i] = left[i]; interleaved[2 * i + 1] = right[i]; }
  await fetch('/upload', { method: 'POST', body: interleaved.buffer });
  return { seconds, duration: buffer.duration, engine };
};
window.ready = true;
</script>""" % (RATE, RATE)


def sweep_trace(base):
    """Synthetic dyno pull from a mid-stage frame: 3rd gear, rpm ramp, lift, idle."""
    frames = []
    seed = next(f for f in base["frames"] if f["speed"] > 15 and f["gear"] == 3)
    for i in range(int(20 * 60)):
        t = i / 60
        f = json.loads(json.dumps(seed))
        if t < 12:
            rpm, throttle = 900 + (7600 - 900) * t / 12, 1.0
        elif t < 16:
            rpm, throttle = 7600 - (7600 - 2400) * (t - 12) / 4, 0.0
        else:
            rpm, throttle = 2400 - (2400 - 950) * min(1, (t - 16) / 1.5), 0.0
        f.update(rpm=rpm, throttle=throttle, load=throttle if throttle else -0.6,
                 boost=throttle * min(1, max(0, (rpm - 1900) / 3600)), brake=0, gear=3, shift=False,
                 speed=rpm / 7600 * 38 if t < 16 else rpm / 7600 * 38 * max(0, 1 - (t - 16) / 3))
        f["forwardSpeed"] = f["speed"]
        h = f["heading"]
        f["vx"], f["vz"] = np.sin(h) * f["speed"], np.cos(h) * f["speed"]
        f["x"] = seed["x"] + np.sin(h) * 0  # stationary on the dyno: no position change
        for w in f["wheels"]:
            w["angularVelocity"] = f["speed"] / 0.31
        frames.append(f)
    return {"line": "sweep", "rate": 60, "frames": frames}


def render(trace, options):
    upload = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", args=["--autoplay-policy=no-user-gesture-required"])
        page = browser.new_page()

        def handle(route):
            url = route.request.url.split("localhost:4199", 1)[1].split("?")[0]
            if url == "/":
                return route.fulfill(body=PAGE, content_type="text/html")
            if url == "/upload":
                upload["data"] = route.request.post_data_buffer
                return route.fulfill(body="ok")
            path = (ROOT / url.lstrip("/")).resolve()
            if ROOT not in path.parents or not path.is_file():
                return route.fulfill(status=404, body="")
            return route.fulfill(body=path.read_bytes(), content_type="text/javascript")

        page.route("http://localhost:4199/**", handle)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto("http://localhost:4199/")
        page.wait_for_function("window.ready === true", timeout=10000)
        stats = page.evaluate("([t, o]) => renderTrace(t, o)", [trace, options])
        browser.close()
    if errors:
        raise SystemExit("page errors: " + "; ".join(errors))
    audio = np.frombuffer(upload["data"], dtype=np.float32).reshape(-1, 2).copy()
    return audio, stats


def write_wav(path, audio):
    pcm = np.clip(audio, -1, 1)
    pcm = (pcm * 32767).astype("<i2")
    with wave.open(str(path), "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(pcm.tobytes())


def true_peak(audio):
    from scipy.signal import resample_poly
    return max(np.max(np.abs(resample_poly(audio[:, c], 4, 1))) for c in range(audio.shape[1]))


def db(value):
    return float(20 * np.log10(max(float(value), 1e-12)))


def clicks(audio):
    """Broadband discontinuities: a 14 kHz high-pass residual far above its local level.
    Engine content (pulses, ringing valve ticks, the shell low-pass) stays below this band,
    so what remains here are steps from parameter jumps or buffer seams."""
    from scipy.signal import butter, sosfilt
    mono = audio.mean(axis=1)
    residual = np.abs(sosfilt(butter(4, 14000, "highpass", fs=RATE, output="sos"), mono))
    window = int(RATE * 0.05)
    padded = np.pad(residual, window, mode="edge")
    cumulative = np.cumsum(padded) / window
    local = cumulative[2 * window:] - cumulative[:-2 * window]
    local = local[: len(residual)] / 2 + 1e-5
    hits = np.flatnonzero(residual > np.maximum(12 * local, 0.006))
    events, last = [], -RATE
    for index in hits:
        if index - last > RATE * 0.02:
            events.append(index / RATE)
        last = index
    return events


def analyse(audio, trace, out, name, start_time):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import pyloudnorm
    from scipy.signal import stft

    meter = pyloudnorm.Meter(RATE)
    integrated = meter.integrated_loudness(audio)
    block = int(3 * RATE)
    short = [meter.integrated_loudness(audio[i:i + block]) for i in range(0, len(audio) - block, RATE)]
    short = [value for value in short if np.isfinite(value) and value > -70]
    report = {
        "name": name,
        "duration_s": round(len(audio) / RATE, 2),
        "integrated_lufs": round(float(integrated), 2),
        "short_term_p10_p95_lufs": [round(float(np.percentile(short, 10)), 1), round(float(np.percentile(short, 95)), 1)] if short else None,
        "sample_peak_dbfs": round(db(np.max(np.abs(audio))), 2),
        "true_peak_dbtp": round(db(true_peak(audio)), 2),
        "clipped_samples": int(np.sum(np.abs(audio) >= 0.9999)),
        "dc_offset": [round(float(audio[:, c].mean()), 6) for c in range(2)],
        "stereo_correlation": round(float(np.corrcoef(audio[:, 0], audio[:, 1])[0, 1]), 3),
    }
    events = clicks(audio)
    report["click_candidates"] = len(events)
    report["click_times_s"] = [round(t + start_time, 3) for t in events[:40]]

    frames = trace["frames"]
    rpm = np.array([f["rpm"] for f in frames])
    frame_t = np.arange(len(frames)) / 60

    mono = audio.mean(axis=1)
    f, t, z = stft(mono, RATE, nperseg=4096, noverlap=4096 - 480)
    power = 20 * np.log10(np.abs(z) + 1e-9)
    fig, axes = plt.subplots(2, 1, figsize=(16, 10), gridspec_kw={"height_ratios": [3, 2]})
    ax = axes[0]
    ax.pcolormesh(t + start_time, f, power, shading="auto", cmap="magma", vmin=power.max() - 90, vmax=power.max())
    ax.set_yscale("log")
    ax.set_ylim(20, 16000)
    ax.plot(frame_t + start_time, rpm / 60 * 2, color="cyan", lw=0.6, alpha=0.7, label="order 2 (firing)")
    ax.set_title(f"{name}: spectrogram  |  {report['integrated_lufs']} LUFS, TP {report['true_peak_dbtp']} dBTP")
    ax.set_ylabel("Hz")
    ax.legend(loc="upper right")

    # Order map: resample the signal in crank angle so engine orders become fixed lines.
    crank_rev = np.cumsum(np.interp(np.arange(len(mono)) / RATE, frame_t, rpm) / 60 / RATE)
    per_rev = 64
    angle_grid = np.arange(0, crank_rev[-1], 1 / per_rev)
    angular = np.interp(angle_grid, crank_rev, mono)
    revs_per_block = 32
    size = per_rev * revs_per_block
    orders, rpms, spectra = np.fft.rfftfreq(size, 1 / per_rev), [], []
    for i in range(0, len(angular) - size, size // 4):
        seg = angular[i:i + size] * np.hanning(size)
        spectra.append(20 * np.log10(np.abs(np.fft.rfft(seg)) + 1e-9))
        sample_index = np.searchsorted(crank_rev, angle_grid[i + size // 2])
        rpms.append(np.interp(sample_index / RATE, frame_t, rpm))
    ax = axes[1]
    if spectra:
        spectra = np.array(spectra)
        order_ = np.argsort(rpms)
        rp = np.array(rpms)[order_]
        sp = spectra[order_]
        ax.pcolormesh(orders, np.arange(len(rp)), sp, shading="auto", cmap="viridis", vmin=sp.max() - 60, vmax=sp.max())
        ticks = np.linspace(0, len(rp) - 1, 8).astype(int)
        ax.set_yticks(ticks, [f"{rp[i]:.0f}" for i in ticks])
        ax.set_xlim(0, 12)
        ax.set_xlabel("engine order (cycles per crank revolution)")
        ax.set_ylabel("rpm (sorted blocks)")
        ax.set_title("order map — expect strong order 2 and its multiples (inline-4, 4-stroke); half orders = cycle irregularity")
        mean = sp.mean(axis=0)
        lead = sorted(range(1, len(orders)), key=lambda k: -mean[k])[:6]
        report["leading_orders"] = [round(float(orders[k]), 2) for k in lead]
    fig.tight_layout()
    fig.savefig(out / f"{name}.png", dpi=90)
    plt.close(fig)
    return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("trace")
    parser.add_argument("out")
    parser.add_argument("--view", default="chase", choices=["chase", "cockpit", "trackside"])
    parser.add_argument("--sweep", action="store_true")
    parser.add_argument("--start", type=float, default=0)
    parser.add_argument("--seconds", type=float, default=0)
    parser.add_argument("--name", default="")
    parser.add_argument("--legacy", action="store_true", help="render the v1.5 periodic-wave engine")
    parser.add_argument("--solo", choices=["engine", "tires"], help="engine: mute tyres, wind, driveline; tires: tyres only")
    parser.add_argument("--dry", action="store_true", help="no late reverb sends")
    parser.add_argument("--spatial", default="stereo", choices=["stereo", "hrtf"], help="hrtf: the headphones (3D sound) setting")
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    trace = json.loads(Path(args.trace).read_text())
    if args.sweep:
        trace = sweep_trace(trace)
    begin = int(args.start * 60)
    end = begin + int(args.seconds * 60) if args.seconds else None
    trace["frames"] = trace["frames"][begin:end]
    options = {"view": args.view, "legacy": args.legacy, "solo": args.solo, "dry": args.dry, "spatial": args.spatial}
    if args.view == "trackside":
        mid = trace["frames"][len(trace["frames"]) // 2]
        options["post"] = [mid["x"] + mid["rightX"] * 7, mid["y"] + 1.6, mid["z"] + mid["rightZ"] * 7]
        options["right"] = [-mid["rightZ"], mid["rightX"]]
    name = args.name or (("sweep" if args.sweep else trace.get("line", "run")) + "-" + args.view + ("-legacy" if args.legacy else "") + ("-" + args.solo if args.solo else "") + ("-dry" if args.dry else "") + ("-hrtf" if args.spatial == "hrtf" else ""))
    wall = time.time()
    audio, stats = render(trace, options)
    write_wav(out / f"{name}.wav", audio)
    report = analyse(audio, trace, out, name, args.start)
    report["physical_engine"] = stats["engine"]
    report["render_realtime_factor"] = round(stats["duration"] / max(stats["seconds"], 1e-6), 1)
    report["wall_s"] = round(time.time() - wall, 1)
    (out / f"{name}.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
