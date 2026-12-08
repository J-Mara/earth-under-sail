import { describe, expect, it } from 'vitest';
import { FlowData, sampleFlow, spacingFor, type Box, type FlowField } from '../src/data/flowField';
import { GriddedDataset, type LatLonDeg, type PointSeries } from '../src/data/grid';
import { OpenMeteoEnvironment, type FetchLike } from '../src/data/openMeteo';
import { DEG, HOUR_MS, KNOT } from '../src/sim/units';

const T0 = Date.UTC(2026, 11, 1, 0, 0, 0);

/** A view of the world centred on a point, `radius` degrees of arc across, as a box. */
function view(centreLat: number, centreLon: number, radius: number): Box {
  const south = Math.max(-90, centreLat - radius);
  const north = Math.min(90, centreLat + radius);
  const reach = Math.max(Math.abs(south), Math.abs(north)) >= 89 ? 180 : radius / Math.cos(Math.max(Math.abs(south), Math.abs(north)) * DEG);
  const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
  const all = reach >= 179;
  return { south, north, west: all ? -180 : wrap(centreLon - reach), east: all ? 180 : wrap(centreLon + reach), centreLat, centreLon, radius };
}

/**
 * A stand-in for the Open-Meteo forecast API: wind everywhere from the west
 * at a speed (m/s) equal to the latitude plus 100, so every point's answer is known.
 */
function fakeApi(requests: { points: number; url: string }[]): FetchLike {
  return async (url) => {
    const params = new URL(url).searchParams;
    const lats = params.get('latitude')!.split(',').map(Number);
    requests.push({ points: lats.length, url });
    const hours = 48;
    const body = lats.map((lat) => ({
      hourly_units: { wind_speed_10m: 'm/s', wind_direction_10m: '°' },
      hourly: {
        time: Array.from({ length: hours }, (_, k) => T0 / 1000 + k * 3600),
        wind_speed_10m: Array.from({ length: hours }, () => lat + 100),
        wind_direction_10m: Array.from({ length: hours }, () => 270),
      },
    }));
    return { ok: true, status: 200, headers: { get: () => String(lats.length) }, json: async () => (body.length === 1 ? body[0] : body) };
  };
}

describe('lattice spacing for an overlay', () => {
  it('is coarse for the whole globe and finer for a small area', () => {
    const globe = spacingFor(view(25, -36, 85));
    const ocean = spacingFor(view(40, -30, 20));
    const channel = spacingFor(view(50, -2, 2));
    expect(globe).toBe(15);
    expect(ocean).toBeLessThan(globe);
    expect(channel).toBeLessThan(ocean);
    expect(channel).toBeGreaterThanOrEqual(0.25);
  });
});

describe('GriddedDataset.ensureBox', () => {
  const dataset = (log: LatLonDeg[]) =>
    new GriddedDataset({
      name: 'box',
      spacingDeg: 5,
      channelCount: 1,
      now: () => T0,
      fetcher: async (points, startMs): Promise<PointSeries[]> => {
        log.push(...points);
        return points.map(() => ({ t0: startMs, step: HOUR_MS, channels: [new Float32Array(3)] }));
      },
    });

  it('loads every node in a box once, and none of them again', async () => {
    const log: LatLonDeg[] = [];
    const ds = dataset(log);
    await ds.ensureBox(10, -20, 30, 0, T0, T0 + HOUR_MS);
    // Latitudes 10 to 30 and longitudes -20 to 0 in steps of 5: five each way.
    expect(log).toHaveLength(25);
    expect(Math.min(...log.map((p) => p.lon))).toBe(-20);
    expect(Math.max(...log.map((p) => p.lat))).toBe(30);
    await ds.ensureBox(10, -20, 30, 0, T0, T0 + HOUR_MS);
    expect(log).toHaveLength(25);
    // A box that overlaps the first only fetches what is new.
    await ds.ensureBox(10, -10, 30, 10, T0, T0 + HOUR_MS);
    expect(log).toHaveLength(35);
  });

  it('copes with a box across the 180 degree line, and with a filter', async () => {
    const log: LatLonDeg[] = [];
    const ds = dataset(log);
    await ds.ensureBox(-5, 170, 5, -170, T0, T0 + HOUR_MS);
    expect(log).toHaveLength(15); // three latitudes by five longitudes: 170, 175, 180, -175, -170
    expect(new Set(log.map((p) => p.lon))).toEqual(new Set([170, 175, -180, -175, -170]));

    const picky: LatLonDeg[] = [];
    await dataset(picky).ensureBox(0, 0, 20, 20, T0, T0 + HOUR_MS, (p) => p.lat >= 10);
    expect(picky).toHaveLength(15);
    expect(picky.every((p) => p.lat >= 10)).toBe(true);
  });
});

describe('FlowData', () => {
  it('loads only the near side of the globe for a whole-world view', async () => {
    const requests: { points: number; url: string }[] = [];
    const api = new OpenMeteoEnvironment({ fetch: fakeApi(requests) });
    const flow = new FlowData(api);
    const globe = view(25, -36, 85);
    const wanted = flow.missing('wind', globe, T0, T0 + 24 * HOUR_MS);
    await flow.load('wind', globe, T0, T0 + 24 * HOUR_MS);
    const loaded = requests.reduce((sum, r) => sum + r.points, 0);
    // The whole 15 degree lattice is 24 x 13 = 312 nodes. A hemisphere and a margin is a little over half.
    expect(loaded).toBeGreaterThan(120);
    expect(loaded).toBeLessThan(215);
    expect(loaded).toBe(wanted);
    expect(flow.missing('wind', globe, T0, T0 + 24 * HOUR_MS)).toBe(0);
    expect(api.usage.cost).toBe(loaded);
    expect(requests[0].url).toContain('wind_speed_10m');
    expect(requests[0].url).toContain('gfs_seamless');

    // Asking again costs nothing.
    await flow.load('wind', globe, T0, T0 + 24 * HOUR_MS);
    expect(requests.reduce((sum, r) => sum + r.points, 0)).toBe(loaded);
  });

  it('gives the wind anywhere in view, blended between the nodes', async () => {
    const api = new OpenMeteoEnvironment({ fetch: fakeApi([]) });
    const flow = new FlowData(api);
    const box = view(40, -30, 20);
    await flow.load('wind', box, T0, T0 + 24 * HOUR_MS);
    const field = flow.field('wind', box, T0 + 5.5 * HOUR_MS);
    const out = { east: 0, north: 0 };
    for (const [lat, lon] of [[40, -30], [33.3, -41.7], [47.9, -12.2]]) {
      expect(sampleFlow(field, lat, lon, out)).toBe(true);
      // From the west at (latitude + 100) m/s: all of it towards the east.
      expect(out.east).toBeCloseTo(lat + 100, 3);
      expect(out.north).toBeCloseTo(0, 3);
    }
    // Outside what was loaded there is nothing to show.
    expect(sampleFlow(field, -10, -30, out)).toBe(false);
    expect(sampleFlow(field, 40, 100, out)).toBe(false);
  });
});

describe('FlowData while the view changes', () => {
  const out = { east: 0, north: 0 };

  it('keeps the lattice it has while the view is zoomed a little, instead of starting afresh at every step', async () => {
    const flow = new FlowData(new OpenMeteoEnvironment({ fetch: fakeApi([]) }));
    const wide = flow.spacing('wind', view(40, -30, 20));
    // Zoomed in by a quarter, a fresh choice might pick a finer lattice. The one in use still serves.
    expect(flow.spacing('wind', view(40, -30, 15))).toBe(wide);
    expect(flow.spacing('wind', view(40, -30, 26))).toBe(wide);
    // Zoomed right in, it no longer does.
    expect(flow.spacing('wind', view(40, -30, 2))).toBeLessThan(wide);
    // Each kind of flow keeps its own.
    expect(flow.spacing('current', view(40, -30, 2))).toBe(spacingFor(view(40, -30, 2)));
  });

  it('goes on showing the coarse picture when zoomed in, until the fine one has arrived', async () => {
    const requests: { points: number; url: string }[] = [];
    const flow = new FlowData(new OpenMeteoEnvironment({ fetch: fakeApi(requests) }));
    const wide = view(40, -30, 20);
    await flow.load('wind', wide, T0, T0 + 24 * HOUR_MS);
    const before = requests.length;

    // Zoom in on a spot. Nothing has been downloaded for the finer lattice yet...
    const close = view(41, -29, 2);
    expect(flow.spacing('wind', close)).toBeLessThan(1.5);
    expect(flow.missing('wind', close, T0, T0 + 24 * HOUR_MS)).toBeGreaterThan(0);
    const field = flow.field('wind', close, T0 + 2 * HOUR_MS);
    expect(requests.length).toBe(before);
    // ...but there is wind to draw all the same, taken from the coarse lattice.
    expect(sampleFlow(field, 41, -29, out)).toBe(true);
    expect(out.east).toBeCloseTo(141, 0);

    // Once the fine lattice is in, it is used.
    await flow.load('wind', close, T0, T0 + 24 * HOUR_MS);
    expect(flow.missing('wind', close, T0, T0 + 24 * HOUR_MS)).toBe(0);
    expect(sampleFlow(flow.field('wind', close, T0 + 2 * HOUR_MS), 41.3, -29.2, out)).toBe(true);
    expect(out.east).toBeCloseTo(141.3, 3);
  });

  it('does not fetch again just because the wanted span has crept forward, while the data still reaches far enough', async () => {
    const requests: { points: number; url: string }[] = [];
    const flow = new FlowData(new OpenMeteoEnvironment({ fetch: fakeApi(requests) }));
    const box = view(40, -30, 20);
    await flow.load('wind', box, T0, T0 + 48 * HOUR_MS, T0 + 24 * HOUR_MS);
    const first = requests.length;
    expect(first).toBeGreaterThan(0);
    // Later, asking for a little further ahead: what is held still covers what must be covered.
    await flow.load('wind', box, T0, T0 + 60 * HOUR_MS, T0 + 30 * HOUR_MS);
    expect(requests.length).toBe(first);
  });
});

describe('sampleFlow', () => {
  const field = (wraps: boolean, values: number[]): FlowField => ({
    kind: 'current',
    south: 0,
    west: wraps ? -180 : 10,
    spacing: wraps ? 90 : 10,
    nx: wraps ? 4 : 2,
    ny: 2,
    east: Float32Array.from(values),
    north: new Float32Array(values.length),
    wraps,
  });
  const out = { east: 0, north: 0 };

  it('blends the four nodes round a point', () => {
    const f = field(false, [0, 2 * KNOT, 0, 2 * KNOT]);
    expect(sampleFlow(f, 5, 15, out)).toBe(true);
    expect(out.east).toBeCloseTo(KNOT, 6);
    expect(sampleFlow(f, 0, 10, out)).toBe(true);
    expect(out.east).toBeCloseTo(0, 6);
    expect(sampleFlow(f, 10, 20, out)).toBe(true);
    expect(out.east).toBeCloseTo(2 * KNOT, 6);
  });

  it('has nothing to say beside a node with no data, or outside the field', () => {
    const f = field(false, [1, NaN, 1, 1]);
    expect(sampleFlow(f, 5, 15, out)).toBe(false);
    expect(sampleFlow(field(false, [1, 1, 1, 1]), 5, 25, out)).toBe(false);
    expect(sampleFlow(field(false, [1, 1, 1, 1]), -1, 15, out)).toBe(false);
  });

  it('joins up round the back of the world', () => {
    // Columns at -180, -90, 0 and 90 degrees. Half-way between 90 and 180 (which is -180 again).
    const f = field(true, [4, 0, 0, 2, 4, 0, 0, 2]);
    expect(sampleFlow(f, 45, 135, out)).toBe(true);
    expect(out.east).toBeCloseTo(3, 6);
  });
});
