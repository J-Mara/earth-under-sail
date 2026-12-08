/**
 * Saving the voyage in the browser, so closing the page (or the computer)
 * does not lose it. On return, a live voyage is fast-forwarded through the
 * time away: see "catching up" in sailScreen.ts.
 *
 * Stored in localStorage: it stays on this computer, in this browser.
 */

import type { BoatSpec, BoatState, Controls, RowingRules } from '../sim/boat/types';

const KEY = 'earth-under-sail.voyage.v1';

export interface SavedVoyage {
  version: 1;
  /** Real time of the save, ms since the Unix epoch. */
  savedAt: number;
  /** Simulation clock at the save. */
  time: number;
  /** Where the wind comes from: set by hand, the real world now, or the real world at some past time. */
  mode: 'manual' | 'typical' | 'live' | 'history';
  manualWind: { speedKn: number; fromDeg: number };
  /** Name of the boat, to check the save still fits. */
  boat: string;
  state: BoatState;
  controls: Controls;
  autoTrim: boolean;
  heldHeading: number | null;
  gusts: boolean;
  waves: boolean;
  /** Planned route (radians), the waypoint being sailed to, and whether the autopilot is following it. */
  route?: { lat: number; lon: number }[];
  nextWaypoint?: number;
  following?: boolean;
  /** Where the boat has been: [longitude, latitude] in degrees. */
  track?: [number, number][];
  trackSpacing?: number;
  /** True if the voyage was paused: time away is then not sailed through. */
  paused?: boolean;
  /** The anchor, if down: where it lies (radians), the length of line (m), and whether it is a line ashore. */
  anchor?: { lat: number; lon: number; rode: number; ashore: boolean } | null;
  /** Extra weight aboard, kg (see `withCargo`). */
  cargo?: number;
  /** What is drawn in the sailing view. `menuHidden` (added later) tucks the buttons and settings away. */
  view?: { dayNight: boolean; wind: boolean; forces: boolean; menuHidden?: boolean };
  /** True if the crew are choosing the sails (reefs, spinnaker) themselves. */
  autoSails?: boolean;
  /** How many times smaller than the real one the globe being sailed on is. 1 is true to scale. */
  worldScale?: number;
  /** How fast time is running (1 = real time). Only matters with hand-set or historical wind. */
  timeScale?: number;
  /** Which of the limits on rowing are in force. */
  rowing?: RowingRules;
}

export function saveVoyage(voyage: SavedVoyage): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(voyage));
  } catch {
    // Storage full or blocked (private browsing): sailing still works, it just will not be remembered.
  }
}

/** The saved voyage, or null if there is none or it does not fit any of the boats on offer. */
export function loadVoyage(boats: BoatSpec[]): SavedVoyage | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(raw);
    const name = typeof data === 'object' && data !== null ? (data as { boat?: unknown }).boat : null;
    const spec = boats.find((b) => b.name === name);
    return spec ? validate(data, spec) : null;
  } catch {
    return null;
  }
}

export function clearVoyage(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}

/** Check a parsed save thoroughly: it comes from disk and may be from an older version. */
export function validate(data: unknown, spec: BoatSpec): SavedVoyage | null {
  if (typeof data !== 'object' || data === null) return null;
  const v = data as Partial<SavedVoyage>;
  if (v.version !== 1 || v.boat !== spec.name) return null;
  if (v.mode !== 'manual' && v.mode !== 'typical' && v.mode !== 'live' && v.mode !== 'history') return null;
  if (!isNumber(v.savedAt) || !isNumber(v.time)) return null;

  const s = v.state;
  if (typeof s !== 'object' || s === null) return null;
  const scalars: (keyof BoatState)[] = ['lat', 'lon', 'heading', 'u', 'v', 'r', 'heel', 'heelRate', 'crew', 'rudder', 'heave', 'pitch', 'log', 'east', 'north'];
  if (!scalars.every((key) => isNumber(s[key]))) return null;
  if (Math.abs(s.lat) > Math.PI / 2 || Math.abs(s.lon) > Math.PI) return null;
  if (!isNumberArray(s.boom, spec.sails.length)) return null;

  const c = v.controls;
  if (typeof c !== 'object' || c === null || !isNumber(c.rudder)) return null;
  if (!isNumberArray(c.sheet, spec.sails.length) || !isNumberArray(c.hoist, spec.sails.length)) return null;
  // Added after the first saves were written: fill it in if missing.
  if (!isNumberArray(c.back, spec.sails.length)) c.back = spec.sails.map(() => 0);
  // Oars and a mast that lowers came later still.
  c.oars = isNumber(c.oars) ? Math.min(1, Math.max(0, c.oars)) : 0;
  c.mast = isNumber(c.mast) && c.mast < 0.5 ? 0 : 1;
  if (!isNumber(s.stamina)) s.stamina = 1;
  s.stamina = Math.min(1, Math.max(0, s.stamina));

  const w = v.manualWind;
  if (typeof w !== 'object' || w === null || !isNumber(w.speedKn) || !isNumber(w.fromDeg)) return null;
  if (typeof v.autoTrim !== 'boolean' || typeof v.gusts !== 'boolean' || typeof v.waves !== 'boolean') return null;
  if (v.heldHeading !== null && !isNumber(v.heldHeading)) return null;

  // Route and track were added later. Bad or missing ones are dropped rather than spoiling the save.
  const routeOk = Array.isArray(v.route) && v.route.every((w) => typeof w === 'object' && w !== null && isNumber(w.lat) && isNumber(w.lon) && Math.abs(w.lat) <= Math.PI / 2);
  if (!routeOk) v.route = [];
  if (!isNumber(v.nextWaypoint)) v.nextWaypoint = 0;
  if (typeof v.following !== 'boolean') v.following = false;
  const trackOk = Array.isArray(v.track) && v.track.every((p) => isNumberArray(p, 2));
  if (!trackOk) v.track = [];
  if (!isNumber(v.trackSpacing) || v.trackSpacing <= 0) delete v.trackSpacing;

  // Added later still: anything missing or malformed falls back to its default.
  if (typeof v.paused !== 'boolean') v.paused = false;
  const a = v.anchor;
  const anchorOk = typeof a === 'object' && a !== null && isNumber(a.lat) && isNumber(a.lon) && isNumber(a.rode) && a.rode > 0 && Math.abs(a.lat) <= Math.PI / 2 && typeof a.ashore === 'boolean';
  if (!anchorOk) v.anchor = null;
  if (!isNumber(v.cargo)) v.cargo = 0;
  const view = v.view;
  if (typeof view !== 'object' || view === null || typeof view.dayNight !== 'boolean' || typeof view.wind !== 'boolean' || typeof view.forces !== 'boolean') delete v.view;
  else if (typeof view.menuHidden !== 'boolean') view.menuHidden = false;
  if (typeof v.autoSails !== 'boolean') v.autoSails = true;
  if (!isNumber(v.worldScale) || v.worldScale < 1 || v.worldScale > 1000) v.worldScale = 1;
  if (!isNumber(v.timeScale) || v.timeScale < 1 || v.timeScale > 3600) v.timeScale = 1;
  const r = v.rowing;
  if (typeof r !== 'object' || r === null || typeof r.tiring !== 'boolean' || typeof r.roughWater !== 'boolean' || typeof r.notUnderSail !== 'boolean') delete v.rowing;
  else if (typeof r.slowMast !== 'boolean') r.slowMast = false;
  // A sail is saved as the share of it that was set: anything outside 0 to 1 is nonsense.
  c.hoist = c.hoist.map((h) => Math.min(1, Math.max(0, h)));
  return v as SavedVoyage;
}

const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isNumberArray = (x: unknown, length: number): x is number[] => Array.isArray(x) && x.length === length && x.every(isNumber);
