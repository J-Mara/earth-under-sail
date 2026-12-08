/**
 * Not a pass/fail test: writes each boat's measured performance table to
 * `reports/` so it can be read and compared with the real boat.
 * Run with `npm run polar`. It takes about a minute (the ship is slow to
 * settle on each course), so the ordinary `npm test` leaves it out.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { BOATS } from '../src/sim/boat/boats';
import { bestUpwind, steadyState } from '../src/sim/boat/polar';
import type { BoatSpec } from '../src/sim/boat/types';
import { DEG, KNOT } from '../src/sim/units';

const WIND_KNOTS = [4, 6, 8, 10, 12, 15, 20, 25];
const ANGLES_DEG = [40, 45, 50, 60, 75, 90, 110, 120, 135, 150, 165, 180];

function report(spec: BoatSpec): string {
  const lines: string[] = [];
  lines.push(`${spec.name}: boat speed in knots by true wind speed (rows) and true wind angle (columns)`);
  lines.push('A dash means the boat could not hold that course. Heel in degrees is shown in brackets.');
  lines.push('');
  lines.push(['TWS kn', ...ANGLES_DEG.map((a) => `${a}°`.padStart(11)), '   best upwind (angle, speed, VMG)'].join(''));
  for (const kn of WIND_KNOTS) {
    const cells = ANGLES_DEG.map((a) => cell(spec, kn, a, false));
    const up = bestUpwind(spec, kn * KNOT);
    lines.push(
      `${String(kn).padStart(6)}${cells.join('')}   ${(up.twa / DEG).toFixed(0)}°, ${(up.speed / KNOT).toFixed(2)} kn, ${(up.vmg / KNOT).toFixed(2)} kn`,
    );
  }
  if (spec.sails.some((sail) => sail.downwind)) {
    lines.push('', 'With the spinnaker set in place of the headsail:', '');
    lines.push(['TWS kn', ...ANGLES_DEG.map((a) => `${a}°`.padStart(11))].join(''));
    for (const kn of WIND_KNOTS) lines.push(`${String(kn).padStart(6)}${ANGLES_DEG.map((a) => (a < 75 ? ''.padStart(11) : cell(spec, kn, a, true))).join('')}`);
  }
  return lines.join('\n') + '\n';
}

function cell(spec: BoatSpec, windKn: number, angleDeg: number, spinnaker: boolean): string {
  const r = steadyState(spec, windKn * KNOT, angleDeg * DEG, { spinnaker });
  return (r.onCourse ? `${(r.speed / KNOT).toFixed(2)} (${Math.abs(r.heel / DEG).toFixed(0).padStart(2)})` : '-').padStart(11);
}

/** "Lateen dinghy" becomes "lateen-dinghy". */
const fileName = (spec: BoatSpec): string => spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');

// `npm run polar` runs this file in a mode of its own, which is how it knows it was asked for.
it.skipIf(import.meta.env.MODE !== 'polar')('writes polar reports', () => {
  mkdirSync('reports', { recursive: true });
  for (const spec of BOATS) writeFileSync(`reports/polar-${fileName(spec)}.txt`, report(spec));
}, 600_000);
