import { describe, expect, it } from 'vitest';
import { Autopilot, bestSheets } from '../src/sim/boat/autopilot';
import { dinghy } from '../src/sim/boat/boats/dinghy';
import { sloop } from '../src/sim/boat/boats/sloop';
import { SailHandler } from '../src/sim/boat/sailHandling';
import type { BoatSpec } from '../src/sim/boat/types';
import { GustyEnvironment } from '../src/sim/env/gusts';
import { ManualEnvironment } from '../src/sim/env/manual';
import { vecFrom } from '../src/sim/env/types';
import { geodesicDirect, geodesicInverse } from '../src/sim/geo/geodesy';
import { RouteNavigator, arrivalRadiusFor, type Tack, type Waypoint } from '../src/sim/route';
import { DEG, KNOT, NAUTICAL_MILE, wrapPi } from '../src/sim/units';
import { World } from '../src/sim/world';

const START = { lat: 35 * DEG, lon: -40 * DEG };
const offset = (bearingDeg: number, nmi: number): Waypoint => {
  const p = geodesicDirect(START, bearingDeg * DEG, nmi * NAUTICAL_MILE);
  return { lat: p.lat, lon: p.lon };
};

/** Sail a route under autopilot. Returns how it went. */
function sail(opts: { route: Waypoint[]; windKn: number; windFromDeg: number; currentKn?: number; currentToDeg?: number; rough?: boolean; maxMinutes: number; boat?: BoatSpec }) {
  const spec = opts.boat ?? dinghy;
  const base = new ManualEnvironment().setWind(opts.windKn * KNOT, opts.windFromDeg * DEG);
  if (opts.currentKn) base.setCurrent(opts.currentKn * KNOT, (opts.currentToDeg ?? 0) * DEG);
  const world = new World(opts.rough ? new GustyEnvironment(base) : base, { ...START, heading: 90 * DEG, time: Date.UTC(2026, 10, 30), spec });
  world.wavesEnabled = opts.rough ?? false;
  world.state.u = 1.5;

  const navigator = new RouteNavigator(spec.pointing, arrivalRadiusFor(spec.hull.lwl));
  navigator.setRoute(opts.route);
  const crew = new Autopilot(spec);
  const hands = new SailHandler(spec);
  const sailing = { twa: 0, awa: 0, aws: 0, helmOverloaded: false };
  let deepestReef = 0;
  let target: number | null = world.state.heading;
  let sinceNav = Infinity, sinceTrim = 0;
  let tacks = 0;
  let lastTack: Tack | null = null;
  world.pilot = (w, dt) => {
    if ((sinceNav += dt) >= 1 && w.conditions) {
      const t = w.telemetry;
      target = navigator.update({ lat: w.state.lat, lon: w.state.lon, heading: w.state.heading, cog: t.cog, sog: t.sog }, w.conditions.wind, sinceNav);
      sinceNav = 0;
      const tack = navigator.progress?.tack ?? null;
      if (tack && lastTack && tack !== lastTack) tacks++;
      if (tack) lastTack = tack;
    }
    if (target !== null) crew.update(w.spec, w.state, w.conditions?.wind ?? null, w.conditions?.current ?? null, target, w.controls, dt);
    // The crew reef if they have to.
    Object.assign(sailing, { twa: w.telemetry.twa, awa: w.telemetry.awa, aws: w.telemetry.aws, helmOverloaded: crew.overloaded });
    hands.update(w.spec, w.state, w.conditions?.wind ?? null, w.conditions?.current ?? null, sailing, dt);
    hands.plan(w.controls.hoist);
    deepestReef = Math.max(deepestReef, hands.level);
    if (target === null && (sinceTrim += dt) >= 0.1 && w.conditions) {
      sinceTrim = 0;
      bestSheets(w.spec, w.state, w.conditions.wind, w.conditions.current, w.controls.sheet);
    }
  };

  // Note how near the boat is to each waypoint at the moment the navigator ticks it off.
  const arrivedWithin: number[] = [];
  let seconds = 0;
  while (!navigator.finished && seconds < opts.maxMinutes * 60) {
    const before = navigator.next;
    world.advance(1);
    seconds++;
    for (let k = before; k < navigator.next; k++) arrivedWithin.push(geodesicInverse(world.state, opts.route[k]).distance);
  }
  return { world, navigator, minutes: seconds / 60, tacks, arrivedWithin, reef: deepestReef };
}

describe('RouteNavigator decisions', () => {
  const boat = { ...START, heading: 0, cog: 0, sog: 2 };

  it('steers straight for a waypoint the wind allows', () => {
    const nav = new RouteNavigator(47 * DEG);
    nav.setRoute([offset(90, 5)]);
    const heading = nav.update({ ...boat, heading: 90 * DEG, cog: 90 * DEG }, vecFrom(6, 0), 1)!;
    expect(heading / DEG).toBeCloseTo(90, 0);
    expect(nav.progress!.beating).toBe(false);
    expect(nav.progress!.distance / NAUTICAL_MILE).toBeCloseTo(5, 2);
  });

  it('beats towards a waypoint that lies upwind, on the tack that points nearer to it', () => {
    const nav = new RouteNavigator(47 * DEG);
    nav.setRoute([offset(10, 5)]); // a little to the right of a northerly wind
    const heading = nav.update(boat, vecFrom(6, 0), 1)!;
    expect(nav.progress!.beating).toBe(true);
    expect(nav.progress!.tack).toBe('port');
    expect(heading / DEG).toBeCloseTo(47, 3);

    const other = new RouteNavigator(47 * DEG);
    other.setRoute([offset(350, 5)]);
    expect(other.update(boat, vecFrom(6, 0), 1)! / DEG).toBeCloseTo(313, 3);
    expect(other.progress!.tack).toBe('starboard');
  });

  it('goes about once the waypoint has moved across the wind, but not too soon after the last tack', () => {
    const nav = new RouteNavigator(47 * DEG);
    nav.setRoute([offset(5, 5)]);
    nav.update(boat, vecFrom(6, 0), 1);
    expect(nav.progress!.tack).toBe('port');
    // The wind backs so that the waypoint is now 20 degrees to the left of it.
    nav.update(boat, vecFrom(6, 25 * DEG), 30);
    expect(nav.progress!.tack).toBe('port'); // only 30 s since settling on this tack
    nav.update(boat, vecFrom(6, 25 * DEG), 100);
    expect(nav.progress!.tack).toBe('starboard');
  });

  it('points up to allow for being set sideways', () => {
    const nav = new RouteNavigator(47 * DEG);
    nav.setRoute([offset(90, 5)]);
    // Heading east but tracking 10 degrees south of east: a current or leeway setting the boat south.
    let heading = 0;
    for (let i = 0; i < 200; i++) heading = nav.update({ ...boat, heading: 90 * DEG, cog: 100 * DEG }, vecFrom(6, 0), 1)!;
    expect(wrapPi(heading - 90 * DEG) / DEG).toBeCloseTo(-10, 0);
  });

  it('does not call a waypoint reached until the boat is really there', () => {
    const nav = new RouteNavigator(47 * DEG, 25);
    nav.setRoute([offset(90, 0.05), offset(90, 1)]); // the first is 93 m east
    nav.update({ ...boat, heading: 90 * DEG, cog: 90 * DEG }, vecFrom(6, 0), 1);
    expect(nav.next).toBe(0);
    const near = geodesicDirect(START, 90 * DEG, 0.05 * NAUTICAL_MILE - 20);
    nav.update({ ...boat, lat: near.lat, lon: near.lon, heading: 90 * DEG, cog: 90 * DEG }, vecFrom(6, 0), 1);
    expect(nav.next).toBe(1);
  });

  it('gives up on a waypoint it has passed close by rather than circling back', () => {
    const nav = new RouteNavigator(47 * DEG, 25);
    const mark = offset(90, 0.2);
    nav.setRoute([mark, offset(90, 2)]);
    // Sailing east along a line 40 m south of the mark: never inside 25 m, but close.
    const along = (metres: number) => {
      const p = geodesicDirect(geodesicDirect(START, 180 * DEG, 40), 90 * DEG, metres);
      return { ...boat, lat: p.lat, lon: p.lon, heading: 90 * DEG, cog: 90 * DEG };
    };
    const markAt = 0.2 * NAUTICAL_MILE;
    for (let x = markAt - 150; x <= markAt; x += 10) nav.update(along(x), vecFrom(6, 0), 1);
    expect(nav.next).toBe(0); // abeam of it, 40 m off: not yet
    for (let x = markAt; x <= markAt + 60; x += 10) nav.update(along(x), vecFrom(6, 0), 1);
    expect(nav.next).toBe(1); // drawing away: counted as passed
  });

  it('steadies its estimate of the speed of approach', () => {
    const nav = new RouteNavigator(47 * DEG);
    nav.setRoute([offset(90, 5)]);
    const at = (sog: number) => ({ ...boat, heading: 90 * DEG, cog: 90 * DEG, sog });
    nav.update(at(2), vecFrom(6, 0), 1);
    expect(nav.progress!.closingAverage).toBeCloseTo(2, 6);
    nav.update(at(4), vecFrom(6, 0), 1); // a surge down one wave
    expect(nav.progress!.closing).toBeCloseTo(4, 2);
    expect(nav.progress!.closingAverage).toBeLessThan(2.3);
    for (let i = 0; i < 120; i++) nav.update(at(4), vecFrom(6, 0), 1);
    expect(nav.progress!.closingAverage).toBeCloseTo(4, 1);
  });

  it('ticks off waypoints and finishes', () => {
    const nav = new RouteNavigator(47 * DEG);
    const here = { lat: START.lat, lon: START.lon };
    nav.setRoute([here, here, offset(90, 3)]);
    expect(nav.update(boat, vecFrom(6, 0), 1)).not.toBeNull();
    expect(nav.next).toBe(2);
    expect(nav.remainingDistance(START) / NAUTICAL_MILE).toBeCloseTo(3, 2);
    nav.setRoute([here]);
    expect(nav.update(boat, vecFrom(6, 0), 1)).toBeNull();
    expect(nav.finished).toBe(true);
  });
});

describe('sailing a route', () => {
  it('reaches a waypoint across the wind at reaching speed', () => {
    const r = sail({ route: [offset(90, 2)], windKn: 10, windFromDeg: 0, maxMinutes: 45 });
    expect(r.navigator.finished).toBe(true);
    expect(r.minutes).toBeLessThan(32); // 2 miles at about 4.5 knots
    expect(r.tacks).toBe(0);
  });

  it('beats to a waypoint dead upwind, tacking on the way', () => {
    const r = sail({ route: [offset(0, 1.5)], windKn: 10, windFromDeg: 0, maxMinutes: 90 });
    expect(r.navigator.finished).toBe(true);
    expect(r.tacks).toBeGreaterThanOrEqual(2);
    // 1.5 miles to windward at a little over 2 knots made good.
    expect(r.minutes).toBeLessThan(60);
  });

  it('holds its line across a current', () => {
    // One knot of current setting south across an eastward leg.
    const target = offset(90, 2);
    const r = sail({ route: [target], windKn: 10, windFromDeg: 0, currentKn: 1, currentToDeg: 180, maxMinutes: 60 });
    expect(r.navigator.finished).toBe(true);
    expect(r.arrivedWithin[0]).toBeLessThan(30);
  });

  it('follows several legs, including one to windward, in gusts and waves', () => {
    const route = [offset(100, 1), offset(45, 1.6), offset(0, 2.4)];
    const r = sail({ route, windKn: 12, windFromDeg: 10, rough: true, maxMinutes: 150 });
    expect(r.navigator.finished).toBe(true);
    // Every waypoint was actually sailed to (or passed within a few boat lengths), not cut short.
    expect(r.arrivedWithin).toHaveLength(3);
    for (const d of r.arrivedWithin) expect(d).toBeLessThan(90);
  }, 30_000);

  it('takes the sloop round a course with a beat in it, in gusts and waves', () => {
    const route = [offset(100, 1.5), offset(50, 2.5), offset(5, 4.5)];
    const r = sail({ route, windKn: 14, windFromDeg: 10, rough: true, maxMinutes: 120, boat: sloop });
    expect(r.navigator.finished).toBe(true);
    expect(r.tacks).toBeGreaterThanOrEqual(1);
    // A mile and a half of reaching, then two legs of about 2 and 3 miles hard on the
    // wind at around 4 knots made good: an hour and a half all told.
    expect(r.minutes).toBeLessThan(100);
    expect(r.minutes).toBeGreaterThan(60);
    for (const d of r.arrivedWithin) expect(d).toBeLessThan(arrivalRadiusFor(sloop.hull.lwl) * 3 + 10);
  }, 30_000);

  it('brings the sloop through a gale under reduced sail without losing control', () => {
    const target = offset(120, 3);
    const r = sail({ route: [target], windKn: 38, windFromDeg: 0, rough: true, maxMinutes: 60, boat: sloop });
    expect(r.navigator.finished).toBe(true);
    expect(r.reef).toBeGreaterThan(0); // the crew took sail in
    expect(r.minutes).toBeLessThan(40); // and still made about 7 knots
  }, 30_000);
});
