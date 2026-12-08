import { describe, expect, it } from 'vitest';
import { GustyEnvironment, gustVariation, gustyWind, turbulence } from '../src/sim/env/gusts';
import { ManualEnvironment } from '../src/sim/env/manual';
import { fromDir, speedOf, vecFrom } from '../src/sim/env/types';
import { DEG, wrapPi } from '../src/sim/units';

const LAT = 35 * DEG, LON = -40 * DEG;
const T0 = Date.UTC(2026, 10, 30);

function stats(samples: number[]) {
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const sd = Math.sqrt(samples.reduce((a, b) => a + (b - mean) ** 2, 0) / samples.length);
  return { mean, sd, min: Math.min(...samples), max: Math.max(...samples) };
}

describe('turbulence', () => {
  it('has zero mean and unit spread over time', () => {
    const s = stats(Array.from({ length: 40_000 }, (_, i) => turbulence(LAT, LON, T0 + i * 500, 0)));
    expect(Math.abs(s.mean)).toBeLessThan(0.05);
    expect(s.sd).toBeGreaterThan(0.9);
    expect(s.sd).toBeLessThan(1.1);
  });

  it('changes smoothly: no jumps between physics steps', () => {
    let biggest = 0;
    for (let i = 0; i < 5000; i++) {
      const a = turbulence(LAT, LON, T0 + i * 100, 0);
      const b = turbulence(LAT, LON, T0 + i * 100 + 100, 0);
      biggest = Math.max(biggest, Math.abs(b - a));
    }
    expect(biggest).toBeLessThan(0.15);
  });

  it('differs between places a few hundred metres apart, and between channels', () => {
    const here = Array.from({ length: 2000 }, (_, i) => turbulence(LAT, LON, T0 + i * 1000, 0));
    const there = Array.from({ length: 2000 }, (_, i) => turbulence(LAT + 300 / 6_371_000, LON, T0 + i * 1000, 0));
    const other = Array.from({ length: 2000 }, (_, i) => turbulence(LAT, LON, T0 + i * 1000, 1));
    const diff = (a: number[], b: number[]) => stats(a.map((v, i) => v - b[i])).sd;
    expect(diff(here, there)).toBeGreaterThan(0.5);
    expect(diff(here, other)).toBeGreaterThan(0.5);
  });

  it('is repeatable', () => {
    expect(turbulence(LAT, LON, T0 + 12345, 0)).toBe(turbulence(LAT, LON, T0 + 12345, 0));
  });
});

describe('gustyWind', () => {
  it('keeps the average wind and peaks near the reported gust speed', () => {
    const mean = vecFrom(10, 40 * DEG);
    const gust = 15;
    const winds = Array.from({ length: 30_000 }, (_, i) => gustyWind(mean, gust, LAT, LON, T0 + i * 1000));
    const speed = stats(winds.map(speedOf));
    expect(speed.mean).toBeGreaterThan(9.7);
    expect(speed.mean).toBeLessThan(10.3);
    expect(speed.max).toBeGreaterThan(13.5);
    expect(speed.max).toBeLessThan(17.5);
    expect(speed.min).toBeGreaterThan(2);
    const shift = stats(winds.map((w) => wrapPi(fromDir(w) - 40 * DEG) / DEG));
    expect(Math.abs(shift.mean)).toBeLessThan(1);
    expect(shift.sd).toBeGreaterThan(4);
    expect(shift.sd).toBeLessThan(12);
  });

  it('is gentle when the data reports little gustiness, and wild when it reports a lot', () => {
    expect(gustVariation(10, 10.5)).toBeCloseTo(0.03, 5);
    expect(gustVariation(10, 14)).toBeCloseTo(0.16, 5);
    expect(gustVariation(10, 40)).toBe(0.4);
    expect(gustVariation(10, null)).toBe(0.1);
  });
});

describe('GustyEnvironment', () => {
  it('varies the wind of the environment it wraps, and can be switched off', () => {
    const base = new ManualEnvironment().setWind(8, 0);
    const env = new GustyEnvironment(base);
    const speeds = Array.from({ length: 600 }, (_, i) => speedOf(env.sample(LAT, LON, T0 + i * 1000)!.wind));
    expect(stats(speeds).sd).toBeGreaterThan(0.4);
    env.strength = 0;
    expect(speedOf(env.sample(LAT, LON, T0)!.wind)).toBeCloseTo(8, 10);
  });
});
