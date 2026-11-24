# Status

**2026-11-24 — M0, M1, M2 done.** 430 KB / 1,400 KB. Suite green, run times bit-identical.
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

## M2 done (same day) — 478 KB, 4.0 ms GPU median @1080p
- `src/atmosphere.js`: Hillaire LUTs (transmittance 256×64 + multi-scatter 32×32 baked once — sun
  is fixed; sky-view 192×108 + ambient irradiance 32×16 re-derived when eye altitude moves >6 m).
  World y=0 = 1.9 km ASL, SUN_ILLUMINANCE 6.2 scene units. Irradiance includes snow ground bounce and
  a "valley horizon" band of sunlit slopes (terrain interreflection). Per-pixel clear-air aerial
  perspective (6 steps). Renderer keeps old hand-tuned functions behind `#ifndef PHYSICAL_SKY`.
- `src/probe.js`: 128² HDR cube around the car, one face/frame (scenery via distant shader + sky),
  GGX-prefiltered into 6 roughness mips every 6 frames; used by `environmentReflection()`.
- `src/clouds.js`: volumetric cumulus 1500–2600 m local, half-res march (56 steps, 6 light steps,
  Wrenninge octaves, dual HG), Perlin-Worley 64³ + Worley 32³ baked at load (units 15 / 9).
  Composited in the sky pass; the probe uses the old 2D clouds.
- Paint: clearcoat roughness 0.075, binder ×0.58, full Fresnel weight. Specular AA now uses the
  geometric normal (the orange-peel micro-normal was blurring every reflection).
- Grade: compensation −0.1, saturation 1.2, white balance (0.9, 1.0, 1.16).
- Debug: `post({debugView})` 1 motion, 2 AO, 3/4 probe panorama; `clouds({coverage, density})`;
  `atmosphere(lut, x, y)` readback. lookdev `--debug 3`, `--clouds '{}'`; stations sky-sun / sky-away.

Lessons (GPU/ANGLE-D3D11): reversed-edge `smoothstep` returns 0; implicit-LOD `texture()` inside
data-dependent loops returns 0 — use `textureLod`.

## Next: M3 terrain
Light and sky now read as real; the coarse vertex-coloured mountains are the weakest element in
every frame. Open polish for M2: clouds a touch soft and could take warmer sunlit sides; mist has
no light shafts yet; probe could go to 256².

Known nits: favicon 404s in console; GTAO slightly noisy on the car body under motion.
