/**
 * Wind and current over a whole region of the map, for drawing.
 *
 * The boat only ever needs conditions at one spot, on a fine lattice. A map
 * overlay needs them across everything in view, which may be half the
 * planet. Asking for that at the boat's fine spacing would cost tens of
 * thousands of data calls, so the overlay uses its own, much coarser
 * lattices: the further out the map is zoomed, the wider the spacing, so a
 * view always costs roughly the same hundred-odd calls. The picture is
 * therefore a broad-brush one when zoomed out. The pin still reads the
 * full-detail values.
 *
 * Angles in this file are DEGREES, as in the rest of `src/data`.
 */

import { DEG, HOUR_MS } from '../sim/units';
import { GriddedDataset, type LatLonDeg, type PointSeries } from './grid';
import { ARCHIVE_URL, FORECAST_URL, MARINE_URL, decodeCommas, isoDate, makeChannels, num, requireHourly, speedFactor, toSeries, type OpenMeteoEnvironment, type OpenMeteoLocation } from './openMeteo';

export type FlowKind = 'wind' | 'current';

/** Lattice spacings on offer, degrees, widest first. Each divides 180 evenly. */
const SPACINGS = [15, 10, 7.5, 5, 3, 2, 1.5, 1, 0.75, 0.5, 0.375, 0.25];
/** Use the widest spacing that still puts at least this many nodes across the view. Each node is a data call; the steps between spacings mean a view takes between this many and about three times as many. */
const FEWEST_NODES = 45;

/**
 * The part of the world in view. Edges in degrees; `west` may be greater
 * than `east` if the box spans the 180 degree line. On a globe the box alone
 * says too much (half of it is round the back), so the view also has a
 * centre and a radius, in degrees of arc: only what is inside both counts.
 */
export interface Box {
  south: number;
  west: number;
  north: number;
  east: number;
  centreLat: number;
  centreLon: number;
  radius: number;
}

/** The flow over a box at one moment, on a regular lattice, ready for fast lookups. */
export interface FlowField {
  kind: FlowKind;
  south: number;
  west: number;
  spacing: number;
  /** Number of columns (west to east) and rows (south to north). */
  nx: number;
  ny: number;
  /** Velocity at each node, m/s towards the east and north. NaN where there is no data (currents over land). */
  east: Float32Array;
  north: Float32Array;
  /** True if the columns go all the way round the world. */
  wraps: boolean;
}

/** Area in view, in square degrees: the box, or the circle if that is smaller. */
function viewArea(box: Box): number {
  const height = Math.max(0.01, box.north - box.south);
  const width = Math.max(0.01, lonSpan(box));
  // (Meridians close up away from the equator, so a circle there spans more degrees of longitude.)
  const circle = (Math.PI * box.radius * box.radius) / Math.max(0.2, Math.cos(box.centreLat * DEG));
  return Math.min(height * width, circle);
}

/** The lattice spacing to use for a box: coarse for a big one, fine for a small one. */
export function spacingFor(box: Box): number {
  const area = viewArea(box);
  for (const spacing of SPACINGS) {
    if (area / (spacing * spacing) >= FEWEST_NODES) return spacing;
  }
  return SPACINGS[SPACINGS.length - 1];
}

/**
 * A lattice already in use is kept while the view still takes a sensible
 * number of its nodes: at least this many, and at most that many. Otherwise
 * every small change of zoom would cross from one spacing to the next, throw
 * away what is on screen and download the view afresh.
 */
const KEEP_AT_LEAST = 20;
const KEEP_AT_MOST = 260;

/** Is a lattice node close enough to the centre of the view to matter? One spacing of margin, so the edges blend properly. */
function inView(box: Box, spacing: number): (p: LatLonDeg) => boolean {
  const lat0 = box.centreLat * DEG;
  const lon0 = box.centreLon * DEG;
  const limit = Math.cos(Math.min(180, box.radius + 1.5 * spacing) * DEG);
  return (p) => Math.sin(lat0) * Math.sin(p.lat * DEG) + Math.cos(lat0) * Math.cos(p.lat * DEG) * Math.cos(p.lon * DEG - lon0) >= limit;
}

const lonSpan = (box: Box): number => {
  const span = (((box.east - box.west) % 360) + 360) % 360;
  return span === 0 && box.east !== box.west ? 360 : span;
};

export class FlowData {
  private readonly sets = new Map<string, GriddedDataset>();
  private readonly buffer = new Float64Array(2);
  /** The lattice spacing last used for each kind of flow. */
  private readonly inUse = new Map<FlowKind, number>();

  constructor(private readonly api: OpenMeteoEnvironment) {}

  /** The lattice to use for a view: the one already in use if it still suits, else the best fit. */
  spacing(kind: FlowKind, box: Box): number {
    const current = this.inUse.get(kind);
    if (current !== undefined) {
      const nodes = viewArea(box) / (current * current);
      if (nodes >= KEEP_AT_LEAST && nodes <= KEEP_AT_MOST) return current;
    }
    const spacing = spacingFor(box);
    this.inUse.set(kind, spacing);
    return spacing;
  }

  /**
   * How many data calls loading a box would cost: the nodes of it not already held.
   * @param mustReachMs data reaching this far ahead is good enough (see `load`)
   */
  missing(kind: FlowKind, box: Box, startMs: number, mustReachMs: number): number {
    const spacing = this.spacing(kind, box);
    return this.dataset(kind, spacing).missingInBox(box.south, box.west, box.north, box.east, startMs, mustReachMs, inView(box, spacing));
  }

  /**
   * Download whatever is missing for a view, for the hours between two times.
   * @param mustReachMs nodes whose data already reaches this far are not fetched again
   */
  async load(kind: FlowKind, box: Box, startMs: number, endMs: number, mustReachMs = endMs): Promise<void> {
    const spacing = this.spacing(kind, box);
    await this.dataset(kind, spacing).ensureBox(box.south, box.west, box.north, box.east, startMs, endMs, inView(box, spacing), mustReachMs);
  }

  /**
   * The flow over a box at a moment, from what has been loaded.
   *
   * Where the lattice for this view has nothing yet (it is still on its
   * way, or the download failed), the gap is filled from any other lattice
   * that has: usually the coarser one loaded for a wider view a moment ago.
   * So zooming in sharpens the picture rather than blanking it.
   */
  field(kind: FlowKind, box: Box, time: number): FlowField {
    const spacing = this.spacing(kind, box);
    const data = this.dataset(kind, spacing);
    // Other lattices holding this kind of flow, nearest in spacing first.
    const others = [...this.sets.values()]
      .filter((set) => set !== data && set.name.startsWith(`${kind}-`) && set.nodeCount > 0)
      .sort((a, b) => Math.abs(Math.log(a.spacingDeg / spacing)) - Math.abs(Math.log(b.spacingDeg / spacing)));
    const south = Math.max(-90, Math.floor(box.south / spacing) * spacing);
    const north = Math.min(90, Math.ceil(box.north / spacing) * spacing);
    const west = Math.floor(box.west / spacing) * spacing;
    const span = lonSpan(box);
    const wraps = span >= 360 - spacing;
    const nx = wraps ? Math.round(360 / spacing) : Math.ceil(span / spacing) + 2;
    const ny = Math.round((north - south) / spacing) + 1;
    const east = new Float32Array(nx * ny);
    const northward = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const lat = south + j * spacing;
        const lon = wrapLon(west + i * spacing);
        // A node that is loaded is the answer, even if the answer is "no data here" (land, for currents).
        if (!data.sample(lat, lon, time, this.buffer)) {
          this.buffer[0] = this.buffer[1] = NaN;
          for (const other of others) {
            if (other.sample(lat, lon, time, this.buffer)) break;
            this.buffer[0] = this.buffer[1] = NaN;
          }
        }
        east[j * nx + i] = this.buffer[0];
        northward[j * nx + i] = this.buffer[1];
      }
    }
    return { kind, south, west, spacing, nx, ny, east, north: northward, wraps };
  }

  private dataset(kind: FlowKind, spacing: number): GriddedDataset {
    const name = `${kind}-${spacing}`;
    let set = this.sets.get(name);
    if (!set) {
      set = new GriddedDataset({
        name,
        spacingDeg: spacing,
        channelCount: 2,
        fetcher: kind === 'wind' ? (pts, a, b) => this.fetchWind(pts, a, b) : (pts, a, b) => this.fetchCurrent(pts, a, b),
        maxPointsPerRequest: 60,
      });
      this.sets.set(name, set);
    }
    return set;
  }

  private async fetchWind(points: LatLonDeg[], startMs: number, endMs: number): Promise<PointSeries[]> {
    // Wind of long ago comes from the archive of past weather.
    const old = this.api.fromArchive(endMs);
    const locations = await this.api.request(`${old ? ARCHIVE_URL : FORECAST_URL}?${query(points, 'wind_speed_10m,wind_direction_10m', startMs, endMs)}${old ? '' : '&models=gfs_seamless'}`, 'overlay');
    return locations.map((loc) => vectors(loc, 'wind_speed_10m', 'wind_direction_10m', -1));
  }

  private async fetchCurrent(points: LatLonDeg[], startMs: number, endMs: number): Promise<PointSeries[]> {
    const locations = await this.api.request(`${MARINE_URL}?${query(points, 'ocean_current_velocity,ocean_current_direction', startMs, endMs)}`, 'overlay');
    return locations.map((loc) => vectors(loc, 'ocean_current_velocity', 'ocean_current_direction', 1));
  }
}

function query(points: LatLonDeg[], hourly: string, startMs: number, endMs: number): string {
  return decodeCommas(
    new URLSearchParams({
      latitude: points.map((p) => p.lat).join(','),
      longitude: points.map((p) => p.lon).join(','),
      hourly,
      wind_speed_unit: 'ms',
      timeformat: 'unixtime',
      timezone: 'GMT',
      start_date: isoDate(startMs),
      end_date: isoDate(endMs + HOUR_MS),
    }),
  );
}

/**
 * Turn a speed and a direction series into east and north components.
 * @param sense -1 if the direction is where the flow comes FROM (wind), +1 if it is where it goes TO (currents)
 */
function vectors(loc: OpenMeteoLocation, speedName: string, directionName: string, sense: 1 | -1): PointSeries {
  const { hourly, hourly_units: units = {} } = requireHourly(loc);
  const n = hourly.time.length;
  const channels = makeChannels(2, n);
  const k = speedFactor(units[speedName]) * sense;
  for (let i = 0; i < n; i++) {
    const speed = num(hourly[speedName], i) * k;
    const direction = num(hourly[directionName], i) * DEG;
    channels[0][i] = speed * Math.sin(direction);
    channels[1][i] = speed * Math.cos(direction);
  }
  return toSeries(hourly.time, channels);
}

/**
 * Flow at a point, blended from the four nodes around it.
 * @returns false if the point is outside the field or has no data
 */
export function sampleFlow(field: FlowField, latDeg: number, lonDeg: number, out: { east: number; north: number }): boolean {
  const gy = (latDeg - field.south) / field.spacing;
  let gx = ((((lonDeg - field.west) % 360) + 360) % 360) / field.spacing;
  if (gy < 0 || gy > field.ny - 1) return false;
  if (!field.wraps && gx > field.nx - 1) return false;
  const j0 = Math.min(field.ny - 2, Math.floor(gy));
  const fy = gy - j0;
  if (field.wraps) gx %= field.nx;
  const i0 = field.wraps ? Math.floor(gx) : Math.min(field.nx - 2, Math.floor(gx));
  const fx = gx - i0;
  const i1 = field.wraps ? (i0 + 1) % field.nx : i0 + 1;
  const a = j0 * field.nx + i0;
  const b = j0 * field.nx + i1;
  const c = a + field.nx;
  const d = b + field.nx;
  const e = field.east;
  const n = field.north;
  // Any corner without data (land, for currents) and the point is treated as having none.
  if (e[a] !== e[a] || e[b] !== e[b] || e[c] !== e[c] || e[d] !== e[d]) return false;
  const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy;
  out.east = wa * e[a] + wb * e[b] + wc * e[c] + wd * e[d];
  out.north = wa * n[a] + wb * n[b] + wc * n[c] + wd * n[d];
  return true;
}

const wrapLon = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
