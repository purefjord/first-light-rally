const clamp = (value, limit = 1) => Math.max(0, Math.min(limit, value));

export function rumbleLevels(pose, crash = 0) {
  const pace = clamp((pose.speed - 2) / 20);
  let scrub = 0;
  let water = 0;
  let bump = 0;
  let contacts = 0;
  for (const wheel of pose.wheels) {
    if (!wheel.contact) continue;
    contacts++;
    const load = clamp(wheel.load || 0, 1.7);
    const sliding = Math.hypot(wheel.slipForward || 0, wheel.slipSide || 0);
    const contactScrub = Math.max(clamp(sliding / 10), clamp((wheel.slip - .38) * .48));
    scrub += load * contactScrub * .25;
    water += load * (wheel.wet || 0) * .25;
    bump = Math.max(bump, clamp((Math.abs(wheel.travelRate || 0) - .16) / 1.8));
  }
  const chassisImpact = clamp((Math.abs(pose.verticalAcceleration || 0) - 1.5) / 16) * contacts * .25;
  const drivetrain = clamp((pose.rpm - 1050) / 6100) * clamp(pose.load || 0);
  return {
    strongMagnitude: clamp(pace * (.24 * chassisImpact + .18 * bump + .18 * scrub) + .075 * drivetrain + crash),
    weakMagnitude: clamp(pace * (.34 * scrub + .16 * water + .10 * bump + .22 * (pose.absPulse || 0)) +
      .065 * drivetrain)
  };
}

export class ControllerRumble {
  constructor() {
    this.actuator = null;
    this.elapsed = 0;
    this.cooldown = 0;
    this.playing = false;
    this.crash = 0;
  }

  release() {
    if (!this.playing) return;
    this.playing = false;
    try {
      const result = typeof this.actuator?.reset === 'function'
        ? this.actuator.reset() : this.actuator?.pulse?.(0, 1);
      result?.catch?.(() => {});
    } catch {}
  }

  update(pad, pose, dt, allowed) {
    const actuator = allowed ? pad?.vibrationActuator ?? pad?.hapticActuators?.[0] ?? null : null;
    if (actuator !== this.actuator) {
      this.release();
      this.actuator = actuator;
      this.elapsed = .05;
      this.cooldown = 0;
    }
    if (!actuator) return;
    // A barrier hit lasts one frame; hold it long enough for the 48 ms rumble cadence.
    this.crash = Math.max(this.crash * Math.exp(-dt / .12), clamp((pose.impact || 0) / 6) * .9);
    this.elapsed += dt;
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.elapsed < .048 || this.cooldown > 0) return;
    this.elapsed = 0;
    const levels = rumbleLevels(pose, this.crash);
    if (Math.max(levels.strongMagnitude, levels.weakMagnitude) < .018) {
      this.release();
      return;
    }
    try {
      const dual = typeof actuator.playEffect === 'function' &&
        (!actuator.effects?.length || actuator.effects.includes('dual-rumble'));
      const result = dual
        ? actuator.playEffect('dual-rumble', { startDelay: 0, duration: 66, ...levels })
        : actuator.pulse?.(Math.max(levels.weakMagnitude, levels.strongMagnitude), 66);
      this.playing = dual || typeof actuator.pulse === 'function';
      result?.catch?.(() => { if (this.actuator === actuator) this.cooldown = .8; });
    } catch {
      this.cooldown = .8;
    }
  }
}
