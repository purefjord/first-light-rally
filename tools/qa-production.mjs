// Execute the production bundle's gameplay loop under Node with a test DOM and
// WebGL adapter. Use qa-browser.py for real browser and rendering verification.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { sample } from '../src/course.js';
import { drive } from './qa-driver.mjs';

const production = process.argv[2] ? pathToFileURL(resolve(process.argv[2]))
  : new URL('../dist/index.html', import.meta.url);
const html = await readFile(production, 'utf8');
const script = html.match(/<script>\n([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'Build the production bundle before running this check');
const hasHaptics = html.includes('id="haptics"');
const hasWheelPanel = html.includes('id="replay-telemetry-toggle"');
const hasInspection = html.includes('id="inspect-car"');
const expectsGeneratedCar = process.argv[2] === undefined || script.includes('generatedPosition');

class Element {
  constructor(id, gl) {
    this.id = id;
    this.gl = gl;
    this.listeners = new Map();
    this.children = [];
    this.attributes = new Map();
    this.style = {};
    this.parentElement = this;
    this.classList = { add() {}, remove() {} };
    this.clientWidth = 1920;
    this.clientHeight = 1080;
  }

  dispatch(type, event = {}) {
    this.listeners.get(type)?.forEach(listener => listener(event));
  }

  addEventListener(type, listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  replaceChildren(...children) { this.children = children; }
  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  focus() {}
  blur() {}
  getContext(type) { return type === 'webgl2' ? this.gl : null; }
}

class Button extends Element {}

const GL = {
  ARRAY_BUFFER: 0x8892, STATIC_DRAW: 0x88e4, STREAM_DRAW: 0x88e0,
  STATIC_COPY: 0x88e6, DYNAMIC_COPY: 0x88ea,
  VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, DEPTH_TEST: 0x0b71,
  BLEND: 0x0be2, COLOR_BUFFER_BIT: 0x4000, DEPTH_BUFFER_BIT: 0x0100,
  SRC_ALPHA: 0x0302, ONE_MINUS_SRC_ALPHA: 0x0303, FLOAT: 0x1406,
  LESS: 0x0201, LEQUAL: 0x0203, TRIANGLES: 4, POINTS: 0,
  TRANSFORM_FEEDBACK: 0x8e22, TRANSFORM_FEEDBACK_BUFFER: 0x8c8e,
  INTERLEAVED_ATTRIBS: 0x8c8c, RASTERIZER_DISCARD: 0x8c89, UNSIGNED_INT: 0x1405,
  TEXTURE_2D: 0x0de1, TEXTURE0: 0x84c0, TEXTURE1: 0x84c1, TEXTURE2: 0x84c2, TEXTURE3: 0x84c3,
  RGBA32F: 0x8814, RGBA: 0x1908, MAX_TEXTURE_SIZE: 0x0d33, NO_ERROR: 0,
  TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, NEAREST: 0x2600,
  TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, CLAMP_TO_EDGE: 0x812f,
};
const geometryVaryings = ['generatedPosition', 'generatedNormal', 'generatedColor', 'generatedMaterial'];
const stride = 11 * Float32Array.BYTES_PER_ELEMENT;
const unmodeledOperation = () => null;

function webglAdapter() {
  const geometry = { captures: 0, vertices: 0, draws: 0 };
  const buffers = new Map();
  const textures = new Map();
  const programs = new Set();
  const defaultVao = {};
  let program, vertexArray = defaultVao, unit = GL.TEXTURE0, feedback, capture, rasterizerDiscard = false;
  const gl = new Proxy({ ...GL,
    createShader: () => ({}),
    createProgram: () => ({}),
    createVertexArray: () => ({}),
    createBuffer: () => ({}),
    createTexture: () => ({}),
    createTransformFeedback: () => ({}),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getUniformLocation: (program, name) => ({ program, name }),
    getParameter: parameter => parameter === GL.MAX_TEXTURE_SIZE ? 4096 : null,
    getError: () => GL.NO_ERROR,
    useProgram(next) { program = next; },
    uniform1i(location, value) {
      if (location.name === 'geometryCommands') location.program.geometryUnit = value;
    },
    transformFeedbackVaryings(owner, varyings, mode) {
      assert.ok(!programs.has(owner), 'Configure vertex varyings before linking the generator');
      assert.deepEqual(Array.from(varyings), geometryVaryings);
      assert.equal(mode, GL.INTERLEAVED_ATTRIBS);
      owner.capturesGeometry = true;
    },
    linkProgram(owner) { programs.add(owner); },
    bindVertexArray(vao) { vertexArray = vao ?? defaultVao; },
    bindBuffer(target, buffer) { buffers.set(target, buffer); },
    bufferData(target, data) {
      const buffer = buffers.get(target);
      assert.ok(buffer);
      buffer.size = typeof data === 'number' ? data : data.byteLength;
      if (ArrayBuffer.isView(data) && Object.prototype.toString.call(data) === '[object Uint32Array]') {
        buffer.dispatch = data;
      }
    },
    vertexAttribIPointer(index, size, type, step, offset) {
      assert.deepEqual([index, size, type, step, offset], [0, 2, GL.UNSIGNED_INT, 0, 0]);
      vertexArray.dispatch = buffers.get(GL.ARRAY_BUFFER);
    },
    vertexAttribPointer(index, size, type, normalized, step, offset) {
      const buffer = buffers.get(GL.ARRAY_BUFFER);
      if (buffer?.captured) {
        assert.equal(type, GL.FLOAT);
        assert.equal(normalized, false);
        assert.equal(step, stride);
        const [components, byteOffset] = [[3, 0], [3, 12], [4, 24], [1, 40]][index];
        assert.equal(size, components);
        assert.equal(offset, byteOffset);
        vertexArray.carBuffer = buffer;
        vertexArray.carAttributes = (vertexArray.carAttributes ?? 0) | 1 << index;
      }
    },
    activeTexture(value) { unit = value; },
    bindTexture(target, texture) {
      assert.equal(target, GL.TEXTURE_2D);
      textures.set(unit, texture);
    },
    texImage2D(target, level, format, width, height, border, pixelFormat, type, data) {
      if (format !== GL.RGBA32F) return;
      assert.deepEqual([target, level, border, pixelFormat, type], [GL.TEXTURE_2D, 0, 0, GL.RGBA, GL.FLOAT]);
      assert.ok(width > 0 && height > 0);
      assert.equal(Object.prototype.toString.call(data), '[object Float32Array]');
      assert.equal(data.length, width * height * 4);
      const texture = textures.get(unit);
      assert.ok(texture);
      texture.texels = width * height;
    },
    bindTransformFeedback(target, object) {
      assert.equal(target, GL.TRANSFORM_FEEDBACK);
      assert.ok(!capture, 'Feedback bindings remain stable while capturing');
      feedback = object;
    },
    bindBufferBase(target, index, buffer) {
      assert.equal(target, GL.TRANSFORM_FEEDBACK_BUFFER);
      assert.equal(index, 0);
      assert.ok(feedback && !capture);
      feedback.output = buffer;
      buffers.set(target, buffer);
    },
    enable(capability) {
      if (capability === GL.RASTERIZER_DISCARD) rasterizerDiscard = true;
    },
    disable(capability) {
      if (capability === GL.RASTERIZER_DISCARD) rasterizerDiscard = false;
    },
    beginTransformFeedback(mode) {
      assert.equal(mode, GL.TRIANGLES);
      assert.ok(rasterizerDiscard && feedback?.output && program?.capturesGeometry && !capture);
      capture = { output: feedback.output, draws: 0 };
    },
    endTransformFeedback() {
      assert.equal(capture?.draws, 1);
      capture.output.captured = capture.vertices;
      geometry.captures++;
      geometry.vertices += capture.vertices;
      capture = null;
    },
    drawArrays(mode, start, count) {
      if (capture) {
        assert.equal(mode, GL.TRIANGLES);
        assert.equal(start, 0);
        assert.ok(count > 0 && count % 3 === 0);
        assert.equal(capture.output.size, count * stride);
        const input = vertexArray.dispatch?.dispatch;
        assert.ok(input && vertexArray.dispatch !== capture.output);
        assert.equal(input.length, count * 2);
        const commandTexture = textures.get(GL.TEXTURE0 + program.geometryUnit);
        assert.ok(commandTexture?.texels > 0);
        for (let i = 0; i < input.length; i += 2) {
          assert.ok(input[i] < commandTexture.texels);
        }
        assert.equal(capture.draws, 0);
        capture.draws++;
        capture.vertices = count;
      } else if (vertexArray.carBuffer) {
        assert.ok(!rasterizerDiscard && feedback == null && unit === GL.TEXTURE0);
        assert.equal(vertexArray.carAttributes, 15);
        assert.equal(mode, GL.TRIANGLES);
        assert.equal(start, 0);
        assert.equal(count, vertexArray.carBuffer.captured);
        geometry.draws++;
      }
    },
  }, { get: (target, name) => target[name] ?? unmodeledOperation });
  return { gl, geometry };
}

const storage = new Map();
function open() {
  const elements = new Map();
  const { gl, geometry } = webglAdapter();
  const gamepad = { id: 'QA standard gamepad', connected: true, axes: [0, 0],
    buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false })) };
  const window = new Element('window');
  const document = new Element('document');
  document.getElementById = id => {
    if (!elements.has(id)) elements.set(id, new Element(id, gl));
    return elements.get(id);
  };
  document.createElement = id => new Element(id);
  document.querySelectorAll = () => [];
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  let nextAnimationFrame;
  let time = 10000;
  let connectPad = false;
  const context = createContext({
    console, window, document, HTMLButtonElement: Button, location: { search: '?qa' },
    localStorage, structuredClone, URLSearchParams,
    navigator: { getGamepads: () => connectPad ? [gamepad] : [] },
    requestAnimationFrame: callback => { nextAnimationFrame = callback; },
  });
  runInContext(script, context, { filename: production.pathname });
  const api = window.__firstLight;
  assert.ok(api, document.getElementById('fatal-message').textContent);
  const key = (code, action) => window.dispatch(action, {
    code, target: document.getElementById('world'), preventDefault() {},
  });
  return {
    snapshot: api.snapshot,
    renderer: api.renderer,
    geometry,
    element: id => document.getElementById(id),
    frame(milliseconds = 1000 / 60) {
      const callback = nextAnimationFrame;
      nextAnimationFrame = null;
      time += milliseconds;
      callback(time);
    },
    key,
    tap(code) { key(code, 'keydown'); key(code, 'keyup'); },
    click(id) { document.getElementById(id).dispatch('click'); },
    gamepadAxes({ steer, brake, throttle }) {
      connectPad = true;
      gamepad.axes[0] = Math.sign(steer) * (.065 + Math.abs(steer) * .935);
      gamepad.buttons[6].value = brake;
      gamepad.buttons[7].value = throttle;
    },
  };
}

const settings = open();
settings.frame();
assert.equal(settings.renderer().width, 1920);
settings.click('gate-settings');
assert.equal(settings.snapshot().phase, 'settings');
function set(target, id, values, event = 'change') {
  const element = target.element(id);
  Object.assign(element, values);
  element.dispatch(event);
}
set(settings, 'quality', { value: 'performance' });
set(settings, 'volume', { value: '62' }, 'input');
set(settings, 'notes', { checked: false });
set(settings, 'motion', { checked: true });
if (hasHaptics) set(settings, 'haptics', { checked: false });
settings.frame();
assert.equal(settings.renderer().width, Math.round(1920 * .67), 'Preset applies at the renderer');
settings.click('settings-done');
assert.equal(settings.snapshot().phase, 'gate');

const app = open();
const phase = () => app.snapshot().phase;
assert.equal(phase(), 'gate');
app.click('start');
app.click('inspect-car');
assert.equal(phase(), 'gate', 'START and INSPECT stay inert until the first frame has rendered');
app.frame();
const gateGeometry = { ...app.geometry };
if (expectsGeneratedCar) {
  assert.ok(gateGeometry.captures > 0 && gateGeometry.vertices > 0, 'Ordinary startup generates car geometry in GLSL');
  assert.ok(gateGeometry.draws > 0, 'The gate actually draws buffers written by transform feedback');
}
assert.equal(app.renderer().width, Math.round(1920 * .67), 'Render preset persists on reload');
app.click('gate-settings');
assert.equal(app.element('quality').value, 'performance');
assert.equal(app.element('volume').value, 62);
assert.equal(app.element('notes').checked, false);
assert.equal(app.element('motion').checked, true);
if (hasHaptics) assert.equal(app.element('haptics').checked, false, 'Rumble preference survives reload');
set(app, 'quality', { value: 'high' });
set(app, 'notes', { checked: true });
app.click('settings-done');
app.frame();
assert.equal(app.renderer().width, 1920);
let inspectionGeometry;
if (hasInspection) {
  const parked = app.snapshot().car;
  const best = app.snapshot().best;
  app.tap('KeyI');
  assert.equal(phase(), 'inspection');
  assert.equal(app.snapshot().inspection.mode, 'exterior');
  const exteriorEye = app.snapshot().inspection.eye;
  app.tap('ArrowLeft');
  app.tap('Equal');
  app.frame();
  inspectionGeometry = { ...app.geometry };
  if (expectsGeneratedCar) {
    assert.ok(inspectionGeometry.captures > gateGeometry.captures, 'First daylight inspection lazily captures the detail meshes');
    assert.ok(inspectionGeometry.draws > gateGeometry.draws, 'Daylight inspection draws shader-generated car detail');
    app.tap('ArrowRight');
    app.frame();
    assert.equal(app.geometry.captures, inspectionGeometry.captures, 'Changing the orbit reuses generated detail');
    assert.ok(app.geometry.draws > inspectionGeometry.draws, 'Orbit redraw uses the existing detail buffers');
  }
  assert.notDeepEqual(app.snapshot().inspection.eye, exteriorEye, 'Orbit and zoom move the camera');
  app.click('inspect-wheel');
  assert.equal(app.snapshot().inspection.mode, 'wheel');
  assert.equal(app.element('inspection-corners').hidden, false);
  for (const [index, side] of ['fl', 'fr', 'rl', 'rr'].entries()) {
    const draws = app.geometry.draws;
    app.click('inspect-wheel-' + side);
    assert.equal(app.snapshot().inspection.wheel, index);
    assert.equal(app.element('inspect-wheel-' + side).attributes.get('aria-pressed'), 'true');
    assert.ok(app.element('inspection-travel').textContent.includes('MM TIRE DEFLECTION'));
    app.frame();
    if (expectsGeneratedCar) assert.ok(app.geometry.draws > draws, `Wheel inspection draws generated geometry at ${side}`);
  }
  app.click('inspect-cockpit');
  assert.equal(app.snapshot().inspection.mode, 'cockpit');
  assert.equal(app.element('inspection-corners').hidden, true);
  app.key('ArrowUp', 'keydown');
  for (let i = 0; i < 60; i++) app.frame();
  app.key('ArrowUp', 'keyup');
  assert.deepEqual(app.snapshot().car, parked, 'Inspecting never advances or changes the parked car');
  assert.equal(app.snapshot().time, 0, 'Inspection stays outside timed driving');
  assert.deepEqual(app.snapshot().best, best);
  app.tap('Escape');
  assert.equal(phase(), 'gate');
  app.click('inspect-car');
  assert.equal(phase(), 'inspection');
  app.click('inspect-drive');
} else app.click('start');
assert.equal(phase(), 'countdown');
const drivingGeometry = { ...app.geometry };
for (let i = 0; i < 190; i++) app.frame();
assert.equal(phase(), 'running');
app.key('ArrowUp', 'keydown');
for (let i = 0; i < 120; i++) app.frame();
app.key('ArrowUp', 'keyup');
assert.ok(app.snapshot().car.speed > 9, 'Keyboard acceleration must move the car');
app.tap('Escape');
assert.equal(phase(), 'paused');
const pausedTime = app.snapshot().time;
for (let i = 0; i < 45; i++) app.frame();
assert.equal(app.snapshot().time, pausedTime, 'Pause freezes the clock');
app.click('pause-settings');
assert.equal(phase(), 'settings');
for (let i = 0; i < 15; i++) app.frame();
assert.equal(app.snapshot().time, pausedTime, 'Settings entered from pause freezes the clock');
app.click('settings-done');
assert.equal(phase(), 'paused');
app.tap('Escape');
assert.equal(phase(), 'running');
app.tap('Backspace');
assert.equal(app.snapshot().attempt.recoveries, 1);
assert.equal(app.snapshot().attempt.eligible, false);
app.tap('KeyR');
assert.equal(phase(), 'countdown');
assert.equal(app.snapshot().attempt.eligible, true);
assert.equal(app.snapshot().attempt.recoveries, 0);

function through(line, recover = false) {
  let outside = Infinity;
  let recovered = false;
  let showedWetNote = false;
  for (let i = 0; i < 10000 && phase() !== 'finish'; i++) {
    const { car, phase } = app.snapshot();
    if (phase === 'running') {
      app.gamepadAxes(drive(car, line, sample));
      if (car.s > 702 && car.s < 854) outside = Math.min(outside, car.offset);
      if (app.element('road-cue').hidden === false && app.element('pace-detail').textContent === 'Water inside') {
        showedWetNote = true;
      }
      if (recover && !recovered && car.s > 510) {
        app.tap('Backspace');
        recovered = true;
      }
    }
    app.frame();
  }
  const result = app.snapshot();
  assert.equal(result.phase, 'finish', line + ' reaches the timing beam');
  assert.equal(result.attempt.splits.length, 3);
  assert.equal(result.attempt.eligible, !recover);
  assert.equal(result.attempt.recoveries, recover ? 1 : 0);
  assert.ok(result.best);
  assert.ok(showedWetNote, 'Visible hazard note is shown before the wet gallery exit');
  return { line, time: result.time, best: result.best.time, outside, recovered, showedWetNote };
}

const dry = through('dry');
app.click('retry');
const wet = through('wet');
app.click('retry');
const wide = through('wide');
assert.ok(wide.outside < -2.65, 'Overspeed produces a recognizable error');
app.click('watch');
assert.equal(phase(), 'replay');
const replayGeometry = { ...app.geometry };
const chapters = app.element('replay-chapters').children;
assert.deepEqual(chapters.map(chapter => chapter.textContent), ['Start', 'Gallery', 'Mist', 'Fence']);
chapters[1].dispatch('click');
assert.ok(app.snapshot().replay.car.s > 520 && app.snapshot().replay.car.s < 590, 'Gallery chapter seeks the tape');
app.click('replay-camera');
assert.equal(app.element('replay-camera').textContent, 'CHASE');
app.frame();
app.click('replay-camera');
assert.equal(app.element('replay-camera').textContent, 'COCKPIT');
const cockpitDraws = app.geometry.draws;
app.frame();
if (expectsGeneratedCar) assert.ok(app.geometry.draws > cockpitDraws, 'The replay cockpit draws generated gauges and trim');
app.click('replay-camera');
assert.equal(app.element('replay-camera').textContent, 'DIRECTOR');
if (hasWheelPanel) {
  app.click('replay-telemetry-toggle');
  assert.equal(app.element('replay-telemetry').hidden, false);
  assert.equal(app.element('replay-telemetry-toggle').attributes.get('aria-pressed'), 'true');
  set(app, 'replay-seek', { value: String(app.snapshot().attempt.splits[0] + 1.6) }, 'input');
  app.frame();
  const wheels = app.snapshot().replay.car.wheels;
  const rows = app.element('telemetry-wheels').children;
  assert.equal(rows.length, 4);
  assert.ok(wheels.some(wheel => wheel.contact && wheel.surface === 'wet'), 'Wheel readouts sample the wet corner');
  for (let i = 0; i < rows.length; i++) {
    const wheel = wheels[i];
    const [, load, , foot] = rows[i].children;
    assert.equal(load.textContent, Math.round((wheel.contact ? wheel.load : 0) * 100) + '%');
    assert.equal(foot.children[0].textContent, (wheel.contact ? wheel.surface : 'air').toUpperCase());
  }
  app.click('replay-telemetry-toggle');
  assert.equal(app.element('replay-telemetry').hidden, true);
  assert.equal(app.element('replay-telemetry-toggle').attributes.get('aria-pressed'), 'false');
}
chapters[0].dispatch('click');
app.tap('Space');
assert.equal(app.snapshot().replay.paused, true);
app.tap('Space');
let replayOutside = Infinity;
for (let i = 0; i < 10000 && !app.snapshot().replay.paused; i++) {
  app.frame();
  const { car } = app.snapshot().replay;
  if (car.s > 702 && car.s < 854) replayOutside = Math.min(replayOutside, car.offset);
}
assert.ok(Math.abs(replayOutside - wide.outside) < .04, 'Replay shows the same mistake');
if (expectsGeneratedCar) {
  assert.equal(app.geometry.captures, drivingGeometry.captures, 'Timed runs and replay reuse the generated geometry');
  assert.ok(replayGeometry.draws > drivingGeometry.draws && app.geometry.draws > replayGeometry.draws,
    'Timed runs and replay both draw shader-generated buffers');
}
wide.replayOutside = replayOutside;
app.tap('Escape');
const best = app.snapshot().best;
app.click('retry');
const recovered = through('dry', true);
assert.deepEqual(app.snapshot().best, best, 'Recovered finish leaves the personal best unchanged');

const reload = open();
assert.equal(reload.snapshot().phase, 'gate');
assert.deepEqual(reload.snapshot().best, best, 'Personal best survives a clean production-page reload');

function cadenceProbe(name, intervals, adaptive = false) {
  const client = open();
  if (adaptive) {
    client.click('gate-settings');
    set(client, 'quality', { value: 'adaptive' });
    client.click('settings-done');
  }
  client.frame(); // START is enabled by the first rendered frame
  client.click('start');
  let frame = 0;
  while (client.snapshot().phase !== 'running' && frame < 900) {
    client.frame(intervals[frame++ % intervals.length]);
  }
  assert.equal(client.snapshot().phase, 'running');
  const initial = client.snapshot().time;
  const targetMs = 3000;
  client.key('ArrowUp', 'keydown');
  let elapsed = 0;
  while (elapsed < targetMs - 1e-6) {
    const step = Math.min(intervals[frame++ % intervals.length], targetMs - elapsed);
    client.frame(step);
    elapsed += step;
  }
  client.key('ArrowUp', 'keyup');
  const { time, car } = client.snapshot();
  assert.ok(Math.abs(time - initial - targetMs / 1000) <= .00834, 'Clock must stay within one 120 Hz tick');
  return { name, clock: time - initial, stagePosition: car.s, speed: car.speed, buffer: client.renderer().width };
}

const cadence = [cadenceProbe('30 Hz', [1000 / 30]), cadenceProbe('60 Hz', [1000 / 60]),
  cadenceProbe('144 Hz', [1000 / 144]), cadenceProbe('Jitter', [8, 31, 14, 23, 5, 39]),
  cadenceProbe('30 Hz adaptive', [1000 / 30], true)];
assert.ok(cadence.at(-1).buffer < cadence[0].buffer, 'Adaptive quality reduces the pixel count during sustained slow frames');
assert.ok(Math.max(...cadence.map(item => item.stagePosition)) - Math.min(...cadence.map(item => item.stagePosition)) < .25,
  'Fixed-step driving must stay on the same path across frame cadences');
console.log(JSON.stringify({ pauseFreezesClock: true, recoveryDisqualifies: true, quickRestartResets: true,
  hapticsPreferencePersists: hasHaptics, wheelPanelMatchesReplay: hasWheelPanel, inspectionKeepsParkedState: hasInspection,
  orderedTimedFinishes: true, settingsPersistAndResize: true, replayChaptersAndViews: true,
  shaderGeneratedCar: expectsGeneratedCar ? { gate: gateGeometry, firstInspection: inspectionGeometry,
    beforeDriving: drivingGeometry, beforeReplay: replayGeometry, afterRuns: app.geometry } : null,
  savedBest: best, matchingWideReplay: true, runs: [dry, wet, wide, recovered], cadence }, null, 2));
