import { describe, expect, it } from 'vitest';
import { LandTiles, mercatorX, mercatorY, type FetchBytes } from '../src/data/landTiles';
import { decodeLayerPolygons, rasterisePolygons } from '../src/data/vectorTile';
import type { LandSource } from '../src/sim/env/land';
import { ManualEnvironment } from '../src/sim/env/manual';
import { DEG, KNOT } from '../src/sim/units';
import { World } from '../src/sim/world';

// ---- A tiny vector-tile writer, just enough to build test tiles ----

function varint(n: number): number[] {
  const out: number[] = [];
  while (n >= 128) {
    out.push((n % 128) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}
const lengthDelimited = (field: number, bytes: number[]): number[] => [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes];
const zigzag = (n: number): number => (n < 0 ? -n * 2 - 1 : n * 2);

/** Encode rings (arrays of [x, y]) as one polygon feature's geometry. */
function geometry(rings: [number, number][][]): number[] {
  const out: number[] = [];
  let cx = 0, cy = 0;
  for (const ring of rings) {
    out.push(...varint((1 << 3) | 1), ...varint(zigzag(ring[0][0] - cx)), ...varint(zigzag(ring[0][1] - cy)));
    [cx, cy] = ring[0];
    out.push(...varint(((ring.length - 1) << 3) | 2));
    for (let i = 1; i < ring.length; i++) {
      out.push(...varint(zigzag(ring[i][0] - cx)), ...varint(zigzag(ring[i][1] - cy)));
      [cx, cy] = ring[i];
    }
    out.push(...varint((1 << 3) | 7));
  }
  return out;
}

function feature(type: number, rings: [number, number][][]): number[] {
  // tags (field 2) come first to check that unwanted fields are skipped properly.
  return [...lengthDelimited(2, [0, 0]), ...varint(3 * 8), type, ...lengthDelimited(4, geometry(rings))];
}

function layer(name: string, features: number[][], extent = 4096): number[] {
  return [
    ...varint(15 * 8), 2,
    ...lengthDelimited(1, [...new TextEncoder().encode(name)]),
    ...features.flatMap((f) => lengthDelimited(2, f)),
    ...lengthDelimited(3, [...new TextEncoder().encode('class')]),
    ...varint(5 * 8), ...varint(extent),
  ];
}

const tile = (...layers: number[][]): Uint8Array => Uint8Array.from(layers.flatMap((l) => lengthDelimited(3, l)));

const square = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const reversed = (ring: [number, number][]): [number, number][] => [...ring].reverse();

describe('vector tile decoding', () => {
  it('finds the named layer among others and reads its rings', () => {
    const data = tile(
      layer('roads', [feature(2, [square(0, 0, 100, 100)])]),
      layer('water', [feature(3, [square(0, 0, 4096, 4096), reversed(square(1000, 1000, 2000, 2000))])]),
    );
    const water = decodeLayerPolygons(data, 'water')!;
    expect(water.extent).toBe(4096);
    expect(water.rings.length).toBe(2);
    expect([...water.rings[0]]).toEqual([0, 0, 4096, 0, 4096, 4096, 0, 4096]);
    expect([...water.rings[1]]).toEqual([1000, 2000, 2000, 2000, 2000, 1000, 1000, 1000]);
    expect(decodeLayerPolygons(data, 'parks')).toBeNull();
  });

  it('ignores features that are not polygons', () => {
    const data = tile(layer('water', [feature(1, [square(0, 0, 10, 10)]), feature(3, [square(0, 0, 50, 50)])]));
    expect(decodeLayerPolygons(data, 'water')!.rings.length).toBe(1);
  });
});

describe('rasterising polygons', () => {
  const at = (mask: Uint8Array, size: number, x: number, y: number) => mask[y * size + x];

  it('fills a polygon and leaves its hole empty', () => {
    const size = 64; // 64 tile units per cell
    const mask = rasterisePolygons({ extent: 4096, rings: [Int32Array.from(square(0, 0, 4096, 4096).flat()), Int32Array.from(reversed(square(1024, 1024, 2048, 2048)).flat())] }, size);
    expect(at(mask, size, 2, 2)).toBe(1); // water
    expect(at(mask, size, 20, 20)).toBe(0); // the island
    expect(at(mask, size, 15, 20)).toBe(1);
    expect(at(mask, size, 16, 20)).toBe(0); // island edge falls exactly on a cell boundary
    expect(at(mask, size, 31, 31)).toBe(0);
    expect(at(mask, size, 32, 32)).toBe(1);
    const water = mask.reduce((a, b) => a + b, 0);
    expect(water).toBe(64 * 64 - 16 * 16);
  });

  it('counts overlapping shapes as inside, and a shape partly off the tile', () => {
    const size = 32;
    const rings = [
      Int32Array.from(square(0, 0, 2048, 2048).flat()),
      Int32Array.from(square(1024, 1024, 3072, 3072).flat()), // overlaps the first
      Int32Array.from(square(3500, -500, 5000, 600).flat()), // sticks out past the tile
    ];
    const mask = rasterisePolygons({ extent: 4096, rings }, size);
    expect(at(mask, size, 12, 12)).toBe(1); // in the overlap
    expect(at(mask, size, 20, 20)).toBe(1);
    expect(at(mask, size, 28, 28)).toBe(0);
    expect(at(mask, size, 30, 2)).toBe(1);
    expect(at(mask, size, 30, 6)).toBe(0);
  });
});

// ---- A fake map server: all sea, except one round island ----

const ISLAND = { lat: 20 * DEG, lon: -30 * DEG, radius: 0.0002 }; // radius as a fraction of the world map: about 8 km

function fakeMap(requests: string[]): FetchBytes {
  return async (url) => {
    requests.push(url);
    if (!url.includes('/tiles/')) {
      return { ok: true, status: 200, json: async () => ({ tiles: ['https://example.test/tiles/{z}/{x}/{y}.pbf'] }), arrayBuffer: async () => new ArrayBuffer(0) };
    }
    const [z, x, y] = url.match(/tiles\/(\d+)\/(\d+)\/(\d+)\.pbf/)!.slice(1).map(Number);
    const n = 2 ** z;
    // The island outline in this tile's own coordinates.
    const ring: [number, number][] = [];
    for (let k = 0; k < 48; k++) {
      const a = (-k / 48) * 2 * Math.PI; // wound opposite to the sea square, making it a hole
      const mx = mercatorX(ISLAND.lon) + ISLAND.radius * Math.cos(a);
      const my = mercatorY(ISLAND.lat) + ISLAND.radius * Math.sin(a);
      ring.push([Math.round((mx * n - x) * 4096), Math.round((my * n - y) * 4096)]);
    }
    const bytes = tile(layer('water', [feature(3, [square(-64, -64, 4160, 4160), ring])]));
    return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => bytes.buffer as ArrayBuffer };
  };
}

describe('LandTiles', () => {
  it('knows nothing until loaded, then tells land from sea', async () => {
    const requests: string[] = [];
    const land = new LandTiles({ fetch: fakeMap(requests) });
    expect(land.isLand(ISLAND.lat, ISLAND.lon)).toBeNull();
    await land.ensure(ISLAND.lat, ISLAND.lon, 3000);
    expect(land.isLand(ISLAND.lat, ISLAND.lon)).toBe(true);
    expect(land.isLand(ISLAND.lat + 0.3 * DEG, ISLAND.lon)).toBe(false);
    expect(land.version).toBeGreaterThan(0);
  });

  it('places the shoreline to within a few tens of metres', async () => {
    const land = new LandTiles({ fetch: fakeMap([]) });
    // Walk east from the island's centre until the water starts.
    const shoreLon = ISLAND.lon + ISLAND.radius * 2 * Math.PI; // the island's eastern edge, exactly
    await land.ensure(ISLAND.lat, shoreLon, 2000);
    const metresPerRadian = 6_371_000 * Math.cos(ISLAND.lat);
    expect(land.isLand(ISLAND.lat, shoreLon - 40 / metresPerRadian)).toBe(true);
    expect(land.isLand(ISLAND.lat, shoreLon + 40 / metresPerRadian)).toBe(false);
  });

  it('fetches only coarse tiles in open ocean, and fine tiles near land', async () => {
    const requests: string[] = [];
    const land = new LandTiles({ fetch: fakeMap(requests) });
    await land.ensure(5 * DEG, 60 * DEG, 3000);
    expect(requests.filter((u) => u.includes('/tiles/12/')).length).toBe(0);
    expect(requests.filter((u) => u.includes('/tiles/9/')).length).toBeGreaterThan(0);
    expect(land.isLand(5 * DEG, 60 * DEG)).toBe(false);

    const before = requests.length;
    await land.ensure(5 * DEG, 60 * DEG, 3000);
    expect(requests.length).toBe(before); // nothing new to fetch

    await land.ensure(ISLAND.lat, ISLAND.lon, 3000);
    expect(requests.filter((u) => u.includes('/tiles/12/')).length).toBeGreaterThan(0);
  });

  it('treats the far south as land and the far north as sea', () => {
    const land = new LandTiles({ fetch: fakeMap([]) });
    expect(land.isLand(-88 * DEG, 0)).toBe(true);
    expect(land.isLand(88 * DEG, 0)).toBe(false);
  });

  it('reports a failed download and can try again', async () => {
    let fail = true;
    const working = fakeMap([]);
    const land = new LandTiles({ fetch: async (url) => (fail ? { ok: false, status: 503, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) } : working(url)) });
    await expect(land.ensure(0, 0, 1000)).rejects.toThrow(/503/);
    fail = false;
    await land.ensure(0, 0, 1000);
    expect(land.isLand(0, 0)).toBe(false);
  });
});

describe('running aground', () => {
  /** Land everywhere north of a line. */
  const coastAt = (lat: number): LandSource => ({ version: 1, isLand: (pointLat) => pointLat > lat });

  it('stops the boat at the shore and holds it there', () => {
    const env = new ManualEnvironment().setWind(12 * KNOT, 270 * DEG); // westerly: a reach going north
    const world = new World(env, { lat: 10 * DEG, lon: 0, heading: 0, time: 0 });
    world.wavesEnabled = false;
    world.state.u = 3;
    const shore = 10 * DEG + 100 / 6_371_000; // 100 m ahead
    world.land = coastAt(shore);
    let sawAground = false;
    for (let i = 0; i < 1200; i++) {
      world.advance(0.1);
      sawAground ||= world.aground;
      expect(world.state.lat).toBeLessThanOrEqual(shore);
    }
    expect(sawAground).toBe(true);
    expect(world.aground).toBe(true);
    expect(world.telemetry.sog).toBeLessThan(0.5);
    expect((shore - world.state.lat) * 6_371_000).toBeLessThan(5); // right at the water's edge
  });

  it('lets the boat sail off again once pointed at open water', () => {
    const env = new ManualEnvironment().setWind(12 * KNOT, 270 * DEG);
    const world = new World(env, { lat: 10 * DEG, lon: 0, heading: 0, time: 0 });
    world.wavesEnabled = false;
    world.state.u = 3;
    const shore = 10 * DEG + 30 / 6_371_000;
    world.land = coastAt(shore);
    for (let i = 0; i < 300; i++) world.advance(0.1);
    expect(world.aground).toBe(true);
    world.state.heading = 180 * DEG; // turned round by the crew
    for (let i = 0; i < 600; i++) world.advance(0.1);
    expect(world.aground).toBe(false);
    expect((shore - world.state.lat) * 6_371_000).toBeGreaterThan(50);
  });

  it('lets a boat that starts on land move, and says so', () => {
    const env = new ManualEnvironment().setWind(12 * KNOT, 270 * DEG);
    const world = new World(env, { lat: 10 * DEG, lon: 0, heading: 180 * DEG, time: 0 });
    world.land = coastAt(10 * DEG - 20 / 6_371_000); // the start point is 20 m inland
    world.state.u = 2;
    world.advance(0.5);
    expect(world.onLand).toBe(true);
    for (let i = 0; i < 300; i++) world.advance(0.1);
    expect(world.onLand).toBe(false); // has slid back into the water
    expect(world.aground).toBe(false);
  });
});
