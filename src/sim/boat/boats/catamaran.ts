/**
 * A 38 ft cruising catamaran: two slim hulls four and a half metres apart,
 * joined by a bridge deck with the cabin on it, a mainsail and a genoa, and
 * a big light gennaker for sailing off the wind.
 *
 * A catamaran gets its stability from width instead of ballast. It carries
 * no lead at all and stands up almost straight: three or four degrees of
 * heel is hard pressed. Slim hulls slip through the water more easily than
 * one fat one, so with the wind on the beam it is a good deal faster than a
 * single-hulled yacht of its length. The price is paid going to windward:
 * with shallow stub keels in place of a deep fin it slides sideways, and it
 * will not point as high. And because it does not heel, it gives no warning
 * of being overpressed. Its crew reef by the wind speed, not by feel.
 *
 * Dimensions are modelled on the Lagoon 380, one of the most numerous
 * cruising catamarans: 11.55 m long, 11.00 m on the waterline, 6.53 m beam
 * with hulls 4.50 m apart, 1.15 m draught, 7.1 tonnes light and 10.1 tonnes
 * fully loaded, 47 m^2 of mainsail and a 30 m^2 genoa. (Figures from the
 * builder's owner's manual; the name belongs to its builder and is used here
 * only to say what the numbers are based on.)
 *
 * Performance targets and how they were chosen are in
 * `tests/polar.catamaran.test.ts`.
 */

import { DEG, KNOT } from '../../units';
import { sectionFromAspectRatio } from '../foil';
import type { BoatSpec } from '../types';

/** Where the mast stands and where the forestay comes down (on the forward crossbeam), metres ahead of the middle of the boat. */
const MAST_X = 0.9;
const STAY_X = 4.45;

export const catamaran: BoatSpec = {
  name: 'Cruising catamaran',
  description: '38 ft twin-hulled cruiser: fast on a reach, stands up straight, slides sideways to windward',
  // 7.1 tonnes light, plus crew, water, fuel and stores for a passage.
  mass: 8300,
  pointing: 52 * DEG,

  hull: {
    lwl: 11.0,
    // Overall width, which is what the waves and the wind see.
    beam: 6.53,
    draft: 0.55,
    freeboard: 1.35,
    hulls: { spacing: 4.5, beam: 1.5 },
    // Two hulls have a lot of skin for their weight...
    wettedArea: 40,
    formFactor: 1.15,
    // ...but being slim they make small waves, and there is no wall at
    // "hull speed": resistance goes on climbing steadily instead.
    residuary: [
      [0.0, 0.0], [0.15, 0.0004], [0.2, 0.0011], [0.25, 0.0026], [0.3, 0.0055],
      [0.35, 0.0105], [0.4, 0.019], [0.45, 0.031], [0.5, 0.045], [0.55, 0.058],
      [0.6, 0.07], [0.7, 0.09], [0.8, 0.108], [1.0, 0.14],
    ],
    lateralArea: 9,
    crossflowCd: 0.9,
    // Light for its size, and the bridge deck slams in a head sea.
    waveDrag: 1.6,
  },

  sails: [
    {
      name: 'Mainsail',
      area: 47,
      // A cruising sail behind a thick mast, with lazy-jacks and a stack-pack: not a refined wing.
      section: sectionFromAspectRatio(4.6, { stallAngle: 22 * DEG, stallWidth: 4 * DEG, cd0: 0.08, efficiency: 0.75, luffDrag: 0.15 }),
      pivotX: MAST_X,
      ceArm: 2.0,
      // The boom is carried high, over the cockpit roof.
      ceHeight: 8.5,
      minBoom: 6 * DEG,
      // Swept-back shrouds stop the boom well short of square.
      maxBoom: 75 * DEG,
      // The builder's two reefs leave 69% and 43% of the sail.
      reefs: 2,
      shape: 'bermuda',
      foot: 5.4,
      tackHeight: 3.3,
      headHeight: 16.9,
    },
    {
      name: 'Genoa',
      area: 30.5,
      section: sectionFromAspectRatio(4.4, { stallAngle: 22 * DEG, stallWidth: 4 * DEG, cd0: 0.055, efficiency: 0.8, luffDrag: 0.15 }),
      pivotX: STAY_X,
      ceArm: 1.9,
      ceHeight: 6.6,
      // Sheeted to the cabin top, which is wide of the centreline: it will not come in close.
      minBoom: 17 * DEG,
      maxBoom: 80 * DEG,
      blanketed: true,
      shape: 'headsail',
      foot: 4.9,
      tackHeight: 1.9,
      headHeight: 15.2,
      headX: MAST_X,
    },
    {
      name: 'Gennaker',
      area: 52,
      // Half-way between a genoa and a spinnaker: a big, full, light sail for reaching and running.
      section: sectionFromAspectRatio(2.0, { stallAngle: 26 * DEG, stallWidth: 6 * DEG, cd0: 0.06, efficiency: 0.75, cn90: 1.4, luffDrag: 0.15 }),
      // Tacked right forward, between the bows.
      pivotX: 5.4,
      ceArm: 1.6,
      ceHeight: 7.2,
      minBoom: 30 * DEG,
      maxBoom: 95 * DEG,
      downwind: true,
      shape: 'spinnaker',
      foot: 7.0,
      tackHeight: 1.6,
      headHeight: 16.2,
      headX: MAST_X,
      colour: 0x3f8fd6,
    },
  ],

  // The builder's reefing table for reaching, as wind across the deck. (Close-hauled
  // the crew reef sooner than this, because the boat is harder pressed.)
  reefWinds: [23 * KNOT, 28 * KNOT, 34 * KNOT],

  keel: {
    // A long, shallow stub under each hull, with the hulls themselves
    // helping: plenty of area but almost no span, so it has to be dragged
    // through the water at a large angle before it grips. That angle is leeway.
    area: 4.4,
    section: sectionFromAspectRatio(0.5, { stallAngle: 22 * DEG, stallWidth: 5 * DEG, cd0: 0.014, efficiency: 0.5, liftScale: 1.1 }),
    x: -0.1,
    depth: 0.8,
  },

  rudder: {
    // One under each hull.
    area: 0.9,
    section: sectionFromAspectRatio(2.2, { stallAngle: 16 * DEG, stallWidth: 3 * DEG, cd0: 0.012, efficiency: 0.85 }),
    x: -4.9,
    depth: 0.6,
    maxAngle: 35 * DEG,
    rate: 35 * DEG,
    downwash: 0.4,
  },

  // Two hulls, a bridge deck and a tall cabin: a great deal for the wind to push on.
  windage: { frontalArea: 17, lateralArea: 33, cd: 0.9, x: 0.3, height: 1.9 },

  // Light ship to full cruising load.
  cargo: { min: -1000, max: 1800 },

  stability: {
    // Enormously stiff to begin with: all that width.
    gm: 12,
    // The most there is, with the windward hull just lifting clear: nearly half the distance between the hulls.
    gzMax: 2.1,
    // On its side there is next to nothing left. (A real one would go on over. Boats here cannot.)
    gz90: 0.15,
    crewMoment: 0,
    crewTime: 3,
    maxHeel: 84 * DEG,
    // Sail is carried up to about a third of what would lift a hull, which
    // is where the builder's reefing table draws the line: 20 knots of wind
    // across the deck under full sail.
    trimHeel: 2.7 * DEG,
    rollDamping: 0.5,
  },

  inertia: { yawGyradius: 0.3, rollGyradius: 2.4, addedSurge: 0.05, addedSway: 0.5, addedYaw: 0.5 },
};
