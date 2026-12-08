/**
 * Gusts and wind shifts.
 *
 * Weather models give the average wind over many kilometres and an hour.
 * Real wind is never that steady: it arrives in puffs and lulls a few
 * seconds to a few minutes long, and its direction wanders a few degrees.
 * That texture is most of what makes sailing feel like sailing, so it is
 * synthesised here and laid on top of whatever the data says.
 *
 * The pattern is a fixed function of place and time (no random numbers), so
 * the same voyage replayed gives exactly the same wind.
 */

import { EARTH_MEAN_RADIUS } from '../geo/geodesy';
import type { Conditions, Environment, Vec2 } from './types';

/** Period (s), wavelength (m) and direction of each ripple in the pattern. */
const COMPONENTS: { period: number; wavelength: number; bearing: number; phase: number }[] = [
  { period: 7, wavelength: 90, bearing: 0.3, phase: 1.1 },
  { period: 13, wavelength: 170, bearing: 2.1, phase: 4.0 },
  { period: 29, wavelength: 400, bearing: 4.4, phase: 2.6 },
  { period: 67, wavelength: 900, bearing: 1.2, phase: 0.4 },
  { period: 151, wavelength: 2300, bearing: 5.3, phase: 5.2 },
];
/** Scales the sum of ripples to a standard deviation of 1. */
const NORMALISE = Math.sqrt(2 / COMPONENTS.length);

/** With no gust figure from the data, assume a fairly steady sea breeze: speed varies about 10%. */
const DEFAULT_VARIATION = 0.1;
/** A reported gust is roughly this many standard deviations above the mean wind. */
const GUST_SIGMAS = 2.5;
/** Direction swings, in radians, per unit of speed variation (0.1 gives about 4 degrees). */
const SHIFT_PER_VARIATION = 0.7;

/**
 * A smooth value with mean 0 and standard deviation 1 that varies in space
 * and time. `channel` picks an independent pattern (0 for speed, 1 for direction).
 */
export function turbulence(lat: number, lon: number, timeMs: number, channel: number, worldScale = 1): number {
  // The pattern is laid out in metres as the boat sails them, so a puff is the same size to the boat on a shrunken globe.
  const east = (lon * EARTH_MEAN_RADIUS * Math.cos(lat)) / worldScale;
  const north = (lat * EARTH_MEAN_RADIUS) / worldScale;
  const t = timeMs / 1000;
  let sum = 0;
  for (const c of COMPONENTS) {
    const k = (2 * Math.PI) / c.wavelength;
    const bearing = c.bearing + channel * 1.7;
    sum += Math.sin(((2 * Math.PI) / c.period) * t + k * (east * Math.sin(bearing) + north * Math.cos(bearing)) + c.phase + channel * 2.3);
  }
  return sum * NORMALISE;
}

/** How much the wind speed varies, as a fraction of the mean, given the model's gust figure. */
export function gustVariation(meanSpeed: number, gustSpeed: number | null): number {
  if (gustSpeed === null || meanSpeed < 0.5) return DEFAULT_VARIATION;
  return Math.min(0.4, Math.max(0.03, (gustSpeed / meanSpeed - 1) / GUST_SIGMAS));
}

/** The momentary wind at a place and time, given the average wind there. */
export function gustyWind(mean: Vec2, gustSpeed: number | null, lat: number, lon: number, timeMs: number, strength = 1, worldScale = 1): Vec2 {
  const meanSpeed = Math.hypot(mean.east, mean.north);
  const variation = gustVariation(meanSpeed, gustSpeed) * strength;
  // Never let a lull reverse the wind.
  const factor = Math.max(0.2, 1 + variation * turbulence(lat, lon, timeMs, 0, worldScale));
  const shift = variation * SHIFT_PER_VARIATION * turbulence(lat, lon, timeMs, 1, worldScale);
  const c = Math.cos(shift), s = Math.sin(shift);
  return {
    east: (mean.east * c + mean.north * s) * factor,
    north: (mean.north * c - mean.east * s) * factor,
  };
}

/** Wraps any environment and adds gusts and shifts to its wind. */
export class GustyEnvironment implements Environment {
  /** 0 turns gusts off, 1 is realistic, more exaggerates. */
  strength = 1;
  /** How many times smaller than the real one the globe being sailed on is (World.scale). */
  worldScale = 1;

  constructor(readonly base: Environment) {}

  sample(lat: number, lon: number, time: number): Conditions | null {
    const c = this.base.sample(lat, lon, time);
    if (!c || this.strength === 0) return c;
    return { ...c, wind: gustyWind(c.wind, c.gust, lat, lon, time, this.strength, this.worldScale) };
  }

  ensure(lat: number, lon: number, startTime: number, endTime: number): Promise<void> {
    return this.base.ensure(lat, lon, startTime, endTime);
  }
}

/**
 * The momentary wind over a small patch of sea, for drawing it. Centre the
 * patch on the boat once per frame, then ask for the wind anywhere nearby:
 * each point gets its own gust and shift, so a puff can be seen coming
 * across the water before it arrives.
 */
export class WindPatch {
  private mean: Vec2 = { east: 0, north: 0 };
  private gust: number | null = null;
  private strength = 0;
  private lat = 0;
  private lon = 0;
  private time = 0;
  private perLon = 0;
  private scale = 1;

  /**
   * @param env the environment the boat is sailing in
   * @returns false if there is no wind data here yet
   */
  centre(env: Environment, lat: number, lon: number, time: number): boolean {
    const gusty = env instanceof GustyEnvironment ? env : null;
    const c = (gusty ? gusty.base : env).sample(lat, lon, time);
    if (!c) return false;
    this.mean = c.wind;
    this.gust = c.gust;
    this.strength = gusty ? gusty.strength : 0;
    this.scale = gusty ? gusty.worldScale : 1;
    this.lat = lat;
    this.lon = lon;
    this.time = time;
    this.perLon = 1 / (EARTH_MEAN_RADIUS * Math.max(0.01, Math.cos(lat)));
    return true;
  }

  /** Wind at a point `east`, `north` metres from the centre. The average wind is taken as the same across the patch. */
  at(east: number, north: number, out: Vec2): Vec2 {
    if (this.strength === 0) {
      out.east = this.mean.east;
      out.north = this.mean.north;
      return out;
    }
    const w = gustyWind(this.mean, this.gust, this.lat + (north * this.scale) / EARTH_MEAN_RADIUS, this.lon + east * this.scale * this.perLon, this.time, this.strength, this.scale);
    out.east = w.east;
    out.north = w.north;
    return out;
  }
}
