/**
 * Rowing: oars, the people who pull them, and the mast that comes down.
 *
 * Each of the limits on rowing can be switched off (RowingRules), so each
 * is tested both ways: that it bites when on, and is gone when off.
 */
import { describe, expect, it } from 'vitest';
import { validate } from '../src/app/persistence';
import { Autopilot, HeadingHold } from '../src/sim/boat/autopilot';
import { longship } from '../src/sim/boat/boats/longship';
import { sloop } from '../src/sim/boat/boats/sloop';
import { oarGrip, rowingLimit, stepBoat } from '../src/sim/boat/dynamics';
import { ALL_ROWING_RULES, DEFAULT_ROWING_RULES, createControls, createState, createTelemetry, type RowingRules } from '../src/sim/boat/types';
import { ManualEnvironment } from '../src/sim/env/manual';
import { vecFrom } from '../src/sim/env/types';
import { DEG, KNOT, wrapPi } from '../src/sim/units';
import { World } from '../src/sim/world';

const oars = longship.oars!;
const STEADY = oars.steadyPower / oars.sprintPower;
const CALM = { heave: 0, slopeX: 0, slopeY: 0, addedResistance: 0, orbitX: 0, orbitY: 0, chop: 0, breakerDepth: 0, breakerX: 0, breakerY: 0 };

interface RowOptions {
  effort: number;
  seconds: number;
  windKn?: number;
  /** Heading, degrees. The wind is from the north, so 0 is rowing dead into it. */
  heading?: number;
  sailUp?: boolean;
  mastUp?: boolean;
  chop?: number;
  rules?: Partial<RowingRules>;
  /** Called every simulated second with the time, to change the effort part-way. */
  script?: (t: number) => number | undefined;
}

/** Row the longship on a steady heading and report how it went. */
function row(o: RowOptions) {
  const s = createState(longship, 0, 0, (o.heading ?? 0) * DEG);
  const controls = createControls(longship);
  controls.hoist.fill(o.sailUp ? 1 : 0);
  controls.mast = o.mastUp === false ? 0 : 1;
  controls.oars = o.effort;
  const tel = createTelemetry(longship);
  const helm = new HeadingHold(longship);
  const wind = vecFrom((o.windKn ?? 0) * KNOT, 0);
  const sea = { ...CALM, chop: o.chop ?? 0 };
  const rules = { ...ALL_ROWING_RULES, ...o.rules };
  const dt = 0.02;
  let spentAt = -1;
  let fastest = 0;
  for (let i = 0; i < o.seconds / dt; i++) {
    const t = i * dt;
    if (o.script && i % 50 === 0) controls.oars = o.script(t) ?? controls.oars;
    controls.rudder = helm.update(s, (o.heading ?? 0) * DEG, dt);
    stepBoat(longship, s, controls, wind, null, dt, tel, sea, null, 1, rules);
    if (spentAt < 0 && s.stamina <= 0.001) spentAt = t;
    fastest = Math.max(fastest, tel.speed);
  }
  return { s, tel, knots: tel.speed / KNOT, fastest: fastest / KNOT, spentAt };
}

/**
 * How fast do sixty people row a 25 tonne longship? The evidence is thin and
 * does not agree with itself, so the answer here is a judgement, made on
 * 2026-12-02: the ship is rowed by a trained crew, at the speeds such crews are
 * credited with, not the lower ones volunteer crews have been timed at.
 *
 * Timed aboard reconstructions, all with volunteer crews (Viking Ship
 * Museum, Roskilde, unless noted):
 *   - This very ship as reconstructed (60 oars, 25 t): 2.5 kn on average;
 *     4.2 kn at best, or 4.7 for two minutes; all sixty oars could not be
 *     kept going for long. Into 10 m/s of wind for ten minutes: about 2.0 kn
 *     with the mast down and 1.1 with it up.
 *   - The museum's small warship (26 oars): 3.5 to 4 kn over a distance,
 *     5 to 6 kn in a sprint.
 *   - Its small coaster (6 oars): 2 kn over a distance, 3.2 at best.
 *   - A reconstructed Greek trireme (170 oars, a far more refined rowing
 *     machine): 30 miles at up to 6 kn, and over 8 in a sprint (Trireme Trust).
 * Said of such ships, but not timed:
 *   - "5 kn under oars" for a 24 m French-built replica of the Gokstad ship
 *     (French Wikipedia; no crew, duration or conditions are given).
 *   - 5 to 6 kn under oars for the largest ships (R. Hall, The World of the
 *     Vikings, 2007, as cited by Wikipedia's "Viking ships").
 *   - From further reading for this project, not traced to a source: 3 to 5 kn
 *     sustained, and 5 to 6 kn thought possible for a trained crew.
 * Nothing found gives a speed over about 4 kn timed over an hour aboard a
 * Viking reconstruction.
 *
 * What is modelled: each rower puts 85 W into the oar for as long as they
 * like and 200 W for a couple of minutes, and six tenths of it drives the
 * ship (`oars.efficiency`). That gives 4.2 kn at an easy stroke, 5.0 at the
 * steady one, 5.8 for five minutes and 6.5 flat out. With `efficiency` at
 * 0.35 the same crew make 3.5, 4.2, 4.9 and 5.5: the small warship's timed
 * figures, near enough. So that one number is the whole disagreement.
 */
describe('the longship under oars, against what reconstructions have done', () => {
  const easy = row({ effort: 0.6 * STEADY, seconds: 900 });
  const steady = row({ effort: STEADY, seconds: 900 });

  it('keeps up four to five and a half knots at a stroke a trained crew can hold for hours', () => {
    expect(steady.knots).toBeGreaterThan(4.2);
    expect(steady.knots).toBeLessThan(5.6);
    expect(steady.s.stamina).toBe(1);
  });

  it('paddles along at three to four and a half knots at an easy stroke', () => {
    expect(easy.knots).toBeGreaterThan(3.0);
    expect(easy.knots).toBeLessThan(4.5);
  });

  it('reaches six knots and more in a two-minute sprint, and not eight', () => {
    // From the steady stroke, flat out until they are spent.
    const r = row({ effort: STEADY, seconds: 600 + 200, script: (t) => (t < 600 ? STEADY : 1) });
    expect(r.fastest).toBeGreaterThan(5.8);
    expect(r.fastest).toBeLessThan(7.6);
    // (Two minutes at full stretch, and a little longer as they flag.)
    expect(r.spentAt - 600).toBeGreaterThan(90);
    expect(r.spentAt - 600).toBeLessThan(210);
  });

  it('is slowed by a fresh headwind, and less so with the mast down', () => {
    const down = row({ effort: STEADY, seconds: 600, windKn: 19.4, mastUp: false });
    const up = row({ effort: STEADY, seconds: 600, windKn: 19.4 });
    expect(up.knots).toBeLessThan(steady.knots - 0.4);
    expect(down.knots).toBeGreaterThan(up.knots + 0.2);
    expect(down.knots).toBeLessThan(steady.knots);
  });

  it('took the real crew most of half an hour to get the mast down, which is on offer but not the default', () => {
    expect(longship.loweringMast!.time / 60).toBeGreaterThan(20);
    expect(longship.loweringMast!.time / 60).toBeLessThan(30);
    expect(DEFAULT_ROWING_RULES.slowMast).toBe(false);
    expect(DEFAULT_ROWING_RULES.tiring && DEFAULT_ROWING_RULES.roughWater && DEFAULT_ROWING_RULES.notUnderSail).toBe(true);
  });

  it('loses a quarter of its speed in a short sea of under a metre, with over half the rowers\' work wasted', () => {
    const r = row({ effort: STEADY, seconds: 600, chop: 0.8 });
    expect(r.tel.rowing.grip).toBeLessThan(0.5);
    expect(r.knots).toBeGreaterThan(1.5);
    expect(r.knots).toBeLessThan(0.78 * steady.knots);
  });
});

describe('rowing in a calm', () => {
  const easy = row({ effort: 0.6 * STEADY, seconds: 600 });
  const steady = row({ effort: STEADY, seconds: 600 });
  const sprint = row({ effort: 1, seconds: 100 });

  it('goes faster the harder they row', () => {
    expect(steady.knots).toBeGreaterThan(easy.knots + 0.3);
    expect(sprint.fastest).toBeGreaterThan(steady.knots + 0.8);
    // Nearly two and a half times the push is nowhere near two and a half times the speed: resistance climbs steeply.
    expect(sprint.fastest).toBeLessThan(2 * steady.knots);
  });

  it('turns a fixed share of the rowers\' work into motion once it is moving', () => {
    for (const r of [easy, steady]) {
      expect(r.tel.rowing.power).toBeCloseTo(r.tel.rowing.effort * oars.sprintPower * oars.count, 6);
      // Push times speed is the power that reaches the water.
      expect(r.tel.rowing.thrust * r.tel.speed).toBeCloseTo(oars.efficiency * r.tel.rowing.power, 0);
    }
  });

  it('heaves hard from a standstill, but no harder than the oars can be pulled', () => {
    const start = row({ effort: 1, seconds: 0.5 });
    expect(start.tel.rowing.thrust).toBeCloseTo(oars.fullPull, 6);
    const gently = row({ effort: STEADY, seconds: 0.5 });
    expect(gently.tel.rowing.thrust).toBeCloseTo(STEADY * oars.fullPull, 6);
  });

  it('adds little to a ship already moving fast: the oars cannot keep up with the water', () => {
    // Sailing at eight knots with the rule against rowing under sail switched off.
    const s = createState(longship, 0, 0, 120 * DEG);
    s.u = 8 * KNOT;
    s.boom[0] = 70 * DEG;
    const controls = createControls(longship);
    controls.oars = 1;
    const tel = createTelemetry(longship);
    stepBoat(longship, s, controls, vecFrom(22 * KNOT, 0), null, 0.02, tel, CALM, null, 1, { ...ALL_ROWING_RULES, notUnderSail: false });
    expect(tel.rowing.thrust).toBeGreaterThan(0);
    // The same crew that could heave it off the beach with four hundred kilograms of push adds under half of that here.
    expect(tel.rowing.thrust).toBeLessThan(0.5 * oars.fullPull);
    expect(tel.rowing.thrust).toBeLessThan(tel.drive);
  });

  it('does nothing with the oars in', () => {
    const drifting = row({ effort: 0, seconds: 60 });
    expect(drifting.tel.rowing.thrust).toBe(0);
    expect(drifting.knots).toBeLessThan(0.05);
  });
});

describe('the rowers tire', () => {
  it('never at a steady stroke: they can keep it up for hours', () => {
    const r = row({ effort: STEADY, seconds: 3 * 3600 });
    expect(r.s.stamina).toBeCloseTo(1, 6);
    expect(r.tel.rowing.held).toBe('');
  });

  it('in a minute or two flat out, after which the steady stroke is all they have', () => {
    const r = row({ effort: 1, seconds: 600 });
    expect(r.spentAt).toBeGreaterThan(45);
    expect(r.spentAt).toBeLessThan(180);
    expect(r.tel.rowing.held).toBe('spent');
    expect(r.tel.rowing.effort).toBeCloseTo(STEADY, 2);
    // Back to the steady stroke's speed.
    expect(r.knots).toBeCloseTo(row({ effort: STEADY, seconds: 600 }).knots, 1);
  });

  it('more slowly at a hard stroke than at a sprint', () => {
    const hard = row({ effort: STEADY + 0.45 * (1 - STEADY), seconds: 900 });
    const sprint = row({ effort: 1, seconds: 900 });
    expect(hard.spentAt).toBeGreaterThan(1.5 * sprint.spentAt);
  });

  it('and get their wind back slowly: most of it in ten minutes of rest, more slowly while still rowing', () => {
    const rested = row({ effort: 1, seconds: 300 + 600, script: (t) => (t < 300 ? 1 : 0) });
    expect(rested.s.stamina).toBeGreaterThan(0.6);
    expect(rested.s.stamina).toBeLessThan(0.95);
    const paddled = row({ effort: 1, seconds: 300 + 600, script: (t) => (t < 300 ? 1 : 0.8 * STEADY) });
    expect(paddled.s.stamina).toBeLessThan(rested.s.stamina - 0.05);
    expect(paddled.s.stamina).toBeGreaterThan(0.3);
    // At the steady stroke itself, nothing comes back at any speed worth having.
    const grinding = row({ effort: 1, seconds: 300 + 600, script: (t) => (t < 300 ? 1 : STEADY) });
    expect(grinding.s.stamina).toBeLessThan(paddled.s.stamina);
  });

  it('flag before they are quite done: the last of their reserve gives less than a full sprint', () => {
    expect(rowingLimit(oars, 1)).toBe(1);
    expect(rowingLimit(oars, 0.5)).toBe(1);
    expect(rowingLimit(oars, 0.05)).toBeLessThan(1);
    expect(rowingLimit(oars, 0.05)).toBeGreaterThan(STEADY);
    expect(rowingLimit(oars, 0)).toBeCloseTo(STEADY, 9);
  });

  it('unless tiring is switched off, when they sprint for ever', () => {
    const r = row({ effort: 1, seconds: 1800, rules: { tiring: false } });
    expect(r.s.stamina).toBe(1);
    expect(r.tel.rowing.effort).toBe(1);
    expect(r.knots).toBeGreaterThan(row({ effort: STEADY, seconds: 600 }).knots + 1);
  });
});

describe('rowing in rough water', () => {
  it('is unhampered in a ripple, hard work in a chop, and impossible in a sea', () => {
    expect(oarGrip(oars, 0)).toBe(1);
    expect(oarGrip(oars, oars.calmSea)).toBe(1);
    const middling = oarGrip(oars, 0.5 * (oars.calmSea + oars.roughSea));
    expect(middling).toBeGreaterThan(0.3);
    expect(middling).toBeLessThan(0.7);
    expect(oarGrip(oars, oars.roughSea)).toBe(0);
    expect(oarGrip(oars, 4)).toBe(0);
  });

  it('slows the ship, and stops the oars altogether when it is rough enough', () => {
    const flat = row({ effort: STEADY, seconds: 400 });
    const choppy = row({ effort: STEADY, seconds: 400, chop: 0.5 * (oars.calmSea + oars.roughSea) });
    const rough = row({ effort: STEADY, seconds: 400, chop: oars.roughSea + 0.2 });
    expect(choppy.knots).toBeLessThan(flat.knots - 0.4);
    expect(choppy.knots).toBeGreaterThan(0.7);
    expect(rough.tel.rowing.thrust).toBe(0);
    expect(rough.tel.rowing.held).toBe('sea');
    expect(rough.knots).toBeLessThan(0.3);
  });

  it('tires the rowers just the same, though their work is wasted', () => {
    const r = row({ effort: 1, seconds: 400, chop: oars.roughSea + 0.2 });
    expect(r.s.stamina).toBeLessThan(0.05);
  });

  it('makes no difference with that limit switched off', () => {
    const flat = row({ effort: STEADY, seconds: 400 });
    const rough = row({ effort: STEADY, seconds: 400, chop: 3, rules: { roughWater: false } });
    expect(rough.knots).toBeCloseTo(flat.knots, 3);
  });

  it('is read from the wind-driven waves, not from swell', () => {
    // A hand-set gale raises a sea; the world tells the hull how steep it is.
    const world = new World(new ManualEnvironment().setWind(22 * KNOT, 0), { spec: longship, time: Date.UTC(2026, 11, 1), heading: 90 * DEG });
    world.controls.hoist.fill(0);
    world.controls.oars = STEADY;
    for (let t = 0; t < 120; t++) world.advance(1);
    expect(world.telemetry.rowing.grip).toBeLessThan(0.6);
    world.wavesEnabled = false;
    for (let t = 0; t < 120; t++) world.advance(1);
    expect(world.telemetry.rowing.grip).toBe(1);
  });
});

describe('oars and sail', () => {
  it('cannot be used together: with the sail set the rowers sit idle', () => {
    const r = row({ effort: STEADY, seconds: 30, sailUp: true });
    expect(r.tel.rowing.held).toBe('sail');
    expect(r.tel.rowing.thrust).toBe(0);
    expect(r.tel.rowing.effort).toBe(0);
    // And idle rowers do not tire.
    expect(row({ effort: 1, seconds: 300, sailUp: true }).s.stamina).toBe(1);
  });

  it('unless that limit is switched off', () => {
    const r = row({ effort: STEADY, seconds: 30, sailUp: true, rules: { notUnderSail: false } });
    expect(r.tel.rowing.held).toBe('');
    expect(r.tel.rowing.thrust).toBeGreaterThan(100);
  });

  it('mean nothing to a boat without oars', () => {
    const s = createState(sloop, 0, 0, 90 * DEG);
    const controls = createControls(sloop);
    controls.oars = 1;
    const tel = createTelemetry(sloop);
    for (let i = 0; i < 500; i++) stepBoat(sloop, s, controls, vecFrom(0, 0), null, 0.01, tel);
    expect(tel.rowing.thrust).toBe(0);
    expect(tel.speed).toBeLessThan(0.01);
    expect(s.stamina).toBe(1);
  });
});

describe('a mast that comes down', () => {
  it('leaves less for a headwind to push against: the ship rows faster into it', () => {
    const up = row({ effort: STEADY, seconds: 600, windKn: 20 });
    const down = row({ effort: STEADY, seconds: 600, windKn: 20, mastUp: false });
    expect(down.knots).toBeGreaterThan(up.knots + 0.1);
    // With no wind there is only the breeze of its own motion to spare, which is next to nothing.
    expect(row({ effort: STEADY, seconds: 600, mastUp: false }).knots - row({ effort: STEADY, seconds: 600 }).knots).toBeLessThan(0.05);
  });

  it('carries no sail: nothing can be set until it is standing again', () => {
    // Sail "hoisted" on a mast lying on the deck, with a fair wind: the ship only drifts.
    const lying = row({ effort: 0, seconds: 120, windKn: 15, heading: 180, sailUp: true, mastUp: false });
    const standing = row({ effort: 0, seconds: 120, windKn: 15, heading: 180, sailUp: true });
    expect(lying.tel.drive).toBe(0);
    expect(standing.tel.drive).toBeGreaterThan(500);
    expect(standing.knots).toBeGreaterThan(lying.knots + 2);
    // And since no sail is set, the rowers may row.
    expect(row({ effort: STEADY, seconds: 30, sailUp: true, mastUp: false }).tel.rowing.held).toBe('');
  });
});

describe('steering a rowed ship', () => {
  it('can be pointed straight into the wind: the autopilot does not treat it as being caught in irons', () => {
    const s = createState(longship, 0, 0, 40 * DEG);
    const controls = createControls(longship);
    controls.hoist.fill(0);
    controls.oars = STEADY;
    const tel = createTelemetry(longship);
    const crew = new Autopilot(longship);
    const wind = vecFrom(12 * KNOT, 0);
    for (let i = 0; i < 300 / 0.02; i++) {
      crew.update(longship, s, wind, null, 0, controls, 0.02);
      stepBoat(longship, s, controls, wind, null, 0.02, tel);
      expect(crew.inIrons).toBe(false);
    }
    expect(Math.abs(wrapPi(s.heading)) / DEG).toBeLessThan(3);
    // Four knots dead to windward in a moderate breeze: twice what it makes good under sail.
    expect(tel.vmg / KNOT).toBeGreaterThan(3);
  });
});

describe('saved voyages from before there were oars', () => {
  it('load with the oars in, the mast up and a fresh crew', () => {
    const s = createState(longship, 0.6, -0.7, 1);
    const old = {
      version: 1, savedAt: 1, time: 2, mode: 'manual', manualWind: { speedKn: 10, fromDeg: 0 }, boat: longship.name,
      state: { ...s, stamina: undefined },
      controls: { rudder: 0, sheet: [0.5], hoist: [1], back: [0] },
      autoTrim: true, heldHeading: null, gusts: true, waves: true,
    };
    const loaded = validate(JSON.parse(JSON.stringify(old)), longship)!;
    expect(loaded).not.toBeNull();
    expect(loaded.controls.oars).toBe(0);
    expect(loaded.controls.mast).toBe(1);
    expect(loaded.state.stamina).toBe(1);
    expect(loaded.rowing).toBeUndefined();
  });
});
