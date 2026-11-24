# Status

**State (2026-11-24): M0, M1, M2 done; M3 (terrain) is next.** 478 KB / 1,400 KB.
Tests green (qa-sim, qa-dynamics, node --test 10/10, qa-production), run times bit-identical
(1:52.993 / 1:53.736 / 1:53.636). Whole frame 4.0 ms GPU median at 1080p on the Arc B580.
Plan: `docs/PLAN.md`. Before/after frames: `docs/shots/{v1.5,m1,m2}/`.

## Session log
- **2026-11-24** — Took ownership of v1.5 (Codex build) from Downloads; git baseline `e1ef7b2`.
  M0 look-dev tooling, M1 HDR camera pipeline, M2 physical atmosphere + environment probe +
  volumetric clouds. User approved the plan ("go") and the M2 look; user has not yet driven it.

## NEXT STEPS
1. Start the server (from the project folder): `node tools/build.mjs; node tools/serve.mjs`
   → http://127.0.0.1:4173/first-light-rally/ (add `?qa` for the QA API).
2. Baseline frames before touching anything:
   `uv run --with playwright --with pillow python tools/lookdev.py <scratchpad>/look-before`
   then read `<out>/sheet.jpg`.
3. **M3 terrain** (see PLAN.md): replace the CPU vertex-coloured land in `src/environment.js`
   (`makeLand`, `terrain`, `mountainHeight`, `groundColor`) with a GPU heightfield + erosion filter +
   CDLOD, rock strata / snow materials. Constraint: the road corridor from `src/course.js` must stay
   exactly where it is (physics reads only course.js). `mountainHeight` is also used by the
   renderer's skyline/horizon test (`drawHorizonUniforms`) — keep an equivalent.
4. Optional M2 polish: mist light shafts, crisper/warmer clouds, probe 256².
5. Every milestone: tests (commands below), lookdev before/after → `docs/shots/<m>/`, update this
   file, commit.

Tests: `node tools/build.mjs; node tools/qa-sim.mjs; node tools/qa-dynamics.mjs;
node --test tools/test-runs.mjs tools/test-qa-gpu.mjs; node tools/qa-production.mjs`
Perf: `uv run --with playwright python tools/shots.py <out> --skip-intro --stop 500 --gpu`

## What exists
- **Tooling:** `tools/lookdev.py` (16 deterministic photo-mode stations incl. sky-sun/sky-away →
  PNG/JPG + sheet.jpg; `--only a,b`, `--post '{json}'`, `--clouds '{json}'`, `--debug 1,2,3`),
  `tools/shots.py` (real-time QA-driven run; `--stop S`, `--debug-views`, `--gpu`, `--skip-intro`).
  Both use installed Chrome (`channel=chrome`; Playwright's bundled browser version mismatches).
  QA API (`?qa`): `__firstLight.photo({s, offset, view: chase|cockpit|hero|finish|trackside, at,
  side, height, fov, eye, target})`, `photoFrames()`, `post({...settings, debugView})` (1 motion,
  2 AO, 3/4 probe panorama), `clouds({coverage, density})`, `atmosphere(lut, x, y)` readback.
- **M1 pipeline** (`src/post.js`): RGBA16F scene + RGBA16F motion (xy uv delta, z hero-car flag) +
  32F depth → depth prepass (invariant gl_Position) → GTAO (unit 4) → lit pass → TAA → motion blur
  (1/90 s, hero ×0.18) → auto-exposure → bloom → AgX + look + white balance → canvas.
  Without EXT_color_buffer_float: old LDR path (`present()`, `#ifndef PHYSICAL_SKY`); qa-production
  (fake GL, no extensions) exercises only that path.
- **M2:** `src/atmosphere.js` (Hillaire LUTs; y=0 = 1.9 km ASL; SUN_ILLUMINANCE 6.2; irradiance with
  snow bounce + valley-slope band), `src/probe.js` (128² cube around car, 1 face/frame, GGX prefilter,
  unit 14), `src/clouds.js` (cumulus 1500–2600 m, half-res march, noise units 15 / 9).
  Paint clearcoat 0.075, binder ×0.58. Grade: compensation −0.1, saturation 1.2, balance (0.9,1,1.16).
- **Texture units:** 0 shadow, 1 wet mirror, 2 material detail, 3 car generator, 4 AO, 5–9 post
  (5 also cloud result during sky draw; 9 also 3D detail noise), 10–13 atmosphere LUTs,
  14 probe cube, 15 3D shape noise. A unit may hold different *targets* but one program must not
  sample two types on one unit; unset samplers default to unit 0 (shadow map!) — always set them.

## Gotchas (ANGLE / D3D11, this machine)
- `smoothstep` with reversed edges returns 0 — invert explicitly.
- Implicit-LOD `texture()` inside data-dependent loops returns 0 — use `textureLod`.
- Specular AA must use the geometric normal, not detail-perturbed normals.
- Debug by visualising (debug views / temporary shader edits), not by guessing.
- Headless rAF runs ~180 Hz; frame *interval* in reports is not GPU time — use `--gpu`.

Known nits: favicon 404s in console; GTAO slightly noisy on the car under motion; the original
README/RENDERING/VALIDATION docs overstate v1.5 visuals (rewrite at M9).
