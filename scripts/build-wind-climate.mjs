/**
 * Builds src/data/windClimateData.ts: the wind typical of each month of the
 * year, everywhere on the globe, small enough to ship with the app.
 *
 * It is a one-off: the result is committed, and this only needs running
 * again to change the grid or the source.
 *
 * Source: NCEP/NCAR Reanalysis 1, long-term monthly means 1991-2020 of the
 * wind 10 m above the surface, from NOAA's Physical Sciences Laboratory
 * (public domain; see ATTRIBUTION.md). Three fields:
 *   uwnd  the average wind towards the east, m/s
 *   vwnd  the average wind towards the north, m/s
 *   wspd  the average wind speed, m/s
 * (The first two together are the average wind as an arrow. Its length is
 * less than the average speed wherever the wind blows from different
 * directions on different days, because opposite winds cancel in the arrow
 * and do not in the speed. The app uses the difference to tell steady winds,
 * like the trades, from changeable ones.)
 *
 * To fetch them (each about 2.5 MB of text; the server allows only a few
 * requests a minute, so leave a pause between them):
 *
 *   BASE=https://psl.noaa.gov/thredds/dodsC/Datasets/ncep.reanalysis.derived/surface_gauss
 *   curl -g -o uwnd.ascii "$BASE/uwnd.10m.mon.ltm.nc.ascii?uwnd[0:1:11][0:1:93][0:1:191]"
 *   curl -g -o vwnd.ascii "$BASE/vwnd.10m.mon.ltm.nc.ascii?vwnd[0:1:11][0:1:93][0:1:191]"
 *   curl -g -o wspd.ascii "$BASE/wspd.10m.mon.ltm.nc.ascii?wspd[0:1:11][0:1:93][0:1:191]"
 *
 * Then:  node scripts/build-wind-climate.mjs <folder holding the three files>
 *
 * The source grid is about 1.9 degrees. It is averaged onto a 5 degree grid
 * (monthly averages are smooth, and this keeps the file near 130 kB) and
 * stored as whole numbers of 0.2 m/s (arrows) and 0.1 m/s (speeds).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SPACING = 5;
const VECTOR_STEP = 0.2;
const SPEED_STEP = 0.1;
/** Each cell of the new grid is the average of this many samples a side of the old one. */
const SAMPLES = 5;

const folder = process.argv[2];
if (!folder) {
  console.error('usage: node scripts/build-wind-climate.mjs <folder with uwnd.ascii, vwnd.ascii, wspd.ascii>');
  process.exit(1);
}

/** Read one field as the server writes it: a header, then a line for each month and row of latitude, then the axes. */
function read(name) {
  const text = readFileSync(join(folder, `${name}.ascii`), 'utf8');
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`${name}.${name}[`));
  const dims = /\[(\d+)\]\[(\d+)\]\[(\d+)\]/.exec(lines[start]).slice(1).map(Number);
  const [months, nLat, nLon] = dims;
  const data = new Float32Array(months * nLat * nLon);
  for (let row = 0; row < months * nLat; row++) {
    const parts = lines[start + 1 + row].split(', ');
    const [, m, j] = /\[(\d+)\]\[(\d+)\]/.exec(parts[0]).map(Number);
    for (let i = 0; i < nLon; i++) data[(m * nLat + j) * nLon + i] = Number(parts[i + 1]);
  }
  const axis = (which) => lines[lines.findIndex((line) => line.startsWith(`${name}.${which}[`)) + 1].split(', ').map(Number);
  return { months, nLat, nLon, data, lat: axis('lat'), lon: axis('lon') };
}

/** The value of a field at any place, blended from the four grid points around it. */
function at(field, month, lat, lon) {
  const { nLat, nLon, data } = field;
  // Latitudes run north to south, unevenly spaced; beyond the last row, the last row stands.
  let j = 0;
  while (j < nLat - 2 && field.lat[j + 1] > lat) j++;
  const fy = Math.min(1, Math.max(0, (field.lat[j] - lat) / (field.lat[j] - field.lat[j + 1])));
  const step = 360 / nLon;
  const x = (((lon % 360) + 360) % 360) / step;
  const i0 = Math.floor(x) % nLon;
  const i1 = (i0 + 1) % nLon;
  const fx = x - Math.floor(x);
  const row = (jj) => data[(month * nLat + jj) * nLon + i0] * (1 - fx) + data[(month * nLat + jj) * nLon + i1] * fx;
  return row(j) * (1 - fy) + row(j + 1) * fy;
}

const fields = { east: read('uwnd'), north: read('vwnd'), speed: read('wspd') };
const nLat = 180 / SPACING + 1;
const nLon = 360 / SPACING;
const out = { east: new Int8Array(12 * nLat * nLon), north: new Int8Array(12 * nLat * nLon), speed: new Uint8Array(12 * nLat * nLon) };

for (let month = 0; month < 12; month++) {
  for (let j = 0; j < nLat; j++) {
    for (let i = 0; i < nLon; i++) {
      const lat0 = -90 + j * SPACING;
      const lon0 = i * SPACING;
      const sum = { east: 0, north: 0, speed: 0 };
      for (let a = 0; a < SAMPLES; a++) {
        for (let b = 0; b < SAMPLES; b++) {
          const lat = Math.max(-90, Math.min(90, lat0 + ((a + 0.5) / SAMPLES - 0.5) * SPACING));
          const lon = lon0 + ((b + 0.5) / SAMPLES - 0.5) * SPACING;
          for (const key of ['east', 'north', 'speed']) sum[key] += at(fields[key], month, lat, lon);
        }
      }
      const k = (month * nLat + j) * nLon + i;
      const n = SAMPLES * SAMPLES;
      out.east[k] = Math.max(-127, Math.min(127, Math.round(sum.east / n / VECTOR_STEP)));
      out.north[k] = Math.max(-127, Math.min(127, Math.round(sum.north / n / VECTOR_STEP)));
      out.speed[k] = Math.max(0, Math.min(255, Math.round(sum.speed / n / SPEED_STEP)));
    }
  }
}

const base64 = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
const file = `/**
 * The wind typical of each month of the year, over the whole globe.
 *
 * GENERATED by scripts/build-wind-climate.mjs: do not edit by hand.
 * Source: NCEP/NCAR Reanalysis 1 long-term monthly means 1991-2020 (10 m wind),
 * NOAA Physical Sciences Laboratory. Public domain. See ATTRIBUTION.md.
 *
 * A grid every ${SPACING} degrees: ${nLat} rows from 90 S to 90 N, ${nLon} columns from 0 eastward.
 * For each of 12 months (January first), row by row from the south:
 *   east, north  the average wind as an arrow (towards the east and north), signed bytes of ${VECTOR_STEP} m/s
 *   speed        the average wind speed, unsigned bytes of ${SPEED_STEP} m/s
 * each packed as base64.
 */
export const WIND_CLIMATE_DATA = {
  spacing: ${SPACING},
  nLat: ${nLat},
  nLon: ${nLon},
  vectorStep: ${VECTOR_STEP},
  speedStep: ${SPEED_STEP},
  east: '${base64(out.east)}',
  north: '${base64(out.north)}',
  speed: '${base64(out.speed)}',
};
`;
writeFileSync(new URL('../src/data/windClimateData.ts', import.meta.url), file);
console.log(`wrote src/data/windClimateData.ts: ${nLat} x ${nLon} x 12, ${(file.length / 1024).toFixed(0)} kB`);

// A few values to check by eye against the source (m/s): the North Atlantic in January, the trades, the Southern Ocean in July.
for (const [label, month, lat, lon] of [['50N 30W January', 0, 50, 330], ['15N 40W January', 0, 15, 320], ['50S 90E July', 6, -50, 90], ['equator 120W April', 3, 0, 240]]) {
  const k = (month * nLat + (lat + 90) / SPACING) * nLon + lon / SPACING;
  console.log(`${label}: arrow ${(out.east[k] * VECTOR_STEP).toFixed(1)} east, ${(out.north[k] * VECTOR_STEP).toFixed(1)} north; speed ${(out.speed[k] * SPEED_STEP).toFixed(1)}`);
}
