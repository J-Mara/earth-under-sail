/**
 * Steering a ship with its sails: the galleon lying stopped, with nobody at
 * the helm, and one sail set at one end of it.
 *
 * The test case, from play-testing: the ship lies heading north in a westerly
 * with everything lowered and the helm amidships. Set the mizzen, right aft,
 * and sheet it in: the push on the ship's stern should swing its bow up into the
 * wind. Set the spritsail instead, right forward: the push on its bow
 * should turn it away from the wind. That is what those two sails are for.
 *
 * It did not work in the app, and the sails were not the reason. The hull's
 * grip on the water was taken to act three metres ahead of its middle
 * whichever way it was moving, so with no sail set it swung head to wind
 * like a weathervane within a few minutes and sat there going astern. Head
 * to wind a mizzen streams and a square sail is let fly, so neither did
 * anything, and every experiment ended the same way. Now where the water
 * takes hold of a long keel depends on how the ship is moving (`keelGrip`), and
 * a stalled keel resists being turned along its whole length
 * (`turningDrag`). The galleon lies across the wind under bare poles, as ships do,
 * and from there a sail at either end swings it.
 */
import { describe, expect, it } from 'vitest';
import { dinghy } from '../src/sim/boat/boats/dinghy';
import { galleon } from '../src/sim/boat/boats/galleon';
import { longship } from '../src/sim/boat/boats/longship';
import { sloop } from '../src/sim/boat/boats/sloop';
import { keelGrip, stepBoat, turningDrag } from '../src/sim/boat/dynamics';
import { createControls, createState, createTelemetry } from '../src/sim/boat/types';
import { vecFrom } from '../src/sim/env/types';
import { DEG, KNOT, wrapPi } from '../src/sim/units';

const SPRITSAIL = 0, MIZZEN = 5;
/** The wind is from the west throughout: the ship starts heading north, with the wind square on its port side. */
const WEST = 270 * DEG;

interface Lying {
  /** Heading, degrees from north: negative is round to port, towards the wind in the west. */
  heading: number;
  /** How far off its bow the wind is, degrees: 0 head to wind, 90 on the beam, 180 dead astern. */
  windOffBow: number;
  /** The least and most of that over the last three minutes, to show the ship has settled and is not swinging about. */
  least: number;
  most: number;
  /** Speed ahead through the water (negative: astern), m/s. */
  ahead: number;
  /** How far it has been carried east, downwind, m. */
  east: number;
}

/**
 * Leave the galleon to itself, helm amidships and nobody steering.
 * @param sail the one sail set (sheeted right in or braced sharp up), or null for none
 * @param bareFor seconds the ship first lies with nothing set, before that sail goes up
 * @param after seconds it is then left
 */
function lie(sail: number | null, opts: { windKn?: number; bareFor?: number; after?: number; startHeading?: number } = {}): Lying {
  const wind = vecFrom((opts.windKn ?? 12) * KNOT, WEST);
  const s = createState(galleon, 0, 0, (opts.startHeading ?? 0) * DEG);
  const controls = createControls(galleon);
  controls.hoist.fill(0);
  // All the way in: a boomed sail close to the centreline, a yard braced as sharp as it will go.
  controls.sheet.fill(0);
  controls.rudder = 0;
  const tel = createTelemetry(galleon);
  const dt = 0.02;
  const bareFor = opts.bareFor ?? 0;
  const total = bareFor + (opts.after ?? 600);
  let least = 180, most = 0;
  for (let i = 0; i < total / dt; i++) {
    const t = i * dt;
    // Hauled up at the pace a crew manage it.
    if (sail !== null && t >= bareFor) controls.hoist[sail] = Math.min(1, controls.hoist[sail] + 0.3 * dt);
    stepBoat(galleon, s, controls, wind, null, dt, tel);
    if (t > total - 180) {
      least = Math.min(least, Math.abs(tel.twa) / DEG);
      most = Math.max(most, Math.abs(tel.twa) / DEG);
    }
  }
  return { heading: wrapPi(s.heading) / DEG, windOffBow: Math.abs(tel.twa) / DEG, least, most, ahead: s.u, east: s.east };
}

describe('the galleon lying stopped with no one at the helm', () => {
  it('lies across the wind under bare poles and drifts, instead of swinging head to wind', () => {
    for (const windKn of [6, 12, 25]) {
      const r = lie(null, { windKn, after: 900 });
      expect(r.least, `${windKn} kn`).toBeGreaterThan(70);
      expect(r.most, `${windKn} kn`).toBeLessThan(105);
      // Blown sideways, downwind, and going next to nowhere ahead or astern.
      expect(r.east, `${windKn} kn`).toBeGreaterThan(40);
      expect(Math.abs(r.ahead), `${windKn} kn`).toBeLessThan(0.3);
    }
    // And it comes to lie that way wherever it was pointing when the sails came down.
    const fromRunning = lie(null, { startHeading: 80, after: 1200 });
    expect(fromRunning.least).toBeGreaterThan(70);
    expect(fromRunning.most).toBeLessThan(105);
  });

  it('is swung up into the wind by the mizzen alone, sheeted right in', () => {
    // The case as written above: stopped, heading north, wind square on the beam.
    const r = lie(MIZZEN, { after: 360 });
    // Its bow has come round to port, to within a few points of the wind in the west...
    expect(r.heading).toBeLessThan(-50);
    expect(r.heading).toBeGreaterThan(-90);
    expect(r.windOffBow).toBeLessThan(35);
    // ...the ship has been pushed a little way east while that happened...
    expect(r.east).toBeGreaterThan(5);
    // ...and it stays there, riding to its mizzen with the wind fine on the bow, not swinging through the wind.
    expect(r.most - r.least).toBeLessThan(8);
  });

  it('is turned away from the wind by the spritsail alone, braced sharp', () => {
    const r = lie(SPRITSAIL, { after: 480 });
    // Its bow has been pushed round to starboard until the ship is running before the wind, heading east...
    expect(r.heading).toBeGreaterThan(70);
    expect(r.heading).toBeLessThan(110);
    expect(r.windOffBow).toBeGreaterThan(160);
    // ...and sailing, slowly, on 36 square metres.
    expect(r.ahead).toBeGreaterThan(0.4);
  });

  it('answers to either sail from wherever the ship has come to lie with nothing set, which is how it is tried in the app', () => {
    for (const windKn of [8, 12, 20]) {
      const bare = lie(null, { windKn, after: 600 });
      const mizzen = lie(MIZZEN, { windKn, bareFor: 600, after: 480 });
      const spritsail = lie(SPRITSAIL, { windKn, bareFor: 600, after: 480 });
      expect(mizzen.windOffBow, `mizzen, ${windKn} kn`).toBeLessThan(bare.windOffBow - 40);
      expect(spritsail.windOffBow, `spritsail, ${windKn} kn`).toBeGreaterThan(bare.windOffBow + 60);
    }
  });

  it('turns faster under a sail at one end than under bare poles', () => {
    // A minute and a half after the sail is set the ship has swung a long way; with nothing set it has barely moved.
    const bare = lie(null, { after: 90 });
    const mizzen = lie(MIZZEN, { after: 90 });
    const spritsail = lie(SPRITSAIL, { after: 90 });
    expect(Math.abs(bare.heading)).toBeLessThan(25);
    expect(mizzen.heading).toBeLessThan(bare.heading - 20);
    expect(spritsail.heading).toBeGreaterThan(bare.heading + 30);
  });
});

describe('where the water takes hold of a long keel', () => {
  const keel = galleon.keel;
  const ahead = keel.x - keel.centre!;

  it('is forward while the ship sails ahead, in the middle when it is pushed sideways, and aft when it goes astern', () => {
    expect(keelGrip(keel, 0)).toBeCloseTo(keel.x, 2);
    // At the leeway the ship makes close-hauled, the grip has hardly moved.
    expect(keelGrip(keel, 10 * DEG)).toBeGreaterThan(keel.x - 0.1 * ahead);
    expect(keelGrip(keel, -10 * DEG)).toBeCloseTo(keelGrip(keel, 10 * DEG), 9);
    expect(keelGrip(keel, 90 * DEG)).toBeCloseTo(keel.centre!, 3);
    expect(keelGrip(keel, 180 * DEG)).toBeCloseTo(keel.centre! - ahead, 6);
    // In between it moves steadily aft as the water comes more from the side and then from astern.
    let last = keelGrip(keel, 0);
    for (let angle = 10; angle <= 180; angle += 10) {
      const now = keelGrip(keel, angle * DEG);
      expect(now, `${angle} degrees`).toBeLessThanOrEqual(last + 1e-9);
      last = now;
    }
  });

  it('is left where it is for a fin, which is too short for it to matter', () => {
    for (const boat of [dinghy, sloop]) {
      expect(boat.keel.centre).toBeUndefined();
      for (const angle of [0, 30, 90, 180]) expect(keelGrip(boat.keel, angle * DEG)).toBe(boat.keel.x);
    }
  });
});

describe('how hard a stalled keel is to turn', () => {
  const half = 11.45;

  it('agrees with the two cases that can be worked out by hand', () => {
    // Lying still and turning: turn rate squared times half-length to the fourth, over two.
    const turn = 0.02;
    expect(turningDrag(0, 0, turn, half) / ((turn * turn * half ** 4) / 2)).toBeCloseTo(1, 1);
    // Blown sideways fast and turning slowly: four thirds of drift times turn rate times half-length cubed.
    const drift = 0.5;
    const slow = 0.005;
    expect(turningDrag(0, drift, slow, half) / ((4 / 3) * drift * slow * half ** 3)).toBeCloseTo(1, 1);
  });

  it('resists the turn whichever way it is, and not at all when the ship is not turning', () => {
    expect(turningDrag(0.4, 0.3, 0.01, half)).toBeGreaterThan(0);
    expect(turningDrag(0.4, 0.3, -0.01, half)).toBeLessThan(0);
    expect(turningDrag(-0.6, 0.2, 0, half)).toBeCloseTo(0, 9);
    expect(turningDrag(0, 0, 0, half)).toBe(0);
  });

  it('is greater the faster the ship is being carried through the water, ahead, astern or sideways', () => {
    const still = turningDrag(0, 0, 0.01, half);
    expect(turningDrag(0, 0.3, 0.01, half)).toBeGreaterThan(2 * still);
    expect(turningDrag(-0.6, 0, 0.01, half)).toBeGreaterThan(2 * still);
    expect(turningDrag(0.6, 0, 0.01, half)).toBeCloseTo(turningDrag(-0.6, 0, 0.01, half), 9);
  });
});

describe('the longship lying stopped', () => {
  it('lies across the wind with its sail down and its oars in, as the galleon does', () => {
    // It had the same fault: left to itself it swung head to wind and went astern at half a knot.
    for (const windKn of [10, 20]) {
      const wind = vecFrom(windKn * KNOT, WEST);
      const s = createState(longship, 0, 0, 0);
      const controls = createControls(longship);
      controls.hoist.fill(0);
      controls.rudder = 0;
      const tel = createTelemetry(longship);
      let least = 180, most = 0;
      for (let i = 0; i < 900 / 0.02; i++) {
        stepBoat(longship, s, controls, wind, null, 0.02, tel);
        if (i * 0.02 > 720) {
          least = Math.min(least, Math.abs(tel.twa) / DEG);
          most = Math.max(most, Math.abs(tel.twa) / DEG);
        }
      }
      expect(least, `${windKn} kn`).toBeGreaterThan(60);
      expect(most, `${windKn} kn`).toBeLessThan(120);
      expect(Math.abs(s.u), `${windKn} kn`).toBeLessThan(0.4);
    }
  });
});
