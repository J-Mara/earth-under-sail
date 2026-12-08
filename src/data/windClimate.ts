/**
 * Unpacks the wind typical of each month (windClimateData.ts) for
 * `ClimateEnvironment`.
 *
 * The figures are long-term monthly means, 1991 to 2020, of the wind 10 m
 * above the surface from the NCEP/NCAR Reanalysis 1 (a reconstruction of
 * past weather by the US weather service), provided by the NOAA Physical
 * Sciences Laboratory, Boulder, Colorado (https://psl.noaa.gov). Public
 * domain. `scripts/build-wind-climate.mjs` says how the file is made.
 */

import type { WindClimate } from '../sim/env/climate';
import { WIND_CLIMATE_DATA } from './windClimateData';

let unpacked: WindClimate | null = null;

export function windClimate(): WindClimate {
  if (!unpacked) {
    const d = WIND_CLIMATE_DATA;
    const bytes = (packed: string): Uint8Array => Uint8Array.from(atob(packed), (ch) => ch.charCodeAt(0));
    const signed = (packed: string, step: number): Float32Array => Float32Array.from(new Int8Array(bytes(packed).buffer), (v) => v * step);
    unpacked = {
      spacing: d.spacing,
      nLat: d.nLat,
      nLon: d.nLon,
      east: signed(d.east, d.vectorStep),
      north: signed(d.north, d.vectorStep),
      speed: Float32Array.from(bytes(d.speed), (v) => v * d.speedStep),
    };
  }
  return unpacked;
}
