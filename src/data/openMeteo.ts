/**
 * Live and historical conditions from the Open-Meteo APIs.
 *
 * Open-Meteo's free tier is for non-commercial use, limited to 10,000 calls
 * per day per IP address, and its data is CC BY 4.0: the app must show
 * "Weather data by Open-Meteo.com" wherever the data appears.
 * See ATTRIBUTION.md.
 *
 * Wind comes from NOAA's GFS model (open data). Waves, currents and sea
 * level come from the Marine API's default blend (mainly Copernicus Marine
 * products from Meteo-France).
 */

import type { Conditions, Environment, WaveTrain } from '../sim/env/types';
import { DAY_MS, DEG, HOUR_MS, wrapTau } from '../sim/units';
import { DataBudget, DataLimitError, estimateCost, type Spender } from './budget';
import { GriddedDataset, type LatLonDeg, type PointSeries } from './grid';

export const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
export const ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive';
export const MARINE_URL = 'https://marine-api.open-meteo.com/v1/marine';

/** Requests ending longer ago than this use the ERA5 reanalysis archive instead of the forecast API. */
const ARCHIVE_AFTER_MS = 30 * DAY_MS;

// Channel layout of the weather dataset.
const enum W { windE, windN, gust, pressure, airTemp, precip, cloud, visibility, COUNT }
// Channel layout of the marine dataset. Directions are stored as unit vectors
// so they can be averaged without trouble at the 359/0 degree wrap.
const enum M {
  waveH, waveT, waveDirE, waveDirN,
  windWaveH, windWaveT, windWaveDirE, windWaveDirN,
  swellH, swellT, swellDirE, swellDirN,
  currentE, currentN, seaLevel, seaTemp, COUNT,
}

const WEATHER_VARS = [
  'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'pressure_msl',
  'temperature_2m', 'precipitation', 'cloud_cover', 'visibility',
];
const ARCHIVE_VARS = WEATHER_VARS.filter((v) => v !== 'visibility');
const MARINE_VARS = [
  'wave_height', 'wave_period', 'wave_direction',
  'wind_wave_height', 'wind_wave_period', 'wind_wave_direction',
  'swell_wave_height', 'swell_wave_period', 'swell_wave_direction',
  'ocean_current_velocity', 'ocean_current_direction',
  'sea_level_height_msl', 'sea_surface_temperature',
];

export interface OpenMeteoLocation {
  hourly?: Record<string, (number | null)[]> & { time: number[] };
  hourly_units?: Record<string, string>;
  error?: boolean;
  reason?: string;
}

export type FetchLike = (url: string) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface ApiUsage {
  /** Number of HTTP requests made this session. */
  requests: number;
  /** Open-Meteo's own count of "calls" charged this session (a request for many points costs more than 1). */
  cost: number;
}

export interface OpenMeteoOptions {
  /** Lattice spacing in degrees. Default 0.25. */
  spacingDeg?: number;
  /** Extra rings of lattice cells to load around the requested point. Default 0. */
  margin?: number;
  fetch?: FetchLike;
  now?: () => number;
  /** The count kept of calls made, and the limits on it. Default: one kept in the browser's storage. */
  budget?: DataBudget;
}

/** The weather and the sea, each held on a lattice of one spacing. */
interface Layer {
  weather: GriddedDataset;
  marine: GriddedDataset;
}

/**
 * How many days of data are asked for at a time, at most. A fortnight
 * costs the same as an hour (see `estimateCost` in budget.ts), so a voyage
 * run in fast time asks for a fortnight and is not back for more until it
 * has sailed through it.
 */
export const MOST_DAYS_AT_ONCE = 14;

/** The lattices a boat's data may be held on, degrees between nodes, finest first. */
export const LATTICE_SPACINGS = [0.25, 0.5, 1, 2, 5, 10, 15] as const;

export class OpenMeteoEnvironment implements Environment {
  /** The finest lattice: what the map's pin reads from, and a boat sailing at an ordinary pace. */
  readonly weather: GriddedDataset;
  readonly marine: GriddedDataset;
  /** Requests made and calls charged since the page was opened. */
  readonly usage: ApiUsage = { requests: 0, cost: 0 };
  /** The count that is kept from one session to the next, and what stops us going over the allowance. */
  readonly budget: DataBudget;
  /** Extra rings of lattice cells to load around each requested point. */
  margin: number;
  readonly spacingDeg: number;

  private readonly layers = new Map<number, Layer>();
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly wBuf = new Float64Array(W.COUNT);
  private readonly mBuf = new Float64Array(M.COUNT);

  constructor(opts: OpenMeteoOptions = {}) {
    this.spacingDeg = opts.spacingDeg ?? 0.25;
    this.margin = opts.margin ?? 0;
    this.fetchFn = opts.fetch ?? ((url) => fetch(url));
    this.now = opts.now ?? Date.now;
    this.budget = opts.budget ?? new DataBudget({ now: this.now });
    const finest = this.layer(this.spacingDeg);
    this.weather = finest.weather;
    this.marine = finest.marine;
  }

  /** The data held on a lattice of this spacing (made the first time it is asked for). */
  private layer(spacingDeg: number): Layer {
    let layer = this.layers.get(spacingDeg);
    if (!layer) {
      layer = {
        weather: new GriddedDataset({
          name: 'weather',
          spacingDeg,
          channelCount: W.COUNT,
          fetcher: (pts, a, b) => this.fetchWeather(pts, a, b),
          now: this.now,
        }),
        marine: new GriddedDataset({
          name: 'marine',
          spacingDeg,
          channelCount: M.COUNT,
          fetcher: (pts, a, b) => this.fetchMarine(pts, a, b),
          now: this.now,
        }),
      };
      this.layers.set(spacingDeg, layer);
    }
    return layer;
  }

  sample(lat: number, lon: number, time: number): Conditions | null {
    return this.sampleOn(this.spacingDeg, lat, lon, time);
  }

  /** As `sample`, from the lattice of the given spacing. */
  sampleOn(spacingDeg: number, lat: number, lon: number, time: number): Conditions | null {
    const { weather, marine } = this.layer(spacingDeg);
    const latDeg = lat / DEG;
    const lonDeg = lon / DEG;
    const w = this.wBuf;
    const m = this.mBuf;
    weather.sample(latDeg, lonDeg, time, w);
    if (w[W.windE] !== w[W.windE] || w[W.windN] !== w[W.windN]) return null;
    marine.sample(latDeg, lonDeg, time, m);

    return {
      time,
      wind: { east: w[W.windE], north: w[W.windN] },
      gust: orNull(w[W.gust]),
      current: m[M.currentE] === m[M.currentE] ? { east: m[M.currentE], north: m[M.currentN] } : null,
      seaLevel: orNull(m[M.seaLevel]),
      waves: waveTrain(m[M.waveH], m[M.waveT], m[M.waveDirE], m[M.waveDirN]),
      windWaves: waveTrain(m[M.windWaveH], m[M.windWaveT], m[M.windWaveDirE], m[M.windWaveDirN]),
      swell: waveTrain(m[M.swellH], m[M.swellT], m[M.swellDirE], m[M.swellDirN]),
      seaTemp: orNull(m[M.seaTemp]),
      airTemp: orNull(w[W.airTemp]),
      pressure: orNull(w[W.pressure]),
      precipitation: orNull(w[W.precip]),
      cloudCover: orNull(w[W.cloud]),
      visibility: orNull(w[W.visibility]),
    };
  }

  /**
   * @param margin extra rings of lattice cells to load around the point.
   *   Use 1 for a moving boat so it can cross a cell boundary without waiting.
   */
  async ensure(lat: number, lon: number, startTime: number, endTime: number, margin = this.margin): Promise<void> {
    await this.ensureOn(this.spacingDeg, lat, lon, startTime, endTime, margin);
  }

  /**
   * As `ensure`, on the lattice of the given spacing.
   * @param mustReach data already held that reaches this time is left alone, although a fresh
   *   download asks for everything up to `endTime`. So a long span can be asked for, and is not
   *   asked for again until the clock has nearly sailed through it.
   */
  async ensureOn(spacingDeg: number, lat: number, lon: number, startTime: number, endTime: number, margin = this.margin, mustReach = endTime): Promise<void> {
    const { weather, marine } = this.layer(spacingDeg);
    const latDeg = lat / DEG;
    const lonDeg = lon / DEG;
    await Promise.all([
      weather.ensure(latDeg, lonDeg, startTime, endTime, margin, mustReach),
      marine.ensure(latDeg, lonDeg, startTime, endTime, margin, mustReach),
    ]);
  }

  /**
   * Weather ending this long ago comes from the archive of past weather
   * (the ERA5 reanalysis, back to 1940), not from the forecast service,
   * which only keeps the last three months.
   */
  fromArchive(endMs: number): boolean {
    return endMs < this.now() - ARCHIVE_AFTER_MS;
  }

  /** True if `sample` can answer for this point and time without a download. */
  isLoaded(lat: number, lon: number, time: number): boolean {
    return this.isLoadedOn(this.spacingDeg, lat, lon, time);
  }

  isLoadedOn(spacingDeg: number, lat: number, lon: number, time: number): boolean {
    const { weather, marine } = this.layer(spacingDeg);
    return weather.isLoaded(lat / DEG, lon / DEG, time) && marine.isLoaded(lat / DEG, lon / DEG, time);
  }

  // Both fetchers ask for whole UTC days. A day's data runs 00:00 to 23:00, so
  // the end date is taken an hour late: otherwise a span ending at 23:30 would
  // fall just past the last sample and never count as loaded.
  private async fetchWeather(points: LatLonDeg[], startMs: number, endMs: number): Promise<PointSeries[]> {
    const useArchive = this.fromArchive(endMs);
    const params = new URLSearchParams({
      latitude: points.map((p) => p.lat).join(','),
      longitude: points.map((p) => p.lon).join(','),
      hourly: (useArchive ? ARCHIVE_VARS : WEATHER_VARS).join(','),
      wind_speed_unit: 'ms',
      cell_selection: 'sea',
      timeformat: 'unixtime',
      timezone: 'GMT',
      start_date: isoDate(startMs),
      end_date: isoDate(endMs + HOUR_MS),
    });
    // GFS is open data with no share-alike terms; the archive API has its own model (ERA5).
    if (!useArchive) params.set('models', 'gfs_seamless');
    const locations = await this.request(`${useArchive ? ARCHIVE_URL : FORECAST_URL}?${decodeCommas(params)}`);
    return locations.map(parseWeather);
  }

  private async fetchMarine(points: LatLonDeg[], startMs: number, endMs: number): Promise<PointSeries[]> {
    const params = new URLSearchParams({
      latitude: points.map((p) => p.lat).join(','),
      longitude: points.map((p) => p.lon).join(','),
      hourly: MARINE_VARS.join(','),
      wind_speed_unit: 'ms',
      cell_selection: 'sea',
      timeformat: 'unixtime',
      timezone: 'GMT',
      start_date: isoDate(startMs),
      end_date: isoDate(endMs + HOUR_MS),
    });
    const locations = await this.request(`${MARINE_URL}?${decodeCommas(params)}`);
    return locations.map(parseMarine);
  }

  /**
   * Fetch one Open-Meteo URL and return its locations, counting the cost.
   * Public so that other users of the API (the map overlays) share one tally.
   *
   * Every request the app makes of Open-Meteo comes through here, and this
   * is where the allowance is kept to: a request it does not cover is not
   * sent at all, and fails with a `DataLimitError`.
   */
  async request(url: string, spender: Spender = 'sailing'): Promise<OpenMeteoLocation[]> {
    const expected = estimateCost(url);
    const refusal = this.budget.refusal(expected, spender);
    if (refusal) throw new DataLimitError(refusal);

    // Counted before it is sent, so that several requests setting off together cannot each think the last of the
    // allowance is theirs. (If no answer comes back the count stands: the service may have counted it all the same.)
    this.budget.spend(expected);
    const res = await this.fetchFn(url);
    this.usage.requests += 1;
    // The service says what it charged. Put the count right by that; without it, our own reckoning stands.
    const charged = Number(res.headers.get('x-ratelimit-cost'));
    const cost = Number.isFinite(charged) && charged > 0 ? charged : expected;
    this.usage.cost += cost;
    if (cost !== expected) this.budget.spend(cost - expected);

    const body = (await res.json().catch(() => null)) as OpenMeteoLocation | OpenMeteoLocation[] | null;
    if (!res.ok || body === null || (!Array.isArray(body) && body.error)) {
      const reason = body && !Array.isArray(body) && body.reason ? body.reason : `HTTP ${res.status}`;
      if (res.status === 429) throw new DataLimitError(this.budget.serverRefused(reason));
      throw new Error(`Open-Meteo request failed: ${reason}`);
    }
    return Array.isArray(body) ? body : [body];
  }
}

/**
 * The same data seen on a lattice of another spacing: what a boat is given
 * when it is covering the map quickly (a small world, or fast time), so
 * that it is not asking for new data many times a second. See
 * `SailScreen.dataSpacing`.
 */
export class OpenMeteoView implements Environment {
  constructor(private readonly source: OpenMeteoEnvironment, public spacingDeg: number = source.spacingDeg) {}

  sample(lat: number, lon: number, time: number): Conditions | null {
    return this.source.sampleOn(this.spacingDeg, lat, lon, time);
  }

  ensure(lat: number, lon: number, startTime: number, endTime: number, margin = 1, mustReach = endTime): Promise<void> {
    return this.source.ensureOn(this.spacingDeg, lat, lon, startTime, endTime, margin, mustReach);
  }

  isLoaded(lat: number, lon: number, time: number): boolean {
    return this.source.isLoadedOn(this.spacingDeg, lat, lon, time);
  }
}

/** Convert one location of a forecast/archive response into channel arrays (SI units). */
export function parseWeather(loc: OpenMeteoLocation): PointSeries {
  const { hourly, hourly_units: units = {} } = requireHourly(loc);
  const n = hourly.time.length;
  const channels = makeChannels(W.COUNT, n);
  const speedK = speedFactor(units.wind_speed_10m);
  const gustK = speedFactor(units.wind_gusts_10m);
  const pressureK = units.pressure_msl === 'Pa' ? 1 : 100;
  for (let k = 0; k < n; k++) {
    const speed = num(hourly.wind_speed_10m, k) * speedK;
    const from = num(hourly.wind_direction_10m, k) * DEG;
    // Stored as the velocity of the air: it moves away from where it comes from.
    channels[W.windE][k] = -speed * Math.sin(from);
    channels[W.windN][k] = -speed * Math.cos(from);
    channels[W.gust][k] = num(hourly.wind_gusts_10m, k) * gustK;
    channels[W.pressure][k] = num(hourly.pressure_msl, k) * pressureK;
    channels[W.airTemp][k] = num(hourly.temperature_2m, k);
    channels[W.precip][k] = num(hourly.precipitation, k);
    channels[W.cloud][k] = num(hourly.cloud_cover, k) / 100;
    channels[W.visibility][k] = num(hourly.visibility, k);
  }
  return toSeries(hourly.time, channels);
}

/** Convert one location of a marine response into channel arrays (SI units). */
export function parseMarine(loc: OpenMeteoLocation): PointSeries {
  const { hourly, hourly_units: units = {} } = requireHourly(loc);
  const n = hourly.time.length;
  const channels = makeChannels(M.COUNT, n);
  const currentK = speedFactor(units.ocean_current_velocity);
  const waves: [string, number][] = [['wave', M.waveH], ['wind_wave', M.windWaveH], ['swell_wave', M.swellH]];
  for (let k = 0; k < n; k++) {
    for (const [prefix, base] of waves) {
      const from = num(hourly[`${prefix}_direction`], k) * DEG;
      channels[base][k] = num(hourly[`${prefix}_height`], k);
      channels[base + 1][k] = num(hourly[`${prefix}_period`], k);
      channels[base + 2][k] = Math.sin(from);
      channels[base + 3][k] = Math.cos(from);
    }
    const speed = num(hourly.ocean_current_velocity, k) * currentK;
    const toward = num(hourly.ocean_current_direction, k) * DEG;
    channels[M.currentE][k] = speed * Math.sin(toward);
    channels[M.currentN][k] = speed * Math.cos(toward);
    channels[M.seaLevel][k] = num(hourly.sea_level_height_msl, k);
    channels[M.seaTemp][k] = num(hourly.sea_surface_temperature, k);
  }
  return toSeries(hourly.time, channels);
}

export function requireHourly(loc: OpenMeteoLocation): Required<Pick<OpenMeteoLocation, 'hourly'>> & OpenMeteoLocation {
  if (!loc.hourly || !Array.isArray(loc.hourly.time) || loc.hourly.time.length === 0) {
    throw new Error('Open-Meteo response had no hourly data');
  }
  return loc as Required<Pick<OpenMeteoLocation, 'hourly'>> & OpenMeteoLocation;
}

export function toSeries(timeSeconds: number[], channels: Float32Array[]): PointSeries {
  const step = timeSeconds.length > 1 ? (timeSeconds[1] - timeSeconds[0]) * 1000 : 3_600_000;
  return { t0: timeSeconds[0] * 1000, step, channels };
}

export function makeChannels(count: number, n: number): Float32Array[] {
  return Array.from({ length: count }, () => new Float32Array(n).fill(NaN));
}

export const num = (arr: (number | null)[] | undefined, k: number): number => {
  const v = arr?.[k];
  return typeof v === 'number' ? v : NaN;
};

/** Multiplier to turn a speed in the API's stated unit into m/s. */
export function speedFactor(unit: string | undefined): number {
  switch (unit) {
    case 'm/s': return 1;
    case 'km/h': return 1 / 3.6;
    case 'kn': return 1852 / 3600;
    case 'mp/h': case 'mph': return 0.44704;
    default: throw new Error(`Unexpected speed unit from Open-Meteo: ${unit}`);
  }
}

function waveTrain(height: number, period: number, dirE: number, dirN: number): WaveTrain | null {
  if (height !== height || period !== period || dirE !== dirE) return null;
  return { height, period, fromDir: wrapTau(Math.atan2(dirE, dirN)) };
}

const orNull = (v: number): number | null => (v === v ? v : null);
export const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** URLSearchParams escapes commas, which makes long coordinate lists three times longer than needed. */
export const decodeCommas = (params: URLSearchParams): string => params.toString().replace(/%2C/g, ',');
