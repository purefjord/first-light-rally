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

### M8 — Sound (needs your ears) *(M8a 2026-11-25: audio lab + waveguide engine worklet; awaiting the user's ear)*
- Physically motivated engine: firing-order pulses through intake/exhaust resonators, turbo
  spool and blow-off, transmission whine, tyres on snow/slush/asphalt, wind, generated reverb
  responses for the gallery and valley.
- I can analyse spectra but can't judge by ear. **You are the arbiter**, same as WAKE.

### M9 — Scale & ship *(mostly done 2026-11-25: lazy/parallel shader linking, cold start 5.1 s; presets + adaptive resolution already existed; docs/credits for 2.0; v2.0-rc1 tagged, v2.0 after M8 + user verdict)*
- Presets + dynamic resolution via TAA; parallel shader compile + a proper loading sequence;
  startup ≤ 5 s on mid-range. SwiftShader stays a "it runs" check.
- If size gets tight: a build-time GLSL/JS whitespace and identifier minifier (own code, no deps).
- Final docs, credits, v2.0 tag.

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
