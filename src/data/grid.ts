/**
 * A cache of time series on a regular latitude/longitude lattice, with
 * smooth interpolation in space and time.
 *
 * Why this exists: weather APIs return the value of the nearest model grid
 * cell, so conditions would jump as the boat crossed from one cell to the
 * next, and again at the top of every hour. Instead we fetch the series at
 * the lattice nodes around a point and blend them:
 *   - bilinear interpolation between the four surrounding nodes, and
 *   - linear interpolation between the hourly samples.
 * The result is continuous everywhere, with no steps.
 *
 * Missing values (NaN, e.g. marine data at a node that is on land) are left
 * out and the remaining nodes re-weighted, which extends sea values up to
 * the coast.
 *
 * Angles in this file are DEGREES because that is what the APIs speak.
 */

export interface PointSeries {
  /** Time of the first sample, ms since the Unix epoch. */
  t0: number;
  /** Time between samples, ms. */
  step: number;
  /** One array per channel, all the same length. NaN marks a missing value. */
  channels: Float32Array[];
}

export interface LatLonDeg {
  lat: number;
  lon: number;
}

/** Fetches one series per requested point, in the same order. */
export type SeriesFetcher = (points: LatLonDeg[], startMs: number, endMs: number) => Promise<PointSeries[]>;

interface NodeSeries extends PointSeries {
  /** Number of samples. */
  n: number;
  /** Wall-clock time this was downloaded. */
  fetchedAt: number;
}

export interface GriddedDatasetOptions {
  name: string;
  /** Lattice spacing in degrees. Must divide 180 evenly. */
  spacingDeg: number;
  channelCount: number;
  fetcher: SeriesFetcher;
  /** Forecast data older than this is downloaded again. Default 3 hours. */
  maxAgeMs?: number;
  /** Largest number of points sent in one request. Default 40. */
  maxPointsPerRequest?: number;
  /** Clock, injectable for tests. */
  now?: () => number;
}

export class GriddedDataset {
  readonly name: string;
  readonly spacingDeg: number;
  readonly channelCount: number;

  private readonly nLon: number;
  private readonly nLat: number;
  private readonly fetcher: SeriesFetcher;
  private readonly maxAgeMs: number;
  private readonly maxPoints: number;
  private readonly now: () => number;
  private readonly nodes = new Map<number, NodeSeries>();
  private readonly pending = new Map<number, Promise<void>>();

  constructor(opts: GriddedDatasetOptions) {
    this.name = opts.name;
    this.spacingDeg = opts.spacingDeg;
    this.channelCount = opts.channelCount;
    this.fetcher = opts.fetcher;
    this.maxAgeMs = opts.maxAgeMs ?? 3 * 3_600_000;
    this.maxPoints = opts.maxPointsPerRequest ?? 40;
    this.now = opts.now ?? Date.now;
    this.nLon = Math.round(360 / opts.spacingDeg);
    this.nLat = Math.round(180 / opts.spacingDeg);
  }

  /** Number of lattice nodes currently held. */
  get nodeCount(): number {
    return this.nodes.size;
  }

  /**
   * Interpolate every channel at a point and time into `out`.
   * Channels with no data come back as NaN.
   * Returns true if all the surrounding nodes were loaded for that time.
   */
  sample(latDeg: number, lonDeg: number, time: number, out: Float64Array): boolean {
    const { i0, i1, j0, j1, fx, fy } = this.locate(latDeg, lonDeg);
    const keys = [this.key(i0, j0), this.key(i1, j0), this.key(i0, j1), this.key(i1, j1)];
    const weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];

    let complete = true;
    const series: (NodeSeries | undefined)[] = [];
    for (let c = 0; c < 4; c++) {
      const s = this.nodes.get(keys[c]);
      const usable = s !== undefined && covers(s, time);
      series.push(usable ? s : undefined);
      if (!usable && weights[c] > 0) complete = false;
    }

    for (let ch = 0; ch < this.channelCount; ch++) {
      let acc = 0;
      let wSum = 0;
      for (let c = 0; c < 4; c++) {
        const s = series[c];
        if (!s || weights[c] === 0) continue;
        const v = valueAt(s, ch, time);
        if (v === v) {
          acc += weights[c] * v;
          wSum += weights[c];
        }
      }
      out[ch] = wSum > 1e-9 ? acc / wSum : NaN;
    }
    return complete;
  }

  /**
   * Load the nodes around a point for a time span. `margin` adds rings of
   * extra cells so a moving boat does not need a new download every time it
   * crosses a lattice line (0 = 4 nodes, 1 = 16 nodes, 2 = 36 nodes).
   * `mustReachMs` is as for `ensureBox`: a node holding data up to then is left alone.
   */
  async ensure(latDeg: number, lonDeg: number, startMs: number, endMs: number, margin = 0, mustReachMs = endMs): Promise<void> {
    const { i0, j0 } = this.locate(latDeg, lonDeg);
    const wanted: number[] = [];
    for (let dj = -margin; dj <= 1 + margin; dj++) {
      const j = j0 + dj;
      if (j < 0 || j > this.nLat) continue;
      for (let di = -margin; di <= 1 + margin; di++) {
        const key = this.key(mod(i0 + di, this.nLon), j);
        if (!wanted.includes(key)) wanted.push(key);
      }
    }

    await this.ensureKeys(wanted, startMs, endMs, mustReachMs);
  }

  /**
   * Load every node in a box of latitude and longitude (degrees) for a time
   * span. `west` to `east` may cross the 180 degree line (west > east then).
   * Used to cover the visible part of the map for an overlay.
   * @param keep if given, only nodes it accepts are loaded (for example those on the near side of the globe)
   * @param mustReachMs if given, a node already holding data up to this time is left alone, although a
   *   fresh download asks for everything up to `endMs`. Without this, data that ends at midnight would
   *   all be thrown away and fetched again the moment the wanted span crept past midnight.
   */
  async ensureBox(south: number, west: number, north: number, east: number, startMs: number, endMs: number, keep?: (p: LatLonDeg) => boolean, mustReachMs = endMs): Promise<void> {
    await this.ensureKeys(this.keysInBox(south, west, north, east, keep), startMs, endMs, mustReachMs);
  }

  /** How many of the nodes in a box (see `ensureBox`) would have to be downloaded. */
  missingInBox(south: number, west: number, north: number, east: number, startMs: number, mustReachMs: number, keep?: (p: LatLonDeg) => boolean): number {
    return this.keysInBox(south, west, north, east, keep).filter((k) => !this.pending.has(k) && this.needsFetch(k, startMs, mustReachMs)).length;
  }

  /** Positions (degrees) of the nodes in a box, in the order `ensureBox` loads them. */
  nodesInBox(south: number, west: number, north: number, east: number, keep?: (p: LatLonDeg) => boolean): LatLonDeg[] {
    return this.keysInBox(south, west, north, east, keep).map((k) => this.nodePos(k));
  }

  private keysInBox(south: number, west: number, north: number, east: number, keep?: (p: LatLonDeg) => boolean): number[] {
    const j0 = Math.max(0, Math.floor((Math.max(-90, south) + 90) / this.spacingDeg));
    const j1 = Math.min(this.nLat, Math.ceil((Math.min(90, north) + 90) / this.spacingDeg));
    const span = Math.min(360, mod(east - west, 360) || 360);
    const i0 = Math.floor((west + 180) / this.spacingDeg);
    const columns = Math.min(this.nLon, Math.ceil(span / this.spacingDeg) + 1);
    const keys: number[] = [];
    for (let j = j0; j <= j1; j++) {
      for (let c = 0; c < columns; c++) {
        const key = this.key(mod(i0 + c, this.nLon), j);
        if (!keep || keep(this.nodePos(key))) keys.push(key);
      }
    }
    return keys;
  }

  private async ensureKeys(wanted: number[], startMs: number, endMs: number, mustReachMs = endMs): Promise<void> {
    // Wait for anything already on its way, then see what is still missing.
    const inFlight = wanted.map((k) => this.pending.get(k)).filter((p): p is Promise<void> => p !== undefined);
    if (inFlight.length > 0) await Promise.allSettled(inFlight);

    const missing = wanted.filter((k) => !this.pending.has(k) && this.needsFetch(k, startMs, mustReachMs));
    if (missing.length === 0) return;

    const jobs: Promise<void>[] = [];
    for (let at = 0; at < missing.length; at += this.maxPoints) {
      const batch = missing.slice(at, at + this.maxPoints);
      const job = this.fetchBatch(batch, startMs, endMs).finally(() => {
        for (const k of batch) this.pending.delete(k);
      });
      for (const k of batch) this.pending.set(k, job);
      jobs.push(job);
    }
    await Promise.all(jobs);
  }

  /** True if the four nodes around a point hold data for the given time. */
  isLoaded(latDeg: number, lonDeg: number, time: number): boolean {
    const { i0, i1, j0, j1 } = this.locate(latDeg, lonDeg);
    for (const k of [this.key(i0, j0), this.key(i1, j0), this.key(i0, j1), this.key(i1, j1)]) {
      const s = this.nodes.get(k);
      if (!s || !covers(s, time)) return false;
    }
    return true;
  }

  /** Latitude/longitude of the four lattice nodes around a point. */
  cornersOf(latDeg: number, lonDeg: number): LatLonDeg[] {
    const { i0, i1, j0, j1 } = this.locate(latDeg, lonDeg);
    return [this.nodePos(this.key(i0, j0)), this.nodePos(this.key(i1, j0)), this.nodePos(this.key(i0, j1)), this.nodePos(this.key(i1, j1))];
  }

  clear(): void {
    this.nodes.clear();
  }

  private async fetchBatch(keys: number[], startMs: number, endMs: number): Promise<void> {
    const points = keys.map((k) => this.nodePos(k));
    const result = await this.fetcher(points, startMs, endMs);
    if (result.length !== keys.length) {
      throw new Error(`${this.name}: asked for ${keys.length} points, got ${result.length}`);
    }
    const fetchedAt = this.now();
    for (let p = 0; p < keys.length; p++) {
      const s = result[p];
      this.nodes.set(keys[p], { ...s, n: s.channels[0]?.length ?? 0, fetchedAt });
    }
  }

  private needsFetch(key: number, startMs: number, endMs: number): boolean {
    const s = this.nodes.get(key);
    if (!s) return true;
    if (!covers(s, startMs) || !covers(s, endMs)) return true;
    // Data reaching past the moment it was downloaded was a forecast then,
    // and forecasts are revised every few hours.
    const lastSample = s.t0 + (s.n - 1) * s.step;
    const wasForecast = lastSample > s.fetchedAt;
    return wasForecast && this.now() - s.fetchedAt > this.maxAgeMs;
  }

  private locate(latDeg: number, lonDeg: number) {
    const gx = (lonDeg + 180) / this.spacingDeg;
    const ix = Math.floor(gx);
    const fx = gx - ix;
    const i0 = mod(ix, this.nLon);
    const i1 = mod(ix + 1, this.nLon);
    const gy = (Math.min(90, Math.max(-90, latDeg)) + 90) / this.spacingDeg;
    const j0 = Math.min(this.nLat - 1, Math.max(0, Math.floor(gy)));
    const fy = Math.min(1, Math.max(0, gy - j0));
    return { i0, i1, j0, j1: j0 + 1, fx, fy };
  }

  private key(i: number, j: number): number {
    return j * this.nLon + i;
  }

  private nodePos(key: number): LatLonDeg {
    const j = Math.floor(key / this.nLon);
    const i = key - j * this.nLon;
    return { lat: round6(-90 + j * this.spacingDeg), lon: round6(-180 + i * this.spacingDeg) };
  }
}

function covers(s: NodeSeries, time: number): boolean {
  return s.n > 0 && time >= s.t0 && time <= s.t0 + (s.n - 1) * s.step;
}

/** Linear interpolation in time, tolerating a missing sample on either side. */
function valueAt(s: NodeSeries, channel: number, time: number): number {
  const data = s.channels[channel];
  if (s.n === 1) return data[0];
  const x = (time - s.t0) / s.step;
  const k = Math.min(s.n - 2, Math.max(0, Math.floor(x)));
  const f = x - k;
  const a = data[k];
  const b = data[k + 1];
  if (a !== a) return b;
  if (b !== b) return a;
  return a + (b - a) * f;
}

const mod = (a: number, n: number): number => ((a % n) + n) % n;
const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;
