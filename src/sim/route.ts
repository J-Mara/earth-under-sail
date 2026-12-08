/**
 * Sailing a route: a list of waypoints, and a navigator that decides which
 * way to steer to reach the next one.
 *
 * A sailing boat cannot go straight to a mark that lies upwind. It has to
 * "beat": zig-zag towards it, sailing as close to the wind as the boat will
 * go on one side (one "tack"), then turning through the wind onto the other.
 * The navigator handles that: it steers straight for the waypoint when the
 * wind allows, and beats towards it when it does not.
 *
 * It only chooses a heading. Turning the rudder to hold that heading, and
 * trimming the sails for it, are the autopilot's jobs (see boat/autopilot.ts).
 */

import type { Vec2 } from './env/types';
import { geodesicInverse, type GeoPoint } from './geo/geodesy';
import { DEG, clamp, wrapPi, wrapTau } from './units';

export interface Waypoint extends GeoPoint {}

/**
 * How close counts as "reached", metres, if the boat does not say otherwise.
 * Kept small, so that a waypoint placed in a harbour mouth is actually
 * sailed to before the boat turns for the next one.
 */
const DEFAULT_ARRIVAL_RADIUS = 25;
/**
 * A boat that cannot quite hit a waypoint (set sideways by a current, or
 * beating past it) should not circle back for ever. If it has been within
 * this many arrival radii and is now getting further away, it has passed it.
 */
const NEAR_MISS_RADII = 3;
/** Seconds over which the speed of approach is averaged for time estimates, so they do not jump about with every wave and gust. */
const CLOSING_AVERAGE_TIME = 15;

/** A sensible arrival radius for a boat of a given waterline length: three boat lengths, and never less than 25 m. */
export const arrivalRadiusFor = (lwl: number): number => Math.max(DEFAULT_ARRIVAL_RADIUS, 3 * lwl);
/**
 * When beating, stay on a tack until the waypoint is this far round on the
 * other side of the wind. A narrow corridor up the middle means frequent
 * short tacks that cope with wind shifts; a wide one means few long ones.
 */
const TACK_CORRIDOR = 12 * DEG;
/** Least time between tacks, seconds, so the boat can get back up to speed. */
const MIN_TACK_INTERVAL = 90;
/** How quickly the allowance for being set sideways (leeway, current) is learned, per second. */
const CRAB_RATE = 0.05;
/** Largest sideways-set correction, radians. */
const MAX_CRAB = 25 * DEG;

export type Tack = 'port' | 'starboard';

export interface RouteProgress {
  /** Index of the waypoint being sailed to. Equals the number of waypoints once finished. */
  next: number;
  /** Distance and bearing to it. */
  distance: number;
  bearing: number;
  /** True when it lies too close to the wind to sail straight at. */
  beating: boolean;
  /** Which side the wind is being taken on while beating: port tack = wind over the port side. */
  tack: Tack | null;
  /** Speed of approach to the waypoint, m/s (negative if moving away): at this instant, and averaged over the last several seconds. */
  closing: number;
  closingAverage: number;
}

export class RouteNavigator {
  waypoints: Waypoint[] = [];
  /** Index of the waypoint being sailed to. */
  next = 0;
  /**
   * When beating: how far across the wind the waypoint must have moved
   * before going about (radians), and the least time between doing so
   * (seconds). The defaults suit a boat that tacks in a few seconds. A ship
   * that has to wear round, losing ground each time, wants long legs.
   */
  tackCorridor = TACK_CORRIDOR;
  minTackInterval = MIN_TACK_INTERVAL;
  /**
   * How many times smaller than the real one the globe being sailed on is
   * (World.scale). Distances given and used here are as the boat sails them:
   * the distance on the real globe divided by this.
   */
  scale = 1;
  progress: RouteProgress | null = null;

  private tack: Tack | null = null;
  private sinceTack = Infinity;
  private crab = 0;
  /** Nearest the boat has been to the waypoint it is sailing to, metres. */
  private closest = Infinity;
  private closingAverage: number | null = null;

  /**
   * @param pointing how close to the wind the boat sails best when beating, radians (BoatSpec.pointing)
   * @param arrivalRadius how near a waypoint counts as reached, metres
   */
  constructor(
    public pointing: number,
    public arrivalRadius = DEFAULT_ARRIVAL_RADIUS,
  ) {}

  get finished(): boolean {
    return this.next >= this.waypoints.length;
  }

  setRoute(waypoints: Waypoint[], next = 0): void {
    this.waypoints = waypoints.map((w) => ({ lat: w.lat, lon: w.lon }));
    this.next = clamp(Math.round(next), 0, this.waypoints.length);
    this.tack = null;
    this.sinceTack = Infinity;
    this.crab = 0;
    this.closest = Infinity;
    this.closingAverage = null;
    this.progress = null;
  }

  /**
   * Decide the heading to steer.
   *
   * @param boat position, heading, and course and speed over the ground
   * @param wind true wind as a velocity vector
   * @param dt seconds since the last call
   * @returns the heading to hold, or null when the route is finished
   */
  update(boat: { lat: number; lon: number; heading: number; cog: number; sog: number }, wind: Vec2, dt: number): number | null {
    // Tick off any waypoints reached (several at once if they are bunched).
    let leg = this.finished ? null : this.legTo(boat, this.waypoints[this.next]);
    while (leg && this.reached(leg.distance)) {
      this.next++;
      this.tack = null;
      this.crab = 0;
      this.closest = Infinity;
      this.closingAverage = null;
      leg = this.finished ? null : this.legTo(boat, this.waypoints[this.next]);
    }
    if (!leg) {
      this.progress = null;
      return null;
    }

    this.sinceTack += dt;
    const bearing = leg.initialBearing;
    const windSpeed = Math.hypot(wind.east, wind.north);
    const windFrom = Math.atan2(-wind.east, -wind.north);
    // Where the waypoint lies relative to the eye of the wind: 0 = dead upwind, positive = to the right of it.
    const offWind = wrapPi(bearing - windFrom);
    const beating = windSpeed > 0.5 && Math.abs(offWind) < this.pointing;

    let heading: number;
    if (beating) {
      // On port tack the boat heads to the right of the wind (wind over its port side).
      if (this.tack === null) {
        this.tack = offWind >= 0 ? 'port' : 'starboard';
        this.sinceTack = 0;
      } else if (this.sinceTack > this.minTackInterval) {
        if (this.tack === 'port' && offWind < -this.tackCorridor) this.goAbout('starboard');
        else if (this.tack === 'starboard' && offWind > this.tackCorridor) this.goAbout('port');
      }
      heading = windFrom + (this.tack === 'port' ? this.pointing : -this.pointing);
      this.crab = 0;
    } else {
      this.tack = null;
      // Boats slide sideways a little, and currents carry them. Learn how far
      // the track over the ground is off the heading, and point up to allow for it.
      if (boat.sog > 0.5) {
        const set = clamp(wrapPi(boat.heading - boat.cog), -MAX_CRAB, MAX_CRAB);
        this.crab += (set - this.crab) * Math.min(1, CRAB_RATE * dt);
      }
      heading = bearing + this.crab;
      // Never let that correction point the boat closer to the wind than it can sail.
      const off = wrapPi(heading - windFrom);
      if (windSpeed > 0.5 && Math.abs(off) < this.pointing) heading = windFrom + Math.sign(off || 1) * this.pointing;
    }

    const closing = boat.sog * Math.cos(wrapPi(boat.cog - bearing));
    this.closingAverage = this.closingAverage === null ? closing : this.closingAverage + (closing - this.closingAverage) * Math.min(1, dt / CLOSING_AVERAGE_TIME);
    this.progress = { next: this.next, distance: leg.distance, bearing, beating, tack: this.tack, closing, closingAverage: this.closingAverage };
    return wrapTau(heading);
  }

  /** Distance (as the boat sails it) and bearing from one place to another. */
  private legTo(from: GeoPoint, to: GeoPoint): { distance: number; initialBearing: number } {
    const leg = geodesicInverse(from, to);
    return { distance: leg.distance / this.scale, initialBearing: leg.initialBearing };
  }

  /** Has the waypoint `distance` metres away been reached, or passed close by? */
  private reached(distance: number): boolean {
    if (distance < this.arrivalRadius) return true;
    this.closest = Math.min(this.closest, distance);
    return this.closest < NEAR_MISS_RADII * this.arrivalRadius && distance > this.closest + 0.5 * this.arrivalRadius;
  }

  /** Total length of the route still to sail from a position, metres as the boat sails them. */
  remainingDistance(from: GeoPoint): number {
    let total = 0;
    let at = from;
    for (let i = this.next; i < this.waypoints.length; i++) {
      total += geodesicInverse(at, this.waypoints[i]).distance;
      at = this.waypoints[i];
    }
    return total / this.scale;
  }

  private goAbout(tack: Tack): void {
    this.tack = tack;
    this.sinceTack = 0;
  }
}
