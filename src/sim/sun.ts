/**
 * Where the sun is in the sky at a given place and moment.
 *
 * Used to light the sailing view by the real time of day at the boat. The
 * formulas are the short ones from the Astronomical Almanac, good to about a
 * hundredth of a degree for decades either side of the year 2000: far finer
 * than anything the eye can see in a sunset.
 */

import { wrapTau } from './units';

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
/** The Unix epoch (1970-01-01 00:00 UTC) as a Julian date, and the astronomers' reference epoch J2000. */
const UNIX_EPOCH_JD = 2440587.5;
const J2000_JD = 2451545.0;

export interface SunPosition {
  /** Height above the horizon, radians. Negative when the sun is down. */
  elevation: number;
  /** Compass bearing of the sun, radians clockwise from north. */
  azimuth: number;
}

/**
 * @param timeMs moment, ms since the Unix epoch (UTC)
 * @param lat,lon observer's position, radians
 */
export function sunPosition(timeMs: number, lat: number, lon: number): SunPosition {
  const d = timeMs / DAY_MS + UNIX_EPOCH_JD - J2000_JD; // days since J2000

  // Where the sun is along its yearly path (the ecliptic).
  const meanAnomaly = (357.529 + 0.98560028 * d) * RAD;
  const meanLongitude = (280.459 + 0.98564736 * d) * RAD;
  const longitude = meanLongitude + (1.915 * Math.sin(meanAnomaly) + 0.02 * Math.sin(2 * meanAnomaly)) * RAD;
  // The Earth's axis is tilted by this much, which is what makes the seasons.
  const tilt = (23.439 - 0.00000036 * d) * RAD;

  // The same position measured against the Earth's equator.
  const rightAscension = Math.atan2(Math.cos(tilt) * Math.sin(longitude), Math.cos(longitude));
  const declination = Math.asin(Math.sin(tilt) * Math.sin(longitude));

  // How far the Earth has turned: the angle between the observer's meridian and the sun.
  const siderealHours = 18.697374558 + 24.06570982441908 * d;
  const hourAngle = siderealHours * 15 * RAD + lon - rightAscension;

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const elevation = Math.asin(sinLat * Math.sin(declination) + cosLat * Math.cos(declination) * Math.cos(hourAngle));
  const azimuth = Math.atan2(-Math.sin(hourAngle), Math.tan(declination) * cosLat - sinLat * Math.cos(hourAngle));
  return { elevation, azimuth: wrapTau(azimuth) };
}
