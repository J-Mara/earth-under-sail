/**
 * The wind overlay's whole-globe grid.
 *
 * The fault this cures (found in play-testing): the wind drawn on the map
 * changed, often dramatically, as the map was zoomed, because each zoom
 * level blended a different handful of far-apart points. The cure is to
 * draw every zoom level from one grid.
 */
import { describe, expect, it } from 'vitest';
import { sampleFlow, type Box } from '../src/data/flowField';
import { WindGrid, cutFor } from '../src/data/windGrid';
import { HOUR_MS } from '../src/sim/units';

const NOW = Date.UTC(2026, 11, 8, 13, 10);
const STEP = Date.UTC(2026, 11, 8, 12);

/** A made-up wind with plenty of detail in it, so that points far apart say little about each other. */
const windAt = (lat: number, lon: number, hours = 0) => ({
  east: 8 * Math.sin((lat * Math.PI) / 23) * Math.cos(((lon + 7 * hours) * Math.PI) / 31) + 3,
  north: 6 * Math.cos((lat * Math.PI) / 17) * Math.sin(((lon + 7 * hours) * Math.PI) / 19),
});

/** A pretend ERDDAP server holding that wind on a half-degree grid every three hours. */
function pretendServer(opts: { fail?: boolean; holdsUntil?: number } = {}) {
  const urls: string[] = [];
  const fetchFn = async (url: string) => {
    urls.push(url);
    if (opts.fail) return { ok: false, status: 503, json: async () => null };
    // variable[(time)][(north):stride:(south)][(west):stride:(east)], twice over.
    const m = /ugrd10m\[\((.+?)\)\]\[\((.+?)\):(\d+):\((.+?)\)\]\[\((.+?)\):(\d+):\((.+?)\)\]/.exec(decodeURIComponent(url));
    if (!m) throw new Error(`unexpected request ${url}`);
    let time = Date.parse(m[1]);
    // Asked for a time past the end of what it holds, a real server answers with the last step it has.
    if (opts.holdsUntil !== undefined) time = Math.min(time, opts.holdsUntil);
    const [north, stride, south, west, , east] = [Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7])];
    const rows: unknown[] = [];
    for (let lat = north; lat >= south - 1e-9; lat -= 0.5 * stride) {
      for (let lon = west; lon <= Math.min(east, 359.5) + 1e-9; lon += 0.5 * stride) {
        const w = windAt(lat, lon, (time - STEP) / HOUR_MS);
        rows.push([new Date(time).toISOString().replace('.000Z', 'Z'), lat, lon, w.east, w.north]);
      }
    }
    return { ok: true, status: 200, json: async () => ({ table: { columnNames: ['time', 'latitude', 'longitude', 'ugrd10m', 'vgrd10m'], rows } }) };
  };
  return { urls, fetchFn };
}

/** A view of the map: so many degrees tall and wide, centred on a place. */
function view(centreLat: number, centreLon: number, height: number, width = height * 1.6): Box {
  const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
  return { south: Math.max(-90, centreLat - height / 2), north: Math.min(90, centreLat + height / 2), west: wrap(centreLon - width / 2), east: wrap(centreLon + width / 2), centreLat, centreLon, radius: Math.min(90, Math.hypot(height, width) / 2) };
}

const WHOLE_GLOBE: Box = { south: -90, north: 90, west: -180, east: 180, centreLat: 20, centreLon: -30, radius: 90 };

describe('the wind grid', () => {
  it('fetches the whole globe in one request, and reads back the wind it was given', async () => {
    const server = pretendServer();
    const grid = new WindGrid({ fetch: server.fetchFn, now: () => NOW });
    expect(grid.has(WHOLE_GLOBE, NOW)).toBe(false);
    await grid.load(WHOLE_GLOBE, NOW);
    expect(server.urls.length).toBe(1);
    expect(grid.has(WHOLE_GLOBE, NOW)).toBe(true);
    const field = grid.field(WHOLE_GLOBE, NOW)!;
    expect(field.spacing).toBe(2);
    const out = { east: 0, north: 0 };
    // At the grid's own points, exactly; all round the world, both sides of the date line and of Greenwich.
    for (const [lat, lon] of [[40, -30], [-34, 18], [0, 180], [0, -180], [62, -2], [62, 0], [-78, 358 - 360], [10, 178]]) {
      expect(sampleFlow(field, lat, lon, out)).toBe(true);
      const truth = windAt(lat, ((lon % 360) + 360) % 360);
      expect(out.east).toBeCloseTo(truth.east, 4);
      expect(out.north).toBeCloseTo(truth.north, 4);
    }
    // A second look at the same time costs nothing.
    await grid.load(WHOLE_GLOBE, NOW + 10 * 60_000);
    expect(server.urls.length).toBe(1);
  });

  it('draws the same wind zoomed in as zoomed out, with more detail and nothing contradicted', async () => {
    const server = pretendServer();
    const grid = new WindGrid({ fetch: server.fetchFn, now: () => NOW });
    await grid.load(WHOLE_GLOBE, NOW);
    const far = grid.field(WHOLE_GLOBE, NOW)!;
    const close = view(44, -31, 12);
    // Before the close view's own box arrives, the globe's wind is what is shown: never a blank, never other data.
    expect(grid.field(close, NOW)).toBe(far);
    await grid.load(close, NOW);
    const near = grid.field(close, NOW)!;
    expect(near.spacing).toBe(0.5);
    const a = { east: 0, north: 0 };
    const b = { east: 0, north: 0 };
    // Wherever both have a grid point they agree exactly: zooming in adds to the picture and does not change it.
    for (let lat = 40; lat <= 48; lat += 2) {
      for (let lon = -38; lon <= -24; lon += 2) {
        expect(sampleFlow(far, lat, lon, a)).toBe(true);
        expect(sampleFlow(near, lat, lon, b)).toBe(true);
        expect(b.east).toBeCloseTo(a.east, 5);
        expect(b.north).toBeCloseTo(a.north, 5);
      }
    }
    // Between the globe's points the close view knows better.
    sampleFlow(near, 43.5, -30.5, b);
    expect(b.east).toBeCloseTo(windAt(43.5, 329.5).east, 4);
    // A small move of the map, or zooming further in, needs nothing new.
    const sent = server.urls.length;
    expect(grid.has(view(45, -29, 8), NOW)).toBe(true);
    await grid.load(view(45, -29, 8), NOW);
    expect(server.urls.length).toBe(sent);
  });

  it('pieces together a view that lies across the Greenwich meridian', async () => {
    // The grid's longitudes run 0 to 359.5, so such a view is its two ends.
    const server = pretendServer();
    const grid = new WindGrid({ fetch: server.fetchFn, now: () => NOW });
    const channel = view(50, -1, 10);
    await grid.load(channel, NOW);
    // The globe, and the box in two halves.
    expect(server.urls.length).toBe(3);
    const field = grid.field(channel, NOW)!;
    const out = { east: 0, north: 0 };
    for (const lon of [-6.5, -0.5, 0, 0.5, 4]) {
      expect(sampleFlow(field, 50.5, lon, out)).toBe(true);
      expect(out.east).toBeCloseTo(windAt(50.5, (lon + 360) % 360).east, 4);
      expect(out.north).toBeCloseTo(windAt(50.5, (lon + 360) % 360).north, 4);
    }
  });

  it('takes every other point when a close view is too big for full detail, and leaves big views to the globe', () => {
    expect(cutFor(view(40, -30, 12))?.stride).toBe(1);
    expect(cutFor(view(40, -30, 44, 110))?.stride).toBe(2);
    expect(cutFor(view(40, -30, 80))).toBeNull();
    expect(cutFor(WHOLE_GLOBE)).toBeNull();
    // Looking down on a pole every longitude is in view: the box goes all the way round.
    const polar = cutFor({ south: 70, north: 90, west: -180, east: 180, centreLat: 88, centreLon: 0, radius: 20 });
    expect(polar?.span).toBe(360);
  });

  it('shows the nearest step it has while the one wanted is on its way', async () => {
    const server = pretendServer();
    const grid = new WindGrid({ fetch: server.fetchFn, now: () => NOW });
    await grid.load(WHOLE_GLOBE, NOW);
    const threeHoursOn = NOW + 3 * HOUR_MS;
    expect(grid.has(WHOLE_GLOBE, threeHoursOn)).toBe(false);
    expect(grid.field(WHOLE_GLOBE, threeHoursOn)).toBe(grid.field(WHOLE_GLOBE, NOW));
    // But not one from another day.
    expect(grid.field(WHOLE_GLOBE, NOW + 30 * HOUR_MS)).toBeNull();
    await grid.load(WHOLE_GLOBE, threeHoursOn);
    expect(grid.field(WHOLE_GLOBE, threeHoursOn)).not.toBe(grid.field(WHOLE_GLOBE, NOW));
  });

  it('knows what it can be asked, and gives up politely when the server fails', async () => {
    const grid = new WindGrid({ fetch: pretendServer().fetchFn, now: () => NOW });
    expect(grid.usable(NOW)).toBe(true);
    expect(grid.usable(NOW + 3 * 24 * HOUR_MS)).toBe(true);
    // Before the grid's first day, and beyond the end of the forecast, there is nothing.
    expect(grid.usable(Date.UTC(2021, 5, 1))).toBe(false);
    expect(grid.usable(NOW + 12 * 24 * HOUR_MS)).toBe(false);

    const down = new WindGrid({ fetch: pretendServer({ fail: true }).fetchFn, now: () => NOW });
    await expect(down.load(WHOLE_GLOBE, NOW)).rejects.toThrow();
    // The map then falls back on Open-Meteo, and the server is left alone for a while.
    expect(down.usable(NOW)).toBe(false);
    expect(down.field(WHOLE_GLOBE, NOW)).toBeNull();
  });

  it('does not pass off another time as the one asked for', async () => {
    // A server whose forecast stops short of the time wanted answers with its last step.
    const server = pretendServer({ holdsUntil: STEP });
    const grid = new WindGrid({ fetch: server.fetchFn, now: () => NOW });
    await expect(grid.load(WHOLE_GLOBE, NOW + 48 * HOUR_MS)).rejects.toThrow(/nothing for/);
  });
});
