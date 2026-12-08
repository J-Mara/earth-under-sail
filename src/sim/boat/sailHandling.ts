/**
 * Deciding how much sail to carry.
 *
 * Trimming is working the sheets: letting a sail out or hauling it in, from
 * moment to moment. Sail handling is the slower business of choosing which
 * sails are up at all, and how much of each: reefing (making a sail smaller)
 * as the wind rises, shaking the reef out when it eases, setting a spinnaker
 * when the wind is behind and light enough, and getting it down again in
 * time. The two are separate jobs on a boat and separate switches here.
 *
 * The crew in this file go by what real crews go by:
 *  - If the boat cannot stand up to its sails (the trimmer is having to
 *    spill wind to keep it on its feet), reef. A reefed sail drives as well
 *    as a big one that is half flapping, drags less, and heels the boat less.
 *  - If the rudder is working hard to stop the boat rounding up into the wind,
 *    reef: no amount of helm cures too much sail.
 *  - Shake a reef out only when the bigger sail plan would clearly be
 *    carried in comfort, and after waiting a while, since reefing is work.
 */

import type { Vec2 } from '../env/types';
import { KNOT } from '../units';
import { sailDemand } from './autopilot';
import type { BoatSpec, BoatState, SailSpec } from './types';

/**
 * Share of a sail left at each reef, from none to three. Each reef takes
 * about 15% off the height of the sail, which leaves about 72% of its area.
 */
export const REEF_STEPS = [1, 0.72, 0.5, 0.33];

/** How often the crew look up and take stock, seconds. */
const LOOK_INTERVAL = 0.5;
/** Reef once the boat has been this overpressed for this long (seconds)... */
const PRESSED_DEMAND = 1.2;
const REEF_AFTER = 8;
/** ...sooner if it is laid well over by the wind (this much past its working heel, and at least this many radians)... */
const KNOCKED_HEEL = 1.7;
const KNOCKED_LEAST = (35 * Math.PI) / 180;
/** ...and shake out when the next bigger plan would be this comfortable, for this long. */
const EASY_DEMAND = 0.95;
/** Where sail is carried by wind speed, the wind must drop to this share of the limit before more is set. */
const WIND_EASED = 0.85;
const SHAKE_OUT_AFTER = 45;
/** A rudder angle (radians) that says "too much sail" if it is needed for long, and how long. */
const HEAVY_HELM = (7 * Math.PI) / 180;
const HELM_AVERAGE_TIME = 10;
/** A spinnaker is set with the true wind at least this far aft, in no more apparent wind than this... */
const SPINNAKER_SET_ANGLE = (120 * Math.PI) / 180;
const SPINNAKER_SET_WIND = 12 * KNOT;
/** ...and comes down if the apparent wind draws further ahead than this, or blows harder than this. */
const SPINNAKER_STRIKE_ANGLE = (65 * Math.PI) / 180;
const SPINNAKER_STRIKE_WIND = 16 * KNOT;
const SPINNAKER_SET_AFTER = 20;
const SPINNAKER_STRIKE_AFTER = 6;

/** What the crew need to know about how the boat is going. */
export interface SailingState {
  /** True wind angle and apparent wind angle off the bow, radians, and apparent wind speed, m/s (as in Telemetry). */
  twa: number;
  awa: number;
  aws: number;
  /** True if the helm is overloaded (Autopilot.overloaded). */
  helmOverloaded: boolean;
}

/** The sail plans for a boat, from everything set down to storm canvas: the share of each sail to carry. */
export function sailPlans(spec: BoatSpec): number[][] {
  // Without plans of its own, a boat reefs every sail together, as far as each has reefs to take.
  const plans = spec.sailPlans ?? REEF_STEPS.map((_, level) => spec.sails.map((sail) => REEF_STEPS[Math.min(level, reefsIn(sail))]));
  // Spinnakers are not part of the working sail plan.
  const working = plans.map((plan) => spec.sails.map((sail, i) => (sail.downwind ? 0 : (plan[i] ?? 1))));
  // A boat whose sails cannot be reefed has only the one plan.
  return working.filter((plan, i) => i === 0 || plan.some((share, k) => share !== working[i - 1][k]));
}

/** How many reefs a sail has: three unless its specification says otherwise, and none for a spinnaker. */
export function reefsIn(sail: SailSpec): number {
  return sail.downwind ? 0 : Math.min(REEF_STEPS.length - 1, Math.max(0, sail.reefs ?? REEF_STEPS.length - 1));
}

export class SailHandler {
  /** Which sail plan is set: 0 is everything, higher numbers are less sail. */
  level = 0;
  /** True while the crew want the spinnaker flying. */
  spinnaker = false;
  /** Set false to keep the crew to the working sails: they then never set a spinnaker of their own accord. */
  useSpinnaker = true;
  /** Why the last change was made, for telling the sailor. Empty until there has been one. */
  reason = '';
  /** How hard pressed the boat is under the present plan (see `sailDemand`). */
  demand = 0;

  private readonly plans: number[][];
  private readonly hasSpinnaker: boolean;
  private sinceLook = Infinity;
  private pressed = 0;
  private easy = 0;
  private helm = 0;
  private wantSpinnaker = 0;
  private wantStrike = 0;
  private readonly scratch: number[] = [];

  constructor(private readonly spec: BoatSpec) {
    this.plans = sailPlans(spec);
    this.hasSpinnaker = spec.sails.some((sail) => sail.downwind);
  }

  /** True when the crew are neither working up to a reef nor waiting to shake one out. */
  get settled(): boolean {
    return this.pressed === 0 && this.easy === 0;
  }

  /** Number of sail plans, counting full sail. */
  get levels(): number {
    return this.plans.length;
  }

  /**
   * Call every physics step.
   * @param spec the boat as presently loaded (it may be heavier or lighter than when this was made)
   */
  update(spec: BoatSpec, s: BoatState, wind: Vec2 | null, current: Vec2 | null, sailing: SailingState, dt: number): void {
    // A rudder that has to be held well over to stop the boat turning up into
    // the wind, second after second, is the boat asking for less sail. (Helm
    // the other way is not: a boat that wants to fall off is not cured by reefing.)
    const blend = Math.min(1, dt / HELM_AVERAGE_TIME);
    const weatherHelm = s.u > 1 && s.rudder * sailing.twa < 0 ? Math.abs(s.rudder) : 0;
    this.helm += (weatherHelm - this.helm) * blend;

    this.sinceLook += dt;
    if (this.sinceLook < LOOK_INTERVAL || !wind) return;
    const elapsed = Math.min(this.sinceLook, 2);
    this.sinceLook = 0;

    this.demand = sailDemand(spec, s, wind, current, this.plan(this.scratch));
    // (Heel by itself is a poor guide: a small boat is tipped by every wave. Sustained heel well past its working angle is not.)
    const knocked = Math.abs(s.heel) > Math.max(KNOCKED_LEAST, KNOCKED_HEEL * spec.stability.trimHeel);
    const heavyHelm = sailing.helmOverloaded || this.helm > HEAVY_HELM;
    // Some vessels are reefed by the wind speed alone, whatever they feel like.
    const limit = spec.reefWinds?.[this.level];
    const tooWindy = limit !== undefined && sailing.aws > limit;
    const overpressed = this.demand > PRESSED_DEMAND || knocked || heavyHelm || tooWindy;
    this.pressed = overpressed ? this.pressed + elapsed : Math.max(0, this.pressed - elapsed);

    // ---- Spinnaker ----
    if (this.hasSpinnaker) {
      if (this.spinnaker) {
        const tooMuch = sailing.aws > SPINNAKER_STRIKE_WIND || overpressed;
        const tooFarAhead = Math.abs(sailing.awa) < SPINNAKER_STRIKE_ANGLE;
        this.wantStrike = tooMuch || tooFarAhead ? this.wantStrike + elapsed : 0;
        if (this.wantStrike > SPINNAKER_STRIKE_AFTER) {
          this.spinnaker = false;
          this.wantStrike = 0;
          this.pressed = 0;
          this.reason = tooFarAhead ? 'Spinnaker taken in: the wind has come too far ahead for it.' : 'Spinnaker taken in: too much wind for it.';
          return;
        }
      } else {
        const suits = this.useSpinnaker && this.level === 0 && !overpressed && Math.abs(sailing.twa) > SPINNAKER_SET_ANGLE && sailing.aws < SPINNAKER_SET_WIND && sailing.aws > 1;
        this.wantSpinnaker = suits ? this.wantSpinnaker + elapsed : 0;
        if (this.wantSpinnaker > SPINNAKER_SET_AFTER) {
          this.spinnaker = true;
          this.wantSpinnaker = 0;
          this.reason = 'Spinnaker set: the wind is well aft and not too strong.';
          return;
        }
      }
    }

    // ---- Reef ----
    const last = this.plans.length - 1;
    if (this.level < last && !this.spinnaker && this.pressed > (knocked ? 0.5 * REEF_AFTER : REEF_AFTER)) {
      this.level++;
      this.pressed = 0;
      this.easy = 0;
      this.helm *= 0.5;
      this.reason = heavyHelm && this.demand <= PRESSED_DEMAND && !tooWindy ? 'Sail shortened: the helm was overloaded.' : 'Sail shortened: more wind than it should carry that much in.';
      return;
    }

    // ---- Shake out ----
    if (this.level > 0) {
      const bigger = sailDemand(spec, s, wind, current, this.plans[this.level - 1]);
      const easier = spec.reefWinds?.[this.level - 1];
      const comfortable = bigger < EASY_DEMAND && !heavyHelm && !knocked && (easier === undefined || sailing.aws < WIND_EASED * easier);
      this.easy = comfortable ? this.easy + elapsed : 0;
      if (this.easy > SHAKE_OUT_AFTER) {
        this.level--;
        this.easy = 0;
        this.reason = this.level === 0 ? 'Reefs shaken out: full sail again.' : 'A reef shaken out: the wind has eased.';
      }
    }
  }

  /** The share of each sail the crew want set now. Written into `out`. */
  plan(out: number[]): number[] {
    const plan = this.plans[Math.min(this.level, this.plans.length - 1)];
    const sails = this.spec.sails;
    for (let i = 0; i < sails.length; i++) {
      // With the spinnaker up, the headsail in its wind shadow comes down.
      if (sails[i].downwind) out[i] = this.spinnaker ? 1 : 0;
      else out[i] = this.spinnaker && sails[i].blanketed ? 0 : plan[i];
    }
    out.length = sails.length;
    return out;
  }

  /** Start from a given state: for example the reef the sailor had tied in by hand. */
  reset(level = 0, spinnaker = false): void {
    this.level = Math.min(Math.max(0, level), this.plans.length - 1);
    this.spinnaker = spinnaker && this.hasSpinnaker;
    this.pressed = this.easy = this.helm = this.wantSpinnaker = this.wantStrike = 0;
    this.sinceLook = Infinity;
    this.reason = '';
  }
}
