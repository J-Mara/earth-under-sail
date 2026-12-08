/**
 * A 32 ft cruising sloop: one mast, a mainsail, a big overlapping genoa
 * ahead of it, and a spinnaker for sailing downwind. Nearly half its weight
 * is a lead keel, which is what stands it up against the wind and brings it
 * back from a knockdown.
 *
 * Dimensions are modelled on the Contessa 32, a much-travelled 1970s
 * cruiser-racer: 9.75 m long, 7.32 m on the waterline, 2.90 m beam, 1.68 m
 * draught, about 4.3 tonnes of which 2.0 tonnes is ballast, with a masthead
 * rig carrying roughly 16 m^2 of mainsail and a 36 m^2 genoa. (Published
 * figures; the class name belongs to its builders and is used here only to
 * say what the numbers are based on.)
 *
 * No measured performance table is published for the class, so the targets
 * in `tests/polar.sloop.test.ts` are reasoned from the hull: it cannot plane,
 * so it tops out a little above its "hull speed" of about 6.6 knots.
 */

import { DEG } from '../../units';
import { sectionFromAspectRatio } from '../foil';
import type { BoatSpec } from '../types';

/** Where the mast stands and where the stem (the genoa's tack) is, metres ahead of the middle of the boat. */
const MAST_X = 0.6;
const STEM_X = 4.45;

export const sloop: BoatSpec = {
  name: 'Cruising sloop',
  description: '32 ft ballasted sloop: mainsail, genoa and spinnaker, each trimmed on its own',
  // 4300 kg boat + three crew + a normal load of water, fuel, food and gear.
  mass: 4800,
  pointing: 43 * DEG,

  hull: {
    lwl: 7.32,
    beam: 2.9,
    // The hull body alone; the keel takes the full draught to 1.68 m.
    draft: 0.55,
    wettedArea: 16.5,
    formFactor: 1.1,
    // A heavy hull that cannot climb over its own bow wave: resistance
    // turns sharply upward at Froude 0.4 (6.6 knots) and keeps on climbing.
    // The steep part is set so that reaching speeds in 16 to 24 knots of wind
    // match the class's rating certificate (see the test file).
    residuary: [
      [0.0, 0.0], [0.15, 0.0003], [0.2, 0.0009], [0.25, 0.0019], [0.3, 0.004],
      [0.35, 0.008], [0.38, 0.0135], [0.4, 0.024], [0.425, 0.042], [0.45, 0.075],
      [0.5, 0.14], [0.55, 0.2], [0.6, 0.26], [0.7, 0.36],
    ],
    lateralArea: 2.8,
    crossflowCd: 1.0,
    waveDrag: 1.2,
    freeboard: 0.95,
  },

  sails: [
    {
      name: 'Mainsail',
      area: 16.3,
      // Tall and narrow, but working in the disturbed air behind the mast.
      section: sectionFromAspectRatio(5.0, { stallAngle: 22 * DEG, stallWidth: 4 * DEG, cd0: 0.05, efficiency: 0.85, liftScale: 1.2, luffDrag: 0.15 }),
      pivotX: MAST_X,
      ceArm: 1.1,
      ceHeight: 6.05,
      minBoom: 3 * DEG,
      // The boom fetches up against the shrouds before it is square to the boat.
      maxBoom: 82 * DEG,
      shape: 'bermuda',
      foot: 3.05,
      tackHeight: 1.9,
      headHeight: 12.6,
    },
    {
      name: 'Genoa',
      area: 36,
      // No mast in front of it, so a cleaner, more efficient sail than the main.
      section: sectionFromAspectRatio(4.2, { stallAngle: 22 * DEG, stallWidth: 4 * DEG, cd0: 0.03, efficiency: 0.9, liftScale: 1.25, luffDrag: 0.15 }),
      // Tacked down at the stem; its "boom angle" is the angle of the line from tack to clew.
      pivotX: STEM_X,
      // (Its centre of effort is worked out from its three corners; this is only used to scale it when part-rolled.)
      ceArm: 2.35,
      ceHeight: 5.65,
      // Sheeted hard in, the clew is still out at the rail.
      minBoom: 11 * DEG,
      maxBoom: 80 * DEG,
      blanketed: true,
      shape: 'headsail',
      foot: 6.2,
      tackHeight: 1.15,
      headHeight: 13.3,
      headX: MAST_X,
    },
    {
      name: 'Spinnaker',
      area: 78,
      // A big, baggy sail that works mostly by catching the wind: little use as a wing, a great deal as a parachute.
      section: sectionFromAspectRatio(1.6, { stallAngle: 28 * DEG, stallWidth: 6 * DEG, cd0: 0.06, efficiency: 0.7, cn90: 1.35, luffDrag: 0.15 }),
      pivotX: STEM_X,
      // Flown from a pole held out to windward, so the sail sits across the bow and its pull is close to the centreline.
      ceArm: 0.9,
      ceHeight: 6.8,
      // It cannot be flattened: with the wind ahead of the beam it has no angle to work at.
      minBoom: 38 * DEG,
      maxBoom: 95 * DEG,
      downwind: true,
      shape: 'spinnaker',
      foot: 6.6,
      tackHeight: 1.7,
      headHeight: 13.4,
      headX: MAST_X,
      colour: 0xe0523c,
    },
  ],

  keel: {
    // A long, shallow fin: plenty of area, not much span. The hull above it
    // acts as an end-plate and makes some side force of its own, which is
    // what the extra lift here stands for.
    area: 2.4,
    section: sectionFromAspectRatio(1.5, { stallAngle: 18 * DEG, stallWidth: 4 * DEG, cd0: 0.01, efficiency: 0.9, liftScale: 1.2 }),
    // Where the side force of keel and hull together acts: a little ahead of
    // the middle, which balances the sails so that the helm is nearly neutral
    // close-hauled and pulls gently to windward as the boat is pressed.
    x: 0.5,
    depth: 1.05,
  },

  rudder: {
    // Hung on a skeg well aft. The area counts some of the skeg, which works with it.
    area: 0.75,
    section: sectionFromAspectRatio(2.5, { stallAngle: 16 * DEG, stallWidth: 3 * DEG, cd0: 0.012, efficiency: 0.85 }),
    x: -3.2,
    depth: 0.75,
    maxAngle: 35 * DEG,
    rate: 40 * DEG,
    downwash: 0.5,
  },

  // A metre of topsides, a cabin, and a mast with its wire rigging.
  windage: { frontalArea: 5, lateralArea: 13, cd: 0.9, x: 0.4, height: 1.3 },

  // Light: tanks low, two aboard. Heavy: stored for a long passage.
  cargo: { min: -400, max: 1200 },

  stability: {
    gm: 1.05,
    // A narrow hull gets little from its shape...
    gzMax: 0.25,
    // ...and nearly everything from its keel, which is still pulling hard with the mast in the water.
    gz90: 0.65,
    // Three people on the windward rail.
    crewMoment: 3000,
    crewTime: 3,
    maxHeel: 90 * DEG,
    // Sailed at twenty-odd degrees of heel, as these boats are.
    trimHeel: 22 * DEG,
    rollDamping: 0.35,
  },

  inertia: { yawGyradius: 0.25, rollGyradius: 1.2, addedSurge: 0.05, addedSway: 0.9, addedYaw: 0.6 },
};
