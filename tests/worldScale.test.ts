/**
 * A smaller world: the globe shrunk, with everything else left as it is.
 *
 * At 1/20 size a boat still sails at its own speed in the real wind of the
 * place it has reached, but every metre it sails carries it 20 metres
 * across the map, so a passage takes a twentieth of the time.
 */
import { describe, expect, it } from 'vitest';
import { LandTiles, type FetchBytes } from '../src/data/landTiles';
import { bestSheets } from '../src/sim/boat/autopilot';
import { HeadingHold } from '../src/sim/boat/autopilot';
import { dinghy } from '../src/sim/boat/boats/dinghy';
import { GustyEnvironment, WindPatch, turbulence } from '../src/sim/env/gusts';
import type { LandSource } from '../src/sim/env/land';
import { ManualEnvironment } from '../src/sim/env/manual';
import { EARTH_MEAN_RADIUS, geodesicDirect, geodesicInverse } from '../src/sim/geo/geodesy';
import { RouteNavigator } from '../src/sim/route';
import { DEG, KNOT, NAUTICAL_MILE } from '../src/sim/units';
import { World } from '../src/sim/world';

const START = { lat: 35 * DEG, lon: -40 * DEG };

/** Sail east on a beam reach for some minutes, with the world at a given size. */
function reach(scale: number, minutes: number, land: LandSource | null = null): World {
  const world = new World(new ManualEnvironment().setWind(10 * KNOT, 0), { ...START, heading: 90 * DEG, time: Date.UTC(2026, 11, 1), spec: dinghy });
  world.wavesEnabled = false;
  world.setScale(scale);
  world.land = land;
  world.state.u = 2;
  const helm = new HeadingHold(dinghy);
  let sinceTrim = Infinity;
  world.pilot = (w, dt) => {
    w.controls.rudder = helm.update(w.state, 90 * DEG, dt);
    if ((sinceTrim += dt) >= 0.1 && w.conditions) {
      sinceTrim = 0;
      bestSheets(w.spec, w.state, w.conditions.wind, null, w.controls.sheet);
    }
  };
  for (let t = 0; t < minutes * 60; t++) world.advance(1);
  return world;
}

describe('sailing on a smaller globe', () => {
  const real = reach(1, 10);
  const small = reach(20, 10);

  it('leaves the boat and its speed exactly as they are', () => {
    expect(small.telemetry.speed).toBeCloseTo(real.telemetry.speed, 3);
    expect(small.state.log).toBeCloseTo(real.state.log, 0);
    expect(small.state.heel).toBeCloseTo(real.state.heel, 3);
    // About four and a half knots for ten minutes: three quarters of a mile through the water either way.
    expect(real.state.log / NAUTICAL_MILE).toBeGreaterThan(0.6);
    expect(real.state.log / NAUTICAL_MILE).toBeLessThan(0.95);
  });

  it('carries the boat that many times as far across the map', () => {
    const sailedReal = geodesicInverse(START, real.state).distance;
    const sailedSmall = geodesicInverse(START, small.state).distance;
    expect(sailedReal).toBeCloseTo(real.state.log, -1);
    expect(sailedSmall / sailedReal).toBeCloseTo(20, 1);
  });

  it('can be changed under way without moving the boat', () => {
    const world = reach(1, 2);
    const { lat, lon, heading } = world.state;
    const speed = world.telemetry.speed;
    world.setScale(50);
    expect(world.state.lat).toBe(lat);
    expect(world.state.lon).toBe(lon);
    expect(world.state.heading).toBe(heading);
    world.advance(10);
    expect(world.telemetry.speed).toBeCloseTo(speed, 1);
    // Ten seconds at that speed, fifty times over.
    const moved = geodesicInverse({ lat, lon }, world.state).distance;
    expect(moved / (speed * 10 * 50)).toBeCloseTo(1, 1);
  });

  it('never goes below true size', () => {
    const world = reach(1, 0);
    world.setScale(0.2);
    expect(world.scale).toBe(1);
  });
});

describe('an anchor on a smaller globe', () => {
  /** Distance from the boat to its anchor as the boat measures it, metres. */
  const scope = (world: World): number => geodesicInverse(world.state, world.anchor!).distance / world.scale;

  it('holds the boat on the same length of line', () => {
    for (const scale of [1, 20]) {
      const world = reach(scale, 1);
      world.dropAnchor(20);
      world.controls.sheet.fill(1);
      world.pilot = null;
      const dropped = { ...world.state };
      for (let t = 0; t < 180; t++) world.advance(1);
      // The boat has brought up within its line (and its own length) of where the anchor went down.
      expect(geodesicInverse(dropped, world.state).distance / scale, `at 1/${scale}`).toBeLessThan(20 + 2 * dinghy.hull.lwl);
      expect(scope(world)).toBeLessThan(20 + dinghy.hull.lwl + 2);
      expect(world.telemetry.sog).toBeLessThan(0.6);
    }
  });

  it('stays the same distance off when the size of the world is changed', () => {
    const world = reach(1, 1);
    world.dropAnchor(20);
    for (let t = 0; t < 60; t++) world.advance(1);
    const before = scope(world);
    world.setScale(20);
    expect(scope(world)).toBeCloseTo(before, 3);
    world.setScale(5);
    expect(scope(world)).toBeCloseTo(before, 3);
    // And nothing jerks: the boat is lying as quietly as before.
    world.advance(5);
    expect(world.telemetry.sog).toBeLessThan(1);
  });
});

describe('land on a smaller globe', () => {
  // Everything east of a line 2 km to the east is land.
  const shoreLon = geodesicDirect(START, 90 * DEG, 2000).lon;
  const land: LandSource = { version: 1, isLand: (_lat, lon) => lon > shoreLon };

  it('is reached after sailing that many times less far', () => {
    const real = reach(1, 20, land);
    const small = reach(20, 4, land);
    expect(real.aground || real.telemetry.speed < 0.1).toBe(true);
    expect(small.aground || small.telemetry.speed < 0.1).toBe(true);
    // Both stopped at the same shore on the map...
    expect(geodesicInverse(START, real.state).distance).toBeGreaterThan(1900);
    expect(geodesicInverse(START, small.state).distance).toBeGreaterThan(1900 - 20 * dinghy.hull.lwl);
    expect(geodesicInverse(START, small.state).distance).toBeLessThan(2000);
    // ...but the small-world boat sailed only a hundred metres to get there.
    expect(real.state.log).toBeGreaterThan(1900);
    expect(small.state.log).toBeLessThan(130);
  });

  it('counts as near when it is near as the boat sees it', () => {
    const world = reach(20, 0, land);
    // 2 km off on the map is 100 m off at 1/20 size.
    expect(world.landWithin(60)).toBe(false);
    expect(world.landWithin(120)).toBe(true);
    world.setScale(1);
    expect(world.landWithin(120)).toBe(false);
  });

  it('is drawn from coarser map tiles, to the same detail as seen from the boat', async () => {
    const asked: string[] = [];
    const fetchTiles: FetchBytes = async (url) => {
      asked.push(url);
      return { ok: true, status: 200, json: async () => ({ tiles: ['https://tiles.test/{z}/{x}/{y}.pbf'] }), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const tiles = new LandTiles({ fetch: fetchTiles });
    await tiles.ensure(START.lat, START.lon, 1000);
    expect(asked.some((url) => url.includes('/9/'))).toBe(true);
    asked.length = 0;
    tiles.setScale(16);
    // Tiles for the old size are forgotten: until the new ones arrive, the map does not know.
    expect(tiles.isLand(START.lat, START.lon)).toBeNull();
    await tiles.ensure(START.lat, START.lon, 16_000);
    expect(asked.some((url) => url.includes('/5/'))).toBe(true);
    expect(asked.some((url) => url.includes('/9/'))).toBe(false);
    expect(tiles.isLand(START.lat, START.lon)).toBe(true);
  });
});

describe('a route on a smaller globe', () => {
  it('is measured as the boat sails it, and waypoints are reached to the same few boat lengths', () => {
    const nav = new RouteNavigator(47 * DEG, 25);
    const mark = geodesicDirect(START, 90 * DEG, 10 * NAUTICAL_MILE);
    nav.setRoute([mark]);
    nav.scale = 20;
    const boat = { ...START, heading: 90 * DEG, cog: 90 * DEG, sog: 3 };
    nav.update(boat, { east: 0, north: -5 }, 1);
    expect(nav.progress!.distance / NAUTICAL_MILE).toBeCloseTo(0.5, 2);
    expect(nav.remainingDistance(START) / NAUTICAL_MILE).toBeCloseTo(0.5, 2);
    // 400 m short of it on the map is 20 m short as sailed: inside the arrival radius.
    const close = geodesicDirect(START, 90 * DEG, 10 * NAUTICAL_MILE - 400);
    expect(nav.update({ ...boat, lat: close.lat, lon: close.lon }, { east: 0, north: -5 }, 1)).toBeNull();
    expect(nav.finished).toBe(true);
  });
});

describe('gusts on a smaller globe', () => {
  it('are the same size to the boat', () => {
    // Fifty metres further on as the boat sails it is a thousand metres on a 1/20 map.
    const step = (metres: number) => metres / EARTH_MEAN_RADIUS;
    const realChange = turbulence(START.lat + step(50), START.lon, 0, 0) - turbulence(START.lat, START.lon, 0, 0);
    const base = turbulence(START.lat, START.lon, 0, 0, 20);
    const smallChange = turbulence(START.lat + step(1000), START.lon, 0, 0, 20) - base;
    // Not the same puff (the pattern is laid out afresh), but the same sort of change over the same sailed distance...
    expect(Math.abs(smallChange)).toBeLessThan(1.6);
    expect(Math.abs(realChange)).toBeLessThan(1.6);
    // ...whereas fifty metres on the map of a small world is next to nothing.
    expect(Math.abs(turbulence(START.lat + step(50), START.lon, 0, 0, 20) - base)).toBeLessThan(0.15);
  });

  it('are drawn round the boat in its own metres', () => {
    const env = new GustyEnvironment(new ManualEnvironment().setWind(10 * KNOT, 0));
    env.worldScale = 20;
    const patch = new WindPatch();
    expect(patch.centre(env, START.lat, START.lon, 0)).toBe(true);
    const here = patch.at(0, 0, { east: 0, north: 0 });
    const felt = env.sample(START.lat, START.lon, 0)!.wind;
    expect(here.north).toBeCloseTo(felt.north, 9);
    // The wind 100 m ahead on screen is the wind the boat will feel after sailing 100 m, which is 2 km on the map.
    const ahead = patch.at(0, 100, { east: 0, north: 0 });
    const there = env.sample(START.lat + 2000 / EARTH_MEAN_RADIUS, START.lon, 0)!.wind;
    expect(ahead.north).toBeCloseTo(there.north, 6);
  });
});
