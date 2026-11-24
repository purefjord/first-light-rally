// Optional Playwright instrumentation. This script is never bundled into the game.
(() => {
  const getContext = HTMLCanvasElement.prototype.getContext;
  const schedule = window.requestAnimationFrame.bind(window);
  const pending = [];
  let gl;
  let timer;
  let recording = false;
  let samples = [];
  let dropped = 0;
  let disjointEvents = 0;

  HTMLCanvasElement.prototype.getContext = function (type, ...args) {
    const context = getContext.call(this, type, ...args);
    if (type === 'webgl2' && this.id === 'world' && context && !gl) {
      gl = context;
      timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    }
    return context;
  };

  function discardPending() {
    for (const query of pending) gl.deleteQuery(query);
    pending.length = 0;
  }

  function collect() {
    if (gl.getParameter(timer.GPU_DISJOINT_EXT)) {
      disjointEvents++;
      dropped += pending.length;
      discardPending();
      return false;
    }
    while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const query = pending.shift();
      const nanoseconds = gl.getQueryParameter(query, gl.QUERY_RESULT);
      gl.deleteQuery(query);
      if (Number.isFinite(nanoseconds) && nanoseconds >= 0) samples.push(nanoseconds / 1e6);
      else dropped++;
    }
    return true;
  }

  window.requestAnimationFrame = function (callback) {
    if (callback.name !== 'paint') return schedule(callback);
    return schedule(now => {
      if (!timer || (!recording && !pending.length)) return callback(now);
      const ready = collect();
      if (!recording) return callback(now);
      if (!ready || pending.length >= 24 || gl.isContextLost()) {
        dropped++;
        return callback(now);
      }
      const query = gl.createQuery();
      if (!query) {
        dropped++;
        return callback(now);
      }
      gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      try {
        return callback(now);
      } finally {
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        pending.push(query);
      }
    });
  };

  window.__firstLightGpuTiming = Object.freeze({
    start() {
      discardPending();
      samples = [];
      dropped = 0;
      disjointEvents = 0;
      recording = true;
    },
    stop() { recording = false; },
    report: () => ({
      supported: Boolean(timer), pending: pending.length, dropped, disjointEvents, samples: [...samples]
    })
  });
})();
