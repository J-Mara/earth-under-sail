/**
 * The simulation: one boat, one environment, one clock.
 *
 * `advance` moves everything forward by an amount of simulated time using
 * fixed-size physics steps, so the result does not depend on frame rate.
 * Nothing here touches the screen, so it can run in tests or in the
 * background.
 */

import { dinghy } from './boat/boats/dinghy';
import { stepBoat } from './boat/dynamics';
import { DEFAULT_ROWING_RULES, createControls, createState, createTelemetry, type BoatSpec, type BoatState, type Controls, type ExternalForce, type RowingRules, type Telemetry } from './boat/types';
import type { LandSource } from './env/land';
import type { Conditions, Environment, Vec2 } from './env/types';
import { WaveField, type SeaAtHull } from './env/waves';
import { EARTH_MEAN_RADIUS } from './geo/geodesy';
import { DEG, GRAVITY, wrapPi, wrapTau } from './units';

/** Physics step, seconds. Small enough for a light dinghy's quick roll. */
export const PHYSICS_DT = 1 / 120;
/** How often the environment is re-sampled, in simulated seconds. */
const CONDITIONS_INTERVAL = 0.1;
/** Most physics steps run in a single `advance` call, so a stalled tab cannot freeze the page catching up. */
const MAX_STEPS_PER_ADVANCE = 2400;

const CALM: Vec2 = { east: 0, north: 0 };

/**
 * Anchor line: how springy it is (as the natural frequency, rad/s, of the
 * boat bouncing on it) and how strongly that bounce dies away.
 */
const RODE_FREQUENCY = 1.5;
const RODE_DAMPING = 0.7;
/** Where on the boat the anchor line is made fast, as a fraction of waterline length ahead of the middle. */
const BOW = 0.48;

/** An anchor on the bottom (or a line made fast ashore) and the length of line let out, m. */
export interface Anchor {
  lat: number;
  lon: number;
  rode: number;
}

export interface WorldOptions {
  spec?: BoatSpec;
  /** Start position and heading, radians. */
  lat?: number;
  lon?: number;
  heading?: number;
  /** Start of the simulation clock, ms since the Unix epoch. */
  time?: number;
}

/** Nearer a pole than this latitude, a held heading means "straight on" (see `World.carryHeading`). */
const POLAR_CAP = 89.5 * DEG;

export class World {
  spec: BoatSpec;
  env: Environment;
  /** Simulation clock, ms since the Unix epoch. */
  time: number;
  state: BoatState;
  controls: Controls;
  telemetry: Telemetry;
  /** Conditions at the boat, as last sampled. Null until the environment has data. */
  conditions: Conditions | null = null;
  /**
   * Optional autopilot, called before every physics step to set the controls.
   * Running it here rather than once per frame keeps it steady when time is sped up.
   */
  pilot: ((world: World, dt: number) => void) | null = null;
  /** The sea surface around the boat. */
  readonly waves = new WaveField();
  /** Set false for flat water. */
  wavesEnabled = true;
  /** Where the land is. Null means open water everywhere. */
  land: LandSource | null = null;
  /** True while the boat is pressed against a shore. */
  aground = false;
  /** True if the boat is sitting on land (it was placed there, or the map loaded late). */
  onLand = false;
  /**
   * The anchor, if it is down. The boat can swing and drift within the
   * length of its line but no further. There is no depth data, so an anchor
   * holds anywhere, even in mid-ocean.
   */
  anchor: Anchor | null = null;
  /**
   * How many times smaller than the real Earth the globe being sailed on is.
   * At 1 it is true to scale. At 20, every metre the boat sails carries it 20
   * metres across the real globe, so an ocean is crossed in a twentieth of
   * the time. Nothing else changes: the boat, its speed, the wind, the
   * waves and the currents are all as they really are at the place the boat
   * has reached. Only places are closer together.
   */
  scale = 1;
  /** Which of the limits on rowing are in force (see RowingRules). */
  rowing: RowingRules = { ...DEFAULT_ROWING_RULES };
  /**
   * How far the compass turned under the boat in the last step, radians.
   * A boat going straight ahead finds its compass heading changing as the
   * meridians close in: hardly at all in ordinary latitudes, by half a turn
   * in a moment if it passes right over a pole.
   */
  frameTurn = 0;
  private agroundTimer = 0;
  private readonly sea: SeaAtHull = { heave: 0, slopeX: 0, slopeY: 0, addedResistance: 0, orbitX: 0, orbitY: 0, chop: 0, breakerDepth: 0, breakerX: 0, breakerY: 0 };
  private readonly pull: ExternalForce = { x: 0, y: 0, atX: 0 };

  private accumulator = 0;
  private sinceSample = Infinity;

  constructor(env: Environment, opts: WorldOptions = {}) {
    this.env = env;
    this.spec = opts.spec ?? dinghy;
    this.time = opts.time ?? Date.now();
    this.state = createState(this.spec, opts.lat ?? 0, opts.lon ?? 0, opts.heading ?? 0);
    this.controls = createControls(this.spec);
    this.telemetry = createTelemetry(this.spec);
  }

  /**
   * Change to a different boat, or the same boat differently loaded. The new
   * boat takes over the old one's place, heading and speed.
   * @param keepControls true if only the loading changed, so sails and helm stay as they are
   */
  setBoat(spec: BoatSpec, keepControls = false): void {
    const old = this.state;
    this.spec = spec;
    if (keepControls) return;
    this.state = createState(spec, old.lat, old.lon, old.heading);
    Object.assign(this.state, { u: old.u, log: old.log, east: old.east, north: old.north });
    this.controls = createControls(spec);
    this.telemetry = createTelemetry(spec);
  }

  /**
   * Change the size of the world (see `scale`). The boat stays exactly where
   * it is on the globe. An anchor that is down is moved so that it is still
   * the same distance from the boat, as the boat measures it.
   */
  setScale(scale: number): void {
    const next = Math.max(1, scale);
    if (this.anchor) {
      const k = next / this.scale;
      const s = this.state;
      this.anchor.lat = s.lat + (this.anchor.lat - s.lat) * k;
      this.anchor.lon = s.lon + wrapPi(this.anchor.lon - s.lon) * k;
    }
    this.scale = next;
  }

  /**
   * Let go the anchor from the bow, with `rode` metres of line.
   * Called with the boat moving, it brings it up short, as a real one does.
   */
  dropAnchor(rode: number): void {
    const s = this.state;
    // (Distances on the globe are `scale` times what they are to the boat.)
    const ahead = BOW * this.spec.hull.lwl * this.scale;
    this.anchor = {
      lat: s.lat + (ahead * Math.cos(s.heading)) / EARTH_MEAN_RADIUS,
      lon: s.lon + (ahead * Math.sin(s.heading)) / (EARTH_MEAN_RADIUS * Math.max(0.01, Math.cos(s.lat))),
      rode,
    };
  }

  weighAnchor(): void {
    this.anchor = null;
  }

  /** True if there is land within `distance` metres of the boat (checked all round). False if the map is not loaded. */
  landWithin(distance: number): boolean {
    if (!this.land) return false;
    const s = this.state;
    const perLon = 1 / (EARTH_MEAN_RADIUS * Math.max(0.01, Math.cos(s.lat)));
    for (const reach of [0.5 * distance * this.scale, distance * this.scale]) {
      for (let k = 0; k < 12; k++) {
        const bearing = (k * Math.PI) / 6;
        if (this.land.isLand(s.lat + (reach * Math.cos(bearing)) / EARTH_MEAN_RADIUS, s.lon + reach * Math.sin(bearing) * perLon) === true) return true;
      }
    }
    return false;
  }

  /** Swap the source of conditions (for example manual wind to live data). */
  setEnvironment(env: Environment): void {
    this.env = env;
    this.conditions = null;
    this.sinceSample = Infinity;
  }

  /** Put the boat somewhere else, optionally already moving ahead at `speed` m/s. */
  placeBoat(lat: number, lon: number, heading: number, speed = 0): void {
    const s = createState(this.spec, lat, lon, heading);
    s.u = speed;
    Object.assign(this.state, s);
    this.conditions = null;
    this.sinceSample = Infinity;
  }

  /** Advance by `seconds` of simulated time. Returns the number of physics steps taken. */
  advance(seconds: number): number {
    this.accumulator += seconds;
    let steps = 0;
    while (this.accumulator >= PHYSICS_DT && steps < MAX_STEPS_PER_ADVANCE) {
      this.step(PHYSICS_DT);
      this.accumulator -= PHYSICS_DT;
      steps++;
    }
    if (steps === MAX_STEPS_PER_ADVANCE) this.accumulator = 0;
    return steps;
  }

  /** One physics step. */
  step(dt: number): void {
    this.sinceSample += dt;
    if (this.sinceSample >= CONDITIONS_INTERVAL) {
      const c = this.env.sample(this.state.lat, this.state.lon, this.time);
      if (c) this.conditions = c;
      this.sinceSample = 0;
    }
    const c = this.conditions;
    if (this.pilot) this.pilot(this, dt);

    const tel = this.telemetry;
    this.waves.advance(this.wavesEnabled ? c : null, tel.sog * Math.sin(tel.cog), tel.sog * Math.cos(tel.cog), dt);
    const hull = this.spec.hull;
    this.waves.atHull(this.state.heading, hull.lwl, hull.beam, this.spec.mass * GRAVITY, hull.waveDrag, this.sea);

    const s = this.state;
    const fromLat = s.lat, fromLon = s.lon, fromEast = s.east, fromNorth = s.north;
    stepBoat(this.spec, s, this.controls, c ? c.wind : CALM, c ? c.current : null, dt, tel, this.sea, this.anchorPull(), this.scale, this.rowing);
    this.checkLand(fromLat, fromLon, fromEast, fromNorth, dt);
    this.frameTurn = wrapPi(s.lon - fromLon) * Math.sin((s.lat + fromLat) / 2);
    this.time += dt * 1000;
  }

  /**
   * A heading that is being held for the boat, as it should be after the
   * last step.
   *
   * Everywhere but at the ends of the earth that is simply the same compass
   * course. Close to a pole a compass course stops making sense: every
   * course with any north in it winds in to the North Pole and ends there,
   * and a helmsman told to "steer north" who sails over the pole finds that
   * north is now behind them and turns back, for ever. So inside the last
   * half degree the heading held is "straight on" instead: it is turned
   * with the compass, and the boat sails over the top and out the far side.
   */
  carryHeading(held: number): number {
    return Math.abs(this.state.lat) > POLAR_CAP ? wrapTau(held + this.frameTurn) : held;
  }

  /**
   * The pull of the anchor line on the bow, or null if the anchor is up or
   * the line is slack. The line is a stiff spring that only pulls: nothing
   * happens until the boat has drifted its full length away.
   */
  private anchorPull(): ExternalForce | null {
    const a = this.anchor;
    if (!a) return null;
    const s = this.state;
    const sinH = Math.sin(s.heading);
    const cosH = Math.cos(s.heading);
    const ahead = BOW * this.spec.hull.lwl;
    // From the bow to the anchor, metres east and north as the boat measures them. Distances are tiny, so flat-map sums are exact enough.
    const east = (wrapPi(a.lon - s.lon) * EARTH_MEAN_RADIUS * Math.cos(s.lat)) / this.scale - ahead * sinH;
    const north = ((a.lat - s.lat) * EARTH_MEAN_RADIUS) / this.scale - ahead * cosH;
    const distance = Math.hypot(east, north);
    const stretch = distance - a.rode;
    if (stretch <= 0 || distance < 1e-6) return null;
    const ue = east / distance;
    const un = north / distance;
    // How fast the bow is moving away from the anchor: the boat's own motion plus the swing of the bow as it turns.
    const tel = this.telemetry;
    const bowEast = tel.sog * Math.sin(tel.cog) + s.r * ahead * cosH;
    const bowNorth = tel.sog * Math.cos(tel.cog) - s.r * ahead * sinH;
    const opening = -(bowEast * ue + bowNorth * un);
    const stiffness = this.spec.mass * RODE_FREQUENCY * RODE_FREQUENCY;
    const damping = 2 * RODE_DAMPING * this.spec.mass * RODE_FREQUENCY;
    const tension = Math.max(0, stiffness * stretch + damping * opening);
    this.pull.x = tension * (ue * sinH + un * cosH);
    this.pull.y = tension * (ue * cosH - un * sinH);
    this.pull.atX = ahead;
    return this.pull;
  }

  /**
   * Stop the boat at the shore. Boats cannot be damaged, so running aground
   * just means coming to a halt at the water's edge until steered off.
   */
  private checkLand(fromLat: number, fromLon: number, fromEast: number, fromNorth: number, dt: number): void {
    this.agroundTimer = Math.max(0, this.agroundTimer - dt);
    this.onLand = false;
    if (this.land) {
      const s = this.state;
      // Test the end of the boat that is leading: the bow going ahead, the
      // stern or a side if it is being set down onto the shore some other way.
      const tel = this.telemetry;
      const direction = tel.sog > 0.05 ? tel.cog : s.heading;
      const reach = 0.55 * this.spec.hull.lwl * this.scale;
      const leadLat = s.lat + (reach * Math.cos(direction)) / EARTH_MEAN_RADIUS;
      const leadLon = s.lon + (reach * Math.sin(direction)) / (EARTH_MEAN_RADIUS * Math.max(0.01, Math.cos(s.lat)));
      if (this.land.isLand(leadLat, leadLon) === true || this.land.isLand(s.lat, s.lon) === true) {
        if (this.land.isLand(fromLat, fromLon) === true) {
          // Already ashore before this step: let it move, so it can get back to the water.
          this.onLand = true;
        } else {
          s.lat = fromLat;
          s.lon = fromLon;
          s.east = fromEast;
          s.north = fromNorth;
          s.u = 0;
          s.v = 0;
          s.r = 0;
          this.agroundTimer = 1;
        }
      }
    }
    this.aground = this.agroundTimer > 0;
  }
}
