# Car realism review (2026-11-25)

Research-only review of the Varden S4 against period (mid-1980s) rally cars and FIA rules, made by
a research subagent from the code and published sources. Nothing was changed as a result yet.
Spot-checked: track ±0.82 m (`physics.js` wheelLayout) and the ABS-style slip control in
`serviceBrake` are as stated.

**Verdict:** a believable mid-80s front-engined 4WD turbo car (mass, gearing, power, spring and
damper rates, driveline split, safety kit). The misses are mostly visual, plus one period
anachronism in the physics.

## Key parameters
| Item | Game | Period range | Verdict |
|---|---|---|---|
| Wheelbase | 2.48 m | 2.20-2.54 m (S1 2.224, 037 2.44, 240RS 2.40, Ascona B 2.518, RS200 2.53) | OK |
| Length | ~4.29 m | 3.92-4.40 m | OK |
| Width | 1.87 m | 1.70-1.88 m | OK (top end) |
| Track | **1.64 m** (`physics.js:6-11`) | 1.46-1.51 m (S1, 037, RS200) | **Off by 130-180 mm** |
| Height | ~1.42 m | 1.25-1.40 m | A little tall |
| Mass | 1170 kg running | Group B min 960 kg dry for turbo ≤2143 cc | OK |
| Power / torque | ~272 PS / 332 Nm, limiter ~6.9-7.2k | 240RS 275 PS; 037 Evo2 325 PS / 333 Nm | OK |
| Gearing | 3.16/1.90/1.41/1.09/0.86, FD 4.25 | 037 overall top 3.70 | OK |
| 4WD split | 44/56, three viscous couplings | Delta HF 56/44; Integrale 47/53; S4 25-40/60-75 | OK |
| Brake discs (drawn) | **~400 mm** (`car.js:781`) | 261-300 mm | **Off** |
| Wheel / tyre | Label 215/60 R16 (`car.js:1423`); drawn ~17.5 in bead, ~90 mm sidewall | 16 in | **Drawing ≠ label** |
| ABS | Yes (`physics.js:238-250`) | None in period; App. K Art 4.3 bans it on historics | **Anachronism** |
| Cage tubes | 45×2.5 main hoop, 38×2.5 braces | App. K: same | OK |
| Harness / seats / extinguishers | 6-pt, FIA buckets, plumbed + hand | App. K | OK |

## Discrepancies (priority order)
1. **ABS** (`physics.js:238-250`, absPulse `:322`; audible rattle `acoustics.js:231/340`). PHYSICS:
   removing it changes the regression run times. At least document it as a driver aid.
2. **Track 1.64 m vs 1.46-1.51 m** (`physics.js:7-10`). Visible from behind; ~9% less lateral load
   transfer (more stable). PHYSICS.
3. **Wheel/tyre/brake drawing**: reads as an ~18 in rim with a 400 mm disc; a 215/60 R16 has a
   203 mm bead radius and 129 mm sidewall, period discs 261-300 mm. Visual only (keep outer
   diameter / WHEEL_RADIUS). `car.js:759-761, 780-786`, caliper `car.js:897`.
4. **Cage details** (visual + fit test): the main-hoop diagonal's top end is ~230 mm from the
   backstay junction (Art 253-8.3.2.1.1: ≤100 mm pre-2002) (`rally-kit.js:64`, stays `:31, :53`);
   foot plates 99-110 cm² (rule ≥120 cm², ≥3 mm) (`:177`); X door bars need ≥2 gussets at the
   crossing (8.3.2.1.5); possibly one bend too many in the main-hoop legs (low confidence).
5. **Electrical cut-off triangle** too small (~73 mm base vs ≥120 mm) (`car.js:1488`). Visual.
6. **Steering ratio 2.75:1** (`car.js:1730, 1804`): rim turns ~85° at full lock; real ~12-15:1.
   Tied to the hands-on-rim IK, so a bigger change.
7. **Docs**: `PLAN.md:159-161` says mechanical trip meter and "no HANS"; code has a digital trip
   (Halda made an electronic one from 1980) and HANS (App. K "strongly advised"): both fine as
   retrofits, the plan text is stale.
8. Minor: turbo spool ~0.37 s (short for the era); roll inertia 620 kg·m² looks high;
   longitudinal tyre stiffness soft (ABS target slip tuned to it); speedo stops at 220 km/h vs
   ~235-242 at the limiter; anti-lag dating unclear; missing period kit: co-driver stopwatches /
   Heuer-style clocks, padding on A-pillar tubes.

Consistent: wheelbase used everywhere (1.24/2.48), tyre radius, inline-4 turbo 1-3-4-2 in sound
and physics, 5-speed gate vs 5 ratios, tacho redline/upshift/limiter, LHD with lever and handbrake
to the right, rear-only hydraulic handbrake, 63/37 brake bias, sill clearance, mud flaps, sump
guard, tow straps.

## Sources
- Audi Quattro https://en.wikipedia.org/wiki/Audi_Quattro
- Lancia 037 https://en.wikipedia.org/wiki/Lancia_037
- Nissan 240RS https://en.wikipedia.org/wiki/Nissan_240RS
- Opel Ascona 400 https://en.wikipedia.org/wiki/Opel_Ascona_400
- Ford RS200 https://en.wikipedia.org/wiki/Ford_RS200
- Lancia Delta S4 https://en.wikipedia.org/wiki/Lancia_Delta_S4
- Audi Sport Quattro S1 https://www.ultimatecarpage.com/spec/610/Audi-Sport-Quattro-S1.html
- Group B https://en.wikipedia.org/wiki/Group_B
- Lancia Delta Integrale https://en.wikipedia.org/wiki/Lancia_Delta_Integrale
- FIA Appendix K 2025 https://www.fia.com/sites/default/files/appendix_k_2025_1.pdf ; FIA Art. 253-8
  (2016) https://motorsport.ch/dokumente/dateien/Dateien-bis-2024/253_8_2016.pdf
- Halda tripmeter history https://www.motorsportmagazine.com/archive/article/march-2001/43/halda-tripmeter/
