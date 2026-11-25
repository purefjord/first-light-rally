# Rendering notes

First Light Rally 2.0 renders with WebGL 2 in a forward HDR pipeline. Everything
on screen is generated at load or per frame from code: there are no textures,
models or embedded data. The renderer never feeds back into the simulation; the
fixed-step run times are identical to version 1.5. The sections below follow a
frame from the sky to the display, with the references behind each technique.
The repository holds original implementations.

## Frame overview

1. Atmosphere LUTs (transmittance, multi-scattering, sky view, irradiance) and an
   environment probe of sky + terrain, refreshed as the car moves.
2. Sun shadow map, depth prepass, ground-truth ambient occlusion.
3. Forward colour pass into an RGBA16F target with motion vectors: GPU terrain,
   forest, rocks, road and props, the car; then sky and clouds, blended
   surfaces and particles.
4. TAA → per-pixel motion blur → depth of field (replay lenses) → auto-exposure →
   bloom → lens ghosts → AgX tonemap and grade → display.

At 1080p on an Arc B580 the whole frame takes about 4.8 ms of GPU time (p95 5.3).

## Image pipeline

Lighting is in physical, lux-like units with an EV100 camera. Exposure adapts
from the log-average luminance of a metering mip chain. Bloom is a 13-tap dual
filter chain with Karis averaging on the first level. AgX maps to the display,
followed by an ASC CDL-style slope/power/saturation grade. Temporal antialiasing
uses Halton-jittered projections, motion vectors for camera, car and wheels, and
neighbourhood clamping. It replaces MSAA and makes the noisy effects (AO, clouds,
alpha-tested needles) affordable. [Karis, *High Quality Temporal
Supersampling*](https://advances.realtimerendering.com/s2014/) ·
[Jimenez, *Next Generation Post Processing in Call of Duty*](https://advances.realtimerendering.com/s2014/) ·
[Sobotka, AgX](https://github.com/sobotka/AgX)

Ambient occlusion follows XeGTAO's structure on the prepass depth.
[Jimenez et al., *Practical Real-Time Strategies for Accurate Indirect
Occlusion*](https://www.activision.com/cdn/research/Practical_Real_Time_Strategies_for_Accurate_Indirect_Occlusion_NEW%20VERSION_COLOR.pdf)

Lens ghosts and a halo sample a coarse bloom level mirrored through the optical
centre, above a high threshold, so only the sun produces them and occlusion is
automatic. [Chapman, *Pseudo Lens Flare*](https://john-chapman-graphics.blogspot.com/2013/02/pseudo-lens-flare.html)
Replay trackside lenses get depth of field: a 40-tap golden-angle gather focused
on the car, with the circle of confusion set by the focal length. Farther samples
may not bleed over sharper, nearer pixels.

## Sky, sun and atmosphere

Rayleigh, Mie and ozone scattering use Hillaire's LUT method. The low dawn sun's
reddening and the alpenglow come from the physics rather than a painted gradient.
Volumetric clouds are raymarched through generated 3D noise. A runtime cube
capture of sky and terrain is GGX-prefiltered for image-based lighting, alongside
a split-sum BRDF and SH ambient. Car paint, glass and wet asphalt reflect the
actual pass. [Hillaire, *A Scalable and Production Ready Sky and Atmosphere
Rendering Technique*](https://doi.org/10.1111/cgf.14050) ·
[Schneider, *The Real-time Volumetric Cloudscapes of Horizon Zero
Dawn*](https://www.guerrilla-games.com/read/the-real-time-volumetric-cloudscapes-of-horizon-zero-dawn) ·
[Karis, *Real Shading in Unreal Engine 4*](https://blog.selfshadow.com/publications/s2013-shading-course/)

## Terrain

At load, a 4097² heightfield at 1.5 m covers the 6 km world, baked on the GPU in
about 0.3 s. It combines domain-warped ridged noise, the exact road corridor from
`course.js` (cuts and fills stay where physics expects them) and a slope-steered
erosion filter that cuts gully and ridge networks. It is drawn as an instanced
CDLOD quadtree with geomorphing and shaded per pixel: bicubic normals, rock strata
and Voronoi joint plates on faces, couloir snow by slope, aspect and curvature,
scree, and dry grass low down. Snow uses wrapped diffuse and footprint-faded
glints. [Strugar, *Continuous Distance-Dependent Level of
Detail*](https://aggrobird.com/files/cdlod_latest.pdf) ·
[Quilez, *Voronoi edges*](https://iquilezles.org/articles/voronoilines/) ·
[Premože, Thompson and Shirley, *Geospecific rendering of alpine
terrain*](https://doi.org/10.2312/EGWR/EGWR99/107-118)

## Treeline and set dressing

The stage runs from 2,145 to 1,935 m, at the Alpine treeline. The Kampfzone holds
about 1,600 spruce and stone pine plus 800 dwarf-pine thickets. They are built
from branch cards over a GPU-painted needle atlas, with a hashed alpha test that
TAA resolves. Far trees are crossed silhouette cards with a horizontal crown card.
Rocks are chiselled icosphere slabs set into the faces. The guardrail is a real
W-beam profile on C-posts; guide posts are moulded Alpine delineators.
[Weber and Penn, *Creation and rendering of realistic
trees*](https://doi.org/10.1145/218380.218427) ·
[Wyman and McGuire, *Hashed Alpha Testing*](https://casual-effects.com/research/Wyman2017Hashed/)

## Road

Road vertices carry their stage distance and lateral offset in the vertex colour,
so the asphalt shader works in road space. That gives damp, polished wheel tracks,
salt haze, edge slush, sealed transverse cracks, the centre seam, lane-wide repair
patches, and chipped paint, all without a texture. Rough surfaces use a
roughness-aware Fresnel. Tyre marks are laid from the simulated slip at 60 Hz and
rebuilt for replays. [Fdez-Agüera, *A Multiple-Scattering Microfacet Model for
Real-Time Image-based Lighting*](https://jcgt.org/published/0008/01/03/)

### Meltwater

The road shader computes a thin water film over darkened aggregate, with
runnels from an analytic height-field gradient, and a dielectric F0 of about 0.02.
At the patch, a 480 × 270 pass reflects the car about the banked road's tangent
plane. The wet shader reprojects and distorts it under the film's Fresnel
response, over the probe reflection. [Lagarde, *Physically Based Wet
Surfaces*](https://seblagarde.wordpress.com/2013/03/19/water-drop-3a-physically-based-wet-surfaces/)

### Procedural fine detail

The microdetail program generates periodic material fields at startup: angular
asphalt chips, concrete impressions, snow granules and slate steps. Slope, tone
and roughness are stored in one runtime texture and filtered by projected
footprint and mips, so fine detail fades instead of aliasing.
[Perlin, *Improving Noise*](https://doi.org/10.1145/566654.566636) ·
[Cook and DeRose, *Wavelet Noise*](https://graphics.pixar.com/people/derose/publications/WaveletNoise/paper.pdf)

## The car

The Varden is described as design inputs: longitudinal cubic profiles, crowned
panes, swept sections and control grids. A WebGL 2 vertex shader turns them into
triangles once per variant, through transform feedback. Distance tiers select
chassis, wheel and glass detail. [WebGL 2 transform
feedback](https://registry.khronos.org/webgl/specs/latest/2.0/#3.7.15)

Paint is a dielectric clear coat over a coloured binder: GGX, height-correlated
Smith visibility, and a fine, axis-projected orange-peel normal that fades with
distance. Headlamp and fog-lamp bowls are silvered paraboloids with analytic
normals behind fluted covers. Calipers are swept arcs over cross-drilled rotors.
The rear wing is a cambered airfoil.
[Heitz, *Understanding the Masking-Shadowing
Function*](https://jcgt.org/published/0003/02/03/) ·
[Filament notes](https://google.github.io/filament/Filament.md.html)

Winter grime is shaded from car-local position. A low band, fans behind each axle
and the tail collect salty spray, thickening with stage distance, so replays and
photos match the run. Wheels carry brake dust fixed to the rotating rim. Rotor
temperature is integrated from braking power on the render side; the friction
ring glows dull red to orange under hard braking. The driver's arms are a
two-bone IK chain from the shoulders to the gloves on the turning wheel.

Wheel blur integrates periodic spoke coverage across the shutter interval from
each wheel's angular velocity. Calipers stay sharp. [McGuire et al., *A
Reconstruction Filter for Plausible Motion
Blur*](https://www.casual-effects.com/research/McGuire2012Blur/index.html)

## Particles and camera

Spray, slush, snow roost and cold-air exhaust condensation come from a
deterministic 60 Hz emitter, so live play, replay and seeking agree. Chase and
onboard cameras carry acceleration cues and a road vibration phased by stage
distance. Reduced-motion turns both off.

## Load and frame budget

Shader programs link lazily: status queries wait until first use, so the driver
can overlap compiles (`KHR_parallel_shader_compile`). The slow terrain and
foliage variants start from the renderer constructor. A cold start (no shader
cache) is about 4.6 s on the test PC; a warm start is about 1.3 s. The general mesh
shader dominates (about 1.6 s of D3D compile); its reflection calls skip the analytic
sky fallback when image-based lighting is on, because fxc inlines it at every call.

Adaptive mode samples presented-frame cadence. It steps resolution down after
sustained slow frames and back up after measurable headroom, and at its lower
scales it skips the local reflection and dynamic shadow passes.
[Epic, dynamic resolution](https://dev.epicgames.com/documentation/en-us/unreal-engine/dynamic-resolution-in-unreal-engine) ·
[Khronos timer queries](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/)
