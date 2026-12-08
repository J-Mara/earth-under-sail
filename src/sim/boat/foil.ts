/**
 * Lift and drag of a foil: a sail in air, or a keel, daggerboard or rudder
 * in water. They are all the same physics with different numbers.
 *
 * Two regimes are blended:
 *  - Attached flow at small angles of attack: lift grows in proportion to
 *    the angle, with a little drag (profile drag plus the "induced" drag
 *    that comes with making lift).
 *  - Separated flow (stalled) at large angles: the foil behaves like a flat
 *    plate, pushed mostly straight downwind.
 * A sail sheeted for a beam reach works in the first regime; a sail squared
 * out on a run works in the second.
 */

import { wrapPi } from '../units';

export interface FoilSection {
  /** Lift coefficient gained per radian of angle of attack while flow is attached. */
  liftSlope: number;
  /** Angle of attack at which the flow is half separated, radians. */
  stallAngle: number;
  /** How gradually the stall happens, radians. Soft sails stall gently; thin rigid foils sharply. */
  stallWidth: number;
  /** Drag coefficient at zero lift (skin friction, spars, rigging). */
  cd0: number;
  /** Induced drag factor k, in CD_induced = k * CL^2. Roughly 1 / (pi * aspect ratio * efficiency). */
  inducedK: number;
  /** Force coefficient when square-on to the flow. About 1.2 for a flat plate. */
  cn90: number;
  /**
   * Extra drag coefficient when streaming along the flow with no load on it.
   * Zero for anything rigid. For a sail it stands for flapping: cloth with
   * no wind pressure to hold it in shape shakes like a flag, and a flag drags
   * three or four times as much as a smooth plate.
   */
  luffDrag?: number;
}

/**
 * Hoerner's fit for the force on a flat plate held at an angle to a stream,
 * as a share of the force when it is square-on: sin / (A + B sin).
 */
export const PLATE_A = 0.56;
export const PLATE_B = 0.44;

/** Below this angle to the wind a sail is starting to lift and shake; at zero it is flogging outright. */
const LUFF_ANGLE = (9 * Math.PI) / 180;

export interface FoilCoefficients {
  /** Lift coefficient; same sign as the angle of attack. */
  cl: number;
  /** Drag coefficient; always positive. */
  cd: number;
}

/**
 * Build a section from its aspect ratio (span squared over area).
 * Slender, tall foils are more efficient: steeper lift, less induced drag.
 */
export function sectionFromAspectRatio(
  aspectRatio: number,
  opts: { stallAngle: number; stallWidth?: number; cd0: number; efficiency?: number; cn90?: number; liftScale?: number; luffDrag?: number },
): FoilSection {
  const e = opts.efficiency ?? 0.9;
  return {
    // Helmbold's formula for finite wings.
    liftSlope: ((2 * Math.PI) / (1 + 2 / aspectRatio)) * (opts.liftScale ?? 1),
    stallAngle: opts.stallAngle,
    stallWidth: opts.stallWidth ?? 0.05,
    cd0: opts.cd0,
    inducedK: 1 / (Math.PI * aspectRatio * e),
    cn90: opts.cn90 ?? 1.2,
    luffDrag: opts.luffDrag,
  };
}

/**
 * Lift and drag coefficients at an angle of attack (radians, any value).
 * Symmetric: a negative angle gives negative lift. Beyond 90 degrees the
 * flow arrives from the trailing edge and the lift reverses, as for a plate.
 */
export function foilCoefficients(alpha: number, s: FoilSection, out: FoilCoefficients): FoilCoefficients {
  const a = wrapPi(alpha);
  const mag = Math.abs(a);
  const sign = a < 0 ? -1 : 1;
  const sinA = Math.sin(mag);
  const cosA = Math.cos(mag);

  // Attached flow.
  const clAttached = s.liftSlope * mag;
  let cdAttached = s.cd0 + s.inducedK * clAttached * clAttached;
  if (s.luffDrag && mag < LUFF_ANGLE) {
    const slack = 1 - mag / LUFF_ANGLE;
    cdAttached += s.luffDrag * slack * slack;
  }

  // Separated flow: Hoerner's flat plate normal force.
  const cn = (s.cn90 * sinA) / (PLATE_A + PLATE_B * sinA);
  const clPlate = cn * cosA;
  const cdPlate = s.cd0 + cn * sinA;

  // Weight of the attached regime: 1 well below the stall angle, 0 well above.
  const attached = 1 / (1 + Math.exp((mag - s.stallAngle) / s.stallWidth));

  out.cl = sign * (attached * clAttached + (1 - attached) * clPlate);
  out.cd = attached * cdAttached + (1 - attached) * cdPlate;
  return out;
}

export interface Force2 {
  x: number;
  y: number;
  /** Angle of attack the foil was working at, radians. */
  alpha: number;
}

const scratch: FoilCoefficients = { cl: 0, cd: 0 };

/**
 * Force on a foil in the boat's horizontal plane (x forward, y to starboard).
 *
 * @param flowX,flowY velocity of the fluid relative to the foil, m/s
 * @param chordAngle direction the foil's leading edge points, radians from
 *   forward, positive towards starboard
 * @param area foil area, m^2
 * @param density fluid density, kg/m^3
 */
export function foilForce(
  flowX: number,
  flowY: number,
  chordAngle: number,
  area: number,
  density: number,
  section: FoilSection,
  out: Force2,
): Force2 {
  const speed2 = flowX * flowX + flowY * flowY;
  if (speed2 < 1e-10 || area <= 0) {
    out.x = 0;
    out.y = 0;
    out.alpha = 0;
    return out;
  }
  const speed = Math.sqrt(speed2);
  // Direction the foil is travelling through the fluid.
  const mx = -flowX / speed;
  const my = -flowY / speed;
  const cx = Math.cos(chordAngle);
  const cy = Math.sin(chordAngle);
  const alpha = Math.atan2(mx * cy - my * cx, mx * cx + my * cy);
  foilCoefficients(alpha, section, scratch);
  const q = 0.5 * density * speed2 * area;
  // Lift acts at right angles to the flow, drag along it.
  out.x = q * (scratch.cl * -my - scratch.cd * mx);
  out.y = q * (scratch.cl * mx - scratch.cd * my);
  out.alpha = alpha;
  return out;
}
