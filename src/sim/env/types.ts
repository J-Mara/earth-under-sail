/**
 * The environment the boat sails in.
 *
 * Every source of conditions (manual settings, live Open-Meteo data,
 * historical data, a bundled offline dataset) implements `Environment`, so
 * the simulation never needs to know where the numbers came from.
 *
 * Conventions:
 *  - Vectors are in the local east/north frame, metres per second, and point
 *    the way the air or water is MOVING.
 *  - `fromDir` angles are the compass direction something comes FROM
 *    (how sailors talk about wind and waves), radians clockwise from north.
 *  - `null` means "no data here" (for example, marine values over land).
 */

import { wrapTau } from '../units';

export interface Vec2 {
  east: number;
  north: number;
}

export interface WaveTrain {
  /** Significant wave height, metres. */
  height: number;
  /** Mean wave period, seconds. */
  period: number;
  /** Direction the waves come from, radians clockwise from north. */
  fromDir: number;
}

export interface Conditions {
  /** Simulation time these conditions are valid for, ms since the Unix epoch. */
  time: number;
  /** Wind velocity 10 m above the surface. */
  wind: Vec2;
  /** Gust speed at 10 m, m/s. */
  gust: number | null;
  /** Surface current velocity (includes tidal streams). */
  current: Vec2 | null;
  /** Sea level relative to global mean sea level, metres. Includes tides. */
  seaLevel: number | null;
  /** Combined sea state. */
  waves: WaveTrain | null;
  /** Locally generated wind waves. */
  windWaves: WaveTrain | null;
  /** Primary swell arriving from elsewhere. */
  swell: WaveTrain | null;
  /** Sea surface temperature, degrees Celsius. */
  seaTemp: number | null;
  /** Air temperature at 2 m, degrees Celsius. */
  airTemp: number | null;
  /** Mean sea level pressure, pascals. */
  pressure: number | null;
  /** Precipitation rate, millimetres per hour. */
  precipitation: number | null;
  /** Cloud cover, 0 to 1. */
  cloudCover: number | null;
  /** Visibility, metres. */
  visibility: number | null;
}

export interface Environment {
  /**
   * Conditions at a point and time, or `null` if not available yet.
   * Must be cheap and synchronous: the physics calls it every step.
   */
  sample(lat: number, lon: number, time: number): Conditions | null;
  /**
   * Make sure data is loaded around a point for a time span, so that
   * `sample` can answer. Resolves when ready. Safe to call repeatedly.
   */
  ensure(lat: number, lon: number, startTime: number, endTime: number): Promise<void>;
}

export const speedOf = (v: Vec2): number => Math.hypot(v.east, v.north);
/** Compass direction a flow is heading towards. */
export const towardDir = (v: Vec2): number => wrapTau(Math.atan2(v.east, v.north));
/** Compass direction a flow is coming from. */
export const fromDir = (v: Vec2): number => wrapTau(Math.atan2(-v.east, -v.north));

/** Build a velocity vector from a speed and the direction it comes from. */
export function vecFrom(speed: number, fromDirection: number): Vec2 {
  return { east: -speed * Math.sin(fromDirection), north: -speed * Math.cos(fromDirection) };
}

/** Build a velocity vector from a speed and the direction it heads towards. */
export function vecToward(speed: number, towardDirection: number): Vec2 {
  return { east: speed * Math.sin(towardDirection), north: speed * Math.cos(towardDirection) };
}
