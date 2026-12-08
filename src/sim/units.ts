/**
 * Units and physical constants.
 *
 * Everything inside `src/sim` is SI: metres, seconds, kilograms, radians.
 * Convert to knots, degrees and so on only at the edges (UI, data parsing).
 */

export const DEG = Math.PI / 180;
export const TAU = Math.PI * 2;

/** One international nautical mile in metres. */
export const NAUTICAL_MILE = 1852;
/** One knot in metres per second. */
export const KNOT = NAUTICAL_MILE / 3600;

/** Standard gravity, m/s^2. */
export const GRAVITY = 9.80665;
/** Sea water density, kg/m^3. */
export const RHO_WATER = 1025;
/** Air density at sea level, 15 C, kg/m^3. */
export const RHO_AIR = 1.225;
/** Kinematic viscosity of sea water at 15 C, m^2/s. */
export const NU_WATER = 1.19e-6;

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export const toKnots = (metresPerSecond: number): number => metresPerSecond / KNOT;
export const fromKnots = (knots: number): number => knots * KNOT;
export const toDeg = (radians: number): number => radians / DEG;
export const fromDeg = (degrees: number): number => degrees * DEG;

export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Wrap an angle to (-pi, pi]. */
export function wrapPi(a: number): number {
  a = (a + Math.PI) % TAU;
  if (a <= 0) a += TAU;
  return a - Math.PI;
}

/** Wrap an angle to [0, 2 pi). */
export function wrapTau(a: number): number {
  a %= TAU;
  return a < 0 ? a + TAU : a;
}
