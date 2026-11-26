# Status

**State (2026-11-25, M11 session): v2.0 tagged; post-2.0 polish committed. M0-M10 done.
M11 body proportions, first pass done (commit `d8adecc`):** beltline +10 cm, crisp shoulder crease,
flatter deck, blistered arches, C-pillar sail + black B-pillar, true R16 wheels (dished, 296 mm
disc). Before/after: `docs/shots/m11/compare.jpg`. **Awaiting the user's eye: does it still read
as a toy?** dist 741 KB / 1,400 KB. Gates green: qa-sim times bit-identical (1:52.993 / 1:53.736 /
1:53.636), `node --test` 17/17, qa-production OK, kit fit test incl. sight lines. GPU 4.81 ms
median (1080p, Arc B580, `?scale=1`). **Cold start 5.3-5.4 s, over the 5 s budget, but the
untouched v2.0 build measures the same today (5.37/5.40 s; 4.95 at the last handoff): machine or
browser drift, not M11.** Re-baseline or win back ~0.4 s before the next shader-heavy change.
Owed by the user: M11 verdict; ear verdict on the engine pack; verdict on trees and the M5 road.**
Plan: `docs/PLAN.md`. Frames: `docs/shots/{v1.5,m1,m2,m3,m3b,m4a,m4b,m4c,m5a,m5b,m5c,m6a,m6b,m6c,m6d,m6f,m7a,m7b,m11}/` (m2 = before M3).

## Session log
- **2026-11-26 (mist)** — User: "the mist feels stupid". It was a switch: one global `scene.fog`
  scalar ramped by the car's stage distance (1770-2550), so the whole world (distant sunlit peaks
  included) greyed at once and cleared at once, surfaces everywhere lost their sun, and the sky
  mixed only 72-91 % haze (sharp clouds through dense fog). Now `MIST` in renderer.js is a
  place: a pool of valley fog in an ellipse over the basin (centre 508/604, radii 330/165 along
  the valley), top at the camera's `fogCeiling` (100 m) with gentle sine swells, a 20 m fade
  above (falloff .05), extinction .0078/m, thinning to nothing toward the ellipse edge. (A top
  that sank at the edge read as a glowing curtain from above.) `mistDepth()` intersects each eye
  ray with the ellipse analytically and samples density 4x inside it (no noise calls). Surfaces
  veil sun and sky by their own local density; the sky by the mist column above the eye
  (`mistBelow` uniform); camera-driven effects (beams, lamps, probe) by `mistAt(camera, eye)`.
  Cold start unchanged (6.54 s vs 6.53 s mean of 3), GPU median 4.63 to 4.80 ms (scale 1, run
  to 2600 m). Headlights still switch on by stage distance (`vehicleLampLevel`).
- **2026-11-26 (barriers)** — User: collisions with the walls and roadside barriers didn't work.
  Physics had no barriers at all, only the soft snow-verge spring past width + 0.7 m, so the car
  ploughed through guardrails. The layout is now gameplay data in `course.js` (`RAILS`,
  `RAIL_FACE` 4.76 m = beam crest, `railEnds`, `VIADUCT`, `GALLERY_WALL` 5.13 kerb,
  `GALLERY_COLUMNS`); environment.js draws from it. `physics.js` `collide()`: 10 body-outline
  points against the rail and wall faces (rail ends that have ramped below -0.45 m are ridden
  over), plus a box-versus-circle test for the gallery columns. Response: push-out plus a
  rigid-body impulse at the contact point (steel e .22 mu .32, concrete e .28 mu .45), so a
  glancing hit scrapes and turns and a steep one bounces. Nothing changes without penetration:
  run times bit-identical. `car.impact` (m/s) is the frame's peak in main.js, giving an
  'impact' thud plus metallic bite, a grind while scraping, and a held rumble. Tests in
  test-runs.mjs (mutation-checked). Real browser: pinned to the rail at 111 km/h, the centre
  holds at 3.84 m; it runs off into the snow where the rail ends.
- **2026-11-26 (clean start, lift-off)** — User: "the car should look clean at the start" and
  "the sound when you lift off is horrible". **Grime:** `carGrime(s)` started at 0.3 ("already
  sprayed"); now 0 at the line, 0.42(1-e^(-s/700)) + 0.12 s/3000 + meltwater 0.14, the same
  ~0.67 at the finish. The shader's speckle noise and the wheels' brake dust passed the
  threshold on their own, so both now fade to zero with the amount (smoothstep). **Lift-off:**
  the audio lab (`audio-trace --flat`, 5-17 s) showed the anti-lag afterfire in the worklet as
  sub-bass thumps (+10-14 dB below 120 Hz) with peaks 5 dB over full throttle, into the
  limiter (TP -0.8 dBTP). Pops are now 0.8-1.6x a firing pulse (was 2.2-4.6x), 1.15x the
  blowdown length (was 1.9x, the boom), chance .22 (was .34), tail 0.4 s (was 0.75), armed only
  above 4200 rpm and stored pressure .5. Segment TP now -4.55 dBTP. Loudness-matched A/B
  (-18 LUFS) sent to the user. **User verdict: B is better ("reduces that annoying sound").**
  Follow-up from the user: sound sources should be where they are. Diagnosis: only the trackside
  replay cameras use geometric `location()` pans; chase and cockpit use fixed pans (tyres
  +/-.53 and +/-.62, tail 0/.12, bay .015/-.16) that ignore yaw, and every transient (impact,
  shift, lift) plays from the bay panner. StereoPanner only: no front/back cue.
  **Fixed (2026-11-27), user chose "both, with a setting":** `location()` now returns listener-
  space `at` [right, up, forward] (listener() in cameras.js carries the camera's forward), and
  every view uses the geometric pan (tail, bay, tyres). Barrier hits and scrapes play from the
  corner that hit (`car.impactAt`, car-local, set by physics with the impact). audio.js `Spatial`:
  input gain into either a StereoPanner or an HRTF PannerNode (rolloff 0, levels stay in
  acoustics.js; only the active one is connected), trimmed .61 so the modes match in loudness
  (cockpit -14.2 vs -13.98 LUFS). Settings: "Headphones (3D sound)" (`preferences.headphones`,
  `audio.setSpatial`). audio-lab: `--spatial hrtf`, and `--view cockpit` now listens from the
  driver's eye. Test: test-audio.mjs "sounds come from where their sources are". Listening
  set (chase before/now, cockpit speakers/headphones) sent to the user.
- **2026-11-26 (gaps)** — User asked for a check of panel and window gaps. Door/bonnet shut lines,
  the wiper cowl band and the rear-glass seal are intended. Real defects, fixed in `glazing()`:
  the A and C pillar tubes ended on the `onBelt` glass line 2-3 cm above the deck with open ends
  showing (`sunk()` now runs each tube on along its own line ~1.5 cm into the body; the shared
  `pillars` data is unchanged because the cockpit A-pillar trim uses it). The B-pillar read as two
  mirrored strips with a slot: the old applique was clear-coat PAINT (mirrors the sky at grazing
  angles) and too narrow to cover both panes' seal bands. Now a 10.4 cm satin (LEATHER) panel,
  23 mm proud, crowned across and easing back under the roof seal; the B tube ends under it.
  Look-dev joint views: `lookdev.py --view` with `from`/`aim` near the pillar bases (see log).
- **2026-11-26 (inspection)** — User: "the belts look like they're floating" in INSPECT CAR. They
  were the intercom leads: `footwells()` runs for the empty inspection cabin too, and the leads
  went to fixed helmet points (y .52) with no helmets there. Empty car (`cabin(mesh, false)`): the
  leads now run over the console's rear top edge, drop over the inboard bolster and lie on the
  cushion with a jack plug; the crewed car is unchanged. **Also found: every inspection view was a
  smeared single frame.** A still camera redrew once per change; that frame carries the motion
  blur of the camera move and an unconverged TAA history (the debug view proved no redraw
  happened). Now it draws `SETTLE_FRAMES` (40) more frames after the camera stops, then idles;
  qa-production asserts both (mutation-checked). M12 (seated crew in inspection) is still wanted.
  **Line endings:** the source files are LF (README/STATUS are CRLF). The boot-fix commit
  `4fb6fd9` turned five files into CRLF (Python `write_text` on Windows); restored here.
- **2026-11-26 (later)** — Boot fix: a cold load showed nothing for ~6.8 s (CDP screencast: no
  frames at all), because `initialize()` blocks the main thread (~3.6 s) and the first frame links
  shaders (~2.8 s). `main.js` now yields once (rAF + setTimeout) so the static gate paints at
  ~1.3 s with a PREPARING STAGE line (transform-animated, keeps moving while the boot blocks, but
  stalls during the first-frame shader link because the GPU process is busy). START and INSPECT are
  `disabled` in the HTML (`#game.booting`) and guarded in `start()` / `openInspection()` until the
  first frame finishes (`boot.ready`). Ready time unchanged (~6.6 s). `load-time.py [URL]` now
  also waits for the second frame and prints fcp. Planned **M12: crew in INSPECT CAR** (PLAN.md).
- **2026-11-26** — Published. Public repo https://github.com/purefjord/first-light-rally, live at
  https://purefjord.github.io/first-light-rally/. `.github/workflows/pages.yml` builds `dist/`, runs
  qa-production and deploys on every push to `main` (~3.5 min). Before the first push, all history
  and both annotated tags were rewritten to the GitHub no-reply email (trees unchanged; pre-rewrite
  bundle in `../_archive/2026-11/`), and `master` was renamed `main`. Live run on the B580: no errors.
- **2026-11-24** — Took ownership of v1.5 (Codex build) from Downloads; git baseline `e1ef7b2`.
  M0 look-dev tooling, M1 HDR camera pipeline, M2 physical atmosphere + environment probe +
  volumetric clouds. User approved the plan ("go") and the M2 look; user has not yet driven it.
- **2026-11-24 (later)** — M3a: terrain moved to the GPU (`src/terrain.js`). Massif + exact road
  corridor + slope-steered erosion baked at load into a 4097² heightfield, drawn as an instanced
  CDLOD quadtree, shaded per pixel (rock strata, couloir snow, scree). Old land mesh kept only as
  the no-float fallback. User launched it once ("launch it for me?"), no verdict yet.
- **2026-11-24 (later)** — M3b polish: Voronoi joint plates + sparse cracks on steep rock
  (`fracture()`, scaled by steepness — on gentle rock they read as paving tiles), wrapped diffuse
  on snow, dry grass below ~300 m where wind strips gentle slopes, valley-floor dunes filled with
  drift (bake, judged at 48 m), erosion allowed on road cuts >10 m above the road and >14 m out.

- **2026-11-25** — M4a treeline vegetation (`src/forest.js`): user asked about the altitude; stage
  is 2,145 → 1,935 m, at the Alpine treeline, so M4 was rescoped from a mass forest to a sparse
  Kampfzone: ~1,080 spruce + 490 stone pine in groups thinning out by ~2,200 m, ~800 dwarf-pine
  thickets above. Branch cards with a GPU-painted needle atlas (4 tiles: spruce spray, pine tuft,
  spruce/pine silhouettes), hashed alpha test shared by prepass/main (TAA softens it), 0.5 test in
  shadows. Near trees (<75 m from road) are full branch structures; far ones are crossed silhouette
  cards + a horizontal crown card (otherwise invisible from above). Old cones = no-float fallback.
- **2026-11-25** — M4b rocks (`src/rocks.js`, MAT.STONE 20): chiselled icosphere slabs set into
  faces >45° within 140 m of the road, boulders on scree (~1,900, 37 MB verts, ~0.3 s to build).
  M4c props: W-beam guardrail (real profile, C-posts every 4 m, spacers, bolts, ramped/flared
  ends — `guardrail`/`railPost`), gallery icicles (glass, transparent pass).
  `lookdev.py --view NAME=JSON` for ad-hoc cameras (photo mode parks the car at `s`; pick an `s`
  away from the shot). User hasn't given a verdict on M3/M4 yet.
- **2026-11-25** — First user feedback after driving: "the trees look desegmented on top, i can
  clearly see the sheets". Fix: near trees get a core of 3 crossed silhouette cards (closes the
  whorl gaps, hides the trunk), no leader cards (they read as a green leaf), upper boughs shorter
  and 7 narrower cards per whorl; stone-pine tufts split into two smaller clusters per branch.
- **2026-11-25 (late)** — User said "continue" (no tree verdict yet). M5a: road-space shading —
  pavement/shoulder/paint/repair vertices carry `alpha = 100 + lateral offset`, `blue = s`
  (`lane()` in environment.js; shaders rebuild blue as 2g − r). Asphalt: damp polished wheel
  tracks, salt haze, edge slush + lumps, transverse sealed cracks every ~6.5 m cell, centre seam,
  lane-wide repair patches, roughness-aware Fresnel (`roughFresnel`) + sun specular scaled by
  dampness (dry asphalt glare was washing the road out). Banks: grey slush toe, spray thinning up
  the face; shoulder levels densified (17) with *monotonic* jitter (crossed levels folded into dark
  stripes). Paint chipped. Blade ridges tried twice and removed (dunes under a grazing sun).
  M5b: `src/marks.js` tyre marks from physics slip (thresholds just under the tyre peaks: QA line
  lays faint launch/braking marks, a slide lays black ones), ring of 16k segments, MAT.MARK 21.
  M5c: moulded guide posts + round snow poles. Wet SSR deferred (low payoff on a 100 m patch).
- **2026-11-25 (later)** — User said "continue" again (still no verdict). M6a: car grime
  (`carGrimeMask` in renderer.js, `carFrame` uniform = origin + amount; `carGrime(pose)` is a
  function of stage distance only, so replays/photos are deterministic). M6b: headlamp bowls
  silvered paraboloids (MAT.MIRROR), clear lens; leather/rubber/tyre grain is smooth noise (the
  hashed grain was the blocky camo on all black trim). Car close-up views used for M6 are listed
  under NEXT STEPS.
- **2026-11-25 (night)** — User: "continue iterate til done". M6c: gold twin-piston calipers
  (swept rounded arc, PAINT), cross-drilled rotors, brake dust on rims/rotors (wheel branch of
  `carGrimeMask`, fixed to the rotating part), fluted selective-yellow fog lamps over a chrome
  bowl, bold filled door numerals. M6d: real airfoil rear wing (the old plate was edge-on and
  ~3 mm thick) with endplates + blade stands; driver re-seated 35 cm lower (seat cushions were
  missing, hips sat at wheel height), shaped torso, harness, thighs, two-bone IK arms from the
  shoulders to the glove cuffs on the turning wheel (`armPose`, drawn inside and at high LOD
  outside). M6e: orange peel finer and axis-projected; grime streaks horizontal. M6f: rotor glow
  from a render-side `brakeHeat` (main.js: braking power per mass, hotter cools faster; QA line
  peaks ~0.5 = faint, hard stops reach 1) → `brakeGlow` uniform, front 1.0 / rear 0.62.
  M7a: exhaust condensation in spray.js (deterministic 60 Hz emitter, live/replay/seek), screen-
  space lens ghosts + halo from bloom level 4 above a threshold (`flare` setting 0.03).
  M7b: replay trackside DoF (40-tap golden spiral, focus on car, aperture from focal length),
  chase/onboard road vibration phased by stage distance. Flurries ("diamond dust") tried and
  dropped: TAA erases pixel-sized flakes that move ~1 px/frame. Photo mode gained `aim`/`from`
  (car-local [right, up, forward]), `heat`, `dof`, and advances spray on a fixed 60 Hz clock.
  M9a: `program()` links lazily (status queried on first use, KHR_parallel_shader_compile);
  try-guarded subsystems resolve inside their try. Terrain + foliage variants are created in the
  Renderer constructor. Measured with `tools/load-time.py` (fresh profile per run): the terrain
  mesh variant alone is ~2 s of D3D compile, and ANGLE's compiles look effectively serial, so
  the remaining lever is making that shader cheaper for fxc (it inlines 2× fracture + 3× bump).
  `#ifdef`-stripping unused materials gave nothing (`mat` is already const in those variants).
  Docs rewritten for 2.0; tagged `v2.0-rc1`.
- **2026-11-25 (later)** — User: "use the tools a world class professional would use … keep at
  it". M8a: audio lab (`tools/audio-trace.mjs` → `tools/audio-lab.py`: OfflineAudioContext render
  of the real graph stepped at 60 Hz with `suspend()`, EBU R128 loudness, 4× true peak, click
  detector above 14 kHz, spectrogram + angle-domain order map; `tools/engine-bench.mjs` runs the
  worklet DSP in Node). Baseline v1.5 engine: clean, but pure comb lines (periodic wave), no
  fixed resonances, dead idle. New `src/engine-voice.js` AudioWorklet: per-cylinder blowdown +
  displacement pulses with cycle variation and cylinder spread, 4 unequal waveguide runners →
  junction → downpipe → turbine two-port → main pipe/absorptive silencer → open end (|R|→1 at
  low ka), monopole radiation; intake airbox/runner resonance, ringing valve ticks; anti-lag
  bangs after high-rpm lifts (`acoustics.antilag`). Falls back to the old voices without
  AudioWorklet; loads from blob: or, on file://, a data: URL. Cost 1.8 % of one audio-thread
  block. Loudness within ~1 dB of v1.5, octave balance matched. A/B WAVs sent to the user —
  **awaiting their ear**.
  M8b: `src/reverb.js` generates two impulse responses (seeded): valley = ten smeared rock-face
  echoes 0.19–2.8 s with spreading and ISO 9613-1-style air absorption; gallery = diffuse
  0.95 s T30 decay with wall–ceiling flutter, highs dying faster. ConvolverNodes fed from the
  tail engine before distance attenuation. Measured DRR (engine solo): chase open +11…+17 dB,
  gallery +3 dB; trackside far cars go reverberant (−2…−10 dB), as outdoors. Offline render
  cost went from 19× to 10.6× real time (convolution).
  M8c: speed laws checked by regression on tyre-only renders: tyre noise rose 22 dB/decade
  (CPX data: ~30–40) → amplitude ∝ v^1.75, now 33.9 dB/decade; wind made dipole-like (v³
  amplitude, ~60 dB/decade), same level at 34 m/s.
  M9c: cold start 5.15 → 4.6 s (budget 5). Per-program link profiling showed the general mesh
  variant (all materials, dynamic `mat`) costs 2.0 s of fxc, not terrain (0.53 s) or foliage
  (0.07 s); ablation: road block 0.83 s, car 0.55, rocks 0.47, grime 0.3, and the analytic
  sky fallback inlined at all six reflection calls 0.45 s. Under USE_IBL the fallback (only for a
  failed probe capture) is now a horizon gradient. Lookdev before/after diff is at the run-to-run
  noise floor (PSNR 44–58 dB both ways, edge-only). New permanent tools: `tools/shader-cost.py`
  (capture + cold per-program link times, ablation timing) and `tools/test-audio.mjs` (worklet
  finite/bounded/DC/CPU, load vs overrun vs idle levels, gallery T30, valley first echo).
- **2026-11-25 (late)** — User asked whether an enthusiast would see all the kit on and in the
  car. A close-up audit (cockpit, both windows, rear window, top, wheel, underside) found the
  outside mostly complete. Inside there was no co-driver, a two-tube "cage" and box seats; the
  pedals, handbrake, extinguisher and intercom were missing; there were no wipers, the mirrors
  showed grey probe light and the livery was thin. The user keeps the road-car dash and chose
  "1980s with some retrofits"; plan in PLAN.md M10. **M10a cage:** `src/rally-kit.js` holds the
  cage as data tables in car-local metres, drawn by the cockpit, exterior (low/high) and
  inspection meshes. It follows the App. J 253-8 layout: main hoop with diagonal, front hoop
  along the A-pillars, roof longitudinals, roof X, X door bars, harness bar and rear stays, with
  mandrel bends, joint spheres, padding beside the helmets, gussets and floor plates. Satin
  *diffuse* enamel, because the IBL probe is captured outside the car and a glossy cage mirrored
  open sky under the roof. New `tools/test-kit.mjs` fit test: decodes the CarGeometry command
  streams of the cockpit and cabin parts (tubes as open frusta, boxes, grids, mouldings,
  ellipsoids), plus the driver's arms at five steering angles. It checks every member, in 5 mm
  steps, against them and against the body shell (bounded glass planes, roof and headers, side
  profile, floor, wheel tubs). It also checks sight lines to the dials, the mirror and a ±15° road
  fan. It found real clashes: the headrests sat behind the hoop plane, the door armrests (removed,
  as in a rally car) and the rear-glass tumblehome. The hoop now bends forward above the
  headrests, and the stays and diagonal leave from its shoulder. Minimum clearance is 9.8 mm.
  Gates: run times bit-identical, node --test 16/16, qa-production green, GPU median 4.92 → 4.86
  ms (noise), +10.3 KB, cold start 4.64–4.70 s. Frames: `docs/shots/m10a/`.
  **M10b seats + crew:** both seats are fibreglass buckets swept along a spine fitted to the
  torso: a cloth inner layer and a black outer shell, rolled rims, harness slots, a crotch-strap
  opening, side mounts on floor rails and head wings. 6-point harnesses run as 50 mm webbing from
  the harness bar through the slots, over the shoulders and down the chest to a cam lock, with
  laps and subs. The webbing follows the exact suit surface (inverted superellipse). Torsos are
  rounder, with sloped shoulders, collar, zip and name panel. Both crew wear HANS (retrofit) and
  race boots. The **co-driver** (new) holds an open pace-note book with handwritten lines and a
  spiral binding. Helmets are separate meshes, white with a red or blue crown stripe; they lean
  against the corner and nod under braking from the smoothed physics accelerations. The
  co-driver's head is tilted down to read. Fit-test findings fixed: the main-hoop diagonal now
  starts 90 mm in from the co-driver's top corner (App. J allows 100 mm), so it passes between the
  shoulder straps and behind both seats. The straps wrap the bar (drawn with the cage), and the
  head wings were trimmed under the roof padding. Gotcha: qa-production runs the page without
  `performance` (use `globalThis.performance ?? Date`). Gates: times bit-identical, 16/16,
  qa-production green, GPU median 4.81 ms, cold start 4.63–4.68 s, build 647.8 KB (M10 so far
  +21.8 KB of the +40 KB budget). Frames: `docs/shots/m10b/`.
  **M10c footwell, controls, safety kit:**
  - **Driver:** floor-hinged pedals, a hydraulic handbrake and a tall H-pattern dogbox lever.
    These are separate meshes: the handbrake pulls back with `state.handbrake` (now recorded
    in run.js `bodyKeys`, so it also works in replays) and the lever moves through the 5+R gate
    from `state.gear`.
  - **Co-driver:** a drilled alloy footrest, and a digital trip meter on the dash top whose LED
    seven-segment digits show stage distance in km. It is visible at the right of the cockpit
    view and from outside. There is also a gooseneck map light aimed at the notes.
  - **Safety kit:** a plumbed extinguisher on the tunnel with lines and a pull handle, a hand
    extinguisher strapped in front of the co-driver's seat, a kill switch, and an intercom with
    leads to both helmets.
  - **Cabin tub (found while checking):** the old exterior closed the cabin with a flat deck at
    waist height, which hid every low part from outside. The detailed exterior now keeps the deck
    only under the dash and over the rear shelf. The cabin gets a floor with footwell mats, a
    tunnel and console, door cards with fabric pulls, a rear bulkhead and a firewall. The low LOD
    keeps the full deck. The fit test now includes the tub walls; floor triangles are exempt,
    since the cage feet stand on the floor and the shell rule covers it.
  - **Gotcha:** the bundler accepts only `export function/const`, not `export { x }`.
  - **Gates:** times bit-identical, 16/16, qa-production green, GPU median 4.82 ms, cold start
    4.73 s, build 658.9 KB. M10 budget raised to +60 KB. Frames: `docs/shots/m10c/`.
  **M10d wipers, mirrors, cabin light:**
  - **Wipers:** my audit was wrong; the car had wipers, as unnamed thin tubes. They are now
    proper tandem wipers (pivot caps, spring housings, flat arms, blade frames with yokes,
    rubber) in the exterior and the cockpit. They stay parked: the stage is a dry dawn with no
    rain or windscreen water.
  - **Mirrors:** three faults made them grey. (1) The material reflected about 58 % plus a grey
    diffuse wash; silvered glass (detected by its blue-tinted vertex colour) now reflects 88 %
    with almost no diffuse, while chrome lamp reflectors are unchanged. (2) The interior mirror
    faced straight back and showed the right rear quarter; it is now aimed by bisecting the eye
    and rear-window directions. (3) The probe is only 128 px per face, which smears a 20° mirror.
  - **Rear-view pass:** in cockpit view a 640×256 HDR rear view is rendered every frame from the
    mirror, using the probe's distant shading (shared `drawDistantView`, now frustum-culled
    for the probe faces too). Silvered glass samples it whenever the reflected ray is inside its
    38°×16° frustum. Cost +0.19 ms mean in cockpit (4.55 → 4.73).
  - **Mirror mask:** the cabin around the rear window (cage, seats, helmets, pillars) is traced
    once at load from the fixed eye and laid over the glass. It uses a closed-form segment
    distance; the first stepping version added 0.6 s to cold start.
  - **Cabin light:** the cockpit was lit like open air, for two reasons. Car meshes were excluded
    from the shadow map in cockpit view (a 1.5 leftover; they now cast). Ambient was
    `openSkyLight` everywhere; for vehicle parts other than paint, glass and emissives inside
    the cabin box (behind the windscreen), it is now scaled by a sky-visibility term: 0.16 at the
    floor to 0.6 at the waist, less towards the rear.
  - **Gotchas:** an unbound `sampler2D` defaults to unit 0, where the shadow map's comparison
    sampler lives, and that silently invalidates every mesh draw. The mirror sampler is now
    always pointed at unit 12. The default quality is adaptive and its scale wanders between
    runs, so use `--url ".../?qa&scale=1"` for GPU A/B tests and the mean rather than the median
    for bimodal frame times.
  - **Gates:** times bit-identical, 16/16, qa-production green, cold start 4.66 s, GPU (chase and
    cockpit mix, scale 1) median 4.59 ms, build 671.8 KB.
  - **Leftover:** the exterior model's dash, seen through the windscreen in close-ups, is still
    two flat silhouette boxes.
  **M10e livery + exterior kit:**
  - **Glyphs:** the stroke font gains G, Y, W, J, Z, `.` and `+`.
  - **Livery:** a windscreen banner "FIRST LIGHT RALLY" (seen from inside as the band's back),
    crew names with blood groups on the rear quarter windows (invented crew A. NORDH and
    J. VIKMAN), and event plates on the bonnet and the rear screen. The rear plate was first on
    the boot lid, but the wing hid it from the chase camera.
  - **Markings:** FIA cut-off triangle and extinguisher roundel, plus a red T-handle pull, on the
    driver's scuttle.
  - **Exterior kit:** a roof scoop, an aero fuel filler on the right rear quarter, Dzus fasteners
    at the bumper corners, and tow eyes with red and yellow fabric straps.
  - **Sidewall lettering:** now on the normal high-LOD wheels too, as per-side meshes drawn with
    the rolling transform (the deflected tyre shapes don't rotate).
  - **Text direction:** text runs the way an outside viewer reads it. Screen right is
    `cross(up, forward)`, so text runs towards the front on the right flank, the rear on the
    left, −x from the front and +x from behind.
  - **Gotcha, M10d regression caught here:** I first put the mirror texture on unit 12, which is
    the atmosphere's sky-view LUT. The chase sky went black and the cockpit sky showed the rear
    view. Units 0–18 are taken; the mirror is now on unit 19.
  - **Gates:** times bit-identical, 16/16, qa-production green, GPU median 4.58 ms (scale 1), cold
    start 4.64–4.73 s, build 681.2 KB (M10 total +55.2 KB). Frames: `docs/shots/m10e/`
    (`lookdev.py --kit`).
- **2026-11-25 (late)** — User verdict on M10: "the car looks good". They agreed the exterior
  dashboard (two silhouette boxes) needed fixing, and said the crew "still look like inflatable
  balloons". **M10f:**
  - **Dashboard:** `dashboard()` is split out of `cockpit()` and drawn in the detailed
    exterior too, with live needles.
  - **Crew anatomy:** body parts are lofts (rounded superellipse cross-sections swept along a
    bone), sized from 50th-percentile seated male anthropometry, replacing constant tubes and
    ball joints. That covers the torso (pelvis, waist, ribcage, chest, sloped shoulders, neck),
    arms (deltoid, biceps, forearm bulk, wrist, cuff), and legs (thigh, knee, calf, ankle)
    with laced race boots.
  - **Fabric folds:** at the inner elbow, the seated hip crease and belly, the armpits and above
    the boots. Each fold is a cosine-weighted radius ripple with darkened valleys, and the limbs
    are resampled finely where they fold.
  - **Suit:** an 80s two-tone suit with red side stripes, white piping, a ribbed waist panel,
    cuffs, collar and epaulettes.
  - **Arms:** the driver's IK arms use per-bone matrices that keep the stripe outboard. The
    co-driver's arms reach gloved hands whose fingers curl round the book's edge.
  - **Helmets:** full-face shells with side, front and back radii (tapered neck opening,
    distinct chin bar), a recessed eye port with a smoked visor and lip, pivot plates, edge
    trim, and crown stripe plus lower band in the crew colour. Matte gelcoat (DIFFUSE): the
    clear-coat paint model turned white shells into chrome. The visor is near-black PAINT, so it
    is glossy smoked.
  - **Fix:** the grime shader treated every separately moving mesh (helmets, arms) as a wheel part
    and dusted it with brake grime. Nothing inside the cabin box gets grime now.
  - **Gates:** times bit-identical, 16/16, qa-production green, GPU median 4.63 ms (scale 1),
    cold start 4.69–4.75 s, build 692.2 KB. M10 total is +66 KB, over my 60 KB budget; the
    hard limit is unaffected. Frames: `docs/shots/m10f/`.
- **2026-11-25 (late)** — User: arms, torso and hands "still have a ways to go to photorealism". **M10g:**
  - **Hands:** articulated race gloves sized from anthropometry (phalanx lengths, finger radii,
    knuckle spacing), with a thenar pad, thumb, suede palm against a navy back, and a gauntlet
    with strap. The grip model is a power grip on a thin cylinder: the palm lies tangent to the
    rim or book edge, the fingers' PIP, DIP and tip sit on a circle round the axis at chord
    lengths equal to the phalanges, and the thumb wraps the other way. The wrist follows from the
    palm; the driver's IK now reaches for `wheelWrist(side)`.
  - **Torso:** relief for the pectorals, sternum, belly, scapulae and spine groove, plus drape
    folds between the straps and the lap belt. Deltoid caps blend the sleeves in, and the
    harness follows the relief.
  - **Sleeve folds:** diagonal and irregular (phase skewed round the limb, depth varied per fold).
  - **Book:** moved to reading distance; elbows rest by the torso.
  - **Cloth material (MAT.CLOTH = 22):** fine weave plus a soft grazing sheen, kept subtle; the
    first version made Nomex look like satin.
  - **Gotchas:** `tubePath` rings run normal → binormal, opposite to `ring()`, so their grid
    is always flipped. A grid's winding follows its frame's handedness, not the hand's side. In
    the sunlit wheel area, inside-out normals read as pale sky-lit gloves, not dark ones.
  - **Gates:** times bit-identical, 16/16, qa-production green, GPU median 4.63 ms, cold start
    4.71 s, 701.5 KB. Frames: `docs/shots/m10g/`.
- **2026-11-25 (evening)** — User couldn't listen ("assume good"); **v2.0 tagged** (81dc0d9).
  Then, as agreed, the car interacting with snow off the tarmac:
  - **Snow contact sound** (`src/contact-voice.js`): a PhISEM-style worklet (Cook 1997) with one
    output channel per wheel into that wheel's panner. It has three layers: crunch (Poisson
    ice-bond fractures with heavy-tailed sizes through about 1.1 and 3 kHz resonances), arch spray
    (tread-driven patter plus clump thuds), and compaction rumble, all tanh-saturated. It loads in
    the same module as the engine. Calibrated in the lab on a scripted excursion: snow lifts the mix
    +4.0 dB in chase and +3.2 dB in cockpit, the tyres alone +10.6 dB, with no clipping.
  - **Tools:** `audio-trace.mjs --flat` (flat-out pulls, hard lifts) and `--excursion S0:S1:M`.
    The QA driver alone is gentle (max 3rd gear) and never leaves the tarmac.
  - **Gotcha:** `gain()` in audio.js defaults to 0, and the new contact input stayed silent until
    I set it to 1. The tell was two renders with different snow levels that came out
    bit-identical.
  - **Snow ruts** (marks.js): every rolling tyre on snow lays a rut (compaction, not slip). Ruts
    are wider (berms), sit on the visible bank height via `shoulderLift()` exported from
    environment.js, and are flagged in the mark colour's blue channel. The MARK shader draws a
    darker, slightly icy floor with chevron tread prints between brighter berms; rubber and snow
    share one specular call (fxc inlines every call site; cold start had crept to 4.9 s and is now
    4.74–4.81 s).
  - **Look-dev:** the QA driver has a `snow` line that runs the right-hand wheels 4.9 m out
    between s 330 and 440, where the right shoulder has no guardrail. Use
    `lookdev.py OUT --marks snow`.
  - **Gates:** times bit-identical, 17/17, qa-production green, 710.9 KB. Frames:
    `docs/shots/snow/`.

- **2026-11-25 (post-2.0 extras)** — User: "Optional extras yes". Done, each gated (times
  bit-identical, 17/17, production OK) and committed with shots:
  snow roost (`82afe31`); spindrift plumes off the high crests (`b3f2c1e`, `src/spindrift.js`);
  **headlight beams** (`b1af496`): post pass before TAA, 12 jittered samples along the view ray to
  depth through a colour-only FBO sharing the scene colour, same lamp model + HG phase; subtle in
  daylight mist by physics (extinction ~0.009/m), visible lamp haze in the gallery; no measurable GPU
  cost. **Glass grime** (`462feeb`): salt droplets (round, per-cell jittered, in each pane's plane)
  and airflow streaks, heaviest low/at the pillars, sun veiling haze; new cockpit inner windscreen
  pane (alpha ~0 = film only). Streaks are analytic: a noise21 call cost ~0.1 s cold start.
  **Steep-face snow** (`790546a`): runnels on the dominant side plane stretched 7x vertically instead
  of round blotches; a fall-line direction field swirled into contour rings around knolls, avoid.
  **Crew** (`a61d056`): stitched suit seams on the lofted torso; balaclava/eye slot/eyes faintly
  through the smoked visor; **visor normals were inverted since M10f** (Fresnel pinned at 1 = chrome
  mirror), fixed with `grid(..., true)`. Vertex colours are squared to linear: pick sRGB values for
  the linear albedo you want.
  Investigated "shadow-map stair steps on the road edge": **not shadows** (identical with the shadow
  lookup forced lit). Two non-shadow causes: (1) the edge-line paint wear (`mat == 11` road branch)
  thresholds axis-aligned value noise at 6.3/m into chunky dark flakes; (2) the plough-bank slush toe
  (`mat == 3` roadSpace branch, `outside = abs(roadLat) - 4.4`) zigzags into triangular teeth with the
  bank's segment spacing, which suggests the per-vertex roadLat on the bank does not match its
  geometric lateral, so the isoline follows triangle diagonals. Not fixed yet.
  Cold start now 4.95-4.99 s (budget 5 s): the next shader addition must pay for itself.

- **2026-11-25 (leftovers, "keep doing it")** — Road edge (`c52afe1`): bank slush and edge-line
  wear now sampled in road space (vec2(roadS, |roadLat| + y), rotated), so no more vertical teeth
  on steep bank faces or torn line chunks. Stone pines (`4d42b2c`): tuft tile rebuilt as needle
  brushes; silhouette tiles no longer modulate coverage with a diagonal sine (it became hatching
  under the hashed alpha test up close); near cores narrower and shaded as the crown's inside.
  Roadside stones (`5fa1289`): roadside() props were seated on the analytic terrain() and had been
  buried since the GPU ground; now on max(bank, baked ground), using rocks.js blocks.
  **Cold-start findings** (`cbfde3a` trimmed 6 noise calls): main mesh shader links in ~1.9 s of
  ~3.9 s total. Ablation (constant-false branch, `shader-cost.py time`): road branch -780 ms
  (road-space part -550), reflective car materials -350, snow bank -290, car grime -270, marks
  -180, paint line -180, wet -150. **Splitting the shader into a road variant made cold start
  worse** (+0.36 s): on this machine link times add up serially despite KHR_parallel_shader_compile,
  so only shrinking the sum helps. Each inlined noise21 costs roughly 30-40 ms of link.
  Vista-only artifacts left: dark spikes where cliffs meet the flat snowfield and snow cones at a
  spire's foot (coarse far-terrain tessellation; not visible from the road).

- **2026-11-25 (sun + clouds)** — `bbcd6fd`, `471c562`: the sun disc burned through thick cumulus as a
  white dot (the march kept its 1% early-out transmittance; disc radiance ~3500). Cores now opaque.
  Cloud lighting: deep multiple-scattering term (`ms += 0.16 * exp(-0.22 * od)`; sunlit faces were ~4x
  too dark so ambient made clouds flat grey), Beer-powder away from the sun, sky occlusion from
  coverage x remaining depth above (dark bases), erosion 0.42+0.2h, density 2.2. GPU unchanged.
  A third inlined density() call cost ~0.08 s cold start; avoid extra density calls in the march.

- **2026-11-25 (reflections + car research)** — `7896340`: the probe drew its sky with clouds off,
  so paint/glass reflected the old analytic cloud layer (swirly arcs). Probe faces now get the
  volumetric clouds (`Clouds.renderProbe`, half-res, cached per face, re-marched every 4th cube
  cycle); probe 128 -> 256 px, LEVELS 6 -> 7 (reflection lookup uses `roughness * 6.0`; keep it
  equal to LEVELS - 1). GPU unchanged. Car realism research saved in
  `docs/research/car-realism-2026-11-25.md`: believable overall; ABS (physics) and a 1.64 m track
  (period 1.46-1.51) are the physics anachronisms; wheel/brake drawing reads 18 in / 400 mm vs the
  R16 label; cage detail misses vs Art 253-8. No changes made from it yet.
- **2026-11-25 (M11)** — User: "continue pls make it amazing". M11 in one pass; the M11a study was
  done as real renders instead of silhouettes (`docs/shots/m11/`). **Body** (`car-surface.js`;
  CPU and GLSL are built from the same constants): deck +10 cm through the cabin, tapering to 0 at
  the nose and tail (wedge bonnet, taller boot). The top half-width is pulled in to ~0.77 so the
  glass meets the sill. The shoulder is now a sloped top (deck to a crease 5.8 cm lower) and a
  superellipse turn (n = 5, `CREASE*`), replacing the 10 cm quarter-round. Deck crown 0.028 → 0.014.
  `FLARE` blisters the lower side 3 cm around each arch (full within r + 2 cm, gone by r + 15 cm),
  with a rolled lip. **Glass** is now data in car-surface: the v2.0 corners slide up their own
  pillar lines onto the belt (`onBelt`), so the roof, headers, cage and the renderer's
  windscreen-plane cabin mask are unchanged. `screen`/`backlight` are imported by the rally-kit
  wipers and `test-kit.mjs`. The quarter light stops half way back and a painted sail closes the
  C-pillar; satin-black B-pillar applique. The sill is a strip that follows the deck (it was one
  planar quad). Door cards, cockpit trims, mirrors (`BELT_LIFT`) and the wing (+5.6 cm) moved with
  it. **Wheels (M11e):** rim flange 0.215 m (R16), 215/60 sidewall, spokes fall from the lip to a
  recessed hub (dished). Rim and disc radii are scaled by `RIM` 0.885 / `DISC` 0.74 (296 mm); the
  caliper, inspection hub, sidewall lettering and the shader's rotor-glow and brake-dust radii
  follow. Gotcha: a node heredoc that writes GLSL or markdown must escape template `${`.
  Not done from PLAN M11: squarer plan-view corners, blunter nose, wing restyle, paint variation.

## NEXT STEPS
1. Start the server (from the project folder): `node tools/build.mjs; node tools/serve.mjs`
   → http://127.0.0.1:4173/first-light-rally/ (add `?qa` for the QA API).
2. Baseline frames before touching anything:
   `uv run --with playwright --with pillow python tools/lookdev.py <scratchpad>/look-before`
   then read `<out>/sheet.jpg`.
3. **M11 first pass is done: ask the user whether the car still reads as a toy** (show
   `docs/shots/m11/compare.jpg`). Remaining M11 items, if wanted: squarer plan-view corners
   (bodyStations width taper at the ends), a blunter nose, wing restyle, subtle paint variation.
   Car views for this: `--view` side/front34/rear34 below; `lookdev.py OUT --kit` for close-ups.
4. **Ask for a verdict on the trees (commit `41c339a`) and the M5 road** — neither judged by the
   user yet. Fix anything they flag first.
5. **v2.0 is tagged.** The user still owes an ear verdict on the engine listening pack (rendered
   with `audio-trace.mjs --flat` + audio-lab, sent 2026-11-25); treat as good until then.
   Post-2.0 extras are done (snow sound, ruts, roost, spindrift, beams, glass grime, steep-face
   snow, crew seams/visor; see the session log). **Cold start is 4.95-4.99 s against a 5 s budget**:
   measure `load-time.py` x3 after any shader change (variance ±0.05 s). Remaining leftovers:
   tyre sidewall lettering outside inspection; vista-only far-terrain spikes (see log). Car views (also `aim`/`from` car-local, e.g.
   `{"s":200,"view":"trackside","from":[-1.9,-0.2,1.9],"aim":[-0.85,-0.25,1.24],"fov":0.45}` = left
   front wheel): `--view 'front34={"s":200,"view":"trackside","at":205.5,"side":-3.2,"height":0.9,"fov":0.55}'`,
   side (at 200.3, side -5.5, h .85, fov .5), rear34 (at 195, side 2.8), lamp (at 203.2, side -1.2,
   h .65, fov .22), wheel (at 201.6, side -2.3, h .45, fov .32); s=2900 shows end-of-stage grime.
   M5 leftovers if wanted: snow/slush ruts off the
   asphalt (marks.js skips `surface === 'snow'`; the visual bank deviates from physics height by
   the ±0.18 m shoulder noise, so ruts need the visual height), wet SSR, static marks from earlier
   cars at hairpins. Older leftovers: roadside grass tufts (now seated, rarely visible); trees only
   inside the 1344 m road area.
   Look-dev with marks: `lookdev.py OUT --marks dry` (lays a fixed-step run's marks first);
   `node tools/qa-marks.mjs` lists where a line would lay them.
6. Optional polish: mist light shafts; clouds are still soft at a distance (half-res march).
7. Every milestone: tests (commands below), lookdev before/after → `docs/shots/<m>/`, update this
   file, commit.

Tests: `node tools/build.mjs; node tools/qa-sim.mjs; node tools/qa-dynamics.mjs;
node --test tools/test-runs.mjs tools/test-qa-gpu.mjs tools/test-audio.mjs tools/test-kit.mjs;
node tools/qa-production.mjs`
Perf: `uv run --with playwright python tools/shots.py <out> --skip-intro --stop 500 --gpu`

## What exists
- **Tooling:** `tools/lookdev.py` (16 deterministic photo-mode stations incl. sky-sun/sky-away →
  PNG/JPG + sheet.jpg; `--only a,b`, `--post '{json}'`, `--clouds '{json}'`, `--debug 1,2,3`),
  `tools/shots.py` (real-time QA-driven run; `--stop S`, `--debug-views`, `--gpu`, `--skip-intro`).
  Both use installed Chrome (`channel=chrome`; Playwright's bundled browser version mismatches).
  QA API (`?qa`): `__firstLight.photo({s, offset, view: chase|cockpit|hero|finish|trackside, at,
  side, height, fov, eye, target})`, `photoFrames()`, `post({...settings, debugView})` (1 motion,
  2 AO, 3/4 probe panorama), `clouds({coverage, density})`, `atmosphere(lut, x, y)` readback,
  `terrain()` → `{bakeMilliseconds, timing{corridor,bake,compile,trees,total}, worst{clearance,s,offset}}`
  (clearance = road surface minus baked ground over the whole carriageway; must stay > 0, now 0.21 m).
  Look-dev stations 18: + `viaduct` (piers from the lower switchback), `vista` (massifs from 380 m).
- **M1 pipeline** (`src/post.js`): RGBA16F scene + RGBA16F motion (xy uv delta, z hero-car flag) +
  32F depth → depth prepass (invariant gl_Position) → GTAO (unit 4) → lit pass → TAA → motion blur
  (1/90 s, hero ×0.18) → auto-exposure → bloom → AgX + look + white balance → canvas.
  Without EXT_color_buffer_float: old LDR path (`present()`, `#ifndef PHYSICAL_SKY`); qa-production
  (fake GL, no extensions) exercises only that path.
- **M2:** `src/atmosphere.js` (Hillaire LUTs; y=0 = 1.9 km ASL; SUN_ILLUMINANCE 6.2; irradiance with
  snow bounce + valley-slope band), `src/probe.js` (128² cube around car, 1 face/frame, GGX prefilter,
  unit 14), `src/clouds.js` (cumulus 1500–2600 m, half-res march, noise units 15 / 9).
  Paint clearcoat 0.075, binder ×0.58. Grade: compensation −0.1, saturation 1.2, balance (0.9,1,1.16).
- **M3a terrain** (`src/terrain.js`, wired in `environment.js` `buildEnvironment` + `renderer.js`
  `attachTerrain`): needs `renderer.terrainSupported` (atmosphere/float targets +
  OES_texture_float_linear), else the old `makeLand` mesh. Bake: `bakeCorridor()` (CPU, 2 m, 673²,
  ~150 ms: exact `terrain()` height, its weight, erosion allowance — 0 within 40 m of the road and in
  the sight-line cuts) → base pass (GLSL port of `mountainHeight`; **keep `massifGLSL` in step with
  the JS**; the hash uses 32-bit wrap so it matches exactly) → erosion pass (5 octaves gully noise
  steered by the 12 m fall line, carve capped by the 40 m downhill drop, ridged crags above 220 m) →
  R32F height + RGBA8 fields (ridge, erosion strength, crag), both 4097² over 6144 m (1.5 m, texel
  centres on the vertex lattice), mipmapped. Readbacks: 64² leaf min/max (culling) and the 1344 m
  road area (`terrain.heightAt` → trees, viaduct piers, fence wing, shoulder bank edge).
  Draw: CDLOD, 64×64 grid per node, leaf 96 m, range 300 m ×2 per level, geomorph in the vertex
  shader (`terrainPoint`, shared by colour/depth/shadow/probe so positions are identical). Colour
  pass = mesh fragment shader with `TERRAIN_MAP` (`mat` becomes a constant 14 so the compiler drops
  the other materials); probe uses the distant shader with `TERRAIN_MAP` + `TERRAIN_COARSE`.
  Material (`terrainFieldsGLSL`): cubic B-spline normals up close (bilinear gradients crease on the
  texel grid), mip normals further out; noise projected on the planes the surface faces.
  Shoulders stop at 11.2 m (`BANK_EDGE`) on the baked ground; the GPU terrain takes over beyond.
- **M5 road:** `lane()`/`laneBand()` (environment.js) write road coordinates into vertex colour;
  `shoulder()` has 17 lateral levels; road shading in the `mat == 1 && roadSpace` block, bank in
  the `mat == 3` `roadSpace` block, paint in `mat == 11`. `src/marks.js` (`TyreMarks`: `update`,
  `seek`, `lift`, `drawables`) wired in main.js next to every `spray` call; renderer
  `dynamicMesh()`/`writeDynamic()`. Guide posts: `moulded()` + `reflector()` in environment.js.
- **Texture units:** 0 shadow, 1 wet mirror, 2 material detail, 3 car generator, 4 AO, 5–9 post
  (5 also cloud result during sky draw; 9 also 3D detail noise), 10–13 atmosphere LUTs,
  14 probe cube, 15 3D shape noise (+ scratch 2D during the terrain bake), 16 terrain height,
  17 terrain fields (units ≥16 rely on 32 combined units — true on ANGLE). A unit may hold different *targets* but one program must not
  sample two types on one unit; unset samplers default to unit 0 (shadow map!) — always set them.

## Gotchas (ANGLE / D3D11, this machine)
- Source files are LF. Python `Path.write_text` on Windows writes CRLF: pass `newline=""` (or edit
  with the Edit tool), and check `git diff --stat` before committing for whole-file rewrites.
- Port 4173 may be taken by another project's server; `FIRST_LIGHT_PORT=4180 node tools/serve.mjs`
  and pass `--url` to shots/lookdev/load-time.
- `gh` is at `C:\Program Files\GitHub CLI\gh.exe` (not on PATH in older shells). Push with
  `git -c credential.helper= -c 'credential.helper=!"/c/Program Files/GitHub CLI/gh.exe" auth git-credential' push`.
  Every push to `main` deploys the public site, so only push green builds.
- `smoothstep` with reversed edges returns 0 — invert explicitly.
- Implicit-LOD `texture()` inside data-dependent loops returns 0 — use `textureLod`.
- Specular AA must use the geometric normal, not detail-perturbed normals.
- Debug by visualising (debug views / temporary shader edits), not by guessing.
- Headless rAF runs ~180 Hz; frame *interval* in reports is not GPU time — use `--gpu`.
- Value noise on an axis-aligned lattice reads as blocky squares in lighting: rotate octaves.
- Shell-quoted edits (python/node heredocs) eat backslash-n escapes, and Python on Windows
  writes CRLF — use the Edit tool for anything with escapes; keep files LF.
- qa-production runs the bundle in a vm sandbox with no `performance` global.
- Inside `node -e "..."` in Git Bash, backticks run as command substitution and eat text — write
  docs with the Edit tool. Sed with `//` comments in the pattern breaks; use node or Edit.
- Alpha cards: anything a camera can see edge-on becomes a visible sheet. Near trees need the
  silhouette core; far trees need the horizontal crown card (seen from above).
- Placement / geometry random streams: adding a `random()` call reshuffles every later tree/rock
  shape — expected, but it changes all before/after frames.
- Vertex alpha is free on opaque meshes (no blending); road-space meshes use it (> 50 = road
  space). Anything that reads `tint` must rebuild the colour (`tintColor`); the distant/probe
  shader does too. Transparent meshes are skipped by the shadow, probe and reflection passes.
- GLSL ES 3.00 reserves `patch`, `sample`, `filter`, `input`/`output` — a local named `patch`
  fails to compile. Don't shadow the `pixel` output either.
- Plain Schlick on rough surfaces mirrors the sky at grazing angles: use `roughFresnel`.
- In lookdev init scripts, wrap qa-driver.mjs in its own `{ }` block (it redeclares course helpers).
- The dev server on :4173 may already be running from an earlier session (EADDRINUSE on start is
  harmless). The user plays it via `Start-Process "http://127.0.0.1:4173/first-light-rally/"`.

- `half` is reserved in GLSL ES too (a local named `half` made the spray-atlas shader fail and
  the page hang at load). Check the console with a small Playwright script when lookdev times out.
- Don't name a class method like an existing property (`Clouds.march` is the shader program).
- Splitting the main mesh shader into variants made cold start worse (+0.36 s): ANGLE links
  serially here. Shrink the shader instead; ablate with `shader-cost.py time` (constant-false
  branches).
- Multi-line commit messages: `git commit -F - <<'EOF'` (quoted heredoc), never backticks in
  `-m "..."`.

Known nits: favicon 404s in console; GTAO slightly noisy on the car under motion; the original
README/RENDERING/VALIDATION docs overstate v1.5 visuals (rewrite at M9).
