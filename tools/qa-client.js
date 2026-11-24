export function attachDriver(sample, drive) {
  const gamepad = {id: 'First Light QA standard pad', index: 0, connected: true,
    mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0],
    buttons: Array.from({length: 17}, () => ({value: 0, pressed: false, touched: false}))};
  Object.defineProperty(navigator, 'getGamepads', {configurable: true, value: () => line ? [gamepad] : []});
  const traces = {run: [], replay: []};
  let line = null;
  let lastRun = -1;
  let lastReplay = -1;
  let galleryWet = new Array(4).fill(null);
  let outsideAtGallery = Infinity;
  let maxOffset = 0;
  let minOffset = 0;
  let peakSpeed = 0;
  let gallerySpeed = null;
  function setTrigger(index, value) {
    const button = gamepad.buttons[index];
    button.value = value;
    button.pressed = value > .12;
    button.touched = value > 0;
  }
  function compact(t, c) {
    return {t, s: c.s, x: c.x, z: c.z, offset: c.offset, throttle: c.throttle,
      steer: c.steer, speed: c.speed, wheels: c.wheels.map(w => [w.steer, w.spin, w.compression, w.wet, w.slip])};
  }
  window.__qaDriver = {
    line(value) {
      line = value;
      lastRun = -1;
      lastReplay = -1;
      traces.run.length = 0;
      traces.replay.length = 0;
      galleryWet.fill(null);
      outsideAtGallery = Infinity;
      maxOffset = 0;
      minOffset = 0;
      peakSpeed = 0;
      gallerySpeed = null;
    },
    report() {return {galleryWet, outsideAtGallery, minOffset, maxOffset, peakSpeed, gallerySpeed,
      runSamples: traces.run.length, replaySamples: traces.replay.length};},
    traces,
  };
  function tick(timestamp) {
    const data = window.__firstLight?.snapshot();
    if (data?.phase === 'running' && line) {
      const car = data.car;
      const control = drive(car, line, sample);
      gamepad.timestamp = timestamp;
      gamepad.axes[0] = Math.sign(control.steer) * (.065 + Math.abs(control.steer) * .935);
      setTrigger(6, control.brake);
      setTrigger(7, control.throttle);
      maxOffset = Math.max(maxOffset, car.offset);
      minOffset = Math.min(minOffset, car.offset);
      peakSpeed = Math.max(peakSpeed, car.speed);
      if (car.s > 696 && car.s < 854) {
        outsideAtGallery = Math.min(outsideAtGallery, car.offset);
        if (car.s > 702 && gallerySpeed === null) gallerySpeed = car.speed;
        car.wheels.forEach((wheel, i) => {
          if (wheel.wet > .30 && galleryWet[i] === null) galleryWet[i] = {s: car.s, offset: car.offset, t: data.time};
        });
      }
      if (data.time !== lastRun && car.s > 686 && car.s < 865) {
        traces.run.push(compact(data.time, car));
        lastRun = data.time;
      }
    } else {
      gamepad.axes[0] = 0;
      setTrigger(6, 0);
      setTrigger(7, 0);
    }
    if (data?.phase === 'replay' && line && data.replay.car) {
      const car = data.replay.car;
      if (data.replay.time !== lastReplay && car.s > 686 && car.s < 865) {
        traces.replay.push(compact(data.replay.time, car));
        lastReplay = data.replay.time;
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}
