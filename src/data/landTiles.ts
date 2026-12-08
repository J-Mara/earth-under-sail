/**
 * Land and water from the same OpenStreetMap vector tiles that draw the map.
 *
 * Two levels of detail are kept:
 *  - coarse tiles (zoom 9, about 80 km across, 150 m cells) are always
 *    loaded around the boat. Open-ocean tiles are a few dozen bytes.
 *  - fine tiles (zoom 12, about 10 km across, 10 m cells) are loaded only
 *    when the coarse level shows land nearby.
 * So a boat in mid-ocean costs almost nothing, and a boat near a coast gets
 * a shoreline accurate to about a boat length.
 *
 * Data: (c) OpenStreetMap contributors, ODbL, served by OpenFreeMap.
 */

import type { LandSource } from '../sim/env/land';
import { EARTH_MEAN_RADIUS } from '../sim/geo/geodesy';
import { DEG } from '../sim/units';
import { decodeLayerPolygons, rasterisePolygons } from './vectorTile';

const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
/** Map zoom levels used at true scale: tiles about 80 km and 10 km across. */
const COARSE_ZOOM = 9;
const FINE_ZOOM = 12;
const WATER_LAYER = 'water';
/** Web Mercator maps stop here. */
const MAX_LAT = 85.0511 * DEG;

interface Level {
  zoom: number;
  /** Cells per tile side. */
  size: number;
  /** Most tiles kept in memory. */
  limit: number;
  /** Tile masks: 1 = water, 0 = land. */
  tiles: Map<string, Uint8Array>;
  pending: Map<string, Promise<void>>;
  /** The tile found by the last lookup, so runs of nearby lookups skip the map. */
  last: { x: number; y: number; tile: Uint8Array | undefined } | null;
}

export type FetchBytes = (url: string) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface LandTilesOptions {
  fetch?: FetchBytes;
  tileJsonUrl?: string;
}

export class LandTiles implements LandSource {
  version = 0;
  /** Number of tiles downloaded this session. */
  downloads = 0;

  private readonly coarse: Level = { zoom: COARSE_ZOOM, size: 512, limit: 64, tiles: new Map(), pending: new Map(), last: null };
  private readonly fine: Level = { zoom: FINE_ZOOM, size: 1024, limit: 24, tiles: new Map(), pending: new Map(), last: null };
  private readonly fetchFn: FetchBytes;
  private readonly tileJsonUrl: string;
  private template: Promise<string> | null = null;

  constructor(opts: LandTilesOptions = {}) {
    this.fetchFn = opts.fetch ?? ((url) => fetch(url));
    this.tileJsonUrl = opts.tileJsonUrl ?? TILEJSON_URL;
  }

  /**
   * Suit the detail of the map to the size of the world being sailed on.
   * On a globe shrunk `scale` times, a boat length covers `scale` times as
   * much of the real coast, and the view reaches `scale` times as far, so
   * correspondingly coarser tiles give the same detail as seen from the boat.
   */
  setScale(scale: number): void {
    const steps = Math.max(0, Math.round(Math.log2(Math.max(1, scale))));
    const coarse = Math.max(1, COARSE_ZOOM - steps);
    const fine = Math.max(coarse + 1, FINE_ZOOM - steps);
    if (coarse === this.coarse.zoom && fine === this.fine.zoom) return;
    for (const [level, zoom] of [[this.coarse, coarse], [this.fine, fine]] as const) {
      level.zoom = zoom;
      level.tiles.clear();
      level.last = null;
    }
    this.version++;
  }

  isLand(lat: number, lon: number): boolean | null {
    // Beyond the edge of the map: Antarctica is land, the Arctic is ocean.
    if (Math.abs(lat) > MAX_LAT) return lat < 0;
    const fine = lookup(this.fine, lat, lon);
    if (fine !== null) return fine === 0;
    const coarse = lookup(this.coarse, lat, lon);
    return coarse === null ? null : coarse === 0;
  }

  /**
   * Load the map around a point. Safe to call often; does nothing once loaded.
   * @param radius fine detail is loaded if there is any land within this many metres
   * @param coarseRadius the coarse map is loaded out to here (for drawing distant land)
   */
  async ensure(lat: number, lon: number, radius: number, coarseRadius = radius): Promise<void> {
    if (Math.abs(lat) > MAX_LAT) return;
    const box = (r: number) => {
      const dLat = r / EARTH_MEAN_RADIUS;
      const dLon = r / (EARTH_MEAN_RADIUS * Math.max(0.05, Math.cos(lat)));
      return [Math.max(-MAX_LAT, lat - dLat), Math.min(MAX_LAT, lat + dLat), lon - dLon, lon + dLon] as const;
    };
    await this.loadBox(this.coarse, ...box(Math.max(radius, coarseRadius)));
    const near = box(radius);
    if (this.landInBox(...near)) await this.loadBox(this.fine, ...near);
  }

  /** True if the coarse map shows any land (or is missing) inside a box. */
  private landInBox(south: number, north: number, west: number, east: number): boolean {
    const { zoom, size } = this.coarse;
    const cells = 2 ** zoom * size;
    const x0 = Math.floor(mercatorX(west) * cells);
    const x1 = Math.floor(mercatorX(east) * cells);
    const y0 = Math.floor(mercatorY(north) * cells);
    const y1 = Math.floor(mercatorY(south) * cells);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const tile = this.coarse.tiles.get(tileKey(zoom, Math.floor(x / size), Math.floor(y / size)));
        if (!tile) return true;
        if (tile[mod(y, size) * size + mod(x, size)] === 0) return true;
      }
    }
    return false;
  }

  private async loadBox(level: Level, south: number, north: number, west: number, east: number): Promise<void> {
    const n = 2 ** level.zoom;
    const x0 = Math.floor(mercatorX(west) * n);
    const x1 = Math.floor(mercatorX(east) * n);
    const y0 = clampInt(Math.floor(mercatorY(north) * n), 0, n - 1);
    const y1 = clampInt(Math.floor(mercatorY(south) * n), 0, n - 1);
    const jobs: Promise<void>[] = [];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) jobs.push(this.loadTile(level, mod(x, n), y));
    }
    await Promise.all(jobs);
  }

  private loadTile(level: Level, x: number, y: number): Promise<void> {
    const zoom = level.zoom;
    const key = tileKey(zoom, x, y);
    if (level.tiles.has(key)) return Promise.resolve();
    const inFlight = level.pending.get(key);
    if (inFlight) return inFlight;

    const job = (async () => {
      const template = await this.tileTemplate();
      const url = template.replace('{z}', String(zoom)).replace('{x}', String(x)).replace('{y}', String(y));
      const res = await this.fetchFn(url);
      if (!res.ok) throw new Error(`Map tile request failed: HTTP ${res.status}`);
      const polygons = decodeLayerPolygons(new Uint8Array(await res.arrayBuffer()), WATER_LAYER);
      // A tile with no water layer at all is entirely land.
      const mask = polygons ? rasterisePolygons(polygons, level.size) : new Uint8Array(level.size * level.size);
      // (The size of the world may have been changed while this was on its way: a tile for the old detail is no use.)
      if (level.zoom !== zoom) return;
      level.tiles.set(key, mask);
      level.last = null;
      // Forget the tile loaded longest ago once over the limit.
      if (level.tiles.size > level.limit) level.tiles.delete(level.tiles.keys().next().value!);
      this.downloads++;
      this.version++;
    })().finally(() => level.pending.delete(key));
    level.pending.set(key, job);
    return job;
  }

  /** The tile address pattern, read once from the map server's index. */
  private tileTemplate(): Promise<string> {
    this.template ??= (async () => {
      const res = await this.fetchFn(this.tileJsonUrl);
      if (!res.ok) throw new Error(`Map index request failed: HTTP ${res.status}`);
      const index = (await res.json()) as { tiles?: string[] };
      if (!index.tiles?.[0]) throw new Error('Map index has no tile address');
      return index.tiles[0];
    })();
    // If it failed, let the next call try again instead of remembering the failure.
    this.template.catch(() => (this.template = null));
    return this.template;
  }
}

/** Value of the cell containing a point: 1 water, 0 land, null if that tile is not loaded. */
function lookup(level: Level, lat: number, lon: number): number | null {
  const n = 2 ** level.zoom;
  const xf = mercatorX(lon) * n;
  const yf = mercatorY(lat) * n;
  const tx = Math.floor(xf);
  const ty = clampInt(Math.floor(yf), 0, n - 1);
  const wrappedX = mod(tx, n);
  if (!level.last || level.last.x !== wrappedX || level.last.y !== ty) {
    level.last = { x: wrappedX, y: ty, tile: level.tiles.get(tileKey(level.zoom, wrappedX, ty)) };
  }
  const tile = level.last.tile;
  if (!tile) return null;
  const px = Math.min(level.size - 1, Math.floor((xf - tx) * level.size));
  const py = clampInt(Math.floor((yf - ty) * level.size), 0, level.size - 1);
  return tile[py * level.size + px];
}

/** Web Mercator: longitude and latitude (radians) to 0..1 across the world map. */
export const mercatorX = (lon: number): number => lon / (2 * Math.PI) + 0.5;
export const mercatorY = (lat: number): number => 0.5 - Math.asinh(Math.tan(lat)) / (2 * Math.PI);

const tileKey = (z: number, x: number, y: number): string => `${z}/${x}/${y}`;
const mod = (a: number, n: number): number => ((a % n) + n) % n;
const clampInt = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
