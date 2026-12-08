import { describe, expect, it } from 'vitest';
import { dinghy } from '../src/sim/boat/boats/dinghy';
import { HeadingHold, bestSheets } from '../src/sim/boat/autopilot';
import { ManualEnvironment } from '../src/sim/env/manual';
import type { Conditions, WaveTrain } from '../src/sim/env/types';
import { vecFrom } from '../src/sim/env/types';
import { WAVE_TRAINS, WaveField, windSea, type SeaAtHull } from '../src/sim/env/waves';
import { DEG, GRAVITY, KNOT } from '../src/sim/units';
import { World } from '../src/sim/world';

function conditions(windWaves: WaveTrain | null, swell: WaveTrain | null): Conditions {
  return {
    time: 0, wind: vecFrom(8, 0), gust: null, current: null, seaLevel: 0,
    waves: null, windWaves, swell,
    seaTemp: null, airTemp: null, pressure: null, precipitation: null, cloudCover: null, visibility: null,
  };
}

const newSea = (): SeaAtHull => ({ heave: 0, slopeX: 0, slopeY: 0, addedResistance: 0, orbitX: 0, orbitY: 0, chop: 0, breakerDepth: 0, breakerX: 0, breakerY: 0 });

describe('WaveField', () => {
  it('builds a surface with the significant height the data asks for', () => {
    const field = new WaveField();
    field.advance(conditions({ height: 2, period: 6, fromDir: 300 * DEG }, { height: 1.5, period: 11, fromDir: 200 * DEG }), 0, 0, 0.1);
    expect(field.significantHeight).toBeCloseTo(Math.hypot(2, 1.5), 3);
    // Measure it the way a wave buoy would: four times the standard deviation of the surface.
    let sum = 0, sumSq = 0, n = 0;
    for (let x = -3000; x <= 3000; x += 37) {
      for (let y = -3000; y <= 3000; y += 41) {
        const h = field.heightAt(x, y);
        sum += h;
        sumSq += h * h;
        n++;
      }
    }
    const sd = Math.sqrt(sumSq / n - (sum / n) ** 2);
    expect(4 * sd).toBeGreaterThan(2.5 * 0.9);
    expect(4 * sd).toBeLessThan(2.5 * 1.1);
  });

  it('gives longer-period waves the longer wavelength physics demands', () => {
    const field = new WaveField();
    field.advance(conditions(null, { height: 2, period: 8, fromDir: 0 }), 0, 0, 0.1);
    const middleSwell = WAVE_TRAINS - 2; // the swell train with exactly the stated period
    const wavelength = (2 * Math.PI) / field.wavenumber[middleSwell];
    expect(wavelength).toBeCloseTo((GRAVITY * 8 * 8) / (2 * Math.PI), 0); // about 100 m
  });

  it('is met more often when sailing into the waves than when running with them', () => {
    const swell = { height: 2, period: 8, fromDir: 0 }; // from the north, travelling south
    const rate = (velNorth: number) => {
      const field = new WaveField();
      field.advance(conditions(null, swell), 0, 0, 0.001);
      const before = field.phase[WAVE_TRAINS - 2];
      field.advance(conditions(null, swell), 0, velNorth, 0.1);
      return Math.abs(field.phase[WAVE_TRAINS - 2] - before) / 0.1;
    };
    expect(rate(4)).toBeGreaterThan(rate(0)); // heading north, into them
    expect(rate(-4)).toBeLessThan(rate(0)); // heading south, with them
  });

  it('grows in over time instead of popping when conditions change', () => {
    const field = new WaveField();
    field.advance(conditions({ height: 1, period: 4, fromDir: 0 }, null), 0, 0, 0.1);
    expect(field.significantHeight).toBeCloseTo(1, 3);
    field.advance(conditions({ height: 3, period: 6, fromDir: 0 }, null), 0, 0, 0.1);
    expect(field.significantHeight).toBeLessThan(1.05);
    for (let i = 0; i < 3000; i++) field.advance(conditions({ height: 3, period: 6, fromDir: 0 }, null), 0, 0, 0.1);
    expect(field.significantHeight).toBeCloseTo(3, 1);
  });

  it('throws a dinghy about far more than a ship', () => {
    const field = new WaveField();
    field.advance(conditions({ height: 1.2, period: 4.5, fromDir: 0 }, null), 0, 0, 0.1);
    let dinghySlope = 0, shipSlope = 0;
    for (let i = 0; i < 400; i++) {
      field.advance(conditions({ height: 1.2, period: 4.5, fromDir: 0 }, null), 0, 0, 0.05);
      dinghySlope = Math.max(dinghySlope, Math.abs(field.atHull(0, 3.9, 1.2, 1400, 1, newSea()).slopeX));
      shipSlope = Math.max(shipSlope, Math.abs(field.atHull(0, 60, 10, 1400, 1, newSea()).slopeX));
    }
    expect(dinghySlope).toBeGreaterThan(0.05);
    expect(shipSlope).toBeLessThan(dinghySlope / 4);
  });

  it('adds drag in head seas, little in following seas, none on flat water', () => {
    const field = new WaveField();
    field.advance(conditions({ height: 1, period: 4, fromDir: 0 }, null), 0, 0, 0.1);
    const head = field.atHull(0, 3.9, 1.2, 1400, 2, newSea()).addedResistance;
    const following = field.atHull(180 * DEG, 3.9, 1.2, 1400, 2, newSea()).addedResistance;
    expect(head).toBeGreaterThan(5);
    expect(following).toBeLessThan(head / 5);
    const flat = new WaveField();
    flat.advance(null, 0, 0, 0.1);
    expect(flat.atHull(0, 3.9, 1.2, 1400, 2, newSea()).addedResistance).toBe(0);
  });
});

describe('windSea', () => {
  it('is flat in a calm and builds with the wind', () => {
    expect(windSea(vecFrom(0.5, 0))).toBeNull();
    const breeze = windSea(vecFrom(5, 90 * DEG))!;
    const gale = windSea(vecFrom(18, 90 * DEG))!;
    expect(breeze.height).toBeLessThan(0.5);
    expect(gale.height).toBeGreaterThan(2.5);
    expect(gale.period).toBeGreaterThan(breeze.period);
    expect(breeze.fromDir / DEG).toBeCloseTo(90, 6);
  });
});

describe('sailing in waves', () => {
  /** Average speed over the last 60 s of a two-minute beat to windward under autopilot. */
  function beat(wavesEnabled: boolean): { speed: number; maxPitch: number; maxHeave: number } {
    const env = new ManualEnvironment().setWind(14 * KNOT, 0);
    env.windWaves = { height: 0.9, period: 3.6, fromDir: 0 };
    const world = new World(env, { heading: 50 * DEG, time: 0 });
    world.wavesEnabled = wavesEnabled;
    world.state.u = 2;
    const helm = new HeadingHold();
    let trim = 0;
    world.pilot = (w, dt) => {
      w.controls.rudder = helm.update(w.state, 50 * DEG, dt);
      if ((trim += dt) >= 0.1 && w.conditions) {
        trim = 0;
        bestSheets(w.spec, w.state, w.conditions.wind, null, w.controls.sheet);
      }
    };
    let sum = 0, n = 0, maxPitch = 0, maxHeave = 0;
    for (let i = 0; i < 1200; i++) {
      world.advance(0.1);
      if (i >= 600) {
        sum += world.telemetry.speed;
        n++;
        maxPitch = Math.max(maxPitch, Math.abs(world.state.pitch));
        maxHeave = Math.max(maxHeave, Math.abs(world.state.heave));
      }
    }
    return { speed: sum / n, maxPitch, maxHeave };
  }

  it('is slower to windward in a chop than on flat water, and the boat pitches and heaves', () => {
    const flat = beat(false);
    const rough = beat(true);
    expect(flat.maxPitch).toBe(0);
    expect(rough.maxPitch / DEG).toBeGreaterThan(2);
    expect(rough.maxHeave).toBeGreaterThan(0.2);
    expect(rough.speed).toBeLessThan(flat.speed * 0.97);
    expect(rough.speed).toBeGreaterThan(flat.speed * 0.6);
  });

  it('stays upright and finite in a storm sea', () => {
    const env = new ManualEnvironment().setWind(45 * KNOT, 20 * DEG);
    env.windWaves = { height: 6, period: 8, fromDir: 20 * DEG };
    env.swell = { height: 4, period: 13, fromDir: 280 * DEG };
    const world = new World(env, { heading: 110 * DEG, time: 0, spec: dinghy });
    world.controls.sheet[0] = 0.6;
    for (let i = 0; i < 600; i++) world.advance(0.1);
    const s = world.state;
    for (const v of [s.lat, s.lon, s.heading, s.u, s.v, s.heel, s.heave, s.pitch]) expect(Number.isFinite(v)).toBe(true);
    expect(Math.abs(s.heel)).toBeLessThan(dinghy.stability.maxHeel + 20 * DEG);
  });
});
