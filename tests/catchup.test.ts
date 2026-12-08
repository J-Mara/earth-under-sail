import { describe, expect, it } from 'vitest';
import { validate, type SavedVoyage } from '../src/app/persistence';
import { HeadingHold, bestSheets } from '../src/sim/boat/autopilot';
import { dinghy } from '../src/sim/boat/boats/dinghy';
import { createControls, createState } from '../src/sim/boat/types';
import { advanceTowards } from '../src/sim/catchUp';
import { ManualEnvironment } from '../src/sim/env/manual';
import { geodesicInverse } from '../src/sim/geo/geodesy';
import { DEG, HOUR_MS, KNOT } from '../src/sim/units';
import { World } from '../src/sim/world';

const START = Date.UTC(2026, 10, 30, 22, 0, 0);

/** A boat on autopilot: holding 090 with the sails trimmed for it. */
function voyage(): World {
  const world = new World(new ManualEnvironment().setWind(10 * KNOT, 0), { lat: 35 * DEG, lon: -40 * DEG, heading: 90 * DEG, time: START });
  world.state.u = 1.5;
  const helm = new HeadingHold();
  let trim = 0;
  world.pilot = (w, dt) => {
    w.controls.rudder = helm.update(w.state, 90 * DEG, dt);
    if ((trim += dt) >= 0.1 && w.conditions) {
      trim = 0;
      bestSheets(w.spec, w.state, w.conditions.wind, w.conditions.current, w.controls.sheet);
    }
  };
  return world;
}

describe('advanceTowards', () => {
  it('sails through an hour away and arrives where an hour of sailing would', () => {
    const world = voyage();
    const start = { lat: world.state.lat, lon: world.state.lon };
    const target = START + HOUR_MS;
    let calls = 0;
    while (advanceTowards(world, target, () => true, 20) !== 'done') calls++;
    expect(calls).toBeGreaterThan(0); // took more than one time slice
    expect(Math.abs(world.time - target)).toBeLessThan(30);

    const made = geodesicInverse(start, world.state);
    // About 4.5 knots for an hour, heading east.
    expect(made.distance / 1852).toBeGreaterThan(3.5);
    expect(made.distance / 1852).toBeLessThan(5.5);
    expect(made.initialBearing / DEG).toBeGreaterThan(85);
    expect(made.initialBearing / DEG).toBeLessThan(95);
  }, 30_000);

  it('gives the same voyage as sailing it frame by frame', () => {
    const fast = voyage();
    const slow = voyage();
    const target = START + 10 * 60_000;
    while (advanceTowards(fast, target, () => true, 50) !== 'done');
    for (let i = 0; i < 10 * 60 * 60; i++) slow.advance(1 / 60);
    expect(geodesicInverse(fast.state, slow.state).distance).toBeLessThan(1);
    expect(fast.state.heading).toBeCloseTo(slow.state.heading, 2);
  });

  it('waits, without moving, when conditions for the next stretch are not loaded', () => {
    const world = voyage();
    const before = { ...world.state };
    expect(advanceTowards(world, START + HOUR_MS, () => false, 20)).toBe('waiting');
    expect(world.time).toBe(START);
    expect(world.state.lat).toBe(before.lat);
    // Loaded up to five minutes ahead only: sails that far, then waits.
    const loadedUntil = START + 5 * 60_000;
    let progress;
    while ((progress = advanceTowards(world, START + HOUR_MS, (t) => t <= loadedUntil, 50)) === 'working');
    expect(progress).toBe('waiting');
    expect(world.time).toBeGreaterThan(loadedUntil - 6000);
    expect(world.time).toBeLessThanOrEqual(loadedUntil);
  });

  it('hands back control when its time budget runs out', () => {
    const world = voyage();
    let fakeNow = 0;
    const clock = () => (fakeNow += 30); // every look at the clock costs 30 ms
    expect(advanceTowards(world, START + HOUR_MS, () => true, 20, clock)).toBe('working');
    expect(world.time).toBeGreaterThan(START);
    expect(world.time).toBeLessThan(START + 10_000);
  });

  it('does nothing when already up to date', () => {
    const world = voyage();
    expect(advanceTowards(world, START, () => true, 20)).toBe('done');
    expect(world.time).toBe(START);
  });
});

describe('saved voyage validation', () => {
  const good = (): SavedVoyage => ({
    version: 1,
    savedAt: START,
    time: START,
    mode: 'live',
    manualWind: { speedKn: 10, fromDeg: 0 },
    boat: dinghy.name,
    state: createState(dinghy, 35 * DEG, -40 * DEG, 1),
    controls: createControls(dinghy),
    autoTrim: true,
    heldHeading: 1.2,
    gusts: true,
    waves: false,
  });
  // Round-trip through JSON, as a real save is.
  const stored = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;

  it('accepts a good save', () => {
    expect(validate(stored(good()), dinghy)).not.toBeNull();
    expect(validate(stored({ ...good(), heldHeading: null }), dinghy)).not.toBeNull();
  });

  it('rejects anything damaged, outdated or for another boat', () => {
    expect(validate(null, dinghy)).toBeNull();
    expect(validate('hello', dinghy)).toBeNull();
    expect(validate(stored({ ...good(), version: 2 }), dinghy)).toBeNull();
    expect(validate(stored({ ...good(), boat: 'Tall ship' }), dinghy)).toBeNull();
    expect(validate(stored({ ...good(), mode: 'dream' }), dinghy)).toBeNull();
    expect(validate(stored({ ...good(), state: { ...good().state, lat: 4 } }), dinghy)).toBeNull();
    // NaN does not survive JSON (it becomes null), which must also be caught.
    expect(validate(stored({ ...good(), state: { ...good().state, heading: NaN } }), dinghy)).toBeNull();
    expect(validate(stored({ ...good(), state: { ...good().state, boom: [] } }), dinghy)).toBeNull();
    expect(validate(stored({ ...good(), controls: { rudder: 0, sheet: [0.5, 0.5], hoist: [1] } }), dinghy)).toBeNull();
    const missing = stored(good()) as Record<string, unknown>;
    delete missing.autoTrim;
    expect(validate(missing, dinghy)).toBeNull();
  });
});
