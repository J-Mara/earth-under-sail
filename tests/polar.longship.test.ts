/**
 * Performance check for the Viking longship under sail.
 *
 * What it is measured against: the Viking Ship Museum's own figures for its
 * full-size reconstruction of the Skuldelev 2 longship, from its sea trials
 * and its voyage from Roskilde to Dublin and back in 2007 and 2008.
 *   - Speeds: 6 to 7 knots on average on a beam reach in 10 m/s of wind;
 *     240 miles at an average of 7.1 knots in a fresh to hard breeze;
 *     10 knots sustained on the Norwegian coast.
 *   - Top speed: 13 knots measured, and 13.4 over the ground with the wind
 *     astern and a tide under the ship; the museum's estimate of what it could
 *     do is 17, which has not been seen. Another big reconstruction (35 m)
 *     is credited with 14 by its operators, and Wikipedia's "Longship" gives
 *     5 to 10 knots as usual and about 15 as the most. The target set for this model is
 *     12 to 17 in favourable conditions. Here the ship does 12 or 13 in a gale
 *     with its crew reefing as they see fit, and 13 to 17 if it is driven
 *     under full sail in 30 to 40 knots of wind (Auto-sails off).
 *   - To windward (the museum calls these very preliminary): 1.8 knots made
 *     good under full sail in a moderate breeze, and about 2 in a strong one.
 *   - How close it lies to the wind is not published for this ship. The
 *     museum says 60 to 70 degrees for its reconstructions in good
 *     conditions, with 5 to 10 degrees of leeway; its small coaster was
 *     tracked at 72 degrees in a near gale (C. Palmer, International Journal
 *     of Nautical Archaeology 38.2, 2009).
 *   - Tacking: these ships carried a beitass, a spar that holds the forward
 *     lower corner of the sail out to windward so that the ship lies closer to
 *     the wind. The museum's crews tack, and say that it needs speed, costs
 *     some sternway, and does not always succeed with a long keel; wearing
 *     round is the safe way in a strong wind. No one has published how long
 *     a tack takes.
 *   - About 15 degrees of heel is the practical limit for these low-sided
 *     ships: in a gust this one's open oar ports went under.
 * These are sea averages by a cautious crew (the steering oar's fastening
 * kept breaking), so in flat water and a steady wind the model is allowed a
 * little more. They are a handful of figures, quoted as targets.
 */
import { describe, expect, it } from 'vitest';
import { Autopilot } from '../src/sim/boat/autopilot';
import { stepBoat } from '../src/sim/boat/dynamics';
import { createControls, createState, createTelemetry } from '../src/sim/boat/types';
import { vecFrom } from '../src/sim/env/types';
import { wrapPi } from '../src/sim/units';
import { galleon } from '../src/sim/boat/boats/galleon';
import { longship } from '../src/sim/boat/boats/longship';
import { sloop } from '../src/sim/boat/boats/sloop';
import { bestUpwind, steadyState } from '../src/sim/boat/polar';
import { DEG, KNOT } from '../src/sim/units';

const sail = (windKn: number, angleDeg: number) => steadyState(longship, windKn * KNOT, angleDeg * DEG);
const speedKn = (windKn: number, angleDeg: number) => {
  const r = sail(windKn, angleDeg);
  expect(r.onCourse, `holds ${angleDeg} degrees in ${windKn} kn`).toBe(true);
  return r.speed / KNOT;
};

describe('longship performance under sail', () => {
  it('reaches at six to eight knots in 10 m/s of wind on the beam', () => {
    const speed = speedKn(19.4, 90);
    expect(speed).toBeGreaterThan(6);
    expect(speed).toBeLessThan(8.2);
  });

  it('averages about seven knots with a moderate to fresh breeze abaft the beam', () => {
    const speeds = [15, 20].flatMap((wind) => [120, 150, 180].map((angle) => speedKn(wind, angle)));
    const average = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    expect(average).toBeGreaterThan(6.3);
    expect(average).toBeLessThan(8.3);
  });

  it('does ten knots in a hard breeze and twelve or thirteen in a gale, with its crew reefing as they see fit', () => {
    expect(speedKn(26, 130)).toBeGreaterThan(9);
    const gale = speedKn(35, 150);
    expect(gale).toBeGreaterThan(11.5);
    expect(gale).toBeLessThan(14);
  });

  it('reaches thirteen to seventeen knots if it is driven under full sail in a gale, and no more', () => {
    const driven = (wind: number, angle: number) => steadyState(longship, wind * KNOT, angle * DEG, { noReef: true }).speed / KNOT;
    expect(driven(30, 125)).toBeGreaterThan(12.5);
    expect(driven(35, 135)).toBeGreaterThan(13.5);
    expect(driven(35, 135)).toBeLessThan(16.5);
    // The museum's estimate of the most it could do.
    expect(driven(40, 120)).toBeLessThan(18.5);
  });

  it('makes about two knots to windward, lying about sixty degrees off the wind with plenty of leeway', () => {
    const moderate = bestUpwind(longship, 14 * KNOT);
    expect(moderate.vmg / KNOT).toBeGreaterThan(1.2);
    expect(moderate.vmg / KNOT).toBeLessThan(2.4);
    const strong = bestUpwind(longship, 24 * KNOT);
    expect(strong.vmg / KNOT).toBeGreaterThan(1.5);
    expect(strong.vmg / KNOT).toBeLessThan(2.8);
    for (const best of [moderate, strong]) {
      expect(best.twa / DEG).toBeGreaterThanOrEqual(50);
      expect(best.twa / DEG).toBeLessThanOrEqual(70);
      expect(Math.abs(best.leeway) / DEG).toBeGreaterThan(4);
      expect(Math.abs(best.leeway) / DEG).toBeLessThan(12);
    }
    // Pinched up closer than that it still moves, but gains less to windward, not more.
    const best = bestUpwind(longship, 15 * KNOT);
    expect(sail(15, 45).vmg).toBeLessThan(best.vmg);
    expect(sail(15, 45).speed).toBeLessThan(0.75 * best.speed);
  });

  it('is sailed nearly upright: its side is under a metre high', () => {
    for (const [wind, angle] of [[12, 70], [20, 90], [28, 100], [35, 130]]) {
      expect(Math.abs(sail(wind, angle).heel) / DEG, `${wind} kn at ${angle}`).toBeLessThan(12);
    }
  });

  it('is reefed from about twenty knots of wind across the deck, and well down in a gale', () => {
    expect(sail(12, 100).reef).toBe(0);
    expect(sail(26, 80).reef).toBeGreaterThanOrEqual(1);
    expect(sail(40, 120).reef).toBeGreaterThanOrEqual(2);
  });

  it('out-runs the sloop off the wind in a breeze, and is left standing by it to windward', () => {
    const yacht = (wind: number, angle: number) => steadyState(sloop, wind * KNOT, angle * DEG).speed / KNOT;
    expect(speedKn(20, 130)).toBeGreaterThan(yacht(20, 130) + 1);
    expect(bestUpwind(longship, 15 * KNOT).vmg).toBeLessThan(0.6 * bestUpwind(sloop, 15 * KNOT).vmg);
  });

  it('is a far better sailer than the galleon, on a tenth of the weight', () => {
    const ship = (wind: number, angle: number) => steadyState(galleon, wind * KNOT, angle * DEG).speed / KNOT;
    expect(speedKn(15, 120)).toBeGreaterThan(ship(15, 120) + 0.8);
    expect(bestUpwind(longship, 20 * KNOT).vmg).toBeGreaterThan(bestUpwind(galleon, 20 * KNOT).vmg + 0.4 * KNOT);
  });
});

describe('tacking a longship', () => {
  /** Close-hauled on one tack for a minute, then told to sail close-hauled on the other. */
  function tack(windKn: number) {
    const wind = vecFrom(windKn * KNOT, 0);
    const s = createState(longship, 0, 0, 62 * DEG);
    s.u = 2.2;
    s.boom[0] = 40 * DEG;
    const controls = createControls(longship);
    const tel = createTelemetry(longship);
    const crew = new Autopilot(longship);
    const dt = 0.02;
    let headToWind = -1, sternToWind = false, settled = -1, sternway = 0;
    for (let i = 0; i < 360 / dt; i++) {
      const t = i * dt - 60;
      crew.update(longship, s, wind, null, (t < 0 ? 62 : -62) * DEG, controls, dt);
      stepBoat(longship, s, controls, wind, null, dt, tel);
      if (t < 0) continue;
      const heading = wrapPi(s.heading); // the wind is from the north
      if (headToWind < 0 && heading < 0) headToWind = t;
      if (Math.abs(heading) > 150 * DEG) sternToWind = true;
      sternway = Math.min(sternway, s.u);
      if (settled < 0 && Math.abs(wrapPi(s.heading + 62 * DEG)) < 6 * DEG && s.u > 1.5) settled = t;
    }
    return { headToWind, sternToWind, settled, sternway: -sternway / KNOT, speed: tel.speed / KNOT };
  }

  it('goes about with its bow through the wind, not by wearing round', () => {
    for (const wind of [12, 16, 20]) {
      const r = tack(wind);
      expect(r.sternToWind, `${wind} kn`).toBe(false);
      // Head to wind within a minute of putting the helm down...
      expect(r.headToWind, `${wind} kn`).toBeGreaterThan(10);
      expect(r.headToWind, `${wind} kn`).toBeLessThan(70);
      // ...and sailing on the new tack within four.
      expect(r.settled, `${wind} kn`).toBeGreaterThan(0);
      expect(r.settled, `${wind} kn`).toBeLessThan(240);
      expect(r.speed, `${wind} kn`).toBeGreaterThan(2.5);
    }
  });

  it('loses its way in doing so, and drifts astern a little before the sail fills on the new tack', () => {
    const r = tack(14);
    expect(r.sternway).toBeGreaterThan(0.2);
    expect(r.sternway).toBeLessThan(3);
  });
});
