/**
 * Handling the sails: reefing, the crew who decide when to, and the ways
 * sails get in each other's way.
 */
import { describe, expect, it } from 'vitest';
import { bestSheets, sailDemand } from '../src/sim/boat/autopilot';
import { dinghy } from '../src/sim/boat/boats/dinghy';
import { sloop } from '../src/sim/boat/boats/sloop';
import { boomStop, stepBoat } from '../src/sim/boat/dynamics';
import { steadyState } from '../src/sim/boat/polar';
import { REEF_STEPS, SailHandler, reefsIn, sailPlans } from '../src/sim/boat/sailHandling';
import { createControls, createState, createTelemetry, sailAsSet } from '../src/sim/boat/types';
import { vecFrom } from '../src/sim/env/types';
import { DEG, KNOT } from '../src/sim/units';

const MAIN = 0, GENOA = 1, SPINNAKER = 2;

describe('a reefed sail', () => {
  const set = { area: 0, ceHeight: 0, ceArm: 0, foot: 0 };
  const main = sloop.sails[MAIN];

  it('is the whole sail when fully hoisted', () => {
    sailAsSet(main, 1, set);
    expect(set.area).toBeCloseTo(main.area, 9);
    expect(set.ceHeight).toBeCloseTo(main.ceHeight, 9);
    expect(set.ceArm).toBeCloseTo(main.ceArm, 9);
  });

  it('is smaller, lower and closer to the mast, so it heels the boat much less than its area alone suggests', () => {
    sailAsSet(main, 0.5, set);
    expect(set.area).toBeCloseTo(main.area / 2, 6);
    expect(set.ceHeight).toBeLessThan(main.ceHeight);
    expect(set.ceHeight).toBeGreaterThan(main.tackHeight!);
    expect(set.ceArm).toBeLessThan(main.ceArm);
    // Heeling moment goes with area times height: half the area gives well under half the moment.
    expect((set.area * set.ceHeight) / (main.area * main.ceHeight)).toBeLessThan(0.45);
  });

  it('costs little or no speed in a breeze: a big sail half flapping drives no better than a small one drawing', () => {
    const full = steadyState(sloop, 22 * KNOT, 60 * DEG, { noReef: true });
    const reefed = steadyState(sloop, 22 * KNOT, 60 * DEG);
    expect(reefed.reef).toBeGreaterThan(0);
    expect(reefed.speed).toBeGreaterThan(full.speed - 0.4 * KNOT);
    expect(Math.abs(reefed.heel) / DEG).toBeLessThan(28);
  });
});

describe('the crew who handle the sails', () => {
  it('have a ladder of sail plans from everything set down to storm canvas', () => {
    const plans = sailPlans(sloop);
    expect(plans.length).toBe(REEF_STEPS.length);
    expect(plans[0]).toEqual([1, 1, 0]); // the spinnaker is not a working sail
    for (let i = 1; i < plans.length; i++) expect(plans[i][MAIN]).toBeLessThan(plans[i - 1][MAIN]);
  });

  it('have nothing to decide on a boat whose sail cannot be reefed', () => {
    expect(reefsIn(dinghy.sails[0])).toBe(0);
    expect(sailPlans(dinghy)).toEqual([[1]]);
    expect(new SailHandler(dinghy).levels).toBe(1);
  });

  it('carry full sail in a moderate breeze and reef progressively as it blows harder', () => {
    const reefs = [8, 14, 22, 30, 40].map((kn) => steadyState(sloop, kn * KNOT, 50 * DEG).reef);
    expect(reefs[0]).toBe(0);
    expect(reefs[4]).toBe(REEF_STEPS.length - 1);
    for (let i = 1; i < reefs.length; i++) expect(reefs[i]).toBeGreaterThanOrEqual(reefs[i - 1]);
    // The first reef goes in at about 18 knots of wind across the deck, as cruising sailors are taught:
    // close-hauled that is 13 to 15 knots of true wind.
    expect(reefs[1]).toBeLessThanOrEqual(1);
    expect(reefs[2]).toBeGreaterThanOrEqual(1);
  });

  it('keep the boat near its working angle of heel instead of letting it lie over', () => {
    for (const kn of [20, 30, 40]) {
      const r = steadyState(sloop, kn * KNOT, 50 * DEG);
      expect(r.onCourse).toBe(true);
      expect(Math.abs(r.heel) / DEG).toBeLessThan(28);
      // "More than five to seven degrees of rudder means too much sail."
      expect(Math.abs(r.rudder) / DEG).toBeLessThan(8);
    }
  });

  /** Sail a steady course with the crew in charge of the sails, changing the wind part-way. */
  function passage(windsKn: number[], twaDeg: number, secondsEach: number) {
    const s = createState(sloop, 0, 0, twaDeg * DEG);
    s.u = 2;
    const controls = createControls(sloop);
    const tel = createTelemetry(sloop);
    const crew = new SailHandler(sloop);
    const sailing = { twa: 0, awa: 0, aws: 0, helmOverloaded: false };
    const levels: number[] = [];
    const spinnaker: boolean[] = [];
    const said: string[] = [];
    const dt = 1 / 100;
    for (const kn of windsKn) {
      const wind = vecFrom(kn * KNOT, 0);
      for (let i = 0; i < secondsEach / dt; i++) {
        if (i % 10 === 0) bestSheets(sloop, s, wind, null, controls.sheet, controls.hoist);
        // Hold the course with a simple proportional helm.
        controls.rudder = Math.max(-0.4, Math.min(0.4, 2.5 * Math.atan2(Math.sin(twaDeg * DEG - s.heading), Math.cos(twaDeg * DEG - s.heading)) - 1.5 * s.r));
        Object.assign(sailing, { twa: tel.twa, awa: tel.awa, aws: tel.aws });
        const before = crew.reason;
        crew.update(sloop, s, wind, null, sailing, dt);
        if (crew.reason !== before) said.push(crew.reason);
        crew.plan(controls.hoist);
        stepBoat(sloop, s, controls, wind, null, dt, tel);
      }
      levels.push(crew.level);
      spinnaker.push(crew.spinnaker);
    }
    return { levels, spinnaker, said };
  }

  it('shake the reefs out again when the wind eases, after waiting to be sure', () => {
    const { levels, said } = passage([10, 28, 10], 55, 240);
    expect(levels[0]).toBe(0);
    expect(levels[1]).toBeGreaterThanOrEqual(2);
    expect(levels[2]).toBe(0);
    expect(said.some((line) => line.startsWith('Sail shortened'))).toBe(true);
    expect(said[said.length - 1]).toMatch(/full sail again/);
  });

  it('set the spinnaker with a light wind well aft, and take it in when the wind draws ahead', () => {
    const run = passage([9], 150, 120);
    expect(run.spinnaker[0]).toBe(true);
    expect(run.said[0]).toMatch(/Spinnaker set/);
    const hoist: number[] = [];
    const crew = new SailHandler(sloop);
    crew.spinnaker = true;
    crew.plan(hoist);
    expect(hoist[SPINNAKER]).toBe(1);
    expect(hoist[GENOA]).toBe(0); // the headsail comes down out of its wind shadow
    // Close reaching, a spinnaker only flaps: the crew would never set one, and strike one that is up.
    expect(passage([9], 60, 120).spinnaker[0]).toBe(false);
  });

  it('do not set a spinnaker in a strong breeze', () => {
    expect(passage([24], 150, 120).spinnaker[0]).toBe(false);
  });

  it('measure how hard pressed the boat is: comfortable in a light breeze, well over what it can carry in a gale', () => {
    const s = createState(sloop, 0, 0, 50 * DEG);
    s.u = 3;
    const full = [1, 1, 0];
    const light = sailDemand(sloop, s, vecFrom(8 * KNOT, 0), null, full);
    const gale = sailDemand(sloop, s, vecFrom(35 * KNOT, 0), null, full);
    expect(light).toBeLessThan(0.8);
    expect(gale).toBeGreaterThan(3);
    // Deep-reefed, the same gale is far nearer to what it can stand up to.
    expect(sailDemand(sloop, s, vecFrom(35 * KNOT, 0), null, [0.33, 0.33, 0])).toBeLessThan(0.45 * gale);
  });
});

describe('sails in each other\'s way', () => {
  it('stops the boom against a genoa sheeted in on the same side', () => {
    const hoist = [1, 1, 0];
    // Genoa hard in on the starboard side: its after corner is well behind the mast, a metre or so out.
    const tight = boomStop(sloop, MAIN, [0, 11 * DEG, 0], hoist);
    expect(tight / DEG).toBeGreaterThan(20);
    expect(tight / DEG).toBeLessThan(40);
    // Ease the genoa and the boom can go further; ease it right off and it is clear altogether.
    const eased = boomStop(sloop, MAIN, [0, 30 * DEG, 0], hoist);
    expect(eased).toBeGreaterThan(tight);
    expect(boomStop(sloop, MAIN, [0, 70 * DEG, 0], hoist)).toBe(sloop.sails[MAIN].maxBoom);
  });

  it('does not stop it when the genoa is on the other side, or lowered', () => {
    expect(boomStop(sloop, MAIN, [20 * DEG, -11 * DEG, 0], [1, 1, 0])).toBe(sloop.sails[MAIN].maxBoom);
    expect(boomStop(sloop, MAIN, [0, 11 * DEG, 0], [1, 0, 0])).toBe(sloop.sails[MAIN].maxBoom);
  });

  it('holds while sailing: the mainsail let right out never swings through a genoa that is sheeted in', () => {
    const s = createState(sloop, 0, 0, 60 * DEG);
    s.u = 3;
    const controls = createControls(sloop);
    controls.sheet[MAIN] = 1; // mainsheet let fly
    controls.sheet[GENOA] = 0; // genoa hard in
    const tel = createTelemetry(sloop);
    const wind = vecFrom(12 * KNOT, 0);
    for (let i = 0; i < 3000; i++) {
      stepBoat(sloop, s, controls, wind, null, 0.01, tel);
      // Seen from the mast, the boom is never further out than the genoa's after corner.
      const foot = sloop.sails[GENOA].foot!;
      const clewAngle = Math.atan2(foot * Math.sin(Math.abs(s.boom[GENOA])), sloop.sails[MAIN].pivotX - (sloop.sails[GENOA].pivotX - foot * Math.cos(s.boom[GENOA])));
      if (s.boom[MAIN] * s.boom[GENOA] > 0) expect(Math.abs(s.boom[MAIN])).toBeLessThanOrEqual(clewAngle + 1e-6);
    }
    expect(Math.abs(s.boom[MAIN])).toBeGreaterThan(10 * DEG);
  });

  it('is respected by the auto-trim', () => {
    const s = createState(sloop, 0, 0, 45 * DEG);
    s.u = 3;
    s.boom = [10 * DEG, 12 * DEG, 0];
    const sheets = bestSheets(sloop, s, vecFrom(30 * KNOT, 0), null, [0, 0, 0], [1, 1, 0]);
    const main = sloop.sails[MAIN];
    const genoa = sloop.sails[GENOA];
    const mainBoom = main.minBoom + sheets[MAIN] * (main.maxBoom - main.minBoom);
    const genoaBoom = genoa.minBoom + sheets[GENOA] * (genoa.maxBoom - genoa.minBoom);
    // However much wind the trim wants to spill from the mainsail, it is not eased through the genoa.
    expect(Math.min(mainBoom, 90 * DEG)).toBeGreaterThan(0);
    expect(boomStop(sloop, MAIN, [mainBoom, genoaBoom, 0], [1, 1, 0])).toBeGreaterThan(20 * DEG);
  });
});
