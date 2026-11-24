// Use presented-frame cadence as a conservative signal. Fixed presets remain
// available for comparisons. A window and asymmetric thresholds keep buffers
// from reallocating for a single slow frame or a 60 Hz vsync cadence.
const scales = [1, .88, .76, .64, .56];
const windowSize = 42;

export class FrameBudget {
  constructor() {
    this.reset();
  }

  reset() {
    this.level = 0;
    this.fastWindows = 0;
    this.clearWindow();
  }

  clearWindow() {
    this.count = 0;
    this.over = 0;
    this.headroom = 0;
  }

  get scale() {
    return scales[this.level];
  }

  sample(ms) {
    if (ms < 3 || ms > 140) return;
    if (ms > 20.8) this.over++;
    if (ms < 14) this.headroom++;
    this.count++;
    if (this.count < windowSize) return;

    if (this.over >= 12) {
      const change = this.over >= 33 ? 2 : 1;
      this.level = Math.min(scales.length - 1, this.level + change);
      this.fastWindows = 0;
    } else {
      this.fastWindows = this.headroom >= 38 ? this.fastWindows + 1 : 0;
      if (this.fastWindows === 4 && this.level > 0) {
        this.level--;
        this.fastWindows = 0;
      }
    }
    this.clearWindow();
  }
}
