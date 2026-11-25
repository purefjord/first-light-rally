# First Light Rally 2.0 verification

The release builds from a clean Git checkout with no package installation.
The production directory contains only the single-file game and credits.
The build enforces a 1,400,000-byte cap and checks for asset markup,
embedded media and remote-loading paths. Geometry, materials and sound
are generated locally from code.

## Driving and inspection

A timed run uses the same course, tire model and replay commands. The
new surface profile locates narrow expansion joints, shoulder grit and
drainage hardware without changing the centreline. The visual positions,
suspension impulses and sound transients share the same course data.

| Fixed-step run | Time |
| --- | ---: |
| Dry outside | 1:52.993 |
| Gentle wet apex | 1:53.736 |
| Deliberate wet overspeed | 1:53.636 |

The wide run reached 3.279 m left of centre, and replay reproduced the
excursion. The four wheel entries on the wet line remained distinct.
At a controlled 108 km/h, the skewed joints separated the left/right
tire contacts by 2.9–5.3 ms. The largest chassis displacement on that
probe was 0.41 mm. The drain grate probe changed the near wheel's load
by 224 N and the opposite wheel's load by 3.5 N.

Daylight inspection uses the parked car from the physics model. The
exterior, wheel and cockpit rigs share its real geometry and positions.
Viewport and control checks cover leaving inspection, starting the
countdown and restoring the personal best without creating a new run.

## Rendering checks (2.0)

Every 2.0 change was gated on three things. The fixed-step run times above had
to stay bit-identical (renderer and physics never share state). The integration
and unit tests had to stay green. Real-GPU look-dev frames had to come from the
same 18 photo stations, with before/after sheets kept in `docs/shots/<milestone>/`.
On the test PC (Arc B580, ANGLE/D3D11, 1080p) the frame costs 4.8 ms of GPU time
(median; p95 5.3). A cold start with no shader cache takes about 5.1 s and a
warm start about 1.3 s.

## GPU geometry checks

The production integration test checks that the gate draws GPU-generated
buffers, inspection generates its detail once, and the race and replay
reuse their allocated buffers. It checks the interleaved attribute layout
and the texture and dispatch inputs to transform feedback.

Native OpenGL ES runs the same vertex and fragment shader programs.
The 487,866 vertices across 81 car variants and components match
version 1.4 within 0.041 mm with exact material IDs. Glove palm normals
now follow the analytic ellipsoid through its poles. The draw lists and
animation transforms match across 20 views covering distance tiers,
cockpit, all four wheel close-ups and the gallery.

This workspace did not provide a browser verification route. Native Mesa
results use software rendering and measure draw completion.

## Reproduce

```sh
npm run build
node --test tools/test-runs.mjs tools/test-qa-gpu.mjs
node tools/qa-dynamics.mjs
node tools/qa-production.mjs
npm run serve
```

From a desktop with Chromium and Python Playwright, run the browser
harness against the local HTTP launch.

```sh
python tools/qa-browser.py 'http://127.0.0.1:4173/first-light-rally/?qa' --gpu-timing --capture
```
