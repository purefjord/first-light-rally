# Dynamics, sound, and feedback

## Tires and suspension

The Varden is a 1,170 kg AWD coupé simulated at 120 Hz. Each wheel has its own
unsprung mass, contact, tread deflection, rotation and vertical tire spring.
The body receives the forces from its four suspension mounts, with separate
compression and rebound damping, bump and droop stops, and axle anti-roll
coupling. The loaded tire radius and the visible hub are derived from the same
physical state. [Project Chrono tire models and contact reference](https://api.projectchrono.org/wheeled_tire.html)

Longitudinal and lateral slip build separately. Their force requests share a
load-sensitive contact envelope with a progressive saturation shoulder and a
falloff under sustained sliding. The gearbox drives all four wheels through
limited, speed-sensitive axle and centre couplings. Brake modulation uses
each tire's remaining longitudinal capacity during cornering. The figures
and curves are authored for the fictional Varden. [Pacejka and Besselink,
*Magic Formula Tyre Model with Transient Properties*](https://doi.org/10.1080/00423119708969658) ·
[Svendenius and Gäfvert, *A semi-empirical dynamic tire model for
combined-slip forces*](https://doi.org/10.1080/00423110500385659)

## Sound and controls

Road grain, wet hiss and scrub have separate contact-dependent contributions
at each wheel. The engine bay and tailpipe use different source positions
and spectra. Gear tooth-pass follows shaft speed. The wall and roof of the
gallery drive short reflected paths. Trackside playback takes the listener's
position from the replay camera. [Lim and Singh, NASA gearbox acoustics
review](https://ntrs.nasa.gov/citations/19880017291) ·
[Allen and Berkley, image-source acoustics](https://doi.org/10.1121/1.382599)

The cockpit and chase rigs take bounded cues from the measured body
acceleration and vehicle motion. Reduced motion attenuates the view's excess
pitch and keeps the seat position stable. Supported gamepads can render
separate low and high vibration levels from loaded suspension, scrub,
water and brake modulation. Vibration is optional in Settings.
[FHWA driving simulator motion study](https://www.fhwa.dot.gov/publications/research/safety/16067/index.cfm) ·
[W3C Gamepad haptic effects](https://www.w3.org/TR/gamepad/)

## Local road details

The gallery's expansion joints cross the road at small angles. Each
drainage grate is modeled under the tire that passes over it. A shared
course profile locates the contact height, the visible joint and the tire
transient. The frost shoulder adds a low-amplitude, relayed contact
profile near the packed snow edge.

## Inspect a run

In replay, use **Telemetry** or press **T** to inspect individual tires.
Load is expressed as a percentage of one quarter of the car's static
weight. Travel is relative to the nominal hub-to-body suspension position
and is positive in compression. The water, snow and air labels follow the
recorded contact state. Camber, tire flattening, body acceleration, slip,
wheel rotation and suspension motion travel with the replay tape.
