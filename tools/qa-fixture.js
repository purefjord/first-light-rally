import { sample } from './course.js';
import { drive } from './driver.mjs';
import { attachDriver } from './client.js';

const params = new URLSearchParams(location.search);
if (!params.has('qa')) {
  params.set('qa', '');
  location.replace(location.pathname + '?' + params);
}
attachDriver(sample, drive);

const game = document.getElementById('game');
const controls = document.getElementById('qa-controls');
const output = document.getElementById('qa-report');
const files = document.getElementById('qa-files');
let active;
let wasReplay = false;
let captureAvailable = false;
let baseline = 0;
let report;

function resize() {
  if (!params.has('1080')) return;
  const scale = Math.min(innerWidth / 1920, innerHeight / 1080);
  Object.assign(game.style, { width: '1920px', height: '1080px',
    left: (innerWidth - 1920 * scale) / 2 + 'px', top: (innerHeight - 1080 * scale) / 2 + 'px',
    transform: `scale(${scale})`, transformOrigin: 'top left' });
}
resize();
window.addEventListener('resize', resize);

function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.textContent = name;
  files.appendChild(link);
}

function startCapture(api) {
  try {
    api.startCapture();
    captureAvailable = true;
  } catch {
    captureAvailable = false;
  }
}

async function finishCapture(api, name) {
  if (!captureAvailable) return;
  const blob = await api.stopCapture();
  if (blob?.size) download(blob, name);
  captureAvailable = false;
}

function updateReport() {
  output.value = JSON.stringify(report, null, 2);
}

controls.addEventListener('click', event => {
  const line = event.target.dataset.line;
  const api = window.__firstLight;
  if (!line || !api) return;
  const status = api.snapshot();
  if (status.phase !== 'gate' && status.phase !== 'finish') return;
  active = line;
  wasReplay = false;
  window.__qaDriver.line(line);
  output.value = 'Driving ' + line;
  baseline = api.frameTimes().length;
  const button = status.phase === 'gate' ? 'start' : 'retry';
  document.getElementById(button).click();
  if (line === 'wide') startCapture(api);
});
document.getElementById('qa-hide').addEventListener('click', () => {
  controls.classList.toggle('min');
  document.getElementById('qa-hide').textContent = controls.classList.contains('min') ? '+' : '−';
});

async function tick() {
  const api = window.__firstLight;
  const state = api?.snapshot();
  if (active && state?.phase === 'finish' && !wasReplay) {
    wasReplay = true;
    const canvas = document.getElementById('world');
    const frames = api.frameTimes().slice(baseline).sort((a, b) => a - b);
    const median = Math.floor(frames.length / 2);
    const medianMs = (frames[median] + frames[Math.floor((frames.length - 1) / 2)]) / 2;
    const p95 = Math.ceil(frames.length * .95) - 1;
    report = { browser: navigator.userAgent, renderer: api.renderer(), pixels: [canvas.width, canvas.height],
      line: active, time: state.time, attempt: state.attempt, best: state.best,
      metrics: window.__qaDriver.report(), sampleCount: frames.length,
      medianMs, p95Ms: frames[p95] };
    updateReport();
    if (active === 'wide') {
      await finishCapture(api, 'wide-gameplay.webm');
      document.getElementById('watch').click();
      startCapture(api);
    } else {
      active = null;
    }
  }
  if (active === 'wide' && wasReplay && state?.phase === 'replay' &&
      state.replay.time >= state.replay.duration - .06) {
    const traces = window.__qaDriver.traces;
    const minOffset = frames => Math.min(...frames.map(frame => frame.offset));
    report.replay = { duration: state.replay.duration, runMinimumOffset: minOffset(traces.run),
      replayMinimumOffset: minOffset(traces.replay) };
    updateReport();
    await finishCapture(api, 'wide-replay.webm');
    download(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }), 'report.json');
    active = null;
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
