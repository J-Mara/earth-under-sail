/**
 * The wind over the whole globe at once, for the map's overlay.
 *
 * Why this exists. Open-Meteo answers questions about single points, and
 * each point costs a data call, so the overlay used to ask about a few
 * dozen widely spaced points and blend between them: points 15 degrees
 * apart for the whole globe, closer ones as the map was zoomed in. But
 * the wind at one point says little about the wind 800 miles away, so
 * each zoom level drew a different picture from different points, and the
 * wind seemed to change as the map was zoomed.
 *
 * A weather model's output is really a grid covering the planet, and some
 * services hand out the grid itself. This one is NOAA's GFS model (the
 * same model the boat's wind comes from) as served by PacIOOS at the
 * University of Hawaii, through a kind of server called ERDDAP that will
 * cut any box out of the grid, at any spacing, for one request.
 *
 *  - The whole globe every 2 degrees is one request of about 150 kB.
 *  - Zoomed in, the view's own box every half degree (the grid's full
 *    detail) is another.
 *
 * Both are cut from the same grid, so the close view shows the same wind
 * as the far view, with more detail. And none of it touches the Open-Meteo
 * allowance.
 *
 * The grid has a step every three hours, from December 2022 to about a
 * week ahead. The overlay shows the step nearest the time asked for.
 * Outside that span, or if the server cannot be reached, the map falls
 * back on the old way (`FlowData`).
 *
 * Angles in this file are DEGREES, as in the rest of `src/data`.
 */

import { HOUR_MS } from '../sim/units';
import type { Box, FlowField } from './flowField';

/** NOAA/NCEP Global Forecast System, 0.5 degree, 3-hourly, on PacIOOS's ERDDAP server. See ATTRIBUTION.md. */
export const GFS_GRID_URL = 'https://pae-paha.pacioos.hawaii.edu/erddap/griddap/ncep_global.json';

/** The grid's own spacing, degrees, and the time between its steps. */
const GRID_SPACING = 0.5;
const STEP_MS = 3 * HOUR_MS;
/** The first step the server holds. */
const FIRST_STEP = Date.UTC(2022, 11, 1, 12);
/** How far ahead of the present the forecast is relied on to reach. */
const REACH_AHEAD = 6 * 24 * HOUR_MS;

/** The far view: every fourth grid point, 2 degrees apart, all round the world. */
const GLOBE_STRIDE = 4;
/** A view no taller than this, in degrees of latitude, gets a box of its own in more detail. */
const CLOSE_VIEW = 45;
/** A close view's box is asked for with this much to spare all round, as a share of its size, so that small moves of the map need nothing new. */
const BOX_SPARE = 0.2;
/** The most grid points asked for in one box (about 60 bytes each as they arrive). Over this, every other point is taken; over it again, the globe will do. */
const MOST_POINTS = 24_000;
/** Boxes are cut on lines this many degrees apart. */
const BOX_SNAP = 5;
/** Steps kept in memory. Each is about a megabyte once decoded for the globe, less for a box. */
const STEPS_KEPT = 12;
/** After a failure, leave the server alone for this long. */
const REST_AFTER_FAILURE = 5 * 60_000;
const REQUEST_TIMEOUT = 20_000;

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Wind over a box (or the globe) at one step. */
interface Piece {
  /** The step, ms since the Unix epoch. */
  time: number;
  south: number;
  north: number;
  /** West edge, degrees east, and the span eastward from it. */
  west: number;
  span: number;
  field: FlowField;
}

export interface WindGridOptions {
  fetch?: Fetch;
  now?: () => number;
}

export class WindGrid {
  private readonly fetchFn: Fetch;
  private readonly now: () => number;
  /** The whole globe at each step loaded. */
  private readonly globes = new Map<number, Piece>();
  /** Close views loaded, most recent last. */
  private boxes: Piece[] = [];
  private readonly pending = new Map<string, Promise<Piece>>();
  private restUntil = 0;
  /** Number of requests made of the server this session. */
  requests = 0;

  constructor(opts: WindGridOptions = {}) {
    this.fetchFn = opts.fetch ?? ((url, init) => fetch(url, init));
    this.now = opts.now ?? Date.now;
  }

  /** The grid's step nearest a time. */
  static step(time: number): number {
    return Math.round(time / STEP_MS) * STEP_MS;
  }

  /** Can the grid be asked about this time? (Not if it is outside what the server holds, or the server has just failed us.) */
  usable(time: number): boolean {
    const step = WindGrid.step(time);
    return step >= FIRST_STEP && step <= this.now() + REACH_AHEAD && this.now() >= this.restUntil;
  }

  /** Is everything wanted for this view and time already here? */
  has(box: Box, time: number): boolean {
    const step = WindGrid.step(time);
    return this.globes.has(step) && (cutFor(box) === null || this.boxFor(box, step) !== null);
  }

  /**
   * Fetch what a view needs at a time: the globe (always: it is what is
   * shown while a close view's detail is on its way, and around its edges)
   * and, for a close view, its box at full detail.
   */
  async load(box: Box, time: number): Promise<void> {
    const step = WindGrid.step(time);
    try {
      const jobs: Promise<unknown>[] = [];
      if (!this.globes.has(step)) jobs.push(this.fetchPiece(step, -90, 90, 0, 360, GLOBE_STRIDE).then((piece) => this.keepGlobe(piece)));
      const cut = cutFor(box);
      if (cut && !this.boxFor(box, step)) {
        jobs.push(this.fetchPiece(step, cut.south, cut.north, cut.west, cut.span, cut.stride).then((piece) => this.keepBox(piece)));
      }
      await Promise.all(jobs);
    } catch (err) {
      this.restUntil = this.now() + REST_AFTER_FAILURE;
      throw err;
    }
  }

  /**
   * The wind to draw for a view at a time, from what is loaded: the close
   * view's own box if there is one, else the globe; and if that step has
   * not arrived, the nearest step that has (within six hours), so that the
   * picture does not blank while the time slider is dragged. Null if
   * there is nothing fit to show.
   */
  field(box: Box, time: number): FlowField | null {
    const step = WindGrid.step(time);
    const own = this.boxFor(box, step);
    if (own) return own.field;
    let best: Piece | null = null;
    for (const piece of this.globes.values()) {
      if (Math.abs(piece.time - step) <= 2 * STEP_MS && (!best || Math.abs(piece.time - step) < Math.abs(best.time - step))) best = piece;
    }
    return best ? best.field : null;
  }

  /** A loaded close-view box at this step that covers the view in the detail it wants, if any. */
  private boxFor(box: Box, step: number): Piece | null {
    const cut = cutFor(box);
    if (!cut) return null;
    const west = mod360(box.west);
    const span = spanOf(box);
    for (let k = this.boxes.length - 1; k >= 0; k--) {
      const piece = this.boxes[k];
      if (piece.time !== step || piece.field.spacing > cut.stride * GRID_SPACING) continue;
      if (piece.south > Math.max(-90, box.south) || piece.north < Math.min(90, box.north)) continue;
      if (piece.span >= 360 || mod360(west - piece.west) + span <= piece.span) return piece;
    }
    return null;
  }

  private keepGlobe(piece: Piece): void {
    this.globes.set(piece.time, piece);
    // Forget the steps furthest in time from the newest arrival.
    while (this.globes.size > STEPS_KEPT) {
      let furthest = piece.time;
      for (const time of this.globes.keys()) {
        if (Math.abs(time - piece.time) > Math.abs(furthest - piece.time)) furthest = time;
      }
      this.globes.delete(furthest);
    }
  }

  private keepBox(piece: Piece): void {
    this.boxes.push(piece);
    if (this.boxes.length > STEPS_KEPT) this.boxes.shift();
  }

  /**
   * One box out of the grid at one step. `west` is in degrees east (0 to
   * 360) and the box runs `span` degrees eastward from it, which may take
   * it past the grid's edge at 360: then it is fetched as two halves.
   */
  private fetchPiece(step: number, south: number, north: number, west: number, span: number, stride: number): Promise<Piece> {
    const key = `${step}/${south}/${north}/${west}/${span}/${stride}`;
    let job = this.pending.get(key);
    if (!job) {
      job = this.fetchRows(step, south, north, west, span, stride).finally(() => this.pending.delete(key));
      this.pending.set(key, job);
    }
    return job;
  }

  private async fetchRows(step: number, south: number, north: number, west: number, span: number, stride: number): Promise<Piece> {
    const spacing = GRID_SPACING * stride;
    const wraps = span >= 360;
    // The grid's last column is half a degree short of 360.
    const lastLon = 360 - GRID_SPACING;
    const east = west + (wraps ? 360 - spacing : span);
    // (Boxes are cut on whole degrees, so 360 itself is always one of a box's columns, and the second half starts there, at 0.)
    const parts: [number, number][] = east <= lastLon ? [[west, east]] : [[west, lastLon], [0, east - 360]];
    const nx = Math.round((wraps ? 360 : span) / spacing) + (wraps ? 0 : 1);
    const ny = Math.round((north - south) / spacing) + 1;
    const field: FlowField = { kind: 'wind', south, west, spacing, nx, ny, east: new Float32Array(nx * ny).fill(NaN), north: new Float32Array(nx * ny).fill(NaN), wraps };

    const when = new Date(step).toISOString().replace('.000Z', 'Z');
    let found = 0;
    await Promise.all(
      parts.map(async ([from, to]) => {
        // ERDDAP's way of asking: variable[(time)][(first latitude):stride:(last)][(first longitude):stride:(last)]. Its latitudes run north to south.
        const cut = `%5B(${when})%5D%5B(${north}):${stride}:(${south})%5D%5B(${from}):${stride}:(${to})%5D`;
        const rows = await this.request(`${GFS_GRID_URL}?ugrd10m${cut},vgrd10m${cut}`);
        for (const row of rows) {
          // Each row: time, latitude, longitude, wind towards the east, wind towards the north (m/s).
          const [at, lat, lon, u, v] = row as [string, number, number, number | null, number | null];
          // Asked for a time it does not hold, the server answers with the nearest it has: not what was wanted.
          if (Math.abs(Date.parse(at) - step) > STEP_MS / 2) throw new Error(`The wind grid has nothing for ${when}`);
          const j = Math.round((lat - south) / spacing);
          const i = Math.round(mod360(lon - west) / spacing);
          if (j < 0 || j >= ny || i < 0 || i >= nx || typeof u !== 'number' || typeof v !== 'number') continue;
          field.east[j * nx + i] = u;
          field.north[j * nx + i] = v;
          found++;
        }
      }),
    );
    if (found < 0.9 * nx * ny) throw new Error('The wind grid came back incomplete');
    return { time: step, south, north, west, span: wraps ? 360 : span, field };
  }

  private async request(url: string): Promise<unknown[]> {
    this.requests++;
    const abort = typeof AbortController === 'undefined' ? null : new AbortController();
    const timer = abort ? setTimeout(() => abort.abort(), REQUEST_TIMEOUT) : undefined;
    try {
      const res = await this.fetchFn(url, abort ? { signal: abort.signal } : undefined);
      if (!res.ok) throw new Error(`The wind grid server answered ${res.status}`);
      const body = (await res.json()) as { table?: { rows?: unknown[] } } | null;
      const rows = body?.table?.rows;
      if (!Array.isArray(rows)) throw new Error('The wind grid server sent something unexpected');
      return rows;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * The box to ask for, for a close view: the view and some to spare, cut on
 * tidy lines, at the grid's full detail if that is not too much to fetch
 * and at half of it otherwise. Null for a view that is not close: the
 * globe's 2 degrees is detail enough for it.
 */
export function cutFor(box: Box): { south: number; north: number; west: number; span: number; stride: number } | null {
  const height = box.north - box.south;
  if (Math.min(height, 2 * box.radius) > CLOSE_VIEW) return null;
  const width = spanOf(box);
  const south = Math.max(-90, Math.floor((box.south - BOX_SPARE * height) / BOX_SNAP) * BOX_SNAP);
  const north = Math.min(90, Math.ceil((box.north + BOX_SPARE * height) / BOX_SNAP) * BOX_SNAP);
  const from = Math.floor((box.west - BOX_SPARE * width) / BOX_SNAP) * BOX_SNAP;
  const to = Math.ceil((box.west + width + BOX_SPARE * width) / BOX_SNAP) * BOX_SNAP;
  // Near a pole a view can take in every longitude.
  const span = Math.min(360, to - from);
  for (const stride of [1, 2]) {
    const points = (span / (GRID_SPACING * stride) + 1) * ((north - south) / (GRID_SPACING * stride) + 1);
    if (points <= MOST_POINTS) return { south, north, west: span >= 360 ? 0 : mod360(from), span, stride };
  }
  return null;
}

const mod360 = (x: number): number => ((x % 360) + 360) % 360;
const spanOf = (box: Box): number => {
  const span = mod360(box.east - box.west);
  return span === 0 && box.east !== box.west ? 360 : span;
};
