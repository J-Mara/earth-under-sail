/**
 * The wind typical of the place and season.
 *
 * The idea, from play-testing: something to sail in that needs no data
 * calls, built from the averages of past weather. The averages here are
 * thirty years' monthly means from a public-domain reanalysis; the weather
 * that comes and goes on top of them is made up, sized so that the wind
 * averages what it really does.
 */
import { describe, expect, it } from 'vitest';
import { windClimate } from '../src/data/windClimate';
import { ClimateEnvironment, FallbackEnvironment } from '../src/sim/env/climate';
import { ManualEnvironment } from '../src/sim/env/manual';
import { fromDir, speedOf } from '../src/sim/env/types';
import { DAY_MS, DEG, HOUR_MS, KNOT } from '../src/sim/units';

const climate = new ClimateEnvironment(windClimate());
const JANUARY = Date.UTC(2025, 0, 5);
const JULY = Date.UTC(2025, 6, 5);

/** A month of the wind at one place, every three hours. */
function month(latDeg: number, lonDeg: number, from: number) {
  const winds = [];
  for (let t = from; t < from + 30 * DAY_MS; t += 3 * HOUR_MS) winds.push(climate.sample(latDeg * DEG, lonDeg * DEG, t).wind);
  const mean = { east: winds.reduce((a, w) => a + w.east, 0) / winds.length, north: winds.reduce((a, w) => a + w.north, 0) / winds.length };
  const speeds = winds.map(speedOf);
  return {
    winds,
    mean,
    meanSpeed: speeds.reduce((a, b) => a + b, 0) / speeds.length,
    least: Math.min(...speeds),
    most: Math.max(...speeds),
    from: winds.map((w) => fromDir(w) / DEG),
  };
}

describe('the averages', () => {
  it('unpack to twelve months of a five degree grid', () => {
    const c = windClimate();
    expect(c.spacing).toBe(5);
    expect(c.east.length).toBe(12 * 37 * 72);
    expect(c.north.length).toBe(c.east.length);
    expect(c.speed.length).toBe(c.east.length);
    // Nowhere is the average arrow longer than the average speed (bar the rounding to tenths).
    for (let k = 0; k < c.east.length; k++) expect(Math.hypot(c.east[k], c.north[k])).toBeLessThan(c.speed[k] + 0.35);
  });

  it('are the winds the pilot charts show', () => {
    // North-east trades in the tropical Atlantic in January: about 16 knots, from the north-east.
    const trades = climate.averages(15 * DEG, -40 * DEG, JANUARY);
    expect(trades.speed / KNOT).toBeGreaterThan(13);
    expect(trades.speed / KNOT).toBeLessThan(19);
    expect(trades.east).toBeLessThan(-5);
    expect(trades.north).toBeLessThan(-1);
    // Westerlies in the North Atlantic in January: about 21 knots on average, the average arrow from west-south-west and much shorter.
    const westerlies = climate.averages(50 * DEG, -30 * DEG, JANUARY);
    expect(westerlies.speed / KNOT).toBeGreaterThan(18);
    expect(westerlies.east).toBeGreaterThan(3);
    expect(Math.hypot(westerlies.east, westerlies.north)).toBeLessThan(0.7 * westerlies.speed);
    // The Roaring Forties blow from the west all year.
    expect(climate.averages(-50 * DEG, 90 * DEG, JULY).east).toBeGreaterThan(6);
    // The monsoon of the Arabian Sea: from the south-west in July, from the north-east in January.
    const summer = climate.averages(15 * DEG, 60 * DEG, JULY);
    const winter = climate.averages(15 * DEG, 60 * DEG, JANUARY);
    expect(summer.east).toBeGreaterThan(4);
    expect(summer.north).toBeGreaterThan(2);
    expect(winter.east).toBeLessThan(-1);
    expect(winter.north).toBeLessThan(-1);
    // The doldrums are light.
    expect(climate.averages(5 * DEG, -30 * DEG, JULY).speed / KNOT).toBeLessThan(13);
  });
});

describe('the wind to sail in', () => {
  it('is steady in the trades', () => {
    const m = month(15, -40, JANUARY);
    // From between north and east the whole month, never light and never a gale.
    for (const from of m.from) {
      expect(from).toBeGreaterThan(20);
      expect(from).toBeLessThan(100);
    }
    expect(m.least / KNOT).toBeGreaterThan(9);
    expect(m.most / KNOT).toBeLessThan(24);
  });

  it('is changeable in the westerlies, and still averages what it should', () => {
    const m = month(50, -30, JANUARY);
    const truth = climate.averages(50 * DEG, -30 * DEG, JANUARY + 15 * DAY_MS);
    // The speed averages within a fifth of the real average, and the arrow comes out where it should.
    expect(m.meanSpeed).toBeGreaterThan(0.8 * truth.speed);
    expect(m.meanSpeed).toBeLessThan(1.15 * truth.speed);
    expect(Math.abs(m.mean.east - truth.east)).toBeLessThan(1.5);
    expect(Math.abs(m.mean.north - truth.north)).toBeLessThan(1.5);
    // It blows from north of west and from south of west at different times, falls light, and blows a gale.
    expect(m.from.some((from) => from > 280 && from < 350)).toBe(true);
    expect(m.from.some((from) => from > 190 && from < 260)).toBe(true);
    expect(m.least / KNOT).toBeLessThan(10);
    expect(m.most / KNOT).toBeGreaterThan(30);
    expect(m.most / KNOT).toBeLessThan(50);
  });

  it('changes smoothly: from minute to minute, from month to month, and across every line on the chart', () => {
    const near = (a: { east: number; north: number }, b: { east: number; north: number }, within: number) => expect(Math.hypot(a.east - b.east, a.north - b.north)).toBeLessThan(within);
    const at = (latDeg: number, lonDeg: number, t: number) => climate.sample(latDeg * DEG, lonDeg * DEG, t).wind;
    for (const [lat, lon] of [[50, -30], [15, -40], [-45, 100], [0, 0], [72, 170]]) {
      // A minute apart.
      near(at(lat, lon, JANUARY), at(lat, lon, JANUARY + 60_000), 0.05);
      // Either side of midnight at the turn of the month, and of the year.
      near(at(lat, lon, Date.UTC(2025, 1, 1) - 1000), at(lat, lon, Date.UTC(2025, 1, 1) + 1000), 0.02);
      near(at(lat, lon, Date.UTC(2026, 0, 1) - 1000), at(lat, lon, Date.UTC(2026, 0, 1) + 1000), 0.02);
      // A mile apart.
      near(at(lat, lon, JANUARY), at(lat + 1 / 60, lon, JANUARY), 0.1);
    }
    // Across the date line, Greenwich, the equator, and a line of the grid.
    near(at(30, 179.9999, JULY), at(30, -179.9999, JULY), 0.01);
    near(at(30, -0.0001, JULY), at(30, 0.0001, JULY), 0.01);
    near(at(-0.0001, -30, JULY), at(0.0001, -30, JULY), 0.01);
    near(at(34.9999, -40, JULY), at(35.0001, -40, JULY), 0.01);
  });

  it('answers at the poles and repeats exactly for the same place and time', () => {
    for (const lat of [90, -90, 89.99]) {
      const w = climate.sample(lat * DEG, 20 * DEG, JULY).wind;
      expect(Number.isFinite(w.east) && Number.isFinite(w.north)).toBe(true);
    }
    expect(climate.sample(40 * DEG, -20 * DEG, JULY).wind).toEqual(climate.sample(40 * DEG, -20 * DEG, JULY).wind);
  });
});

describe('standing in for the real weather', () => {
  /** A source with nothing loaded, like the live data when no more can be fetched. */
  const empty = { sample: () => null, ensure: () => Promise.resolve() };

  it('is not used until it is called for, and then only where the real weather has nothing', () => {
    const real = new ManualEnvironment().setWind(3, 0);
    const none = new FallbackEnvironment(empty, climate);
    expect(none.sample(0.6, -0.5, JULY)).toBeNull();
    none.active = true;
    expect(none.sample(0.6, -0.5, JULY)?.wind).toEqual(climate.sample(0.6, -0.5, JULY).wind);
    const some = new FallbackEnvironment(real, climate);
    some.active = true;
    expect(speedOf(some.sample(0.6, -0.5, JULY)!.wind)).toBeCloseTo(3, 9);
  });
});
