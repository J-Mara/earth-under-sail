import { describe, expect, it } from 'vitest';
import { GriddedDataset, type LatLonDeg, type PointSeries } from '../src/data/grid';
import { OpenMeteoEnvironment, parseMarine, parseWeather, type FetchLike } from '../src/data/openMeteo';
import { fromDir, speedOf, towardDir } from '../src/sim/env/types';
import { DEG, HOUR_MS } from '../src/sim/units';

const T0 = Date.UTC(2026, 10, 30, 0, 0, 0);

/** A dataset whose single channel is an analytic function of position and time. */
function analyticDataset(fn: (p: LatLonDeg, hours: number) => number, log: LatLonDeg[][] = []) {
  return new GriddedDataset({
    name: 'test',
    spacingDeg: 0.25,
    channelCount: 1,
    now: () => T0,
    fetcher: async (points, startMs, endMs) => {
      log.push(points);
      const n = Math.round((endMs - startMs) / HOUR_MS) + 1;
      return points.map((p): PointSeries => ({
        t0: startMs,
        step: HOUR_MS,
        channels: [Float32Array.from({ length: n }, (_, k) => fn(p, k))],
      }));
    },
  });
}

describe('GriddedDataset', () => {
  it('reproduces a field that is linear in latitude, longitude and time exactly', async () => {
    const ds = analyticDataset((p, h) => 2 * p.lat - 3 * p.lon + 0.5 * h);
    await ds.ensure(35.1, -40.07, T0, T0 + 6 * HOUR_MS);
    const out = new Float64Array(1);
    for (const [lat, lon, hours] of [[35.1, -40.07, 0], [35.0, -40.0, 2.25], [35.249, -40.249, 5.9], [35.13, -40.2, 3.5]]) {
      const complete = ds.sample(lat, lon, T0 + hours * HOUR_MS, out);
      expect(complete).toBe(true);
      expect(out[0]).toBeCloseTo(2 * lat - 3 * lon + 0.5 * hours, 3);
    }
  });

  it('is continuous across a lattice line and across the top of the hour', async () => {
    const ds = analyticDataset((p, h) => Math.sin(p.lat * 7) * Math.cos(p.lon * 5) * (1 + 0.3 * Math.sin(h)));
    await ds.ensure(35.2, -40.1, T0, T0 + 6 * HOUR_MS, 1);
    const a = new Float64Array(1);
    const b = new Float64Array(1);
    // Either side of the 35.25 degree lattice line.
    ds.sample(35.25 - 1e-7, -40.1, T0 + HOUR_MS / 2, a);
    ds.sample(35.25 + 1e-7, -40.1, T0 + HOUR_MS / 2, b);
    expect(Math.abs(a[0] - b[0])).toBeLessThan(1e-5);
    // Either side of 02:00.
    ds.sample(35.2, -40.1, T0 + 2 * HOUR_MS - 1, a);
    ds.sample(35.2, -40.1, T0 + 2 * HOUR_MS + 1, b);
    expect(Math.abs(a[0] - b[0])).toBeLessThan(1e-5);
  });

  it('leaves missing nodes out and re-weights the rest', async () => {
    // Nodes at or north of 35.25 are "land": no value.
    const ds = analyticDataset((p) => (p.lat >= 35.25 ? NaN : 10));
    await ds.ensure(35.2, -40.1, T0, T0 + HOUR_MS);
    const out = new Float64Array(1);
    ds.sample(35.2, -40.1, T0, out);
    expect(out[0]).toBeCloseTo(10, 6);
  });

  it('returns NaN and reports incomplete when nothing is loaded', () => {
    const ds = analyticDataset(() => 1);
    const out = new Float64Array(1);
    expect(ds.sample(10, 10, T0, out)).toBe(false);
    expect(out[0]).toBeNaN();
  });

  it('interpolates across the antimeridian', async () => {
    const requested: LatLonDeg[][] = [];
    const ds = analyticDataset((p) => Math.cos(p.lon * DEG), requested);
    await ds.ensure(0.1, 179.9, T0, T0 + HOUR_MS);
    const lons = requested.flat().map((p) => p.lon).sort((x, y) => x - y);
    expect(lons).toEqual([-180, -180, 179.75, 179.75]);
    const out = new Float64Array(1);
    ds.sample(0.1, 179.9, T0, out);
    expect(out[0]).toBeCloseTo(Math.cos(179.9 * DEG), 4);
  });

  it('downloads each node once and shares requests already in flight', async () => {
    const requested: LatLonDeg[][] = [];
    const ds = analyticDataset(() => 1, requested);
    await Promise.all([
      ds.ensure(35.1, -40.1, T0, T0 + HOUR_MS),
      ds.ensure(35.1, -40.1, T0, T0 + HOUR_MS),
    ]);
    await ds.ensure(35.12, -40.12, T0, T0 + HOUR_MS);
    expect(requested.flat().length).toBe(4);
    // Moving one cell east needs only the two new nodes.
    await ds.ensure(35.1, -39.9, T0, T0 + HOUR_MS);
    expect(requested.flat().length).toBe(6);
  });

  it('loads a ring of extra cells when given a margin', async () => {
    const requested: LatLonDeg[][] = [];
    const ds = analyticDataset(() => 1, requested);
    await ds.ensure(35.1, -40.1, T0, T0 + HOUR_MS, 1);
    expect(requested.flat().length).toBe(16);
  });
});

const weatherLocation = (windFromDeg: number) => ({
  hourly_units: { wind_speed_10m: 'm/s', wind_gusts_10m: 'm/s', pressure_msl: 'hPa' },
  hourly: {
    time: [T0 / 1000, T0 / 1000 + 3600],
    wind_speed_10m: [10, 10],
    wind_direction_10m: [windFromDeg, windFromDeg],
    wind_gusts_10m: [14, null],
    pressure_msl: [1013.2, 1012.0],
    temperature_2m: [18, 17],
    precipitation: [0, 0.4],
    cloud_cover: [25, 75],
    visibility: [24000, 20000],
  },
});

const marineLocation = (onLand = false) => ({
  hourly_units: { ocean_current_velocity: 'km/h' },
  hourly: {
    time: [T0 / 1000, T0 / 1000 + 3600],
    wave_height: onLand ? [null, null] : [2, 3],
    wave_period: onLand ? [null, null] : [8, 9],
    wave_direction: onLand ? [null, null] : [350, 10],
    wind_wave_height: onLand ? [null, null] : [1, 1],
    wind_wave_period: onLand ? [null, null] : [4, 4],
    wind_wave_direction: onLand ? [null, null] : [270, 270],
    swell_wave_height: onLand ? [null, null] : [1.5, 1.5],
    swell_wave_period: onLand ? [null, null] : [11, 11],
    swell_wave_direction: onLand ? [null, null] : [180, 180],
    ocean_current_velocity: onLand ? [null, null] : [3.6, 3.6],
    ocean_current_direction: onLand ? [null, null] : [90, 90],
    sea_level_height_msl: onLand ? [null, null] : [-0.5, 0.5],
    sea_surface_temperature: onLand ? [null, null] : [21, 21],
  },
});

describe('Open-Meteo parsing', () => {
  it('turns a westerly wind into air moving east', () => {
    const s = parseWeather(weatherLocation(270));
    expect(s.t0).toBe(T0);
    expect(s.step).toBe(HOUR_MS);
    expect(s.channels[0][0]).toBeCloseTo(10, 5); // east component
    expect(s.channels[1][0]).toBeCloseTo(0, 5); // north component
    expect(s.channels[2][1]).toBeNaN(); // missing gust
    expect(s.channels[3][0]).toBeCloseTo(101320, 0); // hPa to Pa
    expect(s.channels[6][1]).toBeCloseTo(0.75, 6); // percent to fraction
  });

  it('converts current speed using the unit the API reports', () => {
    const s = parseMarine(marineLocation());
    // 3.6 km/h heading east is 1 m/s east.
    expect(s.channels[12][0]).toBeCloseTo(1, 5);
    expect(s.channels[13][0]).toBeCloseTo(0, 5);
  });

  it('refuses a unit it does not know rather than guessing', () => {
    const loc = marineLocation();
    loc.hourly_units.ocean_current_velocity = 'furlongs/fortnight';
    expect(() => parseMarine(loc)).toThrow(/Unexpected speed unit/);
  });
});

describe('OpenMeteoEnvironment', () => {
  function fakeFetch(calls: string[], landNorthOf = Infinity): FetchLike {
    return async (url) => {
      calls.push(url);
      const lats = new URL(url).searchParams.get('latitude')!.split(',').map(Number);
      const body = url.includes('marine-api')
        ? lats.map((lat) => marineLocation(lat >= landNorthOf))
        : lats.map(() => weatherLocation(270));
      return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name === 'x-ratelimit-cost' ? String(lats.length) : null) },
        json: async () => body,
      };
    };
  }

  it('returns null before data is loaded and full conditions afterwards', async () => {
    const calls: string[] = [];
    const env = new OpenMeteoEnvironment({ fetch: fakeFetch(calls), now: () => T0 });
    const lat = 35.1 * DEG, lon = -40.1 * DEG;
    expect(env.sample(lat, lon, T0)).toBeNull();

    await env.ensure(lat, lon, T0, T0 + HOUR_MS);
    expect(calls.length).toBe(2);
    expect(env.usage).toEqual({ requests: 2, cost: 8 });
    expect(calls[0]).toContain('models=gfs_seamless');
    expect(calls[0]).toContain('start_date=2026-11-30');

    const c = env.sample(lat, lon, T0 + HOUR_MS / 2)!;
    expect(speedOf(c.wind)).toBeCloseTo(10, 4);
    expect(fromDir(c.wind) / DEG).toBeCloseTo(270, 3);
    expect(c.gust).toBeCloseTo(14, 4); // second sample missing: holds the first
    expect(c.pressure).toBeCloseTo(101260, 0);
    expect(speedOf(c.current!)).toBeCloseTo(1, 4);
    expect(towardDir(c.current!) / DEG).toBeCloseTo(90, 3);
    expect(c.seaLevel).toBeCloseTo(0, 5); // halfway between -0.5 and +0.5
    expect(c.waves!.height).toBeCloseTo(2.5, 5);
    // Halfway between 350 and 010 degrees is north, not 180.
    expect(Math.cos(c.waves!.fromDir)).toBeCloseTo(1, 4);
    expect(c.swell!.fromDir / DEG).toBeCloseTo(180, 3);
  });

  it('gives wind but null marine values over land', async () => {
    const env = new OpenMeteoEnvironment({ fetch: fakeFetch([], -90), now: () => T0 });
    await env.ensure(0.6, 0.2, T0, T0 + HOUR_MS);
    const c = env.sample(0.6, 0.2, T0)!;
    expect(speedOf(c.wind)).toBeCloseTo(10, 4);
    expect(c.current).toBeNull();
    expect(c.waves).toBeNull();
    expect(c.seaLevel).toBeNull();
  });

  it('uses the reanalysis archive for dates long past', async () => {
    const calls: string[] = [];
    const env = new OpenMeteoEnvironment({ fetch: fakeFetch(calls), now: () => T0 });
    const then = Date.UTC(1990, 5, 1);
    await env.weather.ensure(35.1, -40.1, then, then + HOUR_MS).catch(() => undefined);
    expect(calls[0]).toContain('archive-api.open-meteo.com');
    expect(calls[0]).not.toContain('models=');
    expect(calls[0]).not.toContain('visibility');
  });

  it('counts a span as loaded even when it ends late in the day', async () => {
    // A fake API that, like the real one, returns whole UTC days of hourly data.
    const calls: string[] = [];
    const env = new OpenMeteoEnvironment({
      now: () => T0,
      fetch: async (url) => {
        calls.push(url);
        const q = new URL(url).searchParams;
        const start = Date.parse(`${q.get('start_date')}T00:00:00Z`) / 1000;
        const end = Date.parse(`${q.get('end_date')}T23:00:00Z`) / 1000;
        const time = Array.from({ length: (end - start) / 3600 + 1 }, (_, k) => start + k * 3600);
        const fill = (v: number) => time.map(() => v);
        const one = url.includes('marine-api')
          ? { ...marineLocation(), hourly: Object.fromEntries(Object.keys(marineLocation().hourly).map((k) => [k, k === 'time' ? time : fill(1)])) }
          : { ...weatherLocation(270), hourly: Object.fromEntries(Object.keys(weatherLocation(270).hourly).map((k) => [k, k === 'time' ? time : fill(5)])) };
        const count = q.get('latitude')!.split(',').length;
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => Array.from({ length: count }, () => one) };
      },
    });
    const lat = 35.1 * DEG, lon = -40.1 * DEG;
    const lateEvening = Date.UTC(2026, 11, 3, 23, 54);
    await env.ensure(lat, lon, T0, lateEvening);
    expect(env.sample(lat, lon, lateEvening)).not.toBeNull();
    expect(env.isLoaded(lat, lon, lateEvening)).toBe(true);
    const before = calls.length;
    await env.ensure(lat, lon, T0, lateEvening);
    expect(calls.length).toBe(before);
  });

  it('reports the reason when the API returns an error', async () => {
    const env = new OpenMeteoEnvironment({
      now: () => T0,
      fetch: async () => ({
        ok: false,
        status: 400,
        headers: { get: () => null },
        json: async () => ({ error: true, reason: 'Latitude must be in range of -90 to 90' }),
      }),
    });
    await expect(env.ensure(0.1, 0.1, T0, T0 + HOUR_MS)).rejects.toThrow(/Latitude must be in range/);
  });
});
