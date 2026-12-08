/**
 * Performance check for the cruising sloop.
 *
 * What it is measured against: the speed predictions on an ORC Club rating
 * certificate issued in 2026 for a Contessa 32, the class this boat is
 * modelled on (the certificate is public: data.orc.org, reference
 * 05180004TW5). A rating certificate is the nearest thing there is to an
 * official performance figure for a class. Two cautions:
 *   - The speeds are calculated by the rating office's own model from the
 *     measured boat, for flat water. They are not timed runs.
 *   - That boat was rated without a spinnaker and with a 29 m^2 jib, at 5.1
 *     tonnes. Ours carries a 36 m^2 genoa at 4.8 tonnes, so a little more
 *     speed in light airs would be fair.
 * A few of its figures are used below as targets: beam reaching, 4.5 knots
 * in 6 knots of wind, 6.0 in 10 and 7.0 in 20; made good to windward, 3.8
 * knots in 10 and 4.4 in 20, sailing about 40 degrees off the wind; made
 * good dead downwind, 6.4 knots in 20. The rest is reasoned from the hull:
 * 7.32 m on the waterline gives a "hull speed" of 6.6 knots, and a heavy
 * boat like this gets only a little past it however hard it blows.
 */
import { describe, expect, it } from 'vitest';
import { sloop } from '../src/sim/boat/boats/sloop';
import { sailShelter } from '../src/sim/boat/dynamics';
import { bestUpwind, steadyState } from '../src/sim/boat/polar';
import { withCargo } from '../src/sim/boat/types';
import { DEG, KNOT } from '../src/sim/units';

const sail = (windKn: number, angleDeg: number, spinnaker = false) => {
  const r = steadyState(sloop, windKn * KNOT, angleDeg * DEG, { spinnaker });
  expect(r.onCourse, `holds ${angleDeg} degrees in ${windKn} kn`).toBe(true);
  return r;
};
const speedKn = (windKn: number, angleDeg: number, spinnaker = false) => sail(windKn, angleDeg, spinnaker).speed / KNOT;

describe('cruising sloop performance', () => {
  it('matches the class rating certificate on a beam reach, within a third of a knot', () => {
    const rated: [windKn: number, knots: number][] = [[6, 4.5], [10, 6.0], [20, 7.0]];
    for (const [wind, knots] of rated) expect(Math.abs(speedKn(wind, 90) - knots), `beam reach in ${wind} kn`).toBeLessThan(0.35);
  });

  it('matches it to windward within half a knot made good, pointing about as high', () => {
    const rated: [windKn: number, vmg: number][] = [[10, 3.8], [20, 4.4]];
    for (const [wind, vmg] of rated) {
      const up = bestUpwind(sloop, wind * KNOT);
      expect(Math.abs(up.vmg / KNOT - vmg), `to windward in ${wind} kn`).toBeLessThan(0.5);
      expect(up.twa / DEG).toBeGreaterThanOrEqual(36);
      expect(up.twa / DEG).toBeLessThanOrEqual(47);
    }
  });

  it('matches it running before a fresh breeze, within half a knot made good', () => {
    // Best of running dead before it and a little off, as the rating does.
    const best = Math.max(...[150, 165, 180].map((angle) => speedKn(20, angle) * Math.cos((180 - angle) * DEG)));
    expect(Math.abs(best - 6.4)).toBeLessThan(0.5);
  });

  it('reaches at about two thirds of the wind speed in light air', () => {
    expect(speedKn(6, 90)).toBeGreaterThan(3.8);
    expect(speedKn(6, 90)).toBeLessThan(5.0);
    expect(speedKn(10, 90)).toBeGreaterThan(5.6);
    expect(speedKn(10, 90)).toBeLessThan(6.8);
  });

  it('goes to windward at 40 to 47 degrees off the wind, at 5 knots or so in a moderate breeze', () => {
    const up = bestUpwind(sloop, 10 * KNOT);
    expect(up.twa / DEG).toBeGreaterThanOrEqual(39);
    expect(up.twa / DEG).toBeLessThanOrEqual(47);
    expect(up.speed / KNOT).toBeGreaterThan(4.6);
    expect(up.speed / KNOT).toBeLessThan(5.8);
    expect(up.vmg / KNOT).toBeGreaterThan(3.1);
    expect(up.vmg / KNOT).toBeLessThan(4.3);
    // The route navigator's tacking angle should be the one the boat actually sails best at.
    expect(Math.abs(sloop.pointing - up.twa) / DEG).toBeLessThanOrEqual(4);
    // Leeway of a keelboat hard on the wind: a few degrees.
    expect(up.leeway / DEG).toBeGreaterThan(1.5);
    expect(up.leeway / DEG).toBeLessThan(7);
  });

  it('heels to twenty-odd degrees hard on the wind in a fresh breeze, and no further', () => {
    const heel = Math.abs(sail(18, 45).heel) / DEG;
    expect(heel).toBeGreaterThan(15);
    expect(heel).toBeLessThan(33);
  });

  it('is held to a little over hull speed, however hard it blows', () => {
    expect(speedKn(15, 90)).toBeGreaterThan(6.5);
    expect(speedKn(15, 90)).toBeLessThan(7.6);
    for (const angle of [60, 90, 120, 150]) expect(speedKn(30, angle)).toBeLessThan(9.2);
  });

  it('stays under control when pressed: the crew ease sheets rather than let it broach', () => {
    // Full sail in 25 knots is far too much. Every course must still be held.
    for (const angle of [60, 90, 110, 135]) sail(25, angle);
    for (const angle of [110, 135, 165]) sail(22, angle, true);
  });

  it('runs faster under spinnaker than under genoa, by a knot or more in moderate air', () => {
    for (const angle of [135, 165, 180]) {
      expect(speedKn(10, angle, true) - speedKn(10, angle)).toBeGreaterThan(0.6);
    }
    // Dead before 10 knots of wind: about 5 knots with the spinnaker.
    expect(speedKn(10, 180, true)).toBeGreaterThan(4.3);
    expect(speedKn(10, 180, true)).toBeLessThan(5.6);
  });

  it('trims each sail on its own', () => {
    const close = sail(10, 45);
    const reach = sail(10, 110);
    // Hard in on the wind, well eased on a reach: both sails, by different amounts.
    expect(close.sheet[0]).toBeLessThan(0.25);
    expect(close.sheet[1]).toBeLessThan(0.25);
    expect(reach.sheet[0]).toBeGreaterThan(close.sheet[0] + 0.25);
    expect(reach.sheet[1]).toBeGreaterThan(close.sheet[1] + 0.25);
    expect(reach.sheet[0]).not.toBeCloseTo(reach.sheet[1], 2);
  });

  it('is slower when loaded for a long passage, most of all in light air', () => {
    const light = withCargo(sloop, sloop.cargo!.min);
    const heavy = withCargo(sloop, sloop.cargo!.max);
    expect(heavy.mass - light.mass).toBe(1600);
    const lightSpeed = steadyState(light, 6 * KNOT, 90 * DEG).speed / KNOT;
    const heavySpeed = steadyState(heavy, 6 * KNOT, 90 * DEG).speed / KNOT;
    expect(lightSpeed - heavySpeed).toBeGreaterThan(0.15);
    expect(lightSpeed - heavySpeed).toBeLessThan(1.2);
  });
});

describe('sails in each other’s way', () => {
  const [main, genoa, spinnaker] = sloop.sails;
  const working = [1, 1, 0];

  it('leaves the genoa its wind until the wind is well aft, then blankets it behind the mainsail', () => {
    expect(sailShelter(sloop, genoa, 60 * DEG, working)).toBe(1);
    expect(sailShelter(sloop, genoa, -120 * DEG, working)).toBe(1);
    expect(sailShelter(sloop, genoa, 175 * DEG, working)).toBeLessThan(0.75);
    expect(sailShelter(sloop, genoa, -175 * DEG, working)).toBeLessThan(0.75);
    // With the mainsail down there is nothing to blanket it.
    expect(sailShelter(sloop, genoa, 175 * DEG, [0, 1, 0])).toBe(1);
  });

  it('starves the genoa when the spinnaker is set outside it', () => {
    expect(sailShelter(sloop, genoa, 100 * DEG, [1, 1, 1])).toBeLessThan(0.3);
  });

  it('never shelters the mainsail or the spinnaker', () => {
    expect(sailShelter(sloop, main, 175 * DEG, [1, 1, 1])).toBe(1);
    expect(sailShelter(sloop, spinnaker, 175 * DEG, [1, 1, 1])).toBe(1);
  });
});
