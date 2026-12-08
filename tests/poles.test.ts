/**
 * Sailing at the ends of the earth.
 *
 * Nobody can sail to the North Pole (it is ice), but the simulator will let
 * you, and it must let you leave again. The trap that was there: the
 * helmsman was holding a compass course, and at a pole compass courses stop
 * making sense. Told to steer north, a boat that sailed over the pole found
 * north behind it, turned round, sailed over again, and so on for ever.
 */
import { describe, expect, it } from 'vitest';
import { Autopilot } from '../src/sim/boat/autopilot';
import { sloop } from '../src/sim/boat/boats/sloop';
import { ManualEnvironment } from '../src/sim/env/manual';
import { DEG, KNOT } from '../src/sim/units';
import { World } from '../src/sim/world';

/** Sail the sloop with its heading held, as the app does, starting very near a pole. */
function sail(startLatDeg: number, heldDeg: number, windFromDeg: number, minutes: number) {
  const env = new ManualEnvironment().setWind(12 * KNOT, windFromDeg * DEG);
  const world = new World(env, { lat: startLatDeg * DEG, lon: 20 * DEG, heading: heldDeg * DEG, spec: sloop });
  world.state.u = 2;
  const crew = new Autopilot(sloop);
  let held = heldDeg * DEG;
  world.pilot = (w, dt) => {
    held = w.carryHeading(held);
    crew.update(w.spec, w.state, w.conditions?.wind ?? null, null, held, w.controls, dt, true);
  };
  let nearest = Infinity;
  // (A second at a time: `advance` will not take a whole minute in one go.)
  for (let s = 0; s < minutes * 60; s++) {
    world.advance(1);
    nearest = Math.min(nearest, 90 - Math.abs(world.state.lat) / DEG);
  }
  /** Distance from the pole, nautical miles (a degree of latitude is sixty). */
  const milesOff = (90 - Math.abs(world.state.lat) / DEG) * 60;
  return { world, held: held / DEG, milesOff, nearestMiles: nearest * 60, speed: world.telemetry.speed / KNOT };
}

describe('sailing over a pole', () => {
  it('goes over the North Pole and out the other side when told to steer north', () => {
    // Just over half a mile short of the pole, steering north at six knots: there in six minutes.
    const r = sail(89.99, 0, 90, 60);
    expect(r.nearestMiles).toBeLessThan(0.05);
    // An hour later the sloop is some five miles beyond the pole, still sailing, and its compass now reads south.
    expect(r.milesOff).toBeGreaterThan(4);
    expect(r.speed).toBeGreaterThan(4);
    expect(Math.abs(r.held - 180)).toBeLessThan(25);
    // The sum of it: the sloop went straight. (The meridian it left on is the one it started on, turned half round.)
    expect(Math.abs(Math.abs(r.world.state.lon / DEG - 20) - 180)).toBeLessThan(25);
  });

  it('does the same at the South Pole', () => {
    const r = sail(-89.99, 180, 90, 60);
    expect(r.nearestMiles).toBeLessThan(0.05);
    expect(r.milesOff).toBeGreaterThan(4);
  });

  it('leaves a compass course alone everywhere else', () => {
    const env = new ManualEnvironment().setWind(12 * KNOT, 0);
    const world = new World(env, { lat: 60 * DEG, lon: 0, heading: 90 * DEG, spec: sloop });
    world.advance(600);
    expect(world.carryHeading(1.234)).toBe(1.234);
    // Meridians do converge at 60 degrees north, but only by a hair for each step of a boat.
    expect(Math.abs(world.frameTurn)).toBeLessThan(1e-6);
  });
});
