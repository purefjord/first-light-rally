# Rendering notes

First Light Rally 1.5 uses forward WebGL 2 rendering. The race geometry,
vehicle model, materials and reflection target are generated locally.
The following references informed the techniques. The repository contains
original implementations. The release ships no media files or embedded texture data.

## GPU-generated car

The Varden sends design inputs to GLSL. The main panels use longitudinal
cubic profiles, the fenders cut around the wheel openings, the windshield
uses a crowned surface, and the loaded tires come from a radial section.
The shader also evaluates rounded moldings, steering-wheel and tube
surfaces, and the control grids or faces for smaller pieces. These inputs
are geometry parameters and authored control points.

WebGL 2 transform feedback writes positions, normals, material IDs and
tints into an interleaved vertex buffer. Generation runs once per geometry
variant. The color pass, shadow map and wet-road reflection reuse those
buffers with the current chassis and wheel transforms. Inspection builds
its additional details on first use. The same geometry path runs in
the cockpit, chase and replay cameras. [WebGL 2 transform feedback](https://registry.khronos.org/webgl/specs/latest/2.0/#3.7.15)

## Direct light and paint

The material shader uses a GGX normal distribution, height-correlated Smith
visibility and Schlick Fresnel. Paint has a dielectric clear coat over a
rougher coloured binder. The coat takes its share of the reflected light
before the binder contributes. The implementation uses authored parameters
for the Varden's finish. [Heitz, *Understanding the Masking-Shadowing
Function in Microfacet-Based BRDFs*](https://jcgt.org/published/0003/02/03/) ·
[Google Filament's implementation notes](https://google.github.io/filament/Filament.md.html) ·
[Rump et al., measured automotive finishes](https://doi.org/10.1111/j.1467-8659.2008.01150.x) ·
[Khronos clear-coat extension](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_clearcoat)

At grazing angles and on small features, a bounded derivative of the
interpolated normal broadens the specular lobe. The project uses an isotropic
normal-variance approximation informed by geometric specular filtering.
Procedural aggregate and fine clear-coat details fade as they become
subpixel. Their inputs come from the world or the car, so they move with
the surface. [Tokuyoshi and Kaplanyan, *Stable Geometric Specular
Antialiasing with Projected-Space NDF Filtering*](https://jcgt.org/published/0010/02/02/)

The car reflects both the alpine skyline and the near gallery structure.
The fragment shader projects the reflected ray onto an approximation of
the graded ceiling, back wall and open-side column line. Paint and glazing
pick up the changing concrete and sky as the car crosses each bay.

## Meltwater

The road shader computes a thin water film over darkened aggregate. The
film varies across the patch. An analytic height-field gradient bends
the reflection along the meltwater's runnels. The dielectric term uses
a normal-incidence reflectance of about 0.02. [Lagarde, *Physically Based
Wet Surfaces*](https://seblagarde.wordpress.com/2013/03/19/water-drop-3a-physically-based-wet-surfaces/)

At the exit, the camera derives a tangent plane from nearby points on the
banked road. A 480 × 270 pass reflects the animated car around that plane.
The wet shader reprojects the resulting premultiplied radiance, distorts it
with the runnels, and mixes it into the skyline reflection under the film's
Fresnel response. Terrain and weather still contribute through the skyline
model. The target uses one colour texture and one depth texture, allocated
before the run. [Microsoft's plane reflection formula](https://learn.microsoft.com/en-us/windows/win32/direct3d9/d3dxmatrixreflect) ·
[Epic's planar capture documentation](https://dev.epicgames.com/documentation/en-us/unreal-engine/planar-reflections?application_version=4.27)

## Procedural fine detail

The microdetail program generates four periodic material fields at startup.
Angular chips build asphalt, shallow concave impressions and board grain
build concrete, overlapping granules build snow, and shallow directional
steps build slate. The program derives slope from each height field and
stores slope, tone and roughness in channels of one runtime texture. The
shader uses a projected footprint and a mip chain to filter the fields
at distance. The render target and mip levels are generated in memory.
[Perlin, *Improving Noise*](https://doi.org/10.1145/566654.566636) ·
[Cook and DeRose, *Wavelet Noise*](https://graphics.pixar.com/people/derose/publications/WaveletNoise/paper.pdf) ·
[WebGL mipmap guidance](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices)

## Terrain and wheels

The snow cover combines slope, aspect, elevation and curvature. Layered
rock colours follow the road cut and the mountainside. Conifers use tapered
trunks and branch whorls at several levels of detail. The distant meshes
keep the trunk and primary silhouettes. The upper switchback uses a supported
section where the two grades overlap. The slope continues beneath the deck
and the asphalt remains on the original driving line. [Premože, Thompson and Shirley,
*Geospecific rendering of alpine terrain*](https://doi.org/10.2312/EGWR/EGWR99/107-118) ·
[Weber and Penn, *Creation and rendering of realistic trees*](https://doi.org/10.1145/218380.218427)

The outer land uses coarser nested grids with shared boundaries. Distant
terrain has a lighter shading path. The Varden uses distance tiers for
chassis detail, wheel hardware and glass internals. Close views show the
changing suspension links and loaded tire shape. [Losasso and Hoppe,
*Geometry clipmaps*](https://hhoppe.com/proj/geomclipmap/) ·
[Hoppe, view-dependent mesh refinement](https://hhoppe.com/proj/vdrpm/)

Wheel blur integrates the periodic spoke coverage across a short shutter
interval. Its sweep depends on each wheel's recorded angular velocity.
The calipers stay fixed, a locked wheel stays sharp, and replay uses the
same exposure model. [McGuire et al., *A Reconstruction Filter for
Plausible Motion Blur*](https://www.casual-effects.com/research/McGuire2012Blur/index.html)

## Light through the pass

The direct sun is filtered by a sampled mountain horizon. Cooler sky fill
continues in shadow. The view integrates a height-based fog layer along the
ray, reducing distant contrast through the valley. The gallery and fog
activate local car lamps. The visible lamps, road beams and brake spill
use the same car state. [Hillaire, *A Scalable and Production Ready Sky
and Atmosphere Rendering Technique*](https://doi.org/10.1111/cgf.14050) ·
[Khronos punctual light specification](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_lights_punctual)

## Frame budget

Adaptive mode samples presented-frame cadence. It steps down after
sustained slow frames and raises resolution only after a longer period
of measurable headroom. At its lower scales, it skips the local
reflection and dynamic sun-shadow passes. Fixed presets let the QA
harness compare the same run at the same resolution. [Epic's dynamic
resolution documentation](https://dev.epicgames.com/documentation/en-us/unreal-engine/dynamic-resolution-in-unreal-engine)

The browser test harness can record asynchronous GPU draw times with
`--gpu-timing`. It reports them separately from animation-frame pacing
and rejects samples when the implementation reports a disjoint period.
[Khronos timer-query specification](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/)
