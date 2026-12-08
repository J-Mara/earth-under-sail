import { describe, expect, it } from 'vitest';
import { sunPosition } from '../src/sim/sun';
import { DEG } from '../src/sim/units';

describe('sun position', () => {
  it('is overhead at noon on the equator at an equinox', () => {
    // March equinox 2026: 20 March, 14:46 UTC. The sun is then over the equator, at longitude -(14:46 - 12:00) * 15 degrees, less the equation of time.
    const t = Date.UTC(2026, 2, 20, 12, 0, 0);
    let best = -Infinity;
    for (let lonDeg = -10; lonDeg <= 10; lonDeg += 0.25) best = Math.max(best, sunPosition(t, 0, lonDeg * DEG).elevation);
    expect(best / DEG).toBeGreaterThan(89);
  });

  it('stands over the Tropic of Cancer at the June solstice and is low in the southern winter', () => {
    const t = Date.UTC(2026, 5, 21, 12, 0, 0);
    expect(sunPosition(t, 23.44 * DEG, 0).elevation / DEG).toBeGreaterThan(89);
    // Cape Town, the same moment (early afternoon there): the midwinter sun is under 35 degrees up, in the north.
    const cape = sunPosition(t, -33.9 * DEG, 18.4 * DEG);
    expect(cape.elevation / DEG).toBeGreaterThan(25);
    expect(cape.elevation / DEG).toBeLessThan(35);
    expect(Math.min(cape.azimuth, 2 * Math.PI - cape.azimuth) / DEG).toBeLessThan(25);
  });

  it('rises in the east and sets in the west', () => {
    // Mid North Atlantic (40 W is 2 h 40 min behind Greenwich), late September.
    const lat = 35 * DEG;
    const lon = -40 * DEG;
    const morning = sunPosition(Date.UTC(2026, 8, 25, 9, 30), lat, lon); // about 06:50 local sun time
    const evening = sunPosition(Date.UTC(2026, 8, 25, 20, 0), lat, lon); // about 17:20 local sun time
    expect(morning.elevation / DEG).toBeGreaterThan(0);
    expect(morning.elevation / DEG).toBeLessThan(25);
    expect(morning.azimuth / DEG).toBeGreaterThan(80);
    expect(morning.azimuth / DEG).toBeLessThan(110);
    expect(evening.azimuth / DEG).toBeGreaterThan(250);
    expect(evening.azimuth / DEG).toBeLessThan(280);
  });

  it('is below the horizon at local midnight, and never sets in the polar summer', () => {
    expect(sunPosition(Date.UTC(2026, 8, 25, 2, 40), 35 * DEG, -40 * DEG).elevation).toBeLessThan(-0.5);
    for (let hour = 0; hour < 24; hour++) {
      expect(sunPosition(Date.UTC(2026, 5, 21, hour), 80 * DEG, 0).elevation).toBeGreaterThan(0);
    }
  });

  it('agrees with a value worked out by hand', () => {
    // On 1 December the sun is about 21.8 degrees south of the equator, so at Greenwich (51.48 N)
    // its noon height is 90 - 51.48 - 21.8 = 16.7 degrees. The sun runs about 11 minutes ahead of
    // the clock at that time of year, so at 12:00 it is already just past due south.
    const p = sunPosition(Date.UTC(2026, 11, 1, 12, 0, 0), 51.4769 * DEG, 0);
    expect(p.elevation / DEG).toBeCloseTo(16.7, 0);
    expect(p.azimuth / DEG).toBeGreaterThan(181);
    expect(p.azimuth / DEG).toBeLessThan(184);
  });
});
