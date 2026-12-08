/**
 * Automatic helpers: hold a heading with the rudder, and trim the sails.
 * Used by the autopilot features and to measure each boat's performance.
 */

import type { Vec2 } from '../env/types';
import { DEG, RHO_AIR, clamp, wrapPi } from '../units';
import { boomStop, rightingMoment, sailShelter, windShear } from './dynamics';
import { foilForce, type Force2 } from './foil';
import { sailAsSet, type BoatSpec, type BoatState, type Controls, type SailSet } from './types';

const f: Force2 = { x: 0, y: 0, alpha: 0 };
const set: SailSet = { area: 0, ceHeight: 0, ceArm: 0, foot: 0 };
const settled: number[] = [];

/**
 * Holds a compass heading with the rudder, the way a helmsman does: steer
 * in proportion to the error, ease off as the boat starts swinging the right
 * way, and carry a little standing helm if the boat keeps pulling one way
 * (most boats want to round up into the wind: "weather helm").
 */
export class HeadingHold {
  /** Standing helm learned so far, as a rudder command. */
  private trim = 0;
  /** True if the last command was cut short: the helmsman wanted more rudder than the blade can usefully give. */
  limited = false;

  /** @param spec the boat being steered. With it, the helm is limited to what its rudder can use. */
  constructor(private readonly spec?: BoatSpec) {}

  /** Rudder command, -1 to 1, to bring the boat onto `targetHeading`. */
  update(s: BoatState, targetHeading: number, dt: number): number {
    const error = wrapPi(targetHeading - s.heading);
    // Only learn standing helm when nearly on course, or a big turn would wind it up.
    if (Math.abs(error) < 0.35) this.trim = clamp(this.trim + (0.8 / (this.spec?.helm?.patience ?? 1)) * error * dt, -0.7, 0.7);
    const wanted = (this.spec?.helm?.gain ?? 2.5) * error - (this.spec?.helm?.damping ?? 1.5) * s.r + this.trim;
    // With way on, a rudder meeting the water at more than about 14 degrees
    // stalls: it turns the boat no faster and acts as a brake. Once the boat
    // is turning, though, its stern is swinging sideways, which eases that
    // angle, so more helm can be used. Full helm is fine when nearly stopped.
    let limit = 1;
    if (s.u > FULL_HELM_BELOW) {
      if (this.spec) {
        const rudder = this.spec.rudder;
        const swing = wanted * s.r > 0 ? Math.atan2(Math.abs(s.r * rudder.x), s.u) : 0;
        limit = Math.min(1, (swing + RUDDER_WORKING_ANGLE) / rudder.maxAngle);
      } else {
        limit = HELM_LIMIT_AT_SPEED;
      }
    }
    const command = clamp(wanted, -limit, limit);
    this.limited = Math.abs(wanted) > limit;
    // Going astern, water meets the rudder from behind and it works backwards:
    // to swing the bow to starboard the helm must go to port. Forgetting this
    // is how a boat stays stuck head to wind.
    if (s.u < -STERNWAY) {
      this.trim = 0;
      return -command;
    }
    return command;
  }

  reset(): void {
    this.trim = 0;
    this.limited = false;
  }
}

/** How fast sail power is shed when the helm is overloaded, and how slowly it is taken back, per second. */
const RELIEF_EASE_RATE = 0.25;
const RELIEF_RECOVER_RATE = 0.03;
/** Easing sheets can shed this much of the sails' power and no more; past that, sail has to come down. */
const RELIEF_FLOOR = 0.15;

/**
 * Looks after the helm by easing the sheets.
 *
 * A boat pressed hard heels over, and a heeled boat tries to turn up into
 * the wind ("weather helm"). Past a point the rudder cannot hold it, however
 * hard it is put over, and the boat rounds up out of control: a broach. The
 * cure is not more rudder but less power in the sails. Easing the sheets is
 * the quick way, and is what this does. The lasting cure is to reef, which
 * is the business of whoever is handling the sails (see `SailHandler`).
 */
export class HelmRelief {
  /** Share of the boat's sail-carrying power the trim may use, 1 = all of it. */
  power = 1;

  /**
   * @param overloaded the rudder is at its limit trying to bear away, and the boat is not answering
   * @param comfortable the rudder has plenty in hand
   */
  update(overloaded: boolean, comfortable: boolean, dt: number): void {
    if (overloaded) this.power = Math.max(RELIEF_FLOOR, this.power - RELIEF_EASE_RATE * dt);
    else if (comfortable) this.power = Math.min(1, this.power + RELIEF_RECOVER_RATE * dt);
  }
}

/**
 * Is the helm overloaded by weather helm? True when the rudder is at its
 * limit, steering away from the wind, with way on.
 * @param rudder the rudder command just given, -1 to 1
 * @param twa true wind angle off the bow, positive with the wind on the starboard side
 */
export function helmOverloaded(hold: { limited: boolean }, rudder: number, twa: number, s: BoatState): boolean {
  // Wind on starboard: bearing away is a turn to port, a negative rudder command. And the mirror image.
  return hold.limited && rudder * twa < 0 && s.u > 1;
}

/** Above this speed (m/s) the autopilot uses only part of the rudder's travel. */
const FULL_HELM_BELOW = 1.0;
const HELM_LIMIT_AT_SPEED = 0.55;
/** Angle between rudder and water flow that gives the most turning force without stalling, radians. */
const RUDDER_WORKING_ANGLE = 14 * DEG;
/** Speed astern, m/s, beyond which the rudder is treated as working in reverse. */
const STERNWAY = 0.15;
/** A tack is started from within this margin of close-hauled, radians. */
const TACK_READY_MARGIN = 10 * DEG;
/** Least speed to start a tack with, m/s. Below it the boat is unlikely to carry through the wind. */
const TACK_MIN_SPEED = 1.0;
/** Stop waiting for speed after this long, seconds, and try the tack anyway. */
const TACK_PATIENCE = 40;
/** Coming out of a tack, sail this much lower than close-hauled, for up to this long, to get moving. */
const FOOT_OFF_ANGLE = 12 * DEG;
const FOOT_OFF_TIME = 20;
/** While wearing ship, the helm is kept this far over towards the turn, radians of heading asked for ahead of the bow. */
const WEAR_STEP = 60 * DEG;
/** A ship that has lost its way sails this much freer than close-hauled until it is moving again, radians. */
const SHIP_FOOT_OFF = 25 * DEG;
/**
 * Helping the helm with the sails. When the rudder command passes the first
 * figure, the crew begin to spill wind from the sails at the end of the
 * ship that is fighting it; by the second, those sails are let right go.
 */
const BALANCE_START = 0.35;
const BALANCE_FULL = 0.85;

/**
 * Steers to a heading with some seamanship about turns through the wind.
 *
 * A sailing boat has no drive while pointing into the wind, so it can only
 * turn through it (tack) on momentum. Asked to turn from a reach straight
 * onto the other tack, this helmsman therefore first comes up to
 * close-hauled, lets the boat settle and gather speed, and only then goes
 * about. Turns that do not cross the wind are made directly.
 */
export class Helmsman {
  private readonly hold: HeadingHold;
  /** While preparing to tack: how long it has been waiting, seconds. */
  private waiting = 0;
  /** True once committed to a tack, so it is carried through rather than second-guessed half-way. */
  private tacking = false;
  /** After a tack: seconds left of sailing a little free to regain speed. */
  private footing = 0;

  /** True if the helm wanted more rudder than the blade can usefully give. */
  get limited(): boolean {
    return this.hold.limited;
  }

  /** True for a vessel that wears round instead of tacking (BoatSpec.wears). */
  private readonly wears: boolean;

  constructor(spec?: BoatSpec) {
    this.hold = new HeadingHold(spec);
    this.wears = spec?.wears ?? false;
  }

  /**
   * @param wind true wind, or null if unknown (then it just holds the heading)
   * @param pointing how close to the wind the boat sails, radians (BoatSpec.pointing)
   * @returns rudder command, -1 to 1
   */
  update(s: BoatState, wind: Vec2 | null, targetHeading: number, pointing: number, dt: number): number {
    if (!wind || Math.hypot(wind.east, wind.north) < 0.5) return this.hold.update(s, targetHeading, dt);

    const windFrom = Math.atan2(-wind.east, -wind.north);
    // Angle of the wind off the bow now, and as it would be on the target heading. Positive = wind on starboard.
    const twaNow = wrapPi(windFrom - s.heading);
    const twaTarget = wrapPi(windFrom - targetHeading);
    const turn = wrapPi(targetHeading - s.heading);
    // The turn crosses the wind if the eye of the wind lies within it.
    const toWind = wrapPi(windFrom - s.heading);
    const crossesWind = toWind * turn > 0 && Math.abs(toWind) < Math.abs(turn);

    if (crossesWind && this.wears) {
      // A square-rigger does not go through the wind bow first. It turns
      // the other way: off the wind, round with it astern, and up again on
      // the other side. It takes room and loses ground, but it never fails.
      // So: keep turning away from the wind until the new course no longer lies across it.
      this.waiting = 0;
      this.tacking = false;
      this.footing = 0;
      return this.hold.update(s, s.heading - Math.sign(toWind || 1) * WEAR_STEP, dt);
    }
    if (this.wears && s.u < TACK_MIN_SPEED * 1.3 && Math.abs(twaTarget) < pointing + SHIP_FOOT_OFF) {
      // Close to the wind with little way on, a ship's rudder has no grip
      // and the ship will fly up into the wind. Sail it free until it is moving.
      const side = twaNow >= 0 ? 1 : -1;
      return this.hold.update(s, windFrom - side * (pointing + SHIP_FOOT_OFF), dt);
    }
    if (!crossesWind) {
      this.waiting = 0;
      if (this.tacking) {
        // Just through the wind. The boat has lost most of its way, so sail a
        // little free of the new course until it is moving again.
        this.tacking = false;
        this.footing = FOOT_OFF_TIME;
      }
      if (this.footing > 0) {
        this.footing = s.u >= TACK_MIN_SPEED * 1.3 ? 0 : this.footing - dt;
        const side = twaTarget >= 0 ? 1 : -1;
        if (Math.abs(twaTarget) < pointing + FOOT_OFF_ANGLE) return this.hold.update(s, windFrom - side * (pointing + FOOT_OFF_ANGLE), dt);
      }
      return this.hold.update(s, targetHeading, dt);
    }
    if (!this.tacking) {
      const closeHauled = Math.abs(twaNow) <= pointing + TACK_READY_MARGIN;
      this.waiting = closeHauled ? this.waiting + dt : 0;
      const ready = closeHauled && (s.u >= TACK_MIN_SPEED || this.waiting > TACK_PATIENCE);
      // Head to wind and stopped: no point waiting, bear away onto the target side.
      const inIrons = Math.abs(twaNow) < 0.5 * pointing && s.u < 0.5 * TACK_MIN_SPEED;
      if (!ready && !inIrons) {
        // Come up to close-hauled on the present tack and gather way.
        const sign = twaNow >= 0 ? 1 : -1;
        return this.hold.update(s, windFrom - sign * pointing, dt);
      }
      this.tacking = true;
    }
    // Committed: steer for the new heading until the bow is through the wind.
    return this.hold.update(s, targetHeading, dt);
  }

  reset(): void {
    this.hold.reset();
    this.tacking = false;
    this.waiting = 0;
    this.footing = 0;
  }
}

/**
 * Try every sheet setting for every sail, exactly as a sailor "eases until
 * it luffs, then trims in". Fills `out` (if given) with the setting for each
 * sail that gives the most drive without heeling the boat more than it can
 * stand, spilling wind when overpowered.
 *
 * @returns how hard pressed the boat is: the heeling moment its sails would
 *   make if every one were trimmed for all the drive it could give, as a
 *   multiple of what the boat can carry. Above 1, wind is having to be
 *   spilled, and the boat would do better with less sail up.
 */
function scan(spec: BoatSpec, s: BoatState, wind: Vec2, current: Vec2 | null, hoist: readonly number[] | undefined, power: number, out: number[] | null): number {
  const sinH = Math.sin(s.heading);
  const cosH = Math.cos(s.heading);
  const cosHeel = Math.cos(s.heel);
  const windX = wind.east * sinH + wind.north * cosH;
  const windY = wind.east * cosH - wind.north * sinH;
  const groundX = s.u + (current ? current.east * sinH + current.north * cosH : 0);
  const groundY = s.v + (current ? current.east * cosH - current.north * sinH : 0);
  const sails = spec.sails;

  // The heeling force of a sail is resisted by the keel, well below the water: the lever is from one to the other.
  const depth = spec.keel.depth;
  // Share the available righting moment between sails by how hard each one heels the boat.
  const full = rightingMoment(spec, spec.stability.trimHeel);
  const budget = full * power;
  let leverTotal = 0;
  for (let i = 0; i < sails.length; i++) {
    sailAsSet(sails[i], hoist?.[i] ?? 1, set);
    leverTotal += set.area * (set.ceHeight + depth);
    settled[i] = s.boom[i] ?? 0;
  }
  if (leverTotal <= 0) return 0;

  let wanted = 0;
  // Headsails first, so that a boom behind one knows how far it can go out.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < sails.length; i++) {
      const sail = sails[i];
      if ((sail.headX !== undefined) !== (pass === 0)) continue;
      const up = hoist?.[i] ?? 1;
      if (up <= 0.01) continue;
      sailAsSet(sail, up, set);
      let shear = windShear(set.ceHeight);
      if (sail.blanketed && hoist) shear *= sailShelter(spec, sail, Math.atan2(-(windY * shear - groundY), -(windX * shear - groundX)), hoist);
      const ax = windX * shear - groundX;
      const ay = (windY * shear - groundY) * cosHeel;
      const awa = Math.atan2(-ay, -ax); // angle the apparent wind comes from, + on starboard
      const lever = set.ceHeight + depth;
      const allowed = (budget * set.area * lever) / leverTotal;
      const stop = hoist ? boomStop(spec, i, settled, hoist) : sail.maxBoom;

      let bestScore = -Infinity;
      let bestSheet = 1;
      let bestBoom = 0;
      let mostDrive = -Infinity;
      let itsHeeling = 0;
      const steps = 44;
      for (let k = 0; k <= steps; k++) {
        const sheet = k / steps;
        const limit = Math.min(stop, sail.minBoom + sheet * (sail.maxBoom - sail.minBoom));
        // Where the boom would settle: streaming downwind unless the sheet stops it first.
        // A square sail's yard is held by its braces and goes exactly where it is put.
        const boom = sail.square ? (awa > 0 ? -limit : limit) : clamp(-awa, -limit, limit);
        foilForce(ax, ay, -boom, set.area, RHO_AIR, sail.section, f);
        // (A square sail with the wind ahead of its yard has its sheets let fly: see stepBoat.)
        if (sail.square && f.alpha * boom < 0) foilForce(ax, ay, awa, set.area, RHO_AIR, sail.section, f);
        const heeling = Math.abs(f.y * lever);
        if (f.x > mostDrive) {
          mostDrive = f.x;
          itsHeeling = heeling;
        }
        // Over budget: penalise, so that the least overpowered trim wins if none fits.
        const score = heeling <= allowed ? f.x : f.x - 10 * (heeling - allowed);
        if (score > bestScore) {
          bestScore = score;
          bestSheet = sheet;
          bestBoom = boom;
        }
      }
      settled[i] = bestBoom;
      wanted += itsHeeling;
      if (out) out[i] = bestSheet;
    }
  }
  return wanted / full;
}

/**
 * Sheet setting (0 to 1) for each sail that gives the most drive without
 * heeling the boat more than it can stand.
 *
 * @param hoist how much of each sail is set (Controls.hoist). Lowered sails are left alone.
 * @param power share of the boat's sail-carrying power to use, 0 to 1 (see HelmRelief)
 */
export function bestSheets(spec: BoatSpec, s: BoatState, wind: Vec2, current: Vec2 | null, out: number[], hoist?: readonly number[], power = 1): number[] {
  scan(spec, s, wind, current, hoist, power, out);
  return out;
}

/**
 * How hard pressed the boat would be with a given set of sails, each trimmed
 * for all the drive it can give: the heeling moment that would make, as a
 * multiple of what the boat can carry at its working angle of heel. Under 1
 * the boat stands up to its sails. Over 1 the trimmer is having to spill
 * wind, and the more so the higher it goes: time to reef.
 */
export function sailDemand(spec: BoatSpec, s: BoatState, wind: Vec2, current: Vec2 | null, hoist: readonly number[]): number {
  return scan(spec, s, wind, current, hoist, 1, null);
}

/** Slower than this (m/s) while pointing higher than the boat can sail, it is stuck: "in irons". */
const IRONS_SPEED = 0.5;
/** Turning slower than this (rad/s) counts as not turning, and after this many seconds stuck the crew act. */
const IRONS_TURN_RATE = 0.08;
const IRONS_PATIENCE = 3;
/** To get going again the boat falls off this far below close-hauled, radians: a close reach, where it accelerates easily. */
const RECOVERY_REACH = 20 * DEG;
/** The sails stay backed until the bow is this far below close-hauled, radians. */
const RECOVERY_RELEASE = 8 * DEG;
/** Give up a recovery attempt after this long, seconds, and start it afresh. */
const RECOVERY_TIMEOUT = 60;
/** How often sails are re-trimmed, seconds. */
const TRIM_INTERVAL = 0.1;

/**
 * The whole crew: steers to a heading and handles the sails to suit.
 *
 * Normally that means holding the course (tacking properly when the turn
 * crosses the wind) with the sails trimmed for best speed. If the boat ends
 * up stopped and pointing too close to the wind to sail, usually after a
 * tack that failed in a wave or a lull, it is "in irons" and the rudder is
 * useless. The crew then do what sailors do: push the boom out so the wind
 * shoves the bow round (backing the sail), let the boat fall off onto a
 * reach, gather speed there, and only then come back up to the course.
 */
export class Autopilot {
  private readonly helm: Helmsman;
  private readonly hold: HeadingHold;
  /** How long the boat has sat stopped, too close to the wind, and not turning, seconds. */
  private stuck = 0;
  /** While recovering from irons: the side the wind should end up on (+1 starboard, -1 port). Zero when sailing normally. */
  private recovering = 0;
  private recoveryTime = 0;
  /** During a recovery: true once the sail has been let go to fill and drive. */
  private released = false;
  private sinceTrim = Infinity;
  private readonly relief = new HelmRelief();
  /**
   * True while the rudder is hard at work bearing away and losing: the boat
   * is carrying more sail than can be steered. Sheets are being eased to
   * help; whoever handles the sails should think about a reef.
   */
  overloaded = false;

  /** True for a vessel with sails on more than one mast, which can be balanced one against another. */
  private readonly severalMasts: boolean;

  constructor(spec?: BoatSpec) {
    this.helm = new Helmsman(spec);
    this.hold = new HeadingHold(spec);
    this.severalMasts = spec !== undefined && new Set(spec.sails.filter((sail) => sail.headX === undefined).map((sail) => sail.pivotX)).size > 1;
  }

  /** True while getting the boat out of irons. */
  get inIrons(): boolean {
    return this.recovering !== 0;
  }

  /**
   * Call every physics step. Sets the rudder, and the sheets and backing in `controls`.
   * @param wind true wind, or null if unknown
   * @param trimSails false leaves the sheets to the sailor and only steers
   */
  update(spec: BoatSpec, s: BoatState, wind: Vec2 | null, current: Vec2 | null, targetHeading: number, controls: Controls, dt: number, trimSails = true): void {
    if (!wind || Math.hypot(wind.east, wind.north) < 1) {
      controls.rudder = this.hold.update(s, targetHeading, dt);
      controls.back.fill(0);
      this.overloaded = false;
      return;
    }
    // Under oars, or drifting under bare poles, there is nothing of the
    // sailor's craft to it: no tacking, no being caught in irons. Just steer.
    if (!controls.hoist.some((share) => share > 0.05) || (spec.loweringMast !== undefined && controls.mast < 0.999)) {
      controls.rudder = this.hold.update(s, targetHeading, dt);
      controls.back.fill(0);
      this.overloaded = false;
      this.recovering = 0;
      this.stuck = 0;
      return;
    }
    const windFrom = Math.atan2(-wind.east, -wind.north);
    const twa = wrapPi(windFrom - s.heading); // + = wind on starboard

    // A boat half-way through a tack is slow and close to the wind too, but
    // it is still swinging. Only call it stuck once it has stopped turning for a few seconds.
    const stalled = s.u < IRONS_SPEED && Math.abs(twa) < spec.pointing && Math.abs(s.r) < IRONS_TURN_RATE;
    this.stuck = stalled ? this.stuck + dt : 0;
    if (this.recovering === 0 && trimSails && this.stuck > IRONS_PATIENCE) {
      // Stuck. Fall off on the side the target course wants the wind, or if the
      // target is itself too close to the wind to say, the side it is on now.
      const twaTarget = wrapPi(windFrom - targetHeading);
      const wanted = Math.abs(twaTarget) > 0.5 * spec.pointing ? twaTarget : twa;
      this.recovering = wanted >= 0 ? 1 : -1;
      this.recoveryTime = 0;
      this.released = false;
      this.hold.reset();
    }

    if (this.recovering !== 0) {
      this.overloaded = false;
      this.recoveryTime += dt;
      const side = this.recovering;
      // The close-reaching heading with the wind on the chosen side.
      const reach = windFrom - side * (spec.pointing + RECOVERY_REACH);
      controls.rudder = this.hold.update(s, reach, dt);
      // Keep the sail backed until the bow is well off the wind; then let it
      // fill, and do not grab it again unless the boat points right back up.
      const offWind = twa * side;
      if (offWind > spec.pointing + RECOVERY_RELEASE) this.released = true;
      else if (offWind < spec.pointing - RECOVERY_RELEASE) this.released = false;
      // Boom out on the side the bow must swing towards: away from where the wind should be.
      // (A square sail is not backed like this. Held aback it drives a light ship astern at a
      // gallop. Its sheets are let fly instead, and the yard braced round for the new tack: the ship
      // loses its way, drifts back a little, and its head falls off until the sail fills.)
      for (let i = 0; i < controls.back.length; i++) controls.back[i] = this.released || spec.sails[i].square ? 0 : -side * 0.7;
      if (this.released) this.trim(spec, s, wind, current, controls, dt);
      if (s.u > TACK_MIN_SPEED || this.recoveryTime > RECOVERY_TIMEOUT) {
        this.recovering = 0;
        this.helm.reset();
        controls.back.fill(0);
      }
      return;
    }

    controls.rudder = this.helm.update(s, wind, targetHeading, spec.pointing, dt);
    controls.back.fill(0);
    // If the rudder cannot stop the boat rounding up, shed sail power until it can.
    this.overloaded = helmOverloaded(this.helm, controls.rudder, twa, s);
    this.relief.update(this.overloaded, !this.helm.limited, dt);
    if (trimSails) this.trim(spec, s, wind, current, controls, dt);
  }

  reset(): void {
    this.helm.reset();
    this.hold.reset();
    this.recovering = 0;
    this.stuck = 0;
    this.sinceTrim = Infinity;
    this.overloaded = false;
  }

  private trim(spec: BoatSpec, s: BoatState, wind: Vec2, current: Vec2 | null, controls: Controls, dt: number): void {
    this.sinceTrim += dt;
    if (this.sinceTrim < TRIM_INTERVAL) return;
    this.sinceTrim = 0;
    bestSheets(spec, s, wind, current, controls.sheet, controls.hoist, this.relief.power);
    if (this.severalMasts) this.balance(spec, s, wind, controls);
  }

  /**
   * Steer with the sails as well as the rudder, as the crew of any vessel
   * with more than one mast do. Sail aft of the keel pushes the stern away
   * from the wind and so the bow up into it; sail forward of the keel pushes
   * the bow off. So when the helm is working hard to bear away, wind is
   * spilled from the after sails, and when it is working hard to luff, from
   * the forward ones. On a ship with a slow, small rudder this is most of
   * what makes it answer at all.
   */
  private balance(spec: BoatSpec, s: BoatState, wind: Vec2, controls: Controls): void {
    const windFrom = Math.atan2(-wind.east, -wind.north);
    const twa = wrapPi(windFrom - s.heading);
    // Positive when the helm is over to turn away from the wind.
    const bearingAway = -controls.rudder * Math.sign(twa || 1);
    const effort = clamp((Math.abs(bearingAway) - BALANCE_START) / (BALANCE_FULL - BALANCE_START), 0, 1);
    if (effort === 0) return;
    for (let i = 0; i < spec.sails.length; i++) {
      const aft = spec.sails[i].pivotX < spec.keel.x;
      // Fighting weather helm: ease what is aft. Fighting lee helm: ease what is forward.
      if (aft === bearingAway > 0) controls.sheet[i] += (1 - controls.sheet[i]) * effort;
    }
  }
}
