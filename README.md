# First Light Rally 2.0

**Play in your browser: https://purefjord.github.io/first-light-rally/** (desktop, keyboard or gamepad).

Single-car, 3 km time trial down Blackglass Pass in the Varden S4 Turbo. The
stage runs offline in a desktop browser with WebGL 2 and Web Audio.
The build is limited to 1,400,000 bytes (2.0 is about 701 KB). It ships code and
markup only. The browser generates the sky, terrain, trees, textures, meshes,
material fields and audio at runtime; GLSL builds and shades the car. Version 2.0
rebuilds the picture (HDR, physical sky, GPU terrain, treeline forest, road-space
asphalt, a detailed car, camera effects) and the sound (a physically modelled
engine voice, generated valley and gallery reverb). The car carries a full 1980s
rally fit-out: safety cage, bucket seats and harnesses, driver and co-driver with
pace notes, rally controls, trip meter, a live interior mirror and event livery.
The driving and timing are unchanged from 1.5.

## Launch from source

Requires Node.js 18 or later. No package installation is needed.

```sh
npm run build
npm run serve
```

Open <http://127.0.0.1:4173/first-light-rally/>. The files in `dist/` work
under any static hosting subpath. The built `index.html` also opens directly
as a standalone offline file. For a stable personal-best origin, use the local
HTTP launch command. High settings render up to 1920 × 1080 pixels. Settings
offers Adaptive, Balanced and Performance render scales, volume, visual
pace notes, reduced camera motion and controller vibration. Performance and
the lower Adaptive scales keep gallery shadow bands and skip the dynamic
shadow map and local wet-road reflection pass.

## Controls

| Action | Keyboard | Gamepad |
| --- | --- | --- |
| Start | Enter | A / Cross |
| Inspect car from the gate | I | LB / L1 |
| Orbit in inspection | Drag or arrows | Left stick |
| Zoom in inspection | Scroll or + / − | RT / LT |
| Steer | A/D or ←/→ | Left stick |
| Throttle | W or ↑ | RT / R2 |
| Brake / reverse from rest | S or ↓ | LT / L2 |
| Handbrake | Space | RB / R1 |
| Cockpit / chase | C | X / Square |
| Pause / resume | Esc | Menu |
| Quick retry | R | Y / Triangle |
| Recover | Backspace | View / Select |
| Watch replay from results | Watch Replay button | LB / L1 |
| Play / pause replay | Space | A / Cross |
| Cycle replay camera | C | X / Square |
| Replay wheel telemetry | T | |
| Toggle fullscreen | F | |
| Mute | M | |

The three splits compare elapsed time against the personal best that was
saved when the attempt started. Results show individual sector times and
differences. Recovery places the car back before the next unpassed beam
and makes that attempt ineligible for a record. Pause holds the simulation
and timer. Replay uses the actual attempt. Scrub the timeline, jump to the
gallery, mist or fence, and switch between the director cut, chase and cockpit.
Replay telemetry shows individual wheel loads, suspension travel and surface contact.
Personal bests and settings stay in the browser.

From the gate, **Inspect car** opens a daylight view with exterior, cockpit,
and individual wheel contact cameras. The contact view shows the parked
physics model’s load and tire deflection.

## Editable source

- `src/course.js` holds heading/elevation knots, road camber, the snowmelt
  boundary, and gate locations. `src/environment.js` draws the corresponding
  alpine terrain, avalanche gallery, markers, fence, and timing beams.
- `src/car.js` describes the original coupé, wheels, cockpit, trim and
  analog instruments, and attaches them to the chassis and suspension.
  `src/car-surface.js` holds the shared body profile and analytic surfaces.
  `src/car-geometry.js` turns the descriptions into 3D triangles in a WebGL 2
  vertex shader. `src/physics.js` simulates four tires, sprung and unsprung
  suspension masses, combined slip, AWD and automatic gears at 120 Hz.
- `src/renderer.js` implements the WebGL 2 forward HDR renderer, sun shadows and
  procedural materials. `src/post.js` holds TAA, GTAO, motion blur, depth of field,
  exposure, bloom, lens ghosts and the AgX tonemap. `src/atmosphere.js`, `src/clouds.js`
  and `src/probe.js` handle the physical sky, volumetric clouds and image-based
  lighting. `src/terrain.js` bakes and draws the GPU heightfield, `src/forest.js` the
  treeline, and `src/rocks.js` the outcrops. `src/marks.js` lays tyre marks, and
  `src/spray.js` emits spray and exhaust condensation. `src/material-detail.js` builds
  the fine material fields. `src/reflections.js` captures the moving car
  for the gallery meltwater. `src/audio.js` synthesizes the
  drivetrain, four tires, shifts and gallery acoustics using the measured
  states in `src/acoustics.js`. `src/engine-voice.js` is the engine itself: an
  AudioWorklet with firing pulses through waveguide exhaust runners, turbine,
  silencer and an open tail, plus intake resonances and anti-lag on lift.
- `src/run.js` handles sequential timing and the 60 Hz replay tape. The
  interpolation, replay cameras and recorded wheel effects run in the browser.
- `src/presentation.js` holds the stage's pace notes and replay chapters.
  `src/inspection.js` positions the close-up daylight cameras.

`npm run build` inlines the runtime and reports the uncompressed production
size against the 1,400,000-byte limit. See [CREDITS.txt](CREDITS.txt) and
[VALIDATION.md](VALIDATION.md). [Rendering notes](RENDERING.md) connect the
implementation to papers, graphics specifications and production techniques.
[Driving notes](DRIVING.md) cover the suspension, tire forces, acoustics and feedback.

## Verification

Run the route checks and the integration check against the packaged HTML.

```sh
npm run build
node tools/qa-sim.mjs
node tools/qa-dynamics.mjs
node --test tools/test-runs.mjs tools/test-qa-gpu.mjs
node tools/qa-production.mjs
```

For a real-browser pass, start the local server and run the standard Gamepad API
test with Python Playwright and desktop Chromium installed.

```sh
python tools/qa-browser.py 'http://127.0.0.1:4173/first-light-rally/?qa' --gpu-timing --capture
```

The browser test writes frame times, run and replay telemetry, and the matched
video captures to `.work/qa/`. The Node integration check uses a DOM and WebGL
adapter and reports gameplay assertions.

The look is judged from real-GPU frames (installed Chrome, Python via `uv`):

```sh
uv run --with playwright --with pillow python tools/lookdev.py out/   # 18 photo stations + sheet.jpg
uv run --with playwright python tools/shots.py out/ --skip-intro --stop 500 --gpu   # GPU frame time
uv run --with playwright python tools/load-time.py                    # cold start timeline
```
