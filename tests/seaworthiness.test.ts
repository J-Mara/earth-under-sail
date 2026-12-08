/**
 * Rough weather: what breaking seas do to boats of different sizes.
 *
 * In flat water a light dinghy with a strong sailor is a match for a small
 * yacht, and off the wind it is the faster boat. What makes the yacht the
 * boat to be in when it blows is everything else: the yacht can reef, it has a
 * ton or two of lead under it, and the breaking crests that throw a dinghy
 * flat only make it lurch. These tests pin that down.
 */
import { describe, expect, it } from 'vitest';
import { Autopilot } from '../src/sim/boat/autopilot';
import { dinghy } from '../src/sim/boat/boats/dinghy';
import { sloop } from '../src/sim/boat/boats/sloop';
import { stepBoat } from '../src/sim/boat/dynamics';
import { SailHandler } from '../src/sim/boat/sailHandling';
import { createControls, createState, createTelemetry, type BoatSpec } from '../src/sim/boat/types';
import { GustyEnvironment } from '../src/sim/env/gusts';
import { ManualEnvironment } from '../src/sim/env/manual';
import { BREAKER_DEPTH, BREAKER_LENGTH, BREAKER_SPEED, WaveField, windSea } from '../src/sim/env/waves';
import { vecFrom } from '../src/sim/env/types';
import { DEG, GRAVITY, KNOT, wrapPi } from '../src/sim/units';
import { World } from '../src/sim/world';

/**
 * Hit a boat lying stopped with its sails down by one breaking crest.
 * @param height height of the breaking wave, m
 * @param fromDeg where it comes from: 90 is square on the beam, 0 dead ahead
 * @returns the greatest heel reached, degrees
 */
function struckBy(spec: BoatSpec, height: number, fromDeg = 90): number {
  const s = createState(spec, 0, 0, 0);
  const controls = createControls(spec);
  controls.hoist.fill(0);
  const tel = createTelemetry(spec);
  // An open-sea wave of that height: about 27 times as long as it is high.
  const waveSpeed = Math.sqrt((GRAVITY * 27 * height) / (2 * Math.PI));
  const speed = BREAKER_SPEED * waveSpeed;
  const along = Math.cos(fromDeg * DEG);
  const across = Math.sin(fromDeg * DEG);
  const sea = { heave: 0, slopeX: 0, slopeY: 0, addedResistance: 0, orbitX: 0, orbitY: 0, chop: 0, breakerDepth: BREAKER_DEPTH * height, breakerX: -speed * along, breakerY: speed * across };
  let passed = 0;
  let worst = 0;
  const dt = 1 / 120;
  for (let t = 0; t < 8; t += dt) {
    if (sea.breakerDepth > 0) {
      // The white water runs past the boat; a boat swept along with it stays in it longer.
      passed += (speed - (-s.u * along + s.v * across)) * dt;
      if (passed > BREAKER_LENGTH * height || t > 2) sea.breakerDepth = 0;
    }
    stepBoat(spec, s, controls, { east: 0, north: 0 }, null, dt, tel, sea);
    worst = Math.max(worst, Math.abs(s.heel));
  }
  // Boats cannot capsize: whatever happened, the boat is back on its feet.
  expect(Math.abs(s.heel) / DEG).toBeLessThan(10);
  return worst / DEG;
}

describe('a breaking crest', () => {
  it('knocks a boat flat when it is much higher than the boat is wide, and only shoves the boat when it is much lower', () => {
    // The sailor's rule of thumb: a breaking wave as high as the beam, taken beam-on, can knock a boat down.
    for (const spec of [dinghy, sloop]) {
      const beam = spec.hull.beam;
      expect(struckBy(spec, 0.4 * beam), `${spec.name}: a small breaker`).toBeLessThan(15);
      expect(struckBy(spec, 1.0 * beam), `${spec.name}: a breaker as high as its beam`).toBeGreaterThan(20);
      expect(struckBy(spec, 1.7 * beam), `${spec.name}: a big breaker`).toBeGreaterThan(70);
    }
  });

  it('that lays a dinghy flat barely moves a yacht', () => {
    expect(struckBy(dinghy, 2)).toBeGreaterThan(75);
    expect(struckBy(sloop, 2)).toBeLessThan(20);
  });

  it('is far less dangerous taken on the bow than on the beam', () => {
    expect(struckBy(sloop, 3.5, 20)).toBeLessThan(0.5 * struckBy(sloop, 3.5, 90));
  });

  it('never leaves a boat further over than the mast in the water', () => {
    for (const spec of [dinghy, sloop]) expect(struckBy(spec, 8)).toBeLessThan(spec.stability.maxHeel / DEG + 4);
  });
});

describe('breaking in a seaway', () => {
  /** Count the crests that break over a boat stopped in a sea, in ten minutes. */
  function breakers(sea: { height: number; period: number }, swell = false): { count: number; biggest: number } {
    const field = new WaveField();
    const train = { ...sea, fromDir: 0 };
    const conditions = { wind: vecFrom(10, 0), current: null, waves: null, windWaves: swell ? null : train, swell: swell ? train : null } as never;
    let biggest = 0;
    for (let t = 0; t < 600; t += 0.05) {
      field.advance(conditions, 0, 0, 0.05);
      biggest = Math.max(biggest, field.lastBreakerHeight);
    }
    return { count: field.breakerCount, biggest };
  }

  it('happens in a steep wind-driven sea, and more often the steeper it is', () => {
    const steep = breakers({ height: 2.5, period: 6 });
    const steeper = breakers({ height: 2.5, period: 5 });
    expect(steep.count).toBeGreaterThan(3);
    expect(steeper.count).toBeGreaterThan(steep.count);
    // The biggest are about as high as the sea is said to be, or somewhat more.
    expect(steep.biggest).toBeGreaterThan(1.5);
    expect(steep.biggest).toBeLessThan(2.5 * 1.45);
  });

  it('does not happen in a long, low swell, however high', () => {
    expect(breakers({ height: 3, period: 13 }).count).toBe(0);
    expect(breakers({ height: 3, period: 13 }, true).count).toBe(0);
  });

  it('is the same every time: a voyage meets the same breakers when it is replayed', () => {
    const a = breakers({ height: 2, period: 5.5 });
    const b = breakers({ height: 2, period: 5.5 });
    expect(b).toEqual(a);
  });

  it('is what the estimated sea for a hand-set wind does, from a fresh breeze up', () => {
    const sea = windSea(vecFrom(25 * KNOT, 0))!;
    expect(breakers(sea).count).toBeGreaterThan(5);
  });
});

describe('the water in a wave moves with it', () => {
  it('forward on the crest and back in the trough, at the wave height times its frequency', () => {
    const field = new WaveField();
    const conditions = { wind: vecFrom(0, 0), current: null, waves: null, windWaves: null, swell: { height: 2, period: 10, fromDir: Math.PI } } as never;
    const sea = { heave: 0, slopeX: 0, slopeY: 0, addedResistance: 0, orbitX: 0, orbitY: 0, chop: 0, breakerDepth: 0, breakerX: 0, breakerY: 0 };
    let onCrest = 0, inTrough = 0, highest = 0, lowest = 0;
    for (let t = 0; t < 60; t += 0.05) {
      field.advance(conditions, 0, 0, 0.05);
      // Heading north, with the swell coming from the south: running with the waves.
      field.atHull(0, 4, 1.2, 1400, 1, sea);
      if (sea.heave > highest) [highest, onCrest] = [sea.heave, sea.orbitX];
      if (sea.heave < lowest) [lowest, inTrough] = [sea.heave, sea.orbitX];
    }
    expect(onCrest).toBeGreaterThan(0.2);
    expect(inTrough).toBeLessThan(-0.2);
    // A 2 m swell of 10 s period: water speeds of roughly height / 2 x 2 pi / period = 0.6 m/s, a little more on the biggest crest.
    expect(onCrest).toBeLessThan(1.0);
  });
});

/** Sail a steady course under full autopilot (helm, trim and sail handling) in a rough sea. */
function inAGale(spec: BoatSpec, windKn: number, twaDeg: number, minutes = 9) {
  const world = new World(new GustyEnvironment(new ManualEnvironment().setWind(windKn * KNOT, 0)), { lat: 35 * DEG, lon: -40 * DEG, heading: twaDeg * DEG, time: Date.UTC(2026, 10, 30), spec });
  world.state.u = 1.5;
  const helm = new Autopilot(spec);
  const hands = new SailHandler(spec);
  const sailing = { twa: 0, awa: 0, aws: 0, helmOverloaded: false };
  const target = twaDeg * DEG;
  world.pilot = (w, dt) => {
    helm.update(w.spec, w.state, w.conditions?.wind ?? null, null, target, w.controls, dt);
    Object.assign(sailing, { twa: w.telemetry.twa, awa: w.telemetry.awa, aws: w.telemetry.aws, helmOverloaded: helm.overloaded });
    hands.update(w.spec, w.state, w.conditions?.wind ?? null, null, sailing, dt);
    hands.plan(w.controls.hoist);
  };
  let n = 0, vmg = 0, speed = 0, offCourse = 0, worstHeel = 0, flat = 0;
  for (let t = 0; t < minutes * 60; t += 0.25) {
    world.advance(0.25);
    if (t < 120) continue; // let the sea build and the crew settle their sail plan
    n++;
    vmg += world.telemetry.vmg;
    speed += world.telemetry.speed;
    offCourse += wrapPi(world.state.heading - target) ** 2;
    worstHeel = Math.max(worstHeel, Math.abs(world.state.heel));
    if (Math.abs(world.state.heel) > 60 * DEG) flat++;
  }
  return { vmg: vmg / n / KNOT, speed: speed / n / KNOT, offCourse: Math.sqrt(offCourse / n) / DEG, worstHeel: worstHeel / DEG, flat: flat / n, reefs: hands.level, sea: world.waves.significantHeight };
}

describe('a dinghy and a yacht in the same gale', () => {
  // 32 knots of wind and the three-metre breaking sea that goes with it, beating to windward.
  const yacht = inAGale(sloop, 32, 50);
  const boat = inAGale(dinghy, 32, 50);

  it('the yacht reefs right down and keeps going to windward', () => {
    expect(yacht.sea).toBeGreaterThan(2.5);
    expect(yacht.reefs).toBeGreaterThanOrEqual(2);
    expect(yacht.vmg).toBeGreaterThan(2);
    expect(yacht.speed).toBeGreaterThan(4.5);
    expect(yacht.speed).toBeLessThan(7);
  });

  it('the yacht holds its course', () => {
    expect(yacht.offCourse).toBeLessThan(4);
  });

  it('the dinghy cannot reef, is knocked flat, and makes little or nothing to windward', () => {
    expect(boat.reefs).toBe(0);
    expect(boat.worstHeel).toBeGreaterThan(70);
    expect(boat.vmg).toBeLessThan(1.5);
    expect(boat.vmg).toBeLessThan(0.5 * yacht.vmg);
  });

  it('the yacht is laid over by the seas now and then, but far less than the dinghy', () => {
    expect(yacht.flat).toBeLessThan(0.01);
    expect(boat.flat).toBeGreaterThan(yacht.flat);
  });

  it('in a moderate breeze and a slight sea, both simply sail', () => {
    for (const spec of [dinghy, sloop]) {
      const r = inAGale(spec, 12, 60, 5);
      expect(r.worstHeel, spec.name).toBeLessThan(35);
      expect(r.offCourse, spec.name).toBeLessThan(2);
      expect(r.speed, spec.name).toBeGreaterThan(3.5);
    }
  });
}, 120_000);
