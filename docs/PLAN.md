# First Light Rally — road to photoreal (plan, 2026-11-24)

Owner/maintainer: Claude (this workspace). Received as v1.5 (Codex-built), imported at commit `e1ef7b2`.

## Hard constraints (never break)

1. **≤ 1,400,000 bytes** for `dist/` (build enforces). Currently 395,377 — ~1 MB headroom.
2. **Zero assets.** No textures, models, samples, fonts, base64 blobs, fetches. Everything is
   code/math generated at load or per frame (build already lints for this — keep the lint).
3. Offline, single HTML file, desktop browser, no package installs.
4. **Small scope stays small:** one stage (Blackglass Pass, 3 km), one car (Varden S4), dawn.
   We spend everything on fidelity, not content.

## Honest assessment of v1.5 (from real-GPU screenshots, Arc B580, 1080p)

Solid foundations, stylized look. It reads like a clean 2008-era indie game, not AAA.

| Area | Now | Why it doesn't read as real |
|---|---|---|
| Image pipeline | Forward, **LDR canvas**, `color * exposure`, browser MSAA, no tonemap, no post | No HDR → no dynamic range, no bloom, washed snow, flat dawn |
| Terrain | CPU grid, **per-vertex colours**, coarse noise | Blobby faceted mountains (~60% of every frame); no rock, no erosion, no detail |
| Lighting | Sun + flat sky fill, horizon-sampled shadowing, one shadow map | No AO, no bounce, no IBL; snow looks like white plastic |
| Sky / atmosphere | Painted gradient + 2D cloud smudges, analytic height fog | No scattering, no alpenglow, no volumetrics, no god rays |
| Vegetation | Sparse low-poly cone conifers | Forests are the #2 realism tell after terrain |
| Car | Analytic GPU-generated body (good idea!), clearcoat BRDF | Low tessellation, toy proportions/details, reflections are a "skyline" approximation |
| Road | Flat grey + aggregate field, wet film in gallery | No wear, patches, slush, tyre tracks, worn paint |
| Props | Box posts, flat-extrusion guardrails | Obvious primitives |
| Physics / timing / replay / audio | Detailed, tested, deterministic | **Keep.** (Audio not yet judged by ear.) |

Perf headroom is large: ~5.6 ms/frame at 1080p on the B580. We can spend ~10 ms more at 1080p
and still hold 60 fps on a mid-range GPU.

## Strategy

- **Keep the game, replace the camera.** Physics only imports `course.js`; it never sees the
  renderer or environment. So the entire visual stack can be rebuilt while the fixed-step run times
  (1:52.993 / 1:53.736 / 1:53.636) stay **bit-identical**. That is the gameplay guard on every change.
- **Stay on WebGL 2** (decision). Everything on the list is doable with fragment passes, MRT,
  instancing and transform feedback, and the existing GPU car generator is built on it. Revisit
  WebGPU only if a specific milestone is genuinely blocked (most likely candidates: GPU-driven
  culling of very dense forests, froxel volumetrics).
- **Generate at load, cache on GPU.** Heightfield + erosion, material fields, tree impostors,
  IBL, LUTs are baked into GPU textures in a ≤ 5 s loading sequence (mid-range GPU).
- **Art direction = "first light".** Low dawn sun: warm alpenglow on peaks, the valley still in
  blue shadow, mist pooled in the valley floor, long raking shadows across snow, cold exhaust
  plume. A low sun on snow is the most forgiving photoreal lighting there is — lean into it.
- **Biggest pixels first, foundations before features.** Order below is by realism gained per
  unit of work, after the pipeline that everything depends on.

## Milestones

Each milestone ends with: tests green, run times unchanged, size reported, before/after
screenshots from fixed stations in `docs/shots/<milestone>/`, STATUS.md updated, commit.

### M0 — Ownership & harness *(done 2026-11-24)*
- [x] Import into workspace, git, baseline commit; existing suite green.
- [x] `tools/shots.py` — real-GPU screenshots along the stage (Playwright + installed Chrome).
- [x] Deterministic **look-dev stations** — done as a QA photo mode instead of replay scrubbing
      (`tools/lookdev.py`, 14 stations).
- [x] Frame GPU timing (`shots.py --gpu`). Per-pass breakdown deferred until a pass is suspect.
- [x] `CLAUDE.md`, `docs/STATUS.md`. (Old docs still overstate; rewrite at M9.)

### M1 — HDR image pipeline (foundation) *(done 2026-11-24; dynamic-res upsampling deferred to M9)*
- RGBA16F scene target, physical light units (sun/sky in lux-like units), EV100 camera.
- **Auto-exposure** (log-average luminance from mip chain, eye adaptation for the gallery).
- **Filmic tonemap** (AgX-style) + code-generated 3D grading LUT.
- **TAA** with Halton-jittered projection and motion vectors (camera + car + wheels); replaces
  MSAA and makes noisy effects (AO, clouds, SSR, volumetrics) affordable. Dynamic resolution
  upsamples through it.
- Bloom (dual-filter mip chain), per-pixel motion blur (extends the existing wheel blur),
  restrained lens: vignette, grain. Depth prepass + **GTAO**.
- *Exit:* same scene, but it already looks like a camera took it. Perf ≤ +3 ms.

### M2 — Sky, sun & atmosphere *(done 2026-11-24, except mist light shafts → later polish)*
- **Hillaire atmosphere**: transmittance, multi-scattering, sky-view and aerial-perspective LUTs.
  Dawn reddening and alpenglow follow from the physics instead of being painted on.
- **Volumetric clouds** (raymarched, temporally amortized), cloud shadows on the terrain.
- Valley mist / height fog with sun in-scattering and shadowed light shafts.
- **Image-based lighting**: a runtime capture of sky + terrain into a cubemap, GGX-prefiltered,
  plus a generated split-sum BRDF LUT and SH ambient. Replaces the skyline approximation, so car
  paint and glass reflect the actual world.
- *Exit:* the hero shot reads as a real dawn even with the old terrain.

### M3 — Terrain (largest share of the screen) *(done 2026-11-24: GPU heightfield, erosion, CDLOD, per-pixel rock/snow/grass; leftovers in STATUS)*
- Done as: 4097² R32F heightfield at 1.5 m over the whole 6144 m world (no separate near/far
  levels), exact CPU corridor texture for the road, slope-steered gully erosion (no thermal
  talus yet), instanced CDLOD with geomorphing, Voronoi joint plates on rock faces, wrapped snow
  diffuse, dry grass low down. Not done: shrubs, scree as geometry, 3D overhangs on vertical cuts.
- GPU-generated heightfield (≈4k² near, coarser far): domain-warped ridged noise plus an
  **erosion filter** (gully/ridge networks) and thermal talus. Constrained by `course.js` so the
  road, cuts and fills stay exactly where physics expects them.
- Render with **CDLOD / clipmaps**, vertex texture fetch, per-pixel normals; true silhouettes.
- Materials: layered rock strata and cracks (triplanar), scree fans, **wind-shaped snow
  accumulation** by slope, curvature and aspect. Snow BRDF with subsurface softening, blue
  shadowed AO and sparkle glints. Sparse alpine grass and dwarf shrubs poking through lower down.
- *Exit:* the mountains look carved by erosion, not blown into shape.

### M4 — Forest, rocks, set dressing *(done 2026-11-25, rescoped)*
- Rescoped: the stage is at the treeline (2,145 → 1,935 m), so a sparse Kampfzone of ~1,600
  card-built spruce/stone pine + ~800 dwarf pine instead of a mass forest with impostors. Rocks as
  chiselled slabs in the faces. Props done: W-beam guardrail, gallery icicles. Not done: signs,
  snow fence, delineator rebuild, gallery staining.
- Procedural conifer generator → near trees (trunk + branch whorls + generated needle-card
  clusters with alpha-to-coverage under TAA), mid LOD, **octahedral impostors** baked at load for
  distance. Tens of thousands of instances, wind sway, snow loading on branches.
- Noise-displaced boulders and rock outcrops, instanced.
- Props rebuilt with real profiles: W-beam guardrail with posts, bolts and reflectors, snow
  poles, signs with retroreflection, gallery concrete with formwork, staining, rust streaks and
  icicles, snow fence.

### M5 — Road *(mostly done 2026-11-25: M5a asphalt + banks, M5b tyre marks, M5c guide posts)*
- Done as: road-space shading (lateral offset + stage distance carried in vertex colour) for
  wheel tracks, salt haze, edge slush, sealed transverse cracks, centre seam, repair patches,
  chipped paint, low-sun glare; bank toe slush + spray; rubber marks from the physics slip.
  Blade ridges were tried and dropped (they read as dunes under the grazing sun).
  Open: wet-road SSR (deferred: the 100 m wet patch already has the probe + planar car
  reflection), slush/snow ruts off the asphalt.
- Asphalt shading: aggregate, crack sealant, patch repairs, polished wheel tracks, worn paint
  with chipped edges, salt and slush at the edges, ploughed snowbanks with blade ridges.
- Wet road: **screen-space reflections** (TAA-resolved) + the existing planar car reflection.
- Dynamic **tyre marks** and slush tracks laid by the car during the run (and replay).

### M6 — The car (hero object) *(done 2026-11-25: grime + brake dust, chrome lamps, fluted fog lamps, calipers + drilled glowing rotors, airfoil wing, IK driver arms, finer orange peel; not done: LOD tessellation, sidewall lettering outside inspection, glass grime, headlight cones)*
- Raise tessellation of the analytic surfaces with distance LOD (the parametric approach
  allows this); panel gaps, proper lamp internals (reflector bowls, fluted lenses), tyre sidewall
  lettering and tread geometry, drilled discs that **glow under heavy braking**.
- Paint: clearcoat over metallic flake with procedural glints, orange-peel normal; invented
  livery from SDFs; **dirt, slush and snow accumulating over the run** from the actual wheel spray.
- Glass: IBL + SSR reflections, tint, grime; volumetric headlight cones in mist and the gallery.
- Cockpit fidelity pass (stitching, materials, driver arms/gloves).

### M7 — Motion & FX *(mostly done 2026-11-25: exhaust condensation, lens ghosts/halo, replay DoF, road vibration; flurries dropped (TAA); open: spindrift, director polish)*
- GPU particles: snow roost and slush spray from each tyre, **cold-air exhaust condensation**,
  spindrift blowing off ridges, light flurries.
- Physically based lens flare from the low sun; depth of field in replay cameras; road-driven
  camera shake; replay director polish.

### M8 — Sound (needs your ears) *(done 2026-11-25: engine worklet, reverb, speed laws; user: "assume good" until they can listen — listening pack via audio-trace --flat)*
- Physically motivated engine: firing-order pulses through intake/exhaust resonators, turbo
  spool and blow-off, transmission whine, tyres on snow/slush/asphalt, wind, generated reverb
  responses for the gallery and valley.
- I can analyse spectra but can't judge by ear. **You are the arbiter**, same as WAKE.

### M9 — Scale & ship *(mostly done 2026-11-25: lazy/parallel shader linking, cold start 5.1 s; presets + adaptive resolution already existed; docs/credits for 2.0; v2.0 tagged 2026-11-25)*
- Presets + dynamic resolution via TAA; parallel shader compile + a proper loading sequence;
  startup ≤ 5 s on mid-range. SwiftShader stays a "it runs" check.
- If size gets tight: a build-time GLSL/JS whitespace and identifier minifier (own code, no deps).
- Final docs, credits, v2.0 tag.

### M10 — Rally kit: everything an enthusiast expects to see *(done 2026-11-25: M10a–e, user: "the car looks good"; M10f dashboard + crew anatomy after "inflatable balloons"; `lookdev.py --kit`)*

**Why:** an audit of close-up renders (cockpit, side window, rear window, top, wheel, underside)
found the outside mostly complete. The inside is a road car with one passenger. There is no
co-driver, the cage is two tubes, and the seats are boxes. The pedals, handbrake, extinguisher and
intercom are missing. There are no wipers, the mirrors show grey probe light instead of the road,
and the livery is thin. **The road-car dash, vents and radio stay** (user decision 2026-11-25). The
kit goes in around them, as in a road-based rally car.

**Period (user decision: "1980s with some retrofits"):** the Varden S4 is a mid-1980s Group B-style car, so the kit is 1980s too. The retrofits are the kind a historic rally car carries today: FIA harnesses, a plumbed extinguisher, a digital trip meter, an intercom, padding, an X roof brace and X door bars. That means a
painted steel cage with padding, fibreglass buckets, 6-point harnesses, a mechanical trip meter,
an H-pattern dogbox lever, no HANS and no carbon. All sponsors and brands are invented; no real
marks are used.

**Method (same discipline as M6):**
- Every part is a code-generated mesh in car-local metres, defined as **data tables**: node
  lists, member lists and profile rings. The same table feeds the cockpit mesh, the detailed
  exterior mesh and the inspection mesh, so the three views cannot disagree.
- Proportions come from references, not eyeballing. The cage layout follows FIA Appendix J
  Art. 253-8 (main and front hoops, roof longitudinals, door bars, diagonals), using 45 × 2.5 mm
  and 38 × 2.5 mm tube. Seat, pedal and lever positions follow driver ergonomics (hip point,
  heel point, reach) from the existing eye point and steering-wheel origin.
- Parts appear only where they can be seen. Detail goes into the cockpit, the high-LOD exterior
  and inspection; the low LOD gets silhouettes only. Existing materials only, so no new shader
  variants and no added cold-start compile time.
- **Fit test (new, automated):** every cage node and seat point must lie inside the body shell
  (`sidePoint`/`topPoint`) with ≥ 8 mm clearance. Nothing may cross the driver's view cone from
  `eyePoint` into the dials or the road, and parts must not intersect one another (a
  capsule-vs-capsule check over the member list).

**Phases** (ordered by how much of the screen they change):

- **M10a Cage.** Replace the two diagonals with a full Art. 253-8 cage, roughly 20 members:
  - main hoop behind the seats with a diagonal, a front hoop that follows the A-pillars, and roof
    longitudinals plus a roof X;
  - X door bars, rear stays to the turrets, gusset plates at the joints, and foam padding sleeves
    where helmets could strike;
  - base plates welded to the sills.

  It shows from the cockpit (A-pillar tubes and the roof bar replacing the bare trim), through
  every window, and in inspection.
- **M10b Seats and crew.**
  - **Seats:** real bucket shells (head and shoulder wings, harness slots, crotch-strap
    opening) on side mounts, with 6-point harnesses: shoulder straps over the bar, laps, subs
    and a cam-lock buckle.
  - **Driver:** remodelled with a torso, pelvis and legs reaching the pedals. The existing IK
    arms and steering stay.
  - **Co-driver (new):** in the right-hand seat, holding a pace-note book. The head sways with
    the car's lateral and longitudinal acceleration. That only reads physics state; physics
    itself is untouched.
  - Intercom leads run from both helmets.
- **M10c Footwell and controls.**
  - **Driver:** floor-hinged pedals, a hydraulic handbrake lever (animated by
    `state.handbrake`) and a tall gear lever that moves through the H-pattern positions from
    `state.gear`.
  - **Co-driver:** a footrest, a trip meter on the dash with odometer digits driven by stage
    distance, and a map light on a gooseneck.
  - **Shared:** a plumbed extinguisher bottle on the tunnel, a hand extinguisher and a
    kill-switch panel.
- **M10d Wipers and mirrors.**
  - **Wipers:** twin wipers parked on the cowl. They sweep in the wet variant and briefly after
    the car drives through slush spray.
  - **Mirrors:** first measure whether the probe's rear faces actually contain the road. If they
    do, sample them sharply (roughness about 0) for the mirror material. If not, add a small
    rear-view pass for the interior mirror in cockpit view only (about 256 × 96, every other
    frame), with a GPU-time budget of ≤ 0.4 ms on the B580.
- **M10e Exterior kit and livery.**
  - **Hardware:** roof vent, quick-release fuel filler, bumper quick-release fasteners with
    straps, and fabric tow straps front and rear.
  - **Tyres:** sidewall lettering at the high LOD (today it exists only in inspection).
  - **Graphics:** crew names on the rear side windows, a windscreen top banner, an event plate
    ("First Light Rally") and invented sponsor decals drawn with the existing
    `strokes`/`mappedLetters` decal path.

**Done when:**
- The `kit` lookdev set shows every listed part at the distance where it reads, judged first by
  me and then by the user. Stations: cockpit, side window both sides, rear window, top, wheel,
  footwell, co-driver side, rear 3/4, front.
- The fit test passes.
- The existing gates stay green:
  - fixed-step times stay bit-identical (1:52.993 / 1:53.736 / 1:53.636);
  - `qa-production` and `node --test` pass;
  - `dist/` grows by ≤ 60 KB (raised from 40 KB at M10c: 32.9 KB was used by then, and the hard
    limit still has more than 700 KB headroom);
  - cold start does not regress;
  - GPU frame time in chase and cockpit grows by ≤ 0.3 ms (+0.4 ms for the mirror pass if it is
    needed).

One commit per phase.

### M11 — Body proportions: from toy to car *(first pass done 2026-11-25: crease, deck, belt, flares, R16 wheels; awaiting verdict)*
User: "It looks a bit like a toy car in its shape and silhouette." Diagnosis (side/front/3-4
renders + the body tables in `car-surface.js` / `car.js`):
1. **Shallow body side, tall glasshouse (main cause).** Beltline (side-glass sill, ~deck height
   0.28-0.31 above the wheel-centre datum) is ~0.64 m above ground; roof ~1.2 m. The glasshouse
   is ~50% of the height (period coupés ~33-38%), and the arch crown (0.161 / 0.140 above the
   axle) is only ~12-14 cm under the beltline (real ~25-30 cm+). Wheels read oversized against a
   thin body with a bubble cabin: the die-cast look.
2. **Everything rounded.** Shoulder roll-over radius ~10 cm (`sidePoint` fraction 0.28,
   `shoulder = deck - 0.104`), plan view tapering hard at the ends (half-width 0.935 -> 0.754),
   crowned bonnet/deck (+0.028). 80s design is flat planes and crisp folds.
3. **No flared arches.** Arches are cut-outs in one flat slab; no blistered Group B flares with a
   lip.
4. **Wheels.** Light-grey six-spoke with flat faces; drawn ~18 in with ~400 mm discs vs the R16
   label (see `docs/research/car-realism-2026-11-25.md`).
5. Smaller: long rounded pointed nose vs tall blunt tail; uniform saturated paint; the wing reads
   as a plank on stilts.

Phases (visual only: physics, run times and the regression gate are untouched):
- **M11a proportion study first:** a side-by-side silhouette of the current and proposed body
  (beltline up ~12-15 cm, roof slightly lower, glasshouse to ~1/3 of the height) for the user to
  judge by eye before anything else moves.
- **M11b re-proportion:** `bodyStations` deck/shoulder heights, glazing and roof points
  (`glazing()` hard-codes the pane corners, sill quads and pillar tubes), fascia/tail, then the
  coupled cabin refit: scuttle and dashboard height, crew eye line and `HEAD_PIVOT`, cockpit
  camera, interior mirror sight line, cage nodes vs the new shell (`node tools/test-kit.mjs
  --report`), wipers, livery/sticker positions, exterior kit (roof scoop, filler, Dzus).
- **M11c crisp surfaces:** shoulder crease radius ~1-2 cm, squarer plan-view corners, flatter
  bonnet and deck.
- **M11d flared arches:** blistered front and rear flares with a lip.
- **M11e period wheels:** true R16 (bead radius 0.203 m, ~129 mm sidewall, same outer diameter /
  `WHEEL_RADIUS`), 280-300 mm discs, darker deeper-dished design; caliper moves with the disc.

Done when: the user no longer reads it as a toy; the fit test passes; the kit stations and
cockpit views still work; gates green (times bit-identical, `node --test`, qa-production,
`dist/` within budget, cold start not regressed, GPU within +0.3 ms). One commit per phase.

### M12 — Crew in INSPECT CAR *(planned 2026-11-26)*
User: "add the driver and co-driver in the inspect car mode". The crew exists (M10b/M10f: lofted
torsos and legs, suits, HANS, harnesses, IK arms, helmets, the co-driver's pace-note book), but
inspection has shown an empty car since v1.5:
- `car.js` `drawables()`: `crew = geometry === high && !detail ? [...] : []`, so with inspection
  `detail` set there are no helmets, arms, steering wheel, controls, trip meter or needles.
- The inspection body is `parkedBody = exterior(mesh, [], true, false)`. `driver = false` reaches
  `cabinSilhouettes()` → `cabin(mesh, false)`: seats, tub and dash only, with no torsos, legs,
  harnesses, HANS or book. The cage is built at the `"inspection"` level (adds floor-plate bolts).
- Cockpit inspection puts the camera at `model.eye(pose)`, inside the driver's helmet. It draws the
  `inside` list, whose `interior` mesh (`cockpit()`, cage, dash kit) has no seats and no co-driver.

Phases (visual only: physics untouched; the crew meshes already exist, so no new shader programs.
The crewed inspection body builds lazily on first inspection, like the rest of `garage`, so cold
start is unaffected):
- **M12a seated crew, exterior and wheel views:** build `parkedBody` with the crew
  (`exterior(..., true, true)`, keeping the `"inspection"` cage level). Draw the crew list in the
  inspection branch, de-duplicated against `detail.cockpit` / `detail.coachwork`: if
  `inspectionCockpit` already draws a steering wheel, controls or gauges, use one or the other,
  not both. Parked pose: hands on the wheel at rest, co-driver reading. `heads()` sway sees zero
  acceleration, so they sit still. Fit test with the inspection cage plus crew
  (`node tools/test-kit.mjs --report`, ≥ 8 mm). Lookdev before/after: `lookdev.py OUT --kit`
  plus the exterior 3/4, side-glass and windscreen close-ups.
- **M12b cockpit view:** hide the driver's own helmet and head-mounted parts when the camera is
  at the eye, as the driving cockpit view does, but keep the arms and gloves on the wheel. Add the
  co-driver (seat, torso, legs, arms, book, helmet) to the `inside` list so turning right shows
  them; check the near plane against the HANS/helmet edge at max yaw (±0.63) and zoom (1.05-2.8).
- **M12c crew toggle:** a CREW button (and key) in the inspection bar, on by default, so the empty
  seats, harness webbing and cage bolts can still be inspected. `qa-production`: inspection draw
  expectations with and without crew; a `shots.py` inspection station for each.
- **Optional M12d, only if wanted:** a "service park" pose, with the crew standing beside the
  car, helmets on. This means new standing legs and posed arms (the seated lofts don't bend that
  way): several sessions, and the uncanny risk is real. Helmets and balaclavas keep faces
  procedural-free.

Done when: the user sees a crewed car in all three inspection views and reads them as people
(not "inflatable balloons" again); fit test passes; no doubled parts; gates green (times
bit-identical, `node --test`, qa-production, `dist/` budget, cold start not regressed, inspection
GPU frame within +0.3 ms). One commit per phase.

## Arbiters / definition of done

| Guard | Tool | Rule |
|---|---|---|
| Size | `npm run build` | ≤ 1,400,000 bytes, asset lint passes |
| Gameplay | `qa-sim`, `qa-dynamics`, `node --test` | run times bit-identical unless a change *intends* to touch driving |
| Integration | `qa-production.mjs` | green (update its renderer expectations as the pipeline changes) |
| Look | `tools/shots.py` stations | before/after contact sheet per milestone; judged by eye (mine, then yours) |
| Perf | GPU timer table | 1080p ≤ 16.6 ms on a mid-range GPU at High; Adaptive scales below |
| No regressions | page errors / NaN / black-frame check in shots run | zero |

## Risks

- **Load time:** erosion, impostor and IBL baking must fit about 5 s, so each stage needs a budget.
- **WebGL 2 ceilings:** dense forest culling and froxels may push us toward WebGPU later.
- **Uncanny middle:** half-upgraded scenes can look worse, with a photoreal sky over toy terrain.
  M1 and M2 lift everything at once. Keep milestones whole and don't ship half a material system.
- **The old integration test is tightly coupled to renderer internals.** Expect to rewrite parts of it.
- Procedural audio is a deep pit; timebox it and let your ear decide when it's good enough.
