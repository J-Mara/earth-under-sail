/** Formatting for display. This is the only place SI turns into sailor's units. */

import { DEG, KNOT, wrapTau } from '../sim/units';

const COMPASS_16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

const BEAUFORT: [number, string][] = [
  [0.5, 'Calm'], [1.5, 'Light air'], [3.3, 'Light breeze'], [5.5, 'Gentle breeze'],
  [7.9, 'Moderate breeze'], [10.7, 'Fresh breeze'], [13.8, 'Strong breeze'], [17.1, 'Near gale'],
  [20.7, 'Gale'], [24.4, 'Strong gale'], [28.4, 'Storm'], [32.6, 'Violent storm'], [Infinity, 'Hurricane force'],
];

/** "35°02.5′N" style: degrees and decimal minutes, as on a chart. */
export function formatLat(lat: number): string {
  return degMin(Math.abs(lat) / DEG, 2) + (lat >= 0 ? 'N' : 'S');
}

export function formatLon(lon: number): string {
  return degMin(Math.abs(lon) / DEG, 3) + (lon >= 0 ? 'E' : 'W');
}

function degMin(absDeg: number, degDigits: number): string {
  let d = Math.floor(absDeg);
  let m = (absDeg - d) * 60;
  if (m >= 59.95) {
    d += 1;
    m = 0;
  }
  return `${String(d).padStart(degDigits, '0')}°${m.toFixed(1).padStart(4, '0')}′`;
}

/** Compass bearing as three digits, e.g. "045°". */
export function formatBearing(angle: number): string {
  const deg = Math.round(wrapTau(angle) / DEG) % 360;
  return `${String(deg).padStart(3, '0')}°`;
}

/** Nearest of the 16 compass points, e.g. "NNE". */
export function compassPoint(angle: number): string {
  return COMPASS_16[Math.round(wrapTau(angle) / (22.5 * DEG)) % 16];
}

export function formatKnots(metresPerSecond: number, digits = 1): string {
  return `${(metresPerSecond / KNOT).toFixed(digits)} kn`;
}

export function beaufort(windSpeed: number): { force: number; name: string } {
  const force = BEAUFORT.findIndex(([limit]) => windSpeed < limit);
  return { force, name: BEAUFORT[force][1] };
}

export function formatMetres(m: number, digits = 1): string {
  return `${m.toFixed(digits)} m`;
}

export function formatSigned(value: number, digits: number, unit: string): string {
  const s = Math.abs(value).toFixed(digits);
  return `${value < 0 && Number(s) !== 0 ? '−' : '+'}${s} ${unit}`;
}

export function formatDistance(metres: number): string {
  return metres >= 10_000 ? `${(metres / 1000).toFixed(0)} km` : metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : `${metres.toFixed(0)} m`;
}

const utcFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
const localFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });

export const formatUtc = (ms: number): string => `${utcFormat.format(ms)} UTC`;
export const formatLocal = (ms: number): string => localFormat.format(ms);
