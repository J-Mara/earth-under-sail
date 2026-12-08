/**
 * Performance check for the Elizabethan galleon.
 *
 * HONESTY NOTE: nobody measured a galleon. No speed table exists for the
 * Golden Hinde, for its 1973 replica, or for any ship of its time. What
 * there is:
 *   - The replica is credited with about 8 knots at best, and its first
 *     voyage of some 13,000 miles took 160 days: 3.4 knots on average.
 *   - Sam Willis, "The Capability of Sailing Warships, Part 1: Windward
 *     Performance" (The Northern Mariner, 2003), from logs and trials of
 *     eighteenth-century warships, which were more weatherly than a galleon:
 *     close-hauled at best six points (67.5 degrees) off the wind, most
 *     ships seven; leeway typically a point (11 degrees); so they made good
 *     seven or eight points and gained little or nothing to windward.
 *     Tacking could fail; wearing was sure but lost ground.
 * The expectations below are drawn from those and are bounds, not data.
 */
import { describe, expect, it } from 'vitest';
import { Autopilot, bestSheets } from '../src/sim/boat/autopilot';
import { galleon } from '../src/sim/boat/boats/galleon';
import { stepBoat } from '../src/sim/boat/dynamics';
import { bestUpwind, steadyState } from '../src/sim/boat/polar';
import { SailHandler, sailPlans } from '../src/sim/boat/sailHandling';
import { createControls, createState, createTelemetry } from '../src/sim/boat/types';
import { vecFrom } from '../src/sim/env/types';
import { DEG, KNOT, wrapPi } from '../src/sim/units';

const SPRITSAIL = 0, FORE_COURSE = 1, MAIN_COURSE = 3, MIZZEN = 5;
const sail = (windKn: number, angleDeg: number) => steadyState(galleon, windKn * KNOT, angleDeg * DEG);

describe('galleon performance', () => {
  it('runs and reaches at four knots in a moderate breeze, six or seven in a fresh one, and about eight at best', () => {
    for (const angle of [100, 135, 170]) {
      expect(sail(10, angle).speed / KNOT, `10 kn at ${angle}`).toBeGreaterThan(3);
      expect(sail(10, angle).speed / KNOT, `10 kn at ${angle}`).toBeLessThan(4.8);
      expect(sail(20, angle).speed / KNOT, `20 kn at ${angle}`).toBeGreaterThan(5.5);
      expect(sail(20, angle).speed / KNOT, `20 kn at ${angle}`).toBeLessThan(7.5);
    }
    expect(sail(30, 135).speed / KNOT).toBeLessThan(9);
    expect(sail(30, 135).speed / KNOT).toBeGreaterThan(7);
  });

  it('is much the same speed with the wind anywhere abaft the beam', () => {
    const speeds = [100, 120, 150, 180].map((angle) => sail(15, angle).speed);
    expect(Math.max(...speeds) - Math.min(...speeds)).toBeLessThan(0.7 * KNOT);
  });

  it('cannot lie closer than about five points to the wind', () => {
    expect(sail(15, 45).onCourse).toBe(false);
    expect(sail(15, 80).onCourse).toBe(true);
  });

  it('makes a knot or so to windward at best, sailing six points off with a point of leeway', () => {
    for (const wind of [15, 20]) {
      const best = bestUpwind(galleon, wind * KNOT);
      expect(best.twa / DEG).toBeGreaterThanOrEqual(55);
      expect(best.vmg / KNOT).toBeLessThan(1.7);
      expect(best.vmg / KNOT).toBeGreaterThan(0.3);
    }
    const closeHauled = sail(15, 78);
    expect(closeHauled.onCourse).toBe(true);
    expect(Math.abs(closeHauled.leeway) / DEG).toBeGreaterThan(5);
    expect(Math.abs(closeHauled.leeway) / DEG).toBeLessThan(15);
  }, 30_000);

  it('stands up to its canvas: a few degrees of heel in a breeze', () => {
    expect(Math.abs(sail(15, 90).heel) / DEG).toBeLessThan(8);
    expect(Math.abs(sail(25, 90).heel) / DEG).toBeLessThan(14);
  });
});

describe('handling a square-rigged ship', () => {
  /** Sail with the crew steering for `target`, starting on `heading`. Returns the closest the bow came to the wind and how the heading went. */
  function manoeuvre(headingDeg: number, targetDeg: number, seconds: number) {
    const wind = vecFrom(14 * KNOT, 0);
    const s = createState(galleon, 0, 0, headingDeg * DEG);
    s.u = 2.2;
    galleon.sails.forEach((sq, i) => {
      if (sq.square) s.boom[i] = 50 * DEG;
    });
    const controls = createControls(galleon);
    const tel = createTelemetry(galleon);
    const crew = new Autopilot(galleon);
    let closest = Infinity;
    let wentThroughStern = false;
    let slowest = Infinity;
    const dt = 0.02;
    for (let t = 0; t < seconds; t += dt) {
      crew.update(galleon, s, wind, null, targetDeg * DEG, controls, dt);
      stepBoat(galleon, s, controls, wind, null, dt, tel);
      const offWind = Math.abs(wrapPi(s.heading)); // the wind is from the north
      closest = Math.min(closest, offWind);
      if (offWind > 170 * DEG) wentThroughStern = true;
      slowest = Math.min(slowest, s.u);
    }
    return { s, tel, closest: closest / DEG, wentThroughStern, slowest: slowest / KNOT, error: Math.abs(wrapPi(s.heading - targetDeg * DEG)) / DEG };
  }

  it('wears: changes tack by turning away from the wind and round through a run', () => {
    // From 70 degrees off the wind on one side to 70 degrees off it on the other.
    const r = manoeuvre(70, 290, 420);
    expect(r.wentThroughStern).toBe(true);
    // Its bow never came anywhere near the wind...
    expect(r.closest).toBeGreaterThan(60);
    // ...it kept its way on throughout...
    expect(r.slowest).toBeGreaterThan(1.2);
    // ...and it is settled on the new tack.
    expect(r.error).toBeLessThan(6);
    expect(r.tel.speed / KNOT).toBeGreaterThan(2.5);
  });

  it('turns the short way when that does not cross the wind', () => {
    const r = manoeuvre(100, 145, 240);
    expect(r.wentThroughStern).toBe(false);
    expect(r.error).toBeLessThan(5);
  });

  /** Reach across the wind with the helm lashed amidships and only some sails set; which way does it turn? */
  function lashed(set: number[]): number {
    const wind = vecFrom(14 * KNOT, 0);
    const s = createState(galleon, 0, 0, 90 * DEG);
    s.u = 2.5;
    const controls = createControls(galleon);
    controls.hoist.fill(0);
    for (const i of set) controls.hoist[i] = 1;
    galleon.sails.forEach((sq, i) => {
      if (sq.square) s.boom[i] = 60 * DEG;
    });
    const tel = createTelemetry(galleon);
    for (let i = 0; i < 4500; i++) {
      if (i % 15 === 0) bestSheets(galleon, s, wind, null, controls.sheet, controls.hoist);
      controls.rudder = 0;
      stepBoat(galleon, s, controls, wind, null, 0.02, tel);
    }
    return wrapPi(s.heading - 90 * DEG) / DEG; // positive: it has turned away from the wind
  }

  it('is steered by its sails: canvas forward turns it off the wind, canvas aft turns it up into the wind', () => {
    const forward = lashed([SPRITSAIL, FORE_COURSE]);
    const aft = lashed([MAIN_COURSE, MIZZEN]);
    expect(forward).toBeGreaterThan(15);
    expect(aft).toBeLessThan(-10);
  });

  it('shortens sail as its kind did: topsails first, then bonnets off, then down to the fore course', () => {
    const plans = sailPlans(galleon);
    expect(plans).toHaveLength(4);
    expect(plans[0].every((share) => share === 1)).toBe(true);
    expect(plans[1][2]).toBe(0); // fore topsail struck
    expect(plans[1][4]).toBe(0); // main topsail struck
    expect(plans[3].filter((share) => share > 0)).toHaveLength(1);
    expect(plans[3][FORE_COURSE]).toBeGreaterThan(0);
    // In a full gale on the quarter it is under reduced canvas and still going well.
    const gale = sail(40, 140);
    expect(gale.onCourse).toBe(true);
    expect(gale.reef).toBeGreaterThanOrEqual(1);
    expect(new SailHandler(galleon).levels).toBe(4);
  });
});
