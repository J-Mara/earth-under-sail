/**
 * An Elizabethan galleon: a three-masted, square-rigged ship of about 300
 * tons, of the kind that made the first English voyage round the world.
 *
 * It is a different thing from the yachts. Its sails are square: hung
 * from yards across the masts, they are pulled round by braces to face the
 * wind, but only so far, because the rigging that holds the masts up is in
 * the way. So it cannot point closer than about 65 degrees to the wind,
 * and with a hull like a barrel it slides sideways as it goes. Sailing
 * with the wind anywhere behind the beam it is steady and powerful; trying
 * to work to windward it makes almost nothing, and its captains waited in
 * port for a fair wind sooner than try. It does not tack: it "wears",
 * turning away from the wind and round through a run onto the other side.
 *
 * It has six sails on three masts and a bowsprit, and they are its
 * steering as much as its rudder is. Sail right forward (the spritsail
 * under the bowsprit) pushes its bow away from the wind; sail right aft
 * (the lateen mizzen) pushes its stern away and so its bow up into it.
 * Trim each on its own and watch the helm. Or try it with the ship stopped:
 * with nothing set it lies across the wind and drifts; set the mizzen
 * alone, sheeted in, and it swings up to lie with the wind fine on its
 * bow; set the spritsail alone, braced sharp, and it turns away and runs
 * off before it (`tests/balance.test.ts`).
 *
 * Dimensions are modelled on the 1973 sailing replica of the Golden Hinde:
 * 31 m of hull, 22.9 m on the waterline, about 6.7 m beam and 4 m draught,
 * some 290 tons, 386 m^2 of sail in six sails, mainmast 28 m above the
 * water. No plans of the original survive, and no figures for the replica's
 * individual sails or its speeds are published, so how the sail area is
 * divided, and the performance aimed for, are reasoned from what is known
 * of ships of its kind: see `tests/polar.galleon.test.ts`.
 */

import { DEG, KNOT } from '../../units';
import { sectionFromAspectRatio } from '../foil';
import type { BoatSpec, SailSpec } from '../types';

/** Where the masts stand, metres ahead of the middle of the waterline. The spritsail's yard hangs out ahead of the bow. */
const BOWSPRIT_X = 15.5;
const FOREMAST_X = 8.2;
const MAINMAST_X = 0.6;
const MIZZEN_X = -7.6;

/**
 * A square sail of heavy flax: baggy, low and wide, so it makes much less
 * lift for its drag than a modern sail, and works best simply held across
 * a wind from behind.
 */
const squareSection = sectionFromAspectRatio(1.1, { stallAngle: 30 * DEG, stallWidth: 8 * DEG, cd0: 0.12, efficiency: 0.6, cn90: 1.25, luffDrag: 0.1 });

/** A yard can be braced round until it meets the shrouds: this far from fore-and-aft, and no sharper. */
const BRACED_SHARP = 38 * DEG;

function square(name: string, area: number, pivotX: number, foot: number, low: number, high: number, extra: Partial<SailSpec> = {}): SailSpec {
  return {
    name,
    area,
    section: squareSection,
    pivotX,
    // Balanced across the mast: its force acts at the mast itself.
    ceArm: 0,
    ceHeight: (low + high) / 2,
    minBoom: BRACED_SHARP,
    maxBoom: 90 * DEG,
    square: true,
    shape: 'square',
    foot,
    tackHeight: low,
    headHeight: high,
    ...extra,
  };
}

export const galleon: BoatSpec = {
  name: 'Elizabethan galleon',
  description: '300-ton three-masted square-rigged ship: six sails, steady before the wind, all but helpless against it',
  // About 290 long tons.
  mass: 295_000,
  // Six points off the wind is the best a ship of its kind could do.
  pointing: 68 * DEG,
  wears: true,

  hull: {
    lwl: 22.9,
    beam: 6.7,
    draft: 3.3,
    freeboard: 3.0,
    wettedArea: 215,
    formFactor: 1.25,
    // Bluff bows and a full body: the resistance climbs early and steeply.
    // It will do five or six knots in a fresh breeze and eight in a gale.
    residuary: [
      [0.0, 0.0], [0.1, 0.0003], [0.15, 0.0009], [0.2, 0.0023], [0.25, 0.0058],
      [0.3, 0.013], [0.35, 0.028], [0.4, 0.055], [0.5, 0.13],
    ],
    lateralArea: 22,
    crossflowCd: 1.1,
    // Three hundred tons shoulders through seas that stop a yacht.
    waveDrag: 0.9,
  },

  sails: [
    // No reef points in its day. Topsails are set or struck; the big lower
    // sails (the courses) have a strip laced to the bottom, the bonnet,
    // that comes off in a blow.
    square('Spritsail', 36, BOWSPRIT_X, 8.5, 1.6, 5.4, { reefs: 0, onBowsprit: true }),
    square('Fore course', 85, FOREMAST_X, 11.5, 5.2, 12.6, { reefs: 1 }),
    square('Fore topsail', 40, FOREMAST_X, 7.5, 13.2, 18.6, { reefs: 0 }),
    square('Main course', 120, MAINMAST_X, 13.5, 5.4, 14.4, { reefs: 1 }),
    square('Main topsail', 55, MAINMAST_X, 9, 15, 21.2, { reefs: 0 }),
    {
      name: 'Mizzen',
      area: 50,
      // A lateen: a triangular sail on a long slanting yard, the one fore-and-aft sail it has.
      section: sectionFromAspectRatio(1.6, { stallAngle: 26 * DEG, stallWidth: 6 * DEG, cd0: 0.09, efficiency: 0.7, cn90: 1.2, luffDrag: 0.12 }),
      pivotX: MIZZEN_X,
      ceArm: 2.2,
      ceHeight: 9.5,
      minBoom: 12 * DEG,
      maxBoom: 80 * DEG,
      reefs: 1,
      shape: 'lateen',
      foot: 9.5,
      tackHeight: 6.2,
      headHeight: 21,
    },
  ],

  // How it shortens sail: topsails first, then the bonnets and the
  // spritsail, and in a gale it runs or lies under its fore course alone.
  sailPlans: [
    [1, 1, 1, 1, 1, 1],
    [1, 1, 0, 1, 0, 1],
    [0, 0.72, 0, 0.72, 0, 0.72],
    [0, 0.72, 0, 0, 0, 0],
  ],

  // What its spars and canvas will stand, as wind across the deck: topsails
  // come in at a fresh breeze, and by a gale it is down to a scrap.
  reefWinds: [24 * KNOT, 32 * KNOT, 42 * KNOT],

  keel: {
    // No fin: the whole long, deep hull is what resists going sideways, and
    // for its area it is poor at it. The ship makes a point of leeway (11 degrees) close-hauled.
    area: 45,
    section: sectionFromAspectRatio(0.25, { stallAngle: 24 * DEG, stallWidth: 6 * DEG, cd0: 0.008, efficiency: 0.7 }),
    // A hull pushed through the water at an angle grips mostly with its forward part.
    x: 3.0,
    depth: 2.0,
    length: 22.9,
    // ...but pushed bodily sideways it grips along its whole length alike, and going astern mostly with its after part.
    centre: 0,
  },

  rudder: {
    // A narrow blade hung on the sternpost, worked through a whipstaff: slow, and it cannot be put far over.
    area: 5.5,
    section: sectionFromAspectRatio(1.8, { stallAngle: 18 * DEG, stallWidth: 4 * DEG, cd0: 0.015, efficiency: 0.8 }),
    x: -11.2,
    depth: 2.2,
    maxAngle: 28 * DEG,
    rate: 8 * DEG,
    downwash: 0.5,
  },

  // It answers slowly and carries its swing: steer gently, and check it early.
  helm: { gain: 1.8, damping: 6, patience: 12 },

  // High sides and castles: nearly as much hull as sail for the wind to work on, and most of it aft.
  windage: { frontalArea: 55, lateralArea: 170, cd: 1.0, x: -1.2, height: 4.2 },

  // Stores and water for a long voyage, or in ballast.
  cargo: { min: -40_000, max: 60_000 },

  stability: {
    gm: 0.9,
    gzMax: 0.65,
    gz90: 0.3,
    crewMoment: 0,
    crewTime: 5,
    maxHeel: 80 * DEG,
    // A ship is sailed upright: ten degrees is a press of sail.
    trimHeel: 9 * DEG,
    rollDamping: 0.3,
  },

  inertia: { yawGyradius: 0.26, rollGyradius: 2.6, addedSurge: 0.08, addedSway: 0.9, addedYaw: 0.7 },
};
