/**
 * Performance check for the cruising catamaran.
 *
 * What it is measured against:
 *  - The builder's own speed diagram for the Lagoon 380 (December 2002,
 *    marked non-contractual: a calculated, flat-water, light-ship figure).
 *    Read off the graph: on a beam reach about 6, 8, 10 and 11 knots in 10,
 *    15, 20 and 25 knots of true wind; at 50 degrees to the wind about 3.5,
 *    4.5, 6 and 6 knots. Owners and reviewers report rather less: 6 to 9
 *    knots in a good breeze, about 7 on passage, and 55 to 60 degrees off
 *    the true wind when beating. So the diagram is treated as a ceiling and
 *    the boat is expected to come in a little under it.
 *  - The builder's reefing table in the owner's manual: full sail up to 20
 *    knots of apparent wind close-hauled (23 reaching), then a reef.
 *  - What is known of every catamaran with stub keels: it stands up almost
 *    straight, makes a lot of leeway, and is no match for a keelboat to
 *    windward but leaves it behind on a reach.
 * Only a handful of figures from the diagram are quoted here, as targets.
 */
import { describe, expect, it } from 'vitest';
import { catamaran } from '../src/sim/boat/boats/catamaran';
import { rightingArm } from '../src/sim/boat/dynamics';
import { sloop } from '../src/sim/boat/boats/sloop';
import { bestUpwind, steadyState } from '../src/sim/boat/polar';
import { DEG, KNOT } from '../src/sim/units';

const sail = (windKn: number, angleDeg: number, spinnaker = false) => {
  const r = steadyState(catamaran, windKn * KNOT, angleDeg * DEG, { spinnaker });
  expect(r.onCourse, `holds ${angleDeg} degrees in ${windKn} kn`).toBe(true);
  return r;
};
const speedKn = (windKn: number, angleDeg: number, spinnaker = false) => sail(windKn, angleDeg, spinnaker).speed / KNOT;

describe('cruising catamaran performance', () => {
  it('reaches at up to the builder\'s figures, and not far short of them', () => {
    const ceiling: [windKn: number, knots: number][] = [[10, 6.0], [15, 7.8], [20, 10.2]];
    for (const [wind, knots] of ceiling) {
      const speed = speedKn(wind, 90);
      expect(speed, `beam reach in ${wind} kn`).toBeLessThan(knots + 0.3);
      expect(speed, `beam reach in ${wind} kn`).toBeGreaterThan(0.82 * knots);
    }
  });

  it('is slow and wide-angled to windward: best at 46 to 60 degrees off the wind, with a lot of leeway', () => {
    for (const wind of [10, 15]) {
      const best = bestUpwind(catamaran, wind * KNOT);
      expect(best.twa / DEG).toBeGreaterThanOrEqual(46);
      expect(best.twa / DEG).toBeLessThanOrEqual(60);
      // Stub keels have to be dragged along at an angle before they grip.
      expect(Math.abs(best.leeway) / DEG).toBeGreaterThan(5);
      expect(Math.abs(best.leeway) / DEG).toBeLessThan(13);
    }
    expect(speedKn(10, 50)).toBeGreaterThan(3.0);
    expect(speedKn(10, 50)).toBeLessThan(4.4);
    expect(speedKn(15, 50)).toBeGreaterThan(4.2);
    expect(speedKn(15, 50)).toBeLessThan(6.0);
  });

  it('stands up nearly straight', () => {
    for (const [wind, angle] of [[10, 60], [15, 50], [20, 90], [25, 60]]) {
      expect(Math.abs(sail(wind, angle).heel) / DEG, `${wind} kn at ${angle}`).toBeLessThan(5);
    }
  });

  it('beats the sloop on a reach in a breeze, and loses to it to windward', () => {
    const yacht = (wind: number, angle: number) => steadyState(sloop, wind * KNOT, angle * DEG).speed / KNOT;
    expect(speedKn(15, 90)).toBeGreaterThan(yacht(15, 90) + 0.4);
    expect(speedKn(20, 100)).toBeGreaterThan(yacht(20, 100) + 1);
    for (const wind of [10, 15]) {
      expect(bestUpwind(catamaran, wind * KNOT).vmg).toBeLessThan(bestUpwind(sloop, wind * KNOT).vmg - 0.4 * KNOT);
    }
  });

  it('is quicker off the wind with the gennaker set', () => {
    expect(speedKn(10, 135, true)).toBeGreaterThan(speedKn(10, 135) + 0.4);
    expect(speedKn(15, 135, true)).toBeLessThan(8.3 + 0.3); // the builder's figure, as a ceiling
  });

  it('is reefed by the wind across the deck, as the builder\'s table says: full sail to about 20 knots close-hauled', () => {
    // Close-hauled in 12 knots of true wind the apparent wind is about 16: full sail.
    expect(sail(12, 55).reef).toBe(0);
    // In 20 knots true it is about 25: a reef, perhaps two.
    expect(sail(20, 55).reef).toBeGreaterThanOrEqual(1);
    // In a gale, right down.
    expect(sail(35, 60).reef).toBeGreaterThanOrEqual(2);
  });

  it('gets its stability from width: stiff at once, and at its most with the windward hull lifting, long before a keelboat', () => {
    const at = (deg: number) => rightingArm(catamaran, deg * DEG);
    expect(at(2)).toBeGreaterThan(0.35);
    let most = 0, mostAt = 0;
    for (let deg = 1; deg <= 80; deg++) if (at(deg) > most) [most, mostAt] = [at(deg), deg];
    // Nearly half the 4.5 m between the hulls.
    expect(most).toBeGreaterThan(1.6);
    expect(most).toBeLessThan(2.25);
    expect(mostAt).toBeGreaterThan(8);
    expect(mostAt).toBeLessThan(28);
    expect(at(50)).toBeLessThan(0.8 * most);
    // Still something on its side: boats here cannot capsize.
    expect(at(84)).toBeGreaterThan(0);
  });
});
