import { describe, expect, it } from 'vitest';
import {
  geodesicDirect,
  geodesicInverse,
  geodeticToLocal,
  meridionalRadius,
  moveOnGlobe,
  moveOnSphere,
  type Pose,
} from '../src/sim/geo/geodesy';
import { DEG, NAUTICAL_MILE, wrapPi } from '../src/sim/units';

const dms = (d: number, m: number, s: number) => Math.sign(d || 1) * (Math.abs(d) + m / 60 + s / 3600) * DEG;

describe('geodesicInverse', () => {
  it("matches Vincenty's published Flinders Peak to Buninyong example", () => {
    const flinders = { lat: dms(-37, 57, 3.7203), lon: dms(144, 25, 29.5244) };
    const buninyong = { lat: dms(-37, 39, 10.1561), lon: dms(143, 55, 35.3839) };
    const r = geodesicInverse(flinders, buninyong);
    expect(r.distance).toBeCloseTo(54972.271, 2);
    expect(r.initialBearing / DEG).toBeCloseTo(306 + 52 / 60 + 5.37 / 3600, 5);
    // Published reverse azimuth is 127 10' 25.07"; the arrival bearing is that plus 180.
    expect(r.finalBearing / DEG).toBeCloseTo(307 + 10 / 60 + 25.07 / 3600, 5);
  });

  it('gives one minute of latitude as roughly one nautical mile', () => {
    const r = geodesicInverse({ lat: 45 * DEG, lon: 0 }, { lat: (45 + 1 / 60) * DEG, lon: 0 });
    expect(r.distance).toBeGreaterThan(NAUTICAL_MILE - 2);
    expect(r.distance).toBeLessThan(NAUTICAL_MILE + 2);
  });

  it('crosses the antimeridian the short way', () => {
    const r = geodesicInverse({ lat: 0, lon: 179.5 * DEG }, { lat: 0, lon: -179.5 * DEG });
    expect(r.distance).toBeCloseTo(111319.49, 0);
    expect(r.initialBearing / DEG).toBeCloseTo(90, 6);
  });
});

describe('geodesicDirect', () => {
  it('is the inverse of geodesicInverse', () => {
    const start = { lat: 40.7 * DEG, lon: -74.0 * DEG };
    for (const [bearingDeg, dist] of [[51, 5_570_000], [200, 12_345], [271, 900_000], [5, 3_000_000]]) {
      const end = geodesicDirect(start, bearingDeg * DEG, dist);
      const back = geodesicInverse(start, end);
      expect(back.distance).toBeCloseTo(dist, 3);
      expect(wrapPi(back.initialBearing - bearingDeg * DEG) / DEG).toBeCloseTo(0, 7);
      expect(wrapPi(back.finalBearing - end.heading) / DEG).toBeCloseTo(0, 7);
    }
  });
});

describe('moveOnGlobe', () => {
  it('agrees with the exact geodesic for a single step', () => {
    for (const latDeg of [0, 30, -55, 75, 88]) {
      for (const bearingDeg of [0, 45, 135, 250]) {
        const start: Pose = { lat: latDeg * DEG, lon: 10 * DEG, heading: bearingDeg * DEG };
        const dist = 500;
        const stepped = moveOnGlobe(start, dist * Math.sin(start.heading), dist * Math.cos(start.heading));
        const exact = geodesicDirect(start, start.heading, dist);
        const err = geodesicInverse(stepped, exact).distance;
        // A 500 m step is far longer than any physics step, and still lands within a millimetre.
        expect(err).toBeLessThan(0.001);
      }
    }
  });

  it('makes a boat that never turns follow a great circle', () => {
    // New York towards Europe: 5000 km in 100 m steps, never touching the helm.
    let pose: Pose = { lat: 40.7 * DEG, lon: -74.0 * DEG, heading: 51 * DEG };
    const start = { ...pose };
    const step = 100;
    const total = 5_000_000;
    for (let i = 0; i < total / step; i++) {
      pose = moveOnGlobe(pose, step * Math.sin(pose.heading), step * Math.cos(pose.heading));
    }
    const exact = geodesicDirect(start, start.heading, total);
    expect(geodesicInverse(pose, exact).distance).toBeLessThan(50);
    expect(Math.abs(wrapPi(pose.heading - exact.heading)) / DEG).toBeLessThan(0.01);
    // The true heading must have drifted well away from the 51 degrees it started on.
    expect(pose.heading / DEG).toBeGreaterThan(80);
  });

  it('wraps longitude across the antimeridian', () => {
    const pose = moveOnGlobe({ lat: 0, lon: 179.9999 * DEG, heading: 90 * DEG }, 1000, 0);
    expect(pose.lon / DEG).toBeLessThan(-179.9);
    expect(pose.lat).toBeCloseTo(0, 12);
  });

  it('sails straight over the North Pole without blowing up', () => {
    let pose: Pose = { lat: 89.95 * DEG, lon: 0, heading: 0 };
    for (let i = 0; i < 200; i++) {
      pose = moveOnGlobe(pose, 100 * Math.sin(pose.heading), 100 * Math.cos(pose.heading));
    }
    // 20 km travelled from 5.6 km short of the pole: now about 14.4 km down the far side.
    expect(Number.isFinite(pose.lat) && Number.isFinite(pose.lon) && Number.isFinite(pose.heading)).toBe(true);
    expect(Math.abs(wrapPi(pose.lon - Math.PI)) / DEG).toBeLessThan(0.01);
    expect(Math.abs(wrapPi(pose.heading - Math.PI)) / DEG).toBeLessThan(0.01);
    const expectedLat = Math.PI / 2 - (20_000 - 0.05 * DEG * meridionalRadius(Math.PI / 2)) / meridionalRadius(Math.PI / 2);
    expect(pose.lat / DEG).toBeCloseTo(expectedLat / DEG, 2);
  });

  it('spherical and ellipsoidal steps agree closely away from the poles', () => {
    const start: Pose = { lat: 50 * DEG, lon: -5 * DEG, heading: 120 * DEG };
    const a = moveOnGlobe(start, 300, -200);
    const b = moveOnSphere(start, 300, -200);
    expect(geodesicInverse(a, b).distance).toBeLessThan(2);
    expect(Math.abs(wrapPi(a.heading - b.heading)) / DEG).toBeLessThan(1e-4);
  });
});

describe('geodeticToLocal', () => {
  it('puts a point 1 km north at roughly (0, 1000, -0.08)', () => {
    const origin = { lat: 35 * DEG, lon: -40 * DEG };
    const north = geodesicDirect(origin, 0, 1000);
    const [e, n, u] = geodeticToLocal(origin, north);
    expect(e).toBeCloseTo(0, 3);
    expect(n).toBeCloseTo(1000, 1);
    // The sea surface drops away below the tangent plane: about d^2 / 2R.
    expect(u).toBeCloseTo(-(1000 * 1000) / (2 * meridionalRadius(origin.lat)), 3);
  });
});
