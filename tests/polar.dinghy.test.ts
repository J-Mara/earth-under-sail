/**
 * Performance check for the lateen dinghy.
 *
 * HONESTY NOTE: there is no published polar diagram for this class of boat.
 * The expectations below come from general, well-established figures:
 *   - Displacement "hull speed" for a 3.9 m waterline is about 4.8 knots;
 *     going upwind the boat should sit near or a little under it in a breeze.
 *   - These boats plane on a reach from roughly 15 knots of wind, and are
 *     commonly reported at 8 to 11 knots in 20 to 25 knots of wind.
 *   - A lateen rig is not close-winded: it tacks through roughly 90 to 100
 *     degrees, so its best course to windward is 45 to 50 degrees off the wind.
 *   - In light to moderate wind a small dinghy reaches at somewhat under
 *     half the wind speed.
 * They are sanity bounds, not measurements. If better reference data turns
 * up (for example GPS tracks from a real boat), tighten these.
 */
import { describe, expect, it } from 'vitest';
import { dinghy } from '../src/sim/boat/boats/dinghy';
import { bestUpwind, steadyState } from '../src/sim/boat/polar';
import { DEG, KNOT } from '../src/sim/units';

const speedKn = (windKn: number, angleDeg: number) => {
  const r = steadyState(dinghy, windKn * KNOT, angleDeg * DEG);
  expect(r.onCourse, `holds ${angleDeg} degrees in ${windKn} kn`).toBe(true);
  return r.speed / KNOT;
};

describe('lateen dinghy performance', () => {
  it('reaches at somewhat under half the wind speed in light and moderate air', () => {
    expect(speedKn(6, 90)).toBeGreaterThan(2.4);
    expect(speedKn(6, 90)).toBeLessThan(3.6);
    expect(speedKn(10, 90)).toBeGreaterThan(4.0);
    expect(speedKn(10, 90)).toBeLessThan(5.4);
  });

  it('goes to windward best at 45 to 50 degrees off the wind', () => {
    for (const windKn of [6, 10]) {
      const up = bestUpwind(dinghy, windKn * KNOT);
      expect(up.twa / DEG).toBeGreaterThanOrEqual(43);
      expect(up.twa / DEG).toBeLessThanOrEqual(52);
      expect(up.vmg / KNOT).toBeGreaterThan(windKn * 0.18);
    }
  });

  it('stays near hull speed upwind however hard it blows', () => {
    for (const windKn of [15, 20, 25]) {
      expect(speedKn(windKn, 50)).toBeGreaterThan(4.3);
      expect(speedKn(windKn, 50)).toBeLessThan(6.0);
    }
  });

  it('planes on a reach in a strong breeze', () => {
    expect(speedKn(20, 90)).toBeGreaterThan(7.5);
    expect(speedKn(20, 90)).toBeLessThan(10);
    expect(speedKn(25, 110)).toBeGreaterThan(9);
    expect(speedKn(25, 110)).toBeLessThan(13);
  });

  it('runs downwind slower than it reaches', () => {
    for (const windKn of [6, 10, 15, 20]) {
      const run = speedKn(windKn, 180);
      expect(run).toBeLessThan(speedKn(windKn, 100));
      expect(run).toBeGreaterThan(windKn * 0.28);
      expect(run).toBeLessThan(windKn * 0.42);
    }
  });

  it('is sailed nearly flat until overpowered', () => {
    expect(Math.abs(steadyState(dinghy, 10 * KNOT, 60 * DEG).heel) / DEG).toBeLessThan(3);
    expect(Math.abs(steadyState(dinghy, 25 * KNOT, 60 * DEG).heel) / DEG).toBeLessThan(15);
  });

  it('carries a little weather helm when close-hauled', () => {
    // Sailing with the wind on the port side, weather helm means holding the rudder to starboard (positive).
    const r = steadyState(dinghy, 15 * KNOT, 50 * DEG);
    expect(r.rudder / DEG).toBeGreaterThan(-1);
    expect(r.rudder / DEG).toBeLessThan(6);
  });
});
