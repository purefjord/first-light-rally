# Status

**2026-11-24 — M0 + M1 done.** 430 KB / 1,400 KB. Suite green, run times bit-identical.
Whole frame 3.7 ms GPU median at 1080p on the Arc B580 (shots.py --gpu).

## What exists
- **M0 tooling:** `tools/lookdev.py` (14 deterministic photo-mode stations → PNG/JPG + sheet.jpg;
  `--post '{json}'` overrides grading live), `tools/shots.py` (real-time QA-driven run; `--stop S`,
  `--debug-views` = motion vectors + AO, `--gpu` = WebGL command time). QA API (`?qa`):
  `__firstLight.photo({s, offset, view: chase|cockpit|hero|finish|trackside, at, side, height, fov})`,
  `photoFrames()`, `post({...settings, debugView: 0|1|2})`.
- **M1 pipeline** (`src/post.js`, wired in `renderer.js`): RGBA16F scene + RGBA16F motion (xy = uv
  delta, z = hero-car flag) + 32F depth → depth prepass (invariant gl_Position) → GTAO (2 slices × 6
  steps, full res, 4×4 bilateral, unit 4) → lit pass (AO on ambient, partial on specular) → TAA (Halton
  jitter, dilated motion, Catmull-Rom history, YCoCg variance clip) → motion blur (1/90 s shutter,
  12 taps, depth-aware, hero car ×0.18) → centre-weighted log-lum meter + adaptation → 6-level bloom
  → AgX + slope/power/saturation look, sharpen, vignette, grain → canvas. Fallback without
  EXT_color_buffer_float = old LDR path (`present()` in shaders); qa-production exercises that path.
- Shots: `docs/shots/v1.5/`, `docs/shots/m1/`.

## Next: M2 (sky, sun, atmosphere, IBL)
The remaining flatness is lighting content: sky fill ≈ sun (ratio should be ~1:6), painted sky and
aerial haze. M2 replaces `atmosphere` in renderer.js with Hillaire LUTs, proper sun/sky units,
volumetric clouds, IBL for car paint/glass.

Known nits: favicon 404s in console; GTAO slightly noisy on the car body under motion.
