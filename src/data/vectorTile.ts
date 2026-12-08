/**
 * Reads water polygons out of a map vector tile and paints them into a
 * simple grid of water / not-water cells.
 *
 * The map is drawn from "vector tiles": small binary files, one per square
 * of the map at each zoom level, holding shapes such as roads, buildings
 * and water. The same tiles that draw the map are used here to decide where
 * the boat can float, so what you see on the chart is what you hit.
 *
 * Format: Mapbox Vector Tile 2.1 (https://github.com/mapbox/vector-tile-spec),
 * which is Protocol Buffers. Only the small part needed is decoded.
 */

/** Rings of one tile layer, in tile units. Each ring is [x0, y0, x1, y1, ...]. */
export interface TilePolygons {
  /** Width and height of the tile in tile units (normally 4096). */
  extent: number;
  rings: Int32Array[];
}

/** Minimal Protocol Buffers reader. */
class Reader {
  pos: number;
  constructor(readonly buf: Uint8Array, start = 0, readonly end = buf.length) {
    this.pos = start;
  }

  /** Variable-length integer. Values here fit comfortably in a double. */
  varint(): number {
    let result = 0;
    let scale = 1;
    for (;;) {
      if (this.pos >= this.end) throw new Error('Vector tile ended unexpectedly');
      const byte = this.buf[this.pos++];
      result += (byte & 0x7f) * scale;
      if (byte < 0x80) return result;
      scale *= 128;
    }
  }

  /** Skip a field of the given wire type. */
  skip(wireType: number): void {
    if (wireType === 0) this.varint();
    else if (wireType === 1) this.pos += 8;
    else if (wireType === 2) {
      // Read the length first: `this.pos += this.varint()` would add to the position from before the read.
      const length = this.varint();
      this.pos += length;
    } else if (wireType === 5) this.pos += 4;
    else throw new Error(`Unsupported wire type ${wireType} in vector tile`);
    if (this.pos > this.end) throw new Error('Vector tile ended unexpectedly');
  }
}

const POLYGON = 3;
const decoder = new TextDecoder();

/**
 * Extract all polygon rings from one named layer of a tile.
 * Returns null if the tile has no such layer (for example no water at all).
 */
export function decodeLayerPolygons(tile: Uint8Array, layerName: string): TilePolygons | null {
  const top = new Reader(tile);
  while (top.pos < top.end) {
    const tag = top.varint();
    if (tag >> 3 !== 3 || (tag & 7) !== 2) {
      top.skip(tag & 7);
      continue;
    }
    const length = top.varint();
    const layer = readLayer(tile, top.pos, top.pos + length, layerName);
    top.pos += length;
    if (layer) return layer;
  }
  return null;
}

function readLayer(buf: Uint8Array, start: number, end: number, wanted: string): TilePolygons | null {
  const r = new Reader(buf, start, end);
  let name = '';
  let extent = 4096;
  const features: [start: number, end: number][] = [];
  while (r.pos < r.end) {
    const tag = r.varint();
    const field = tag >> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 2) {
      const length = r.varint();
      name = decoder.decode(buf.subarray(r.pos, r.pos + length));
      r.pos += length;
      if (name !== wanted) return null;
    } else if (field === 2 && wire === 2) {
      const length = r.varint();
      features.push([r.pos, r.pos + length]);
      r.pos += length;
    } else if (field === 5 && wire === 0) {
      extent = r.varint();
    } else {
      r.skip(wire);
    }
  }
  if (name !== wanted) return null;

  const rings: Int32Array[] = [];
  for (const [fStart, fEnd] of features) readFeature(buf, fStart, fEnd, rings);
  return { extent, rings };
}

function readFeature(buf: Uint8Array, start: number, end: number, rings: Int32Array[]): void {
  const r = new Reader(buf, start, end);
  let type = 0;
  let geomStart = -1;
  let geomEnd = -1;
  while (r.pos < r.end) {
    const tag = r.varint();
    const field = tag >> 3;
    const wire = tag & 7;
    if (field === 3 && wire === 0) {
      type = r.varint();
    } else if (field === 4 && wire === 2) {
      const length = r.varint();
      geomStart = r.pos;
      geomEnd = r.pos + length;
      r.pos = geomEnd;
    } else {
      r.skip(wire);
    }
  }
  if (type !== POLYGON || geomStart < 0) return;

  // Geometry is a list of pen commands: move to, line to, close path.
  const g = new Reader(buf, geomStart, geomEnd);
  let x = 0;
  let y = 0;
  let ring: number[] = [];
  while (g.pos < g.end) {
    const command = g.varint();
    const id = command & 7;
    const count = command >> 3;
    if (id === 1 || id === 2) {
      for (let i = 0; i < count; i++) {
        x += zigzag(g.varint());
        y += zigzag(g.varint());
        if (id === 1) ring = [];
        ring.push(x, y);
      }
    } else if (id === 7) {
      if (ring.length >= 6) rings.push(Int32Array.from(ring));
      ring = [];
    } else {
      throw new Error(`Unknown geometry command ${id} in vector tile`);
    }
  }
}

/** Signed values are stored "zigzag" encoded: 0, -1, 1, -2, 2 ... as 0, 1, 2, 3, 4. */
const zigzag = (n: number): number => (n % 2 === 0 ? n / 2 : -(n + 1) / 2);

/**
 * Paint polygons into a `size` x `size` grid: 1 inside, 0 outside.
 *
 * Uses the non-zero winding rule, as the tile format requires: outer rings
 * run one way round and holes (islands in the water) the other, so a point
 * is inside when the rings around it do not cancel out. Overlapping shapes
 * (a river mouth over the sea) therefore still count as inside.
 */
export function rasterisePolygons(polygons: TilePolygons, size: number): Uint8Array {
  const out = new Uint8Array(size * size);
  const scale = size / polygons.extent;
  // For each row of cells, the x positions where ring edges cross its centre line, and which way.
  const crossings: number[][] = Array.from({ length: size }, () => []);

  for (const ring of polygons.rings) {
    const n = ring.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = ring[i * 2] * scale, y0 = ring[i * 2 + 1] * scale;
      const x1 = ring[j * 2] * scale, y1 = ring[j * 2 + 1] * scale;
      if (y0 === y1) continue;
      const direction = y1 > y0 ? 1 : -1;
      const top = Math.min(y0, y1);
      const bottom = Math.max(y0, y1);
      // Rows whose centre (row + 0.5) lies in [top, bottom).
      const first = Math.max(0, Math.ceil(top - 0.5));
      const last = Math.min(size - 1, Math.ceil(bottom - 0.5) - 1);
      for (let row = first; row <= last; row++) {
        const t = (row + 0.5 - y0) / (y1 - y0);
        crossings[row].push(x0 + t * (x1 - x0), direction);
      }
    }
  }

  for (let row = 0; row < size; row++) {
    const list = crossings[row];
    const count = list.length / 2;
    if (count === 0) continue;
    const order = Array.from({ length: count }, (_, k) => k).sort((a, b) => list[a * 2] - list[b * 2]);
    let winding = 0;
    for (let k = 0; k < count - 1; k++) {
      winding += list[order[k] * 2 + 1];
      if (winding === 0) continue;
      // Fill cells whose centre lies between this crossing and the next.
      const from = Math.max(0, Math.ceil(list[order[k] * 2] - 0.5));
      const to = Math.min(size - 1, Math.ceil(list[order[k + 1] * 2] - 0.5) - 1);
      if (to >= from) out.fill(1, row * size + from, row * size + to + 1);
    }
  }
  return out;
}
