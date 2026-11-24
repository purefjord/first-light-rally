import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const script = await readFile(new URL('./qa-gpu.js', import.meta.url), 'utf8');

function harness(hasExtension = true) {
  const frames = [];
  const state = { available: true, disjoint: false, active: null, drawn: 0, deleted: 0 };
  const gl = {
    QUERY_RESULT_AVAILABLE: 1,
    QUERY_RESULT: 2,
    getExtension: () => hasExtension ? { GPU_DISJOINT_EXT: 3, TIME_ELAPSED_EXT: 4 } : null,
    getParameter: () => state.disjoint,
    isContextLost: () => false,
    createQuery: () => ({}),
    beginQuery: (_, query) => { state.active = query; },
    endQuery: () => { state.active = null; },
    getQueryParameter: (_, kind) => kind === 1 ? state.available : 2750000,
    deleteQuery: () => { state.deleted++; }
  };
  class Canvas {
    id = 'world';
    getContext() { return gl; }
  }
  const window = { requestAnimationFrame: fn => frames.push(fn) };
  vm.runInNewContext(script, { window, HTMLCanvasElement: Canvas });
  new Canvas().getContext('webgl2');
  function frame() {
    window.requestAnimationFrame(function paint() { state.drawn++; });
    frames.shift()(0);
  }
  return { frame, state, timer: window.__firstLightGpuTiming };
}

test('GPU QA collects resolved queries and discards disjoint results', () => {
  const { frame, state, timer } = harness();
  timer.start();
  frame();
  state.available = false;
  frame();
  assert.equal(timer.report().pending, 2);
  state.available = true;
  frame();
  assert.equal(timer.report().samples.join(), '2.75,2.75');
  state.disjoint = true;
  frame();
  assert.equal(timer.report().disjointEvents, 1);
  assert.equal(timer.report().dropped, 2);
  assert.equal(timer.report().pending, 0);
  assert.equal(state.drawn, 4);
  assert.equal(state.deleted, 3);
});

test('GPU QA stops sampling after draining and permits an unsupported extension', () => {
  const supported = harness();
  supported.timer.start();
  supported.frame();
  supported.timer.stop();
  supported.frame();
  assert.equal(supported.timer.report().samples.length, 1);
  assert.equal(supported.timer.report().pending, 0);
  const unsupported = harness(false);
  unsupported.timer.start();
  unsupported.frame();
  assert.equal(unsupported.timer.report().supported, false);
  assert.equal(unsupported.timer.report().samples.length, 0);
  assert.equal(unsupported.state.drawn, 1);
});
