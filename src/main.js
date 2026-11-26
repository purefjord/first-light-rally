import { RallyAudio } from './audio.js';
import { Cameras, listener, wetMirrorPlane } from './cameras.js';
import { createCar as createModel } from './car.js';
import { COURSE_LENGTH, SECTOR_NAMES, SECTORS, contact, roadPoint, sample, smooth as smoothStep } from './course.js';
import { buildEnvironment } from './environment.js';
import { FrameBudget } from './frame-budget.js';
import { ControllerRumble } from './haptics.js';
import { INSPECTION_MODES, INSPECTION_WHEELS, InspectionRig } from './inspection.js';
import { STEP, createCar, resetCar, stepCar } from './physics.js';
import { QUALITY, REPLAY_CHAPTERS, formatDelta, nextNote, readPreferences, stageProfile, writePreferences } from './presentation.js';
import { CarShadow, Renderer } from './renderer.js';
import {
  REPLAY_HZ, Tape, checkGate, copyPose, formatTime, interpolatePose, newAttempt, readBest, recoveryDistance, writeBest
} from './run.js';
import { Spray } from './spray.js';
import { TyreMarks } from './marks.js';

const byId = id => document.getElementById(id);
const viewIds = ['gate', 'inspection', 'hud', 'paused', 'settings', 'finish', 'replay'];
const ui = Object.fromEntries([
  ...viewIds, 'clock', 'sector-name', 'hud-best', 'gate-best', 'distance', 'progress', 'split-display',
  'road-cue', 'pace-symbol', 'pace-title', 'pace-detail', 'pace-distance', 'gear', 'speed', 'tach', 'instruments',
  'split-time', 'split-delta', 'attempt-status', 'countdown', 'finish-time', 'finish-splits',
  'finish-note', 'finish-tag', 'replay-time', 'replay-seek', 'replay-pause', 'replay-shot',
  'replay-camera', 'replay-chapters', 'replay-telemetry', 'replay-telemetry-toggle', 'telemetry-wheels',
  'quality', 'volume', 'volume-value', 'notes', 'motion', 'haptics',
  'inspection-corners', 'inspection-load', 'inspection-travel',
  'split-one', 'split-two', 'world'
].map(id => [id, byId(id)]));
const rail = ui.progress.parentElement;
const button = (id, action) => byId(id).addEventListener('click', action);
const setText = (control, value) => {
  if (control.textContent !== value) control.textContent = value;
};
const active = phase => phase === 'running' || phase === 'countdown';
const padTrigger = (pad, index) => pad?.buttons[index]?.value || 0;
const padPressed = (pad, index) => Boolean(pad?.buttons[index]?.pressed);
const clamp = (x, minimum, maximum) => Math.max(minimum, Math.min(maximum, x));

function initialize() {
  // Startup timeline (ms since navigation) for the QA API: where load time goes.
  const clockNow = () => globalThis.performance?.now() ?? 0;
  const boot = { script: clockNow() };
  const query = new URLSearchParams(location.search);
  const qa = query.has('qa');
  const preferences = readPreferences();
  const scaleOverride = query.has('scale') ? clamp(Number(query.get('scale')) || 1, .4, 1) : null;
  const renderer = new Renderer(ui.world, { scale: scaleOverride ?? QUALITY[preferences.quality] });
  boot.renderer = clockNow();
  const scenery = buildEnvironment(renderer);
  boot.environment = clockNow();
  const carShadow = new CarShadow(renderer, contact);
  const environment = scenery.drawables ?? scenery;
  const model = createModel(renderer);
  boot.car = clockNow();
  const cameras = new Cameras(model);
  const inspection = new InspectionRig(model);
  const frameBudget = new FrameBudget();
  const audio = new RallyAudio();
  const rumble = new ControllerRumble();
  const spray = new Spray();
  const marks = new TyreMarks(renderer);
  const car = createCar(-5);
  const keys = new Set();
  const intervals = [];
  const frameCapacity = 24000;
  const replayInterval = Math.round(1 / (STEP * REPLAY_HZ));

  let phase = 'gate';
  let needsRedraw = true;
  let resumePhase = 'running';
  let settingsPhase = 'gate';
  let best = readBest();
  let referenceBest = best;
  let attempt = newAttempt();
  let tape = new Tape();
  let previous = copyPose(car);
  let displayed = previous;
  let replayPose = null;
  // False until the first frame has rendered (shader links happen there): the gate's START and
  // INSPECT stay disabled and every way into a run or inspection is ignored.
  let ready = false;
  // Rotor temperature for the glow, render-side only (0 cold .. 1 bright orange):
  // heated by braking power per unit mass, cooled faster the hotter it runs.
  let brakeHeat = 0;
  function heatBrakes(pose, dt) {
    const power = Math.max(0, -(pose.forwardAcceleration ?? 0)) * Math.abs(pose.forwardSpeed ?? pose.speed ?? 0)
      * Math.min(1, (pose.brake ?? 0) * 1.4);
    brakeHeat += dt * (power * .0055 - brakeHeat * (.35 + brakeHeat) / 5);
    brakeHeat = Math.max(0, Math.min(1, brakeHeat));
  }
  let replayTime = 0;
  let replayPaused = false;
  let showTelemetry = false;
  let hadBest = false;
  let chapterTimes = [0];
  let chapterButtons = [];
  let currentChapter = -1;
  let clock = 0;
  let accumulator = 0;
  let countdown = 3;
  let lastCount = 3;
  let splitVisibleTo = 0;
  let lastNote = null;
  let lastMetre = -1;
  let steps = 0;
  let lastFrame = 0;
  let frameIndex = 0;
  let currentPad = null;
  let previousPad = [];
  let capture = null;
  let scene = null;
  let inspectionDrag = null;
  let stationaryFrame = '';

  const wheelReadouts = ['FL', 'FR', 'RL', 'RR'].map(label => {
    const row = document.createElement('div');
    const title = document.createElement('strong');
    const load = document.createElement('output');
    const meter = document.createElement('div');
    const bar = document.createElement('span');
    const foot = document.createElement('div');
    const surface = document.createElement('span');
    const travel = document.createElement('span');
    row.className = 'telemetry-wheel';
    title.textContent = label;
    meter.className = 'telemetry-meter';
    meter.setAttribute('aria-hidden', 'true');
    foot.className = 'telemetry-foot';
    meter.append(bar);
    foot.append(surface, travel);
    row.append(title, load, meter, foot);
    return { row, load, bar, surface, travel };
  });
  ui['telemetry-wheels'].replaceChildren(...wheelReadouts.map(wheel => wheel.row));

  ui['split-one'].style.left = SECTORS[0] / COURSE_LENGTH * 100 + '%';
  ui['split-two'].style.left = SECTORS[1] / COURSE_LENGTH * 100 + '%';
  cameras.view = preferences.view;
  cameras.reducedMotion = preferences.motion === 'reduced';
  stageProfile(byId('stage-profile'));

  function show() {
    ui.gate.hidden = phase !== 'gate';
    ui.inspection.hidden = phase !== 'inspection';
    if (phase === 'inspection') ui.world.classList.add('inspecting');
    else ui.world.classList.remove('inspecting');
    ui.hud.hidden = !active(phase) && phase !== 'paused';
    ui.hud.inert = phase === 'paused';
    ui.paused.hidden = phase !== 'paused';
    ui.settings.hidden = phase !== 'settings';
    ui.finish.hidden = phase !== 'finish';
    ui.replay.hidden = phase !== 'replay';
  }

  function enter(next) {
    if (next !== 'inspection') inspectionDrag = null;
    phase = next;
    needsRedraw = true;
    show();
  }

  function unmuteGesture() {
    audio.unlock();
  }

  function toggleMute() {
    unmuteGesture();
    preferences.mute = !preferences.mute;
    applySound();
    writePreferences(preferences);
  }

  function applySound() {
    audio.setVolume(preferences.volume);
    audio.setMuted(preferences.mute);
    for (const control of document.querySelectorAll('.toggle-audio')) {
      control.textContent = preferences.mute ? 'SOUND OFF' : 'SOUND ON';
      control.setAttribute('aria-pressed', String(!preferences.mute));
    }
  }

  function openSettings() {
    settingsPhase = phase;
    ui.quality.value = preferences.quality;
    ui.volume.value = Math.round(preferences.volume * 100);
    ui['volume-value'].textContent = ui.volume.value + '%';
    ui.notes.checked = preferences.notes;
    ui.motion.checked = preferences.motion === 'reduced';
    ui.haptics.checked = preferences.haptics;
    keys.clear();
    enter('settings');
    byId('settings-done').focus({ preventScroll: true });
  }

  function closeSettings() {
    enter(settingsPhase);
    byId(settingsPhase === 'gate' ? 'gate-settings' : 'pause-settings').focus({ preventScroll: true });
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen?.();
      else await byId('game').requestFullscreen?.({ navigationUI: 'hide' });
    } catch {}
  }

  function showBest() {
    ui['gate-best'].textContent = best ? 'PB  ' + formatTime(best.time) : '';
    ui['hud-best'].textContent = best ? 'BEST  ' + formatTime(best.time) : '';
  }

  function start() {
    if (!ready) return;
    unmuteGesture();
    resetCar(car, -5);
    cameras.reset();
    spray.clear();
    marks.clear();
    brakeHeat = 0;
    previous = copyPose(car);
    displayed = previous;
    attempt = newAttempt();
    referenceBest = best;
    tape = new Tape();
    chapterTimes = [0];
    hadBest = false;
    clock = 0;
    accumulator = 0;
    countdown = 3;
    lastCount = 3;
    steps = 0;
    frameBudget.clearWindow();
    splitVisibleTo = 0;
    ui['attempt-status'].textContent = '';
    ui['split-display'].hidden = true;
    ui.countdown.classList.remove('go');
    ui.countdown.textContent = '3';
    ui.countdown.hidden = false;
    enter('countdown');
    audio.cue('count');
  }

  function startGate() {
    resetCar(car, -5);
    cameras.reset();
    spray.clear();
    marks.clear();
    brakeHeat = 0;
    previous = copyPose(car);
    displayed = previous;
    enter('gate');
  }

  function showInspectionMode() {
    needsRedraw = true;
    for (const mode of INSPECTION_MODES) byId('inspect-' + mode).setAttribute('aria-pressed', String(mode === inspection.mode));
    for (const [index, label] of INSPECTION_WHEELS.entries()) {
      byId('inspect-wheel-' + label.toLowerCase()).setAttribute('aria-pressed', String(index === inspection.wheel));
    }
    ui['inspection-corners'].hidden = inspection.mode !== 'wheel';
    if (inspection.mode !== 'wheel') return;
    const wheel = displayed.wheels[inspection.wheel];
    setText(ui['inspection-load'], String(Math.round(wheel.load * 100)) + '% NOMINAL LOAD');
    setText(ui['inspection-travel'], ((wheel.tireDeflection || 0) * 1000).toFixed(1) + ' MM TIRE DEFLECTION');
  }

  function openInspection() {
    if (!ready) return;
    resetCar(car, -5);
    previous = copyPose(car);
    displayed = previous;
    spray.clear();
    marks.clear();
    brakeHeat = 0;
    keys.clear();
    inspection.select('exterior');
    enter('inspection');
    showInspectionMode();
    byId('inspect-exterior').focus({ preventScroll: true });
  }

  function closeInspection() {
    startGate();
    byId('inspect-car').focus({ preventScroll: true });
  }

  function nextInspectionMode() {
    const next = (INSPECTION_MODES.indexOf(inspection.mode) + 1) % INSPECTION_MODES.length;
    inspection.select(INSPECTION_MODES[next]);
    showInspectionMode();
  }

  function pause() {
    if (!active(phase)) return;
    rumble.release();
    resumePhase = phase;
    accumulator = 0;
    enter('paused');
    byId('resume').focus({ preventScroll: true });
  }

  function resume() {
    if (phase !== 'paused') return;
    unmuteGesture();
    enter(resumePhase);
    byId('resume').blur();
  }

  function recover() {
    if (phase !== 'running') return;
    rumble.release();
    attempt.eligible = false;
    attempt.recoveries++;
    resetCar(car, recoveryDistance(car, attempt));
    cameras.reset();
    spray.clear(clock);
    marks.lift();
    previous = copyPose(car);
    displayed = previous;
    ui['attempt-status'].textContent = 'RECOVERED · RECORD INELIGIBLE';
  }

  function finish() {
    hadBest = attempt.eligible && (!best || clock < best.time);
    if (hadBest) {
      best = { time: clock, splits: [...attempt.splits] };
      writeBest(best);
      showBest();
    }
    ui['finish-tag'].textContent = hadBest ? 'NEW PERSONAL BEST' : 'BLACKGLASS PASS';
    ui['finish-time'].textContent = formatTime(clock);
    ui['finish-note'].textContent = attempt.eligible
      ? best ? 'Personal best ' + formatTime(best.time) : ''
      : 'Recovery used. This run is ineligible for a record.';
    let earlier = 0;
    ui['finish-splits'].replaceChildren(...attempt.splits.map((time, index) => {
      const row = document.createElement('div');
      const title = document.createElement('span');
      const value = document.createElement('strong');
      const delta = document.createElement('strong');
      row.className = 'split-row';
      title.textContent = SECTOR_NAMES[index];
      value.textContent = formatTime(time - earlier);
      value.setAttribute('title', 'Cumulative ' + formatTime(time));
      if (attempt.eligible && referenceBest) {
        const bestSector = referenceBest.splits[index] - (referenceBest.splits[index - 1] ?? 0);
        const difference = time - earlier - bestSector;
        delta.textContent = formatDelta(difference);
        delta.className = difference < 0 ? 'sector-delta gain' : 'sector-delta';
      }
      row.append(title, value, delta);
      earlier = time;
      return row;
    }));
    ui.countdown.hidden = true;
    audio.cue('finish');
    enter('finish');
    byId('retry').focus({ preventScroll: true });
  }

  function watch() {
    unmuteGesture();
    replayTime = 0;
    replayPaused = false;
    replayPose = tape.at(0);
    ui['replay-seek'].max = tape.duration;
    ui['replay-seek'].value = 0;
    cameras.replayView = 'director';
    ui['replay-camera'].textContent = 'DIRECTOR';
    cameras.reset();
    spray.clear();
    marks.clear();
    brakeHeat = 0;
    chapterButtons = chapterTimes.map((time, index) => {
      const control = document.createElement('button');
      control.type = 'button';
      control.textContent = REPLAY_CHAPTERS[index].label;
      control.addEventListener('click', () => seek(time));
      return control;
    });
    ui['replay-chapters'].replaceChildren(...chapterButtons);
    currentChapter = -1;
    enter('replay');
    byId('watch').blur();
  }

  function seek(time) {
    replayTime = clamp(time, 0, tape.duration);
    replayPose = tape.at(replayTime);
    cameras.reset();
    spray.seek(tape, replayTime);
    marks.seek(tape, replayTime);
    brakeHeat = 0;
  }

  function toggleReplay() {
    if (phase !== 'replay') return;
    if (replayTime >= tape.duration) {
      seek(0);
      replayPaused = false;
    } else replayPaused = !replayPaused;
  }

  function toggleTelemetry() {
    showTelemetry = !showTelemetry;
    ui['replay-telemetry'].hidden = !showTelemetry;
    ui['replay-telemetry-toggle'].setAttribute('aria-pressed', String(showTelemetry));
  }

  function updateTelemetry(pose) {
    for (let index = 0; index < wheelReadouts.length; index++) {
      const wheel = pose.wheels[index];
      const { row, load, bar, surface, travel } = wheelReadouts[index];
      const contactLoad = wheel.contact ? wheel.load : 0;
      const ground = wheel.contact ? wheel.surface : 'air';
      const millimetres = Math.round(wheel.compression * 1000);
      const surfaceClass = 'telemetry-wheel ' + ground;
      if (row.className !== surfaceClass) row.className = surfaceClass;
      setText(load, Math.round(contactLoad * 100) + '%');
      bar.style.transform = 'scaleX(' + clamp(contactLoad * .5, 0, 1) + ')';
      setText(surface, ground.toUpperCase());
      setText(travel, (millimetres > 0 ? '+' : '') + millimetres + ' mm');
    }
  }

  function exitReplay() {
    cameras.reset();
    spray.clear(clock);
    marks.seek(tape, tape.duration);
    enter('finish');
  }

  function changeView() {
    if (phase === 'replay') {
      ui['replay-camera'].textContent = cameras.toggleReplay().toUpperCase();
    } else if (active(phase) || phase === 'paused') {
      preferences.view = cameras.toggle();
      writePreferences(preferences);
    }
  }

  button('start', start);
  button('inspect-car', openInspection);
  button('inspect-drive', start);
  button('inspect-back', closeInspection);
  for (const mode of INSPECTION_MODES) button('inspect-' + mode, () => {
    inspection.select(mode);
    showInspectionMode();
  });
  for (const [index, label] of INSPECTION_WHEELS.entries()) button('inspect-wheel-' + label.toLowerCase(), () => {
    inspection.selectWheel(index);
    showInspectionMode();
  });
  button('pause', pause);
  button('resume', resume);
  button('retry', start);
  button('pause-retry', start);
  button('menu', startGate);
  button('watch', watch);
  button('replay-exit', exitReplay);
  button('replay-pause', toggleReplay);
  button('replay-camera', changeView);
  button('replay-telemetry-toggle', toggleTelemetry);
  button('gate-audio', toggleMute);
  button('pause-audio', toggleMute);
  button('gate-settings', openSettings);
  button('pause-settings', openSettings);
  button('settings-done', closeSettings);
  button('fullscreen', toggleFullscreen);
  ui.quality.addEventListener('change', () => {
    if (!Object.hasOwn(QUALITY, ui.quality.value)) return;
    preferences.quality = ui.quality.value;
    renderer.scale = QUALITY[preferences.quality];
    frameBudget.reset();
    needsRedraw = true;
    writePreferences(preferences);
  });
  ui.volume.addEventListener('input', () => {
    preferences.volume = Number(ui.volume.value) / 100;
    ui['volume-value'].textContent = ui.volume.value + '%';
    applySound();
    writePreferences(preferences);
  });
  ui.notes.addEventListener('change', () => {
    preferences.notes = ui.notes.checked;
    writePreferences(preferences);
  });
  ui.motion.addEventListener('change', () => {
    cameras.reducedMotion = ui.motion.checked;
    preferences.motion = ui.motion.checked ? 'reduced' : 'full';
    writePreferences(preferences);
  });
  ui.haptics.addEventListener('change', () => {
    preferences.haptics = ui.haptics.checked;
    if (!preferences.haptics) rumble.release();
    writePreferences(preferences);
  });
  ui['replay-seek'].addEventListener('input', () => seek(Number(ui['replay-seek'].value)));

  const controlKeys = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA',
    'KeyS', 'KeyD', 'Space', 'KeyC', 'KeyR', 'Escape', 'Backspace', 'Enter', 'KeyM', 'KeyF', 'KeyT', 'KeyI',
    'Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract']);
  const inspectionZoomIn = new Set(['Equal', 'NumpadAdd']);
  const inspectionZoomOut = new Set(['Minus', 'NumpadSubtract']);
  window.addEventListener('keydown', event => {
    if (!controlKeys.has(event.code)) return;
    if (phase === 'settings') {
      if (event.code === 'Escape' && !event.repeat) {
        event.preventDefault();
        closeSettings();
      }
      return;
    }
    if ((event.code === 'Enter' || event.code === 'Space') &&
      event.target instanceof HTMLButtonElement && !active(phase)) return;
    if (phase === 'inspection') {
      event.preventDefault();
      if (event.code === 'Escape' && !event.repeat) closeInspection();
      else if (event.code === 'KeyC' && !event.repeat) nextInspectionMode();
      else if (event.code === 'KeyF' && !event.repeat) toggleFullscreen();
      else if (event.code === 'ArrowLeft') inspection.orbit(-.10, 0);
      else if (event.code === 'ArrowRight') inspection.orbit(.10, 0);
      else if (event.code === 'ArrowUp') inspection.orbit(0, .059);
      else if (event.code === 'ArrowDown') inspection.orbit(0, -.059);
      else if (inspectionZoomIn.has(event.code)) inspection.zoom(-.22);
      else if (inspectionZoomOut.has(event.code)) inspection.zoom(.22);
      return;
    }
    if (event.target === ui['replay-seek'] && ['ArrowRight', 'ArrowLeft'].includes(event.code)) return;
    event.preventDefault();
    keys.add(event.code);
    if (event.repeat) return;
    if (event.code === 'Escape') {
      if (phase === 'paused') resume();
      else if (phase === 'replay') exitReplay();
      else pause();
    } else if (event.code === 'Enter') {
      if (phase === 'gate') start();
      else if (phase === 'paused') resume();
      else if (phase === 'finish') start();
    } else if (event.code === 'KeyR' && phase !== 'gate') start();
    else if (event.code === 'KeyI' && phase === 'gate') openInspection();
    else if (event.code === 'KeyC') changeView();
    else if (event.code === 'Backspace') recover();
    else if (event.code === 'Space' && phase === 'replay') toggleReplay();
    else if (event.code === 'KeyT' && phase === 'replay') toggleTelemetry();
    else if (event.code === 'KeyM') toggleMute();
    else if (event.code === 'KeyF') toggleFullscreen();
  });
  window.addEventListener('keyup', event => keys.delete(event.code));
  window.addEventListener('blur', () => { keys.clear(); rumble.release(); });
  window.addEventListener('pointerdown', unmuteGesture, { once: true });
  ui.world.addEventListener('pointerdown', event => {
    if (phase !== 'inspection' || event.button !== 0 || inspectionDrag) return;
    inspectionDrag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    ui.world.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });
  ui.world.addEventListener('pointermove', event => {
    if (inspectionDrag?.id !== event.pointerId) return;
    inspection.orbit((event.clientX - inspectionDrag.x) * -.006, (event.clientY - inspectionDrag.y) * .005);
    inspectionDrag.x = event.clientX;
    inspectionDrag.y = event.clientY;
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) ui.world.addEventListener(type, event => {
    if (inspectionDrag?.id === event.pointerId) inspectionDrag = null;
  });
  ui.world.addEventListener('wheel', event => {
    if (phase !== 'inspection') return;
    event.preventDefault();
    const units = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? 240 : 1;
    inspection.zoom(clamp(event.deltaY * units, -230, 230) * .0026);
  }, { passive: false });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { keys.clear(); rumble.release(); pause(); }
  });

  const has = (...codes) => codes.some(code => keys.has(code));
  const pressed = index => padPressed(currentPad, index) && !previousPad[index];

  function pollPad(dt) {
    currentPad = Array.from(navigator.getGamepads?.() ?? []).find(pad => pad?.connected) ?? null;
    if (currentPad) {
      if (pressed(9)) {
        if (phase === 'gate' || phase === 'inspection') start();
        else if (phase === 'paused') resume();
        else if (phase === 'replay') exitReplay();
        else pause();
      }
      if (pressed(0)) {
        if (phase === 'gate' || phase === 'finish' || phase === 'inspection') start();
        else if (phase === 'paused') resume();
        else if (phase === 'replay') toggleReplay();
      }
      if (pressed(2)) {
        if (phase === 'inspection') nextInspectionMode();
        else changeView();
      }
      if (pressed(3) && !['gate', 'settings', 'inspection'].includes(phase)) start();
      if (pressed(1) && phase === 'replay') exitReplay();
      if (pressed(1) && phase === 'settings') closeSettings();
      if (pressed(1) && phase === 'inspection') closeInspection();
      if (pressed(8)) recover();
      if (pressed(4) && phase === 'finish') watch();
      if (pressed(4) && phase === 'gate') openInspection();
      if (phase === 'inspection') {
        const axis = index => Math.abs(currentPad.axes[index] || 0) > .12 ? currentPad.axes[index] : 0;
        inspection.orbit(axis(0) * dt * 2.1, axis(1) * -dt * 1.3);
        inspection.zoom((padTrigger(currentPad, 6) - padTrigger(currentPad, 7)) * dt * 2.6);
      }
    }
    previousPad = currentPad?.buttons.map(item => item.pressed) ?? [];
  }

  function inputs() {
    const left = has('KeyA', 'ArrowLeft');
    const right = has('KeyD', 'ArrowRight');
    const throttle = has('KeyW', 'ArrowUp');
    const brake = has('KeyS', 'ArrowDown');
    const axis = Number(currentPad?.axes[0] ?? 0);
    const analog = Math.sign(axis) * Math.max(0, (Math.abs(axis) - .065) / .935);
    return {
      steer: left || right ? Number(right) - Number(left) : analog,
      throttle: throttle ? 1 : padTrigger(currentPad, 7),
      brake: brake ? 1 : padTrigger(currentPad, 6),
      handbrake: Number(has('Space') || padPressed(currentPad, 5)),
      keyboard: !currentPad || left || right
    };
  }

  function runStep(input) {
    previous = copyPose(car);
    stepCar(car, input, STEP);
    const crossing = checkGate(attempt, previous, car, clock, STEP);
    clock += STEP;
    steps++;
    if (crossing?.finished) {
      clock = crossing.time;
      const endpoint = interpolatePose(previous, copyPose(car), clamp(1 - (steps * STEP - clock) / STEP, 0, 1));
      tape.push(endpoint, clock);
      displayed = endpoint;
      finish();
      return;
    }
    if (steps % replayInterval === 0) {
      tape.push(car, clock);
      spray.update(car, clock);
      marks.update(car, clock);
    }
    const nextChapter = REPLAY_CHAPTERS[chapterTimes.length];
    if (nextChapter && car.s >= nextChapter.at) chapterTimes.push(clock);
    if (crossing && crossing.sector >= 0) {
      splitVisibleTo = clock + 4.5;
      const splitIndex = crossing.sector;
      const delta = referenceBest ? crossing.time - referenceBest.splits[splitIndex] : null;
      ui['split-time'].textContent = 'S' + (splitIndex + 1) + '  ' + formatTime(crossing.time);
      ui['split-delta'].textContent = delta !== null && attempt.eligible ? formatDelta(delta) : '';
      ui['split-delta'].className = delta < 0 ? 'gain' : '';
      ui['split-display'].hidden = false;
      audio.cue('sector');
    }
  }

  function updateHUD(pose) {
    const s = clamp(pose.s, 0, COURSE_LENGTH);
    const sector = Math.min(2, Math.max(0, attempt.nextGate - 1));
    setText(ui['sector-name'], SECTOR_NAMES[sector].toUpperCase());
    setText(ui.clock, formatTime(clock));
    setText(ui.distance, ((COURSE_LENGTH - s) / 1000).toFixed(2) + ' KM');
    ui.progress.style.transform = 'scaleX(' + s / COURSE_LENGTH + ')';
    const metre = Math.round(s);
    if (metre !== lastMetre) {
      rail.setAttribute('aria-valuenow', String(metre));
      lastMetre = metre;
    }
    if (clock > splitVisibleTo) ui['split-display'].hidden = true;
    setText(ui.gear, pose.gear > 0 ? String(pose.gear) : 'R');
    setText(ui.speed, String(Math.round(pose.speed * 3.6)));
    ui.tach.style.transform = 'scaleX(' + clamp((pose.rpm - 800) / 6400, 0, 1) + ')';
    ui.tach.className = pose.rpm > 6600 ? 'redline' : '';
    ui.instruments.className = cameras.view === 'cockpit' ? 'instruments cockpit' : 'instruments';
    const note = preferences.notes && phase === 'running' ? nextNote(s, pose.speed) : null;
    ui['road-cue'].hidden = !note;
    if (note && note !== lastNote) {
      ui['pace-symbol'].textContent = note.symbol;
      ui['pace-title'].textContent = note.title;
      ui['pace-detail'].textContent = note.detail;
      ui['road-cue'].className = note.hazard ? 'road-cue hazard' : 'road-cue';
    }
    if (note) {
      const ahead = Math.max(0, Math.ceil((note.at - s) / 5) * 5);
      setText(ui['pace-distance'], ahead ? ahead + ' M' : '');
    }
    lastNote = note;
  }

  function update(dt) {
    pollPad(dt);
    if (phase === 'countdown') {
      countdown -= dt;
      const shown = Math.ceil(countdown);
      if (shown > 0 && shown !== lastCount) {
        lastCount = shown;
        ui.countdown.textContent = String(shown);
        audio.cue('count');
      }
      if (countdown <= 0) {
        enter('running');
        ui.countdown.textContent = 'GO';
        ui.countdown.classList.add('go');
        tape.push(car, 0);
        audio.cue('go');
      }
    } else if (phase === 'running') {
      const input = inputs();
      accumulator += dt;
      while (phase === 'running' && accumulator >= STEP) {
        runStep(input);
        accumulator -= STEP;
      }
      if (phase === 'running') {
        displayed = interpolatePose(previous, car, accumulator / STEP);
      }
      if (clock > .78) ui.countdown.hidden = true;
    } else if (phase === 'replay') {
      if (!replayPaused) {
        replayTime = Math.min(tape.duration, replayTime + dt);
        replayPose = tape.at(replayTime);
        spray.update(replayPose, replayTime, tape);
        marks.update(replayPose, replayTime, tape);
        if (replayTime >= tape.duration) replayPaused = true;
      }
      ui['replay-seek'].value = replayTime;
      setText(ui['replay-time'], formatTime(replayTime, 1) + ' / ' + formatTime(tape.duration, 1));
      const icon = replayPaused ? '▶' : 'Ⅱ';
      if (ui['replay-pause'].textContent !== icon) {
        ui['replay-pause'].textContent = icon;
        ui['replay-pause'].setAttribute('aria-label', replayPaused ? 'Play replay' : 'Pause replay');
      }
      const chapter = chapterTimes.findLastIndex(time => time <= replayTime);
      if (chapter !== currentChapter) {
        currentChapter = chapter;
        chapterButtons.forEach((control, index) => control.setAttribute('aria-current', String(index === chapter)));
      }
    }
    if (active(phase)) updateHUD(displayed);
  }

  function paint(now) {
    if (!boot.firstFrame) boot.firstFrame = clockNow();
    else if (!boot.secondFrame) boot.secondFrame = clockNow();
    const elapsed = lastFrame ? (now - lastFrame) / 1000 : 0;
    lastFrame = now;
    if (qa && phase !== 'inspection' && elapsed > 0 && elapsed < 2) {
      intervals[frameIndex % frameCapacity] = elapsed * 1000;
      frameIndex++;
    }
    const dt = Math.min(.25, elapsed);
    update(dt);
    const pose = phase === 'replay' ? replayPose : displayed;
    const pausedPhase = phase === 'paused' || (phase === 'settings' && settingsPhase === 'paused');
    const cameraPhase = pausedPhase ? resumePhase : phase === 'settings' ? 'gate' : phase;
    const inspecting = phase === 'inspection';
    if (phase === 'photo') scene = photoScene(pose);
    else scene = inspecting ? inspection.scene(pose) :
      cameras.get(pose, cameraPhase, pausedPhase || (phase === 'replay' && replayPaused) ? 0 : dt);
    const adaptive = preferences.quality === 'adaptive' && scaleOverride === null;
    if (adaptive) {
      if (active(phase) || (phase === 'replay' && !replayPaused)) frameBudget.sample(elapsed * 1000);
      scene.scale = frameBudget.scale;
    }
    const effects = preferences.quality !== 'performance' && (!adaptive || frameBudget.scale >= .76);
    scene.shadows = effects;
    scene.reflections = effects;
    scene.materialDetail = effects || inspecting;
    if (phase === 'photo') brakeHeat = photoShot.heat ?? 0;
    else heatBrakes(pose, phase === 'running' || (phase === 'replay' && !replayPaused) ? dt : 0);
    pose.brakeHeat = brakeHeat;
    scene.vehicle = pose;
    if (phase === 'photo') {
      photoFrames++;
      // Fixed 60 Hz clock so look-dev frames are repeatable (exhaust, spray).
      spray.update(pose, 2 + photoFrames / 60);
    }
    const still = inspecting && !inspectionDrag && !currentPad && !capture;
    const cameraKey = still ? scene.eye.join(',') + '|' + scene.target.join(',') + '|' +
      scene.fov + '|' + ui.world.clientWidth + 'x' + ui.world.clientHeight : '';
    if (!still || needsRedraw || cameraKey !== stationaryFrame) {
      const drawables = model.drawables(pose, Boolean(scene.cockpit), scene);
      renderer.render(scene, [...environment, ...marks.drawables(), ...drawables, ...carShadow.drawables(pose, scene)], spray.points());
      stationaryFrame = cameraKey;
      needsRedraw = false;
    }
    if (phase === 'replay') {
      setText(ui['replay-shot'], scene.name);
      if (showTelemetry) updateTelemetry(pose);
    }
    rumble.update(currentPad, pose, dt, phase === 'running' && preferences.haptics &&
      !document.hidden && document.hasFocus?.() !== false);
    audio.update(pose, listener(scene), dt, {
      enabled: !inspecting && !pausedPhase && phase !== 'finish' && (phase !== 'replay' || !replayPaused),
      trackside: Boolean(scene.trackside), cockpit: Boolean(scene.cockpit)
    });
    if (capture) copyCaptureFrame(now);
    if (!ready) markReady();
    requestAnimationFrame(paint);
  }

  function markReady() {
    ready = true;
    boot.ready = clockNow();
    byId('start').disabled = false;
    byId('inspect-car').disabled = false;
    byId('game').classList.remove('booting');
  }

  function startCapture() {
    if (capture) return false;
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(1280, ui.world.width);
    canvas.height = Math.round(canvas.width * ui.world.height / ui.world.width);
    const context = canvas.getContext('2d', { alpha: false });
    const stream = canvas.captureStream(0);
    const audioStream = audio.captureStream();
    if (audioStream) for (const track of audioStream.getAudioTracks()) stream.addTrack(track);
    const codec = ['video/webm;codecs=vp8,opus', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, { mimeType: codec, videoBitsPerSecond: 3600000 });
    const chunks = [];
    const complete = new Promise((resolve, reject) => {
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }));
      recorder.onerror = reject;
    });
    capture = { canvas, context, recorder, complete, stream, last: 0 };
    recorder.start(1000);
    copyCaptureFrame(performance.now());
    return true;
  }

  function copyCaptureFrame(now) {
    if (now - capture.last < 32) return;
    const { canvas, context, stream } = capture;
    const pose = phase === 'replay' ? replayPose : displayed;
    const time = phase === 'replay' ? replayTime : clock;
    capture.last = now;
    context.drawImage(ui.world, 0, 0, canvas.width, canvas.height);
    context.fillStyle = '#111c22b8';
    context.fillRect(20, 20, 253, 78);
    context.fillStyle = '#ff7246';
    context.font = 'bold 14px Arial';
    const label = phase === 'replay' ? 'REPLAY  /  ' + (scene?.name ?? 'BLACKGLASS PASS') : 'BLACKGLASS PASS';
    context.fillText(label, 33, 44);
    context.fillStyle = '#f7f5ed';
    context.font = 'bold 30px Arial';
    context.fillText(formatTime(time), 33, 78);
    const speed = String(Math.round(pose.speed * 3.6)) + ' KM/H';
    context.textAlign = 'right';
    context.font = 'bold 20px Arial';
    context.fillText(speed, 259, 78);
    context.textAlign = 'left';
    if (phase === 'countdown' || (phase === 'running' && clock < .78)) {
      context.font = 'bold italic 104px Arial';
      context.textAlign = 'center';
      context.fillText(ui.countdown.textContent, canvas.width * .5, canvas.height * .50);
      context.textAlign = 'left';
    }
    if (phase === 'finish' || phase === 'paused') {
      context.fillStyle = '#111c22b8';
      context.fillRect(canvas.width * .5 - 147, canvas.height * .5 - 41, 294, 82);
      context.fillStyle = '#fff1dc';
      context.font = 'bold 24px Arial';
      context.textAlign = 'center';
      context.fillText(phase === 'finish' ? 'STAGE COMPLETE' : 'PAUSED', canvas.width * .5, canvas.height * .5 + 7);
      context.textAlign = 'left';
    }
    stream.getVideoTracks()[0].requestFrame();
  }

  async function stopCapture() {
    if (!capture) return null;
    const current = capture;
    capture = null;
    current.recorder.stop();
    const blob = await current.complete;
    for (const track of current.stream.getVideoTracks()) track.stop();
    return blob;
  }

  // Look-development photo mode (QA only): a settled car at a fixed stage
  // position, framed by one of the real camera rigs or an explicit camera.
  // Every comparison between builds uses exactly the same frame.
  let photoShot = null;
  let photoFrames = 0;
  function photo({ s = 0, offset = 0, view = 'chase', eye, target, fov, settle = 1.5, at, height, side, aim, from, heat, dof } = {}) {
    resetCar(car, s, offset);
    const hold = { steer: 0, throttle: 0, brake: 1, handbrake: 1, keyboard: true };
    for (let step = 0; step < Math.round(settle / STEP); step++) stepCar(car, hold, STEP);
    previous = copyPose(car);
    displayed = previous;
    spray.clear(2);
    cameras.reset();
    photoShot = { view, eye, target, fov, at, height, side, aim, from, heat, dof };
    photoFrames = 0;
    enter('photo');
    return copyPose(car);
  }
  function photoScene(pose) {
    const { view, eye, target, fov, at, height, side, aim, from } = photoShot;
    // aim/from: car-local [right, up, forward] points for close-up look-dev.
    const local = p => p && [pose.x + p[0] * Math.cos(pose.heading) + p[2] * Math.sin(pose.heading),
      pose.y + p[1], pose.z - p[0] * Math.sin(pose.heading) + p[2] * Math.cos(pose.heading)];
    let shot;
    if (view === 'cockpit') shot = cameras.cockpit(pose);
    else if (view === 'hero') shot = cameras.hero(pose, 0);
    else if (view === 'finish') shot = cameras.finish(pose);
    else if (view === 'trackside') shot = cameras.trackside(pose, at ?? pose.s + 25, side ?? 6, height ?? 1.1, 'TRACKSIDE', fov ?? .72);
    else shot = cameras.chase(pose);
    shot = { ...shot, ...(eye ? { eye } : {}), ...(target ? { target } : {}), ...(from ? { eye: local(from) } : {}),
      ...(aim ? { target: local(aim) } : {}), ...(fov ? { fov } : {}) };
    if (photoShot.dof) shot.focus = Math.hypot(shot.eye[0] - pose.x, shot.eye[1] - pose.y - .18, shot.eye[2] - pose.z);
    shot.fog = smoothStep(1770, 2130, pose.s) * (1 - smoothStep(2380, 2550, pose.s));
    shot.fogCeiling = 100;
    shot.waterPlane = shot.cockpit ? undefined : wetMirrorPlane(pose);
    return shot;
  }

  function rendererInfo() {
    const gl = renderer.gl;
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      browser: navigator.userAgent,
      vendor: gl.getParameter(debug?.UNMASKED_VENDOR_WEBGL ?? gl.VENDOR),
      renderer: gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      width: ui.world.width, height: ui.world.height,
      triangles: renderer.stats?.triangles
    };
  }

  if (qa) {
    window.__firstLight = Object.freeze({
      snapshot: () => ({
        phase, time: clock, car: structuredClone(car), attempt: structuredClone(attempt),
        best: structuredClone(best), hadBest, view: cameras.view,
        inspection: phase === 'inspection'
          ? { mode: inspection.mode, wheel: inspection.wheel, eye: [...inspection.scene(displayed).eye] } : null,
        replay: { time: replayTime, duration: tape.duration, paused: replayPaused, car: structuredClone(replayPose), shot: scene?.name }
      }),
      renderer: rendererInfo,
      frameTimes: () => {
        const consecutive = Math.max(0, frameIndex - frameCapacity);
        return Array.from({ length: Math.min(frameCapacity, frameIndex) }, (_, index) => intervals[(consecutive + index) % frameCapacity]);
      },
      clearFrameTimes: () => { frameIndex = 0; intervals.length = 0; },
      photo, photoFrames: () => photoFrames, marks: () => marks.stats(),
      audio: () => ({ state: audio.context?.state ?? 'none', engine: Boolean(audio.engine), error: audio.engineError ?? null }),
      // Look-dev: lay a whole fixed-step run's tyre marks with the given driver.
      simulateMarks: driver => {
        const ghost = createCar(-5);
        marks.clear();
    brakeHeat = 0;
        for (let i = 0; i < 240 / STEP && ghost.s < COURSE_LENGTH; i++) {
          stepCar(ghost, driver(ghost), STEP);
          if (i % 2) marks.update(copyPose(ghost), (i + 1) * STEP);
        }
        needsRedraw = true;
        return marks.stats();
      },
      post: settings => (renderer.post ? Object.assign(renderer.post.settings, settings ?? {}) : null),
      atmosphere: (name, x, y) => renderer.atmosphere?.probe(name, x, y) ?? null,
      clouds: settings => (renderer.clouds ? Object.assign(renderer.clouds, settings ?? {}) && { coverage: renderer.clouds.coverage, density: renderer.clouds.density } : null),
      // Baked terrain: bake time and how far the ground stays below the
      // carriageway (negative clearance would poke through the asphalt).
      terrain: () => {
        const terrain = renderer.terrain;
        if (!terrain) return null;
        let worst = { clearance: Infinity };
        for (let s = 0; s <= COURSE_LENGTH; s += 0.5) {
          const p = sample(s);
          for (let offset = -4.5; offset <= 4.5; offset += 0.5) {
            const [x, y, z] = roadPoint(p, offset);
            const clearance = y - terrain.heightAt(x, z);
            if (clearance < worst.clearance) worst = { clearance, s, offset };
          }
        }
        return { bakeMilliseconds: terrain.bakeMilliseconds, timing: terrain.timing, worst, boot };
      },
      startCapture, stopCapture
    });
  }

  applySound();
  byId('fullscreen').hidden = typeof byId('game').requestFullscreen !== 'function';
  show();
  showBest();
  requestAnimationFrame(paint);
}

function boot() {
  try {
    initialize();
  } catch (error) {
    console.error(error);
    byId('gate').hidden = true;
    byId('fatal').hidden = false;
    byId('fatal-message').textContent = error.message + ' Try a desktop browser with hardware acceleration enabled.';
  }
}

// initialize() blocks the main thread for seconds (terrain bake, shader compiles). Yield once so the
// browser first paints the static gate with its loading line; otherwise the tab stays blank.
// The qa-production sandbox has no timers and boots inline.
if (typeof setTimeout === 'function') requestAnimationFrame(() => setTimeout(boot));
else boot();
