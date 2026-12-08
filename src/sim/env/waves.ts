/**
 * The sea surface.
 *
 * Wave data arrives as a few summary numbers per wave system: a height, a
 * period and a direction for the local wind-driven waves and for the swell
 * rolling in from elsewhere. An actual surface with the same statistics is
 * built here by adding together a handful of regular wave trains with
 * slightly different periods and directions, which is what makes a sea look
 * irregular.
 *
 * Deep-water waves obey a fixed rule: longer periods mean longer, faster
 * waves (length = g T^2 / 2 pi). So period alone sets each train's length
 * and speed.
 *
 * The field is tracked relative to the boat. Each train keeps a running
 * phase at the boat's position that advances as time passes and as the boat
 * moves through the waves, so sailing into the seas really does meet them
 * more often than running with them.
 */

import { GRAVITY, wrapTau } from '../units';
import type { Conditions, Vec2, WaveTrain } from './types';

/** How a wave system is split into trains: relative period, relative share of the energy, and direction offset. */
const WIND_SEA_SPLIT: [period: number, energy: number, spread: number][] = [
  [0.72, 0.2, -0.38], [0.9, 0.3, 0.2], [1.05, 0.3, -0.1], [1.3, 0.2, 0.32],
];
const SWELL_SPLIT: [period: number, energy: number, spread: number][] = [
  [0.9, 0.3, -0.12], [1.0, 0.4, 0.03], [1.12, 0.3, 0.14],
];

/** Total number of trains: wind sea plus swell. */
export const WAVE_TRAINS = WIND_SEA_SPLIT.length + SWELL_SPLIT.length;

/** Seconds for the surface to follow a change in the data, so that waves grow and fade rather than pop. */
const SETTLE_TIME = 30;

export interface SeaAtHull {
  /** Height of the water under the boat above the mean level, m. */
  heave: number;
  /** Slope of the water along the boat (rise per metre towards the bow) and across it (towards starboard). */
  slopeX: number;
  slopeY: number;
  /** Extra hull drag from punching through the waves, N. */
  addedResistance: number;
  /**
   * How the water under the boat is itself moving, m/s forward and to
   * starboard. Water in a wave does not stay still: it goes forward on the
   * crest and back in the trough. A boat is carried to and fro with it, so
   * what its keel and rudder feel is only its motion relative to that.
   */
  orbitX: number;
  orbitY: number;
  /** Significant height of the wind-driven part of the sea, m: the short, steep waves, as distinct from swell. */
  chop: number;
  /**
   * A breaking crest passing the boat: the thickness (m) of the layer of
   * white water tumbling down the face of the wave, and how fast that water
   * is moving along and across the boat (m/s, forward and to starboard).
   * Zero thickness when no crest is breaking over the boat.
   */
  breakerDepth: number;
  breakerX: number;
  breakerY: number;
}

/**
 * Breaking crests.
 *
 * A wave that grows too steep topples: its crest spills forward as a mass of
 * white water moving at close to the speed of the wave itself. This is what
 * makes rough water dangerous to small boats. A swell, however high, only
 * lifts a boat and sets it down; a breaking crest hits the side of the hull
 * with moving water, shoves it bodily sideways, and the keel, still gripping
 * the quiet water underneath, trips the boat over. The size of the blow goes
 * with the height of the breaker; what it does depends on the size of the
 * boat. The sailor's rule of thumb is that a breaking wave as high as the
 * boat is wide, taken beam-on, will knock it flat.
 *
 * How often crests break follows the steepness of the wind-driven sea
 * (Banner, Babanin and Young, 2000): almost never below a steepness of
 * 0.055, more and more often above it.
 */
const BREAKING_ONSET = 0.055;
const BREAKING_GAIN = 22;
const BREAKING_POWER = 2.01;
/** Never more than this share of crests. */
const BREAKING_MOST = 0.4;
/** A breaking wave is between these multiples of the significant height. */
const BREAKER_HEIGHT_LEAST = 0.6;
const BREAKER_HEIGHT_MOST = 1.4;
/** The white water is this deep and reaches this far down the face, as shares of the wave's height... */
export const BREAKER_DEPTH = 0.25;
export const BREAKER_LENGTH = 1.0;
/** ...and moves at this share of the wave's own speed. */
export const BREAKER_SPEED = 0.8;
/** A crest goes on breaking for about this share of a wave period. */
const BREAKER_LIFE = 0.5;
/** The wind-sea train whose crests are watched: the one nearest the peak of the sea. */
const CARRIER = 2;
/**
 * A rough sea breaks at every size, not only at its biggest waves: riding on
 * the big ones are shorter, lower ones, just as steep, whose crests tumble
 * far more often. They matter little to a yacht and a great deal to a
 * dinghy. Each entry is a size of wave to watch: its length and its height
 * as shares of the main waves'.
 */
const BREAKER_SIZES: [length: number, height: number][] = [
  [1, 1],
  [0.25, 0.3],
];

/** Wind-driven waves to expect from a wind when there is no wave data (hand-set conditions). */
export function windSea(wind: Vec2): WaveTrain | null {
  const speed = Math.hypot(wind.east, wind.north);
  if (speed < 1) return null;
  // A young, fetch-limited sea: about half the height of a fully developed ocean sea.
  const height = Math.min(6, 0.011 * speed * speed);
  return { height, period: 4.2 * Math.sqrt(height), fromDir: wrapTau(Math.atan2(-wind.east, -wind.north)) };
}

export class WaveField {
  /** Per train: amplitude (m), wavenumber (rad/m), angular frequency (rad/s), travel direction (east, north), phase at the boat. */
  readonly amplitude = new Float32Array(WAVE_TRAINS);
  readonly wavenumber = new Float32Array(WAVE_TRAINS);
  readonly frequency = new Float32Array(WAVE_TRAINS);
  readonly dirEast = new Float32Array(WAVE_TRAINS);
  readonly dirNorth = new Float32Array(WAVE_TRAINS);
  readonly phase = new Float64Array(WAVE_TRAINS);
  /** Significant height of the whole sea as currently drawn, m. */
  significantHeight = 0;

  private initialised = false;

  /** Set false for a sea whose crests never break. */
  breaking = true;
  /** How far round its cycle each watched size of wave is at the boat, counted so that each whole turn is one crest going by. */
  private readonly crestPhase = BREAKER_SIZES.map(() => 0);
  /** Repeatable random numbers, so the same voyage meets the same breakers. */
  private seed = 20261201;
  /** The breaker passing now, if any: thickness and length of its white water (m), its velocity over the ground (m/s), how far it has moved past the boat (m) and how long it has left (s). */
  private readonly breaker = { depth: 0, length: 0, east: 0, north: 0, passed: 0, life: 0 };
  /** Height of the last crest that broke over the boat, m, and how many have. For instruments and tests. */
  lastBreakerHeight = 0;
  breakerCount = 0;

  /** True while the white water of a breaking crest is passing the boat. */
  get breakerActive(): boolean {
    return this.breaker.depth > 0;
  }

  constructor() {
    // Spread the starting phases so the trains do not all peak together.
    for (let i = 0; i < WAVE_TRAINS; i++) this.phase[i] = i * 2.399963;
  }

  /**
   * Bring the trains towards what the conditions say, and advance their phases.
   * @param velEast,velNorth the boat's velocity over the ground, m/s
   */
  advance(c: Conditions | null, velEast: number, velNorth: number, dt: number): void {
    const blend = this.initialised ? Math.min(1, dt / SETTLE_TIME) : 1;
    let windWaves = c?.windWaves ?? null;
    let swell = c?.swell ?? null;
    // With only a combined figure, treat it all as wind sea. With nothing, estimate from the wind.
    if (c && !windWaves && !swell) windWaves = c.waves ?? windSea(c.wind);
    this.applyTrain(windWaves, WIND_SEA_SPLIT, 0, blend);
    this.applyTrain(swell, SWELL_SPLIT, WIND_SEA_SPLIT.length, blend);
    if (c) this.initialised = true;

    let variance = 0;
    for (let i = 0; i < WAVE_TRAINS; i++) {
      // Phase at the boat changes with time, and with the boat's own progress through the pattern.
      const encounter = this.wavenumber[i] * (this.dirEast[i] * velEast + this.dirNorth[i] * velNorth) - this.frequency[i];
      this.phase[i] = (this.phase[i] + encounter * dt) % (2 * Math.PI);
      variance += 0.5 * this.amplitude[i] * this.amplitude[i];
    }
    this.significantHeight = 4 * Math.sqrt(variance);
    this.advanceBreakers(velEast, velNorth, dt);
  }

  /** Watch for crests arriving at the boat, decide which of them break, and move the white water past. */
  private advanceBreakers(velEast: number, velNorth: number, dt: number): void {
    const b = this.breaker;
    const k = this.wavenumber[CARRIER];
    const omega = this.frequency[CARRIER];
    if (!this.breaking || k < 1e-6 || this.amplitude[CARRIER] < 1e-3) {
      b.depth = 0;
      return;
    }
    const along = this.dirEast[CARRIER] * velEast + this.dirNorth[CARRIER] * velNorth;
    if (b.depth > 0) {
      // The white water runs past the boat; a boat swept along with it stays in it longer.
      b.passed += (Math.hypot(b.east, b.north) - along) * dt;
      b.life -= dt;
      if (b.passed > b.length || b.life <= 0) b.depth = 0;
    }
    let windSeaVariance = 0;
    for (let i = 0; i < WIND_SEA_SPLIT.length; i++) windSeaVariance += 0.5 * this.amplitude[i] * this.amplitude[i];
    const height = 4 * Math.sqrt(windSeaVariance);
    // How often crests break goes with how steep the wind-driven sea is. The shorter waves are as steep as the long.
    const steepness = 0.5 * height * k;
    const chance = Math.min(BREAKING_MOST, BREAKING_GAIN * Math.pow(Math.max(0, steepness - BREAKING_ONSET), BREAKING_POWER));

    for (let n = 0; n < BREAKER_SIZES.length; n++) {
      const [lengthShare, heightShare] = BREAKER_SIZES[n];
      // A wave a quarter as long has four times the wavenumber and twice the frequency.
      const kn = k / lengthShare;
      const omegaN = omega / Math.sqrt(lengthShare);
      // Crests overtake the boat at the rate the wave's phase runs past it.
      const before = Math.floor(this.crestPhase[n] / (2 * Math.PI));
      this.crestPhase[n] += (omegaN - kn * along) * dt;
      if (Math.floor(this.crestPhase[n] / (2 * Math.PI)) <= before || b.depth > 0) continue;
      // A crest has arrived. Does it break?
      if (this.random() >= chance) continue;
      const breakerHeight = height * heightShare * (BREAKER_HEIGHT_LEAST + (BREAKER_HEIGHT_MOST - BREAKER_HEIGHT_LEAST) * this.random());
      const speed = (BREAKER_SPEED * omegaN) / kn;
      b.depth = BREAKER_DEPTH * breakerHeight;
      b.length = BREAKER_LENGTH * breakerHeight;
      b.east = this.dirEast[CARRIER] * speed;
      b.north = this.dirNorth[CARRIER] * speed;
      b.passed = 0;
      b.life = (BREAKER_LIFE * 2 * Math.PI) / omegaN;
      this.lastBreakerHeight = breakerHeight;
      this.breakerCount++;
    }
  }

  private random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** Water height above the mean level at a point `east`, `north` metres from the boat. */
  heightAt(east: number, north: number): number {
    let h = 0;
    for (let i = 0; i < WAVE_TRAINS; i++) {
      h += this.amplitude[i] * Math.cos(this.phase[i] + this.wavenumber[i] * (this.dirEast[i] * east + this.dirNorth[i] * north));
    }
    return h;
  }

  /**
   * What the hull feels. Waves much shorter than the boat are averaged out
   * along its length: a ship ignores chop that throws a dinghy about.
   * @param heading boat heading, radians
   * @param waveDrag the boat's sensitivity to head seas (BoatSpec.hull.waveDrag)
   */
  atHull(heading: number, lwl: number, beam: number, weight: number, waveDrag: number, out: SeaAtHull): SeaAtHull {
    const sinH = Math.sin(heading);
    const cosH = Math.cos(heading);
    let heave = 0, slopeX = 0, slopeY = 0, drag = 0, orbitX = 0, orbitY = 0;
    for (let i = 0; i < WAVE_TRAINS; i++) {
      const a = this.amplitude[i];
      if (a < 1e-4) continue;
      const k = this.wavenumber[i];
      // Travel direction resolved along the boat (forward) and across it (to starboard).
      const along = this.dirEast[i] * sinH + this.dirNorth[i] * cosH;
      const across = this.dirEast[i] * cosH - this.dirNorth[i] * sinH;
      const lengthways = 1 / (1 + (0.5 * k * lwl * along) ** 2 + (0.5 * k * beam * across) ** 2);
      const cosP = Math.cos(this.phase[i]);
      const sinP = Math.sin(this.phase[i]);
      heave += a * cosP * lengthways;
      slopeX += -a * k * sinP * along * lengthways;
      slopeY += -a * k * sinP * across * lengthways;
      // Water at the surface moves with the wave on its crest, at the wave's height times its frequency.
      const orbit = a * this.frequency[i] * cosP * lengthways;
      orbitX += orbit * along;
      orbitY += orbit * across;

      // Punching into waves costs speed; most for waves a few boat lengths long, met head on.
      const wavelength = (2 * Math.PI) / k;
      const sizeMatch = 1 / (1 + (wavelength / (6 * lwl)) ** 2);
      const headOn = 0.5 * (1 - along); // 1 meeting the waves bow-on, 0 running with them
      drag += ((2 * a) / lwl) ** 2 * sizeMatch * headOn * headOn;
    }
    out.heave = heave;
    out.slopeX = slopeX;
    out.slopeY = slopeY;
    out.orbitX = orbitX;
    out.orbitY = orbitY;
    let chop = 0;
    for (let i = 0; i < WIND_SEA_SPLIT.length; i++) chop += 0.5 * this.amplitude[i] * this.amplitude[i];
    out.chop = 4 * Math.sqrt(chop);
    out.addedResistance = weight * Math.min(0.15, waveDrag * drag);
    const b = this.breaker;
    out.breakerDepth = b.depth;
    out.breakerX = b.east * sinH + b.north * cosH;
    out.breakerY = b.east * cosH - b.north * sinH;
    return out;
  }

  private applyTrain(train: WaveTrain | null, split: [number, number, number][], offset: number, blend: number): void {
    for (let j = 0; j < split.length; j++) {
      const i = offset + j;
      const [periodFactor, energy, spread] = split[j];
      let amplitude = 0;
      if (train && train.height > 0.01 && train.period > 0.5) {
        // Significant height H means a surface variance of H^2 / 16, shared out between the trains.
        amplitude = train.height * Math.sqrt(energy / 8);
        const omega = (2 * Math.PI) / (train.period * periodFactor);
        const toward = train.fromDir + Math.PI + spread;
        const targetE = Math.sin(toward);
        const targetN = Math.cos(toward);
        if (this.amplitude[i] < 1e-4) {
          // Nothing there yet: take the new train's shape at once and let only its height grow.
          this.frequency[i] = omega;
          this.dirEast[i] = targetE;
          this.dirNorth[i] = targetN;
        } else {
          this.frequency[i] += (omega - this.frequency[i]) * blend;
          const e = this.dirEast[i] + (targetE - this.dirEast[i]) * blend;
          const n = this.dirNorth[i] + (targetN - this.dirNorth[i]) * blend;
          const norm = Math.hypot(e, n) || 1;
          this.dirEast[i] = e / norm;
          this.dirNorth[i] = n / norm;
        }
        this.wavenumber[i] = (this.frequency[i] * this.frequency[i]) / GRAVITY;
      }
      this.amplitude[i] += (amplitude - this.amplitude[i]) * blend;
    }
  }
}
