/**
 * Measure a boat's performance by sailing it.
 *
 * A "polar" is the table sailors use to describe a boat: its speed at each
 * wind strength and each angle to the wind. Here it is produced by running
 * the real physics on a steady heading with well-trimmed sails until the
 * speed settles. Tests compare the result with the real boat's known
 * performance, and the same table will drive fast-forward sailing later.
 */

import { vecFrom } from '../env/types';
import { HeadingHold, HelmRelief, bestSheets, helmOverloaded, sailDemand } from './autopilot';
import { stepBoat } from './dynamics';
import { SailHandler } from './sailHandling';
import { createControls, createState, createTelemetry, type BoatSpec } from './types';

export interface SteadyState {
  /** True wind speed and angle this was measured at. */
  tws: number;
  twa: number;
  /** Speed through the water, m/s. */
  speed: number;
  /** Speed made good to windward (negative downwind), m/s. */
  vmg: number;
  heel: number;
  leeway: number;
  /** Rudder angle needed to hold course, radians. */
  rudder: number;
  /** Sheet settings the auto-trim chose. */
  sheet: number[];
  /** How many reefs the crew settled on: 0 is full sail. */
  reef: number;
  /** Whether the boat held the requested heading and was moving ahead along it (it cannot sail straight into the wind). */
  onCourse: boolean;
}

export interface SteadyStateOptions {
  dt?: number;
  /** Longest time to wait for the speed to settle, seconds. */
  maxTime?: number;
  /**
   * Fly the spinnaker (any sail marked `downwind`) in place of the headsail.
   * Without this, only the working sails are set.
   */
  spinnaker?: boolean;
  /** Carry full sail whatever the wind, instead of letting the crew reef as they see fit. */
  noReef?: boolean;
}

/**
 * Sail on a fixed true wind angle in a steady wind until settled.
 * @param tws true wind speed at 10 m, m/s
 * @param twa true wind angle off the bow, radians (0 = head to wind, pi = dead downwind)
 */
export function steadyState(spec: BoatSpec, tws: number, twa: number, opts: SteadyStateOptions = {}): SteadyState {
  // (A ship's motions are slow enough for a longer step, which keeps this quick.)
  const big = spec.hull.lwl > 15;
  const dt = opts.dt ?? (big ? 0.02 : 0.01);
  const trimEvery = Math.round((big ? 0.3 : 0.1) / dt);
  // A big ship takes minutes to gather way and settle on a course.
  const maxTime = opts.maxTime ?? (big ? 600 : 300);
  const wind = vecFrom(tws, 0); // from the north, so heading == true wind angle (port tack)
  const s = createState(spec, 0, 0, twa);
  s.u = 1.0; // a little way on, as if just cast off
  const controls = createControls(spec);
  // Square yards start braced round for this tack, not fore-and-aft: the wind is on the port side.
  spec.sails.forEach((sail, i) => {
    if (sail.square) s.boom[i] = Math.max(sail.minBoom, Math.min(sail.maxBoom, twa - 0.6));
  });
  if (opts.spinnaker) spec.sails.forEach((sail, i) => (controls.hoist[i] = sail.blanketed ? 0 : 1));
  const tel = createTelemetry(spec);
  const helm = new HeadingHold(spec);
  const relief = new HelmRelief();
  // The crew reef as they would at sea (but the spinnaker is up or down as asked, not as they choose).
  const crew = new SailHandler(spec);
  crew.useSpinnaker = false;
  const sailing = { twa: 0, awa: 0, aws: 0, helmOverloaded: false };
  // The settling time below allows for a reef or two being taken in on the way.
  const reefs = opts.spinnaker || opts.noReef ? 0 : crew.levels - 1;
  // The wind is from the north and the boat heads east of it, so the wind is on the port side: a negative angle.
  const side = -1;

  const window = Math.round(5 / dt);
  let sumSpeed = 0, sumVmg = 0, sumHeel = 0, sumLeeway = 0, sumRudder = 0, count = 0;
  let previousAverage = -1;
  const steps = Math.round(maxTime / dt);

  for (let i = 0; i < steps; i++) {
    if (i % trimEvery === 0) bestSheets(spec, s, wind, null, controls.sheet, controls.hoist, relief.power);
    controls.rudder = helm.update(s, twa, dt);
    sailing.helmOverloaded = helmOverloaded(helm, controls.rudder, side, s);
    relief.update(sailing.helmOverloaded, !helm.limited, dt);
    if (reefs > 0) {
      // Head off on a course in a hard wind and the sails are shortened straight away, not after a struggle.
      if (i === 0) crew.level = startingReef(spec, s, wind, crew);
      sailing.twa = tel.twa;
      sailing.awa = tel.awa;
      sailing.aws = tel.aws;
      crew.update(spec, s, wind, null, sailing, dt);
      crew.plan(controls.hoist);
    }
    stepBoat(spec, s, controls, wind, null, dt, tel);

    sumSpeed += tel.speed;
    sumVmg += tel.vmg;
    sumHeel += s.heel;
    sumLeeway += tel.leeway;
    sumRudder += s.rudder;
    count++;
    if (count === window) {
      const average = sumSpeed / count;
      const settled = Math.abs(average - previousAverage) < 0.003 && i > 20 / dt && (reefs === 0 || crew.settled);
      if (settled || i + window >= steps) break;
      previousAverage = average;
      sumSpeed = sumVmg = sumHeel = sumLeeway = sumRudder = 0;
      count = 0;
    }
  }

  const headingError = Math.abs(Math.atan2(Math.sin(s.heading - twa), Math.cos(s.heading - twa)));
  return {
    tws,
    twa,
    speed: sumSpeed / count,
    vmg: sumVmg / count,
    heel: sumHeel / count,
    leeway: sumLeeway / count,
    rudder: sumRudder / count,
    sheet: [...controls.sheet],
    reef: crew.level,
    // (A ship driven astern with its head held on the course is not sailing that course.)
    onCourse: headingError < 0.05 && s.u > 0,
  };
}

/** The reef a crew would start out with in this wind: the first sail plan the boat is not overpressed under. */
function startingReef(spec: BoatSpec, s: ReturnType<typeof createState>, wind: { east: number; north: number }, crew: SailHandler): number {
  const hoist: number[] = [];
  for (let level = 0; level < crew.levels; level++) {
    crew.level = level;
    if (sailDemand(spec, s, wind, null, crew.plan(hoist)) <= 1.2) return level;
  }
  return crew.levels - 1;
}

export interface Polar {
  /** True wind speeds, m/s. */
  windSpeeds: number[];
  /** True wind angles, radians. */
  windAngles: number[];
  /** speed[i][j]: boat speed (m/s) at windSpeeds[i] and windAngles[j]. Zero where the boat cannot hold the course. */
  speed: number[][];
}

export function computePolar(spec: BoatSpec, windSpeeds: number[], windAngles: number[], opts?: SteadyStateOptions): Polar {
  return {
    windSpeeds,
    windAngles,
    speed: windSpeeds.map((tws) =>
      windAngles.map((twa) => {
        const r = steadyState(spec, tws, twa, opts);
        return r.onCourse ? r.speed : 0;
      }),
    ),
  };
}

/** Best speed made good to windward at a wind speed, and the angle that achieves it. */
export function bestUpwind(spec: BoatSpec, tws: number, opts?: SteadyStateOptions): SteadyState {
  let best: SteadyState | null = null;
  for (let deg = 34; deg <= 70; deg += 3) {
    const r = steadyState(spec, tws, (deg * Math.PI) / 180, opts);
    if (r.onCourse && (!best || r.vmg > best.vmg)) best = r;
  }
  return best ?? steadyState(spec, tws, (60 * Math.PI) / 180, opts);
}
