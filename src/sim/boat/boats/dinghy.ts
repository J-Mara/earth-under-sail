/**
 * A 14 ft single-handed lateen-rigged beach dinghy.
 *
 * Dimensions are modelled on the Sunfish, one of the most widely sailed
 * small boats: about 4.2 m long, 1.2 m beam, a 7 m^2 lateen sail on an
 * unstayed mast, a daggerboard and a kick-up rudder, around 59 kg of hull.
 * (Published class figures; "Sunfish" is a trademark of its builder and is
 * used here only to say what the numbers are based on.)
 *
 * Crew weight is handled automatically: the sailor hikes out as far as
 * needed, up to a limit, so there is nothing extra to control.
 *
 * Performance targets and how they were chosen are in
 * `tests/polar.dinghy.test.ts`.
 */

import { DEG } from '../../units';
import { sectionFromAspectRatio } from '../foil';
import type { BoatSpec } from '../types';

export const dinghy: BoatSpec = {
  name: 'Lateen dinghy',
  description: '14 ft single-handed beach dinghy with one lateen sail',
  // 59 kg hull + 8 kg rig, board and rudder + 77 kg sailor.
  mass: 144,
  pointing: 47 * DEG,

  hull: {
    lwl: 3.9,
    beam: 1.24,
    draft: 0.12,
    wettedArea: 3.3,
    formFactor: 1.1,
    // A light, flat hull: climbs over its bow wave and planes in a breeze,
    // so the curve flattens off above Froude 0.5 instead of forming a wall.
    residuary: [
      [0.0, 0.0], [0.15, 0.0004], [0.2, 0.001], [0.25, 0.002], [0.3, 0.004],
      [0.35, 0.008], [0.4, 0.018], [0.45, 0.036], [0.5, 0.056], [0.55, 0.068],
      // Past about twelve knots a short, blunt board boat is throwing so
      // much spray and slamming so hard that it will hardly go faster.
      [0.6, 0.076], [0.7, 0.086], [0.8, 0.096], [1.0, 0.125], [1.1, 0.165], [1.2, 0.25], [1.5, 0.6],
    ],
    lateralArea: 0.4,
    crossflowCd: 1.0,
    waveDrag: 2.0,
    freeboard: 0.25,
  },

  sails: [
    {
      name: 'Lateen sail',
      area: 7.0,
      // Low aspect ratio and a spar along both edges: plenty of power, but
      // not a close-winded rig.
      section: sectionFromAspectRatio(1.85, { stallAngle: 25 * DEG, stallWidth: 4 * DEG, cd0: 0.07, efficiency: 0.8, cn90: 1.2, luffDrag: 0.15 }),
      // Mast stepped well forward; the sail's centre sits just aft of the
      // daggerboard, which gives the gentle weather helm these boats have.
      pivotX: 1.23,
      ceArm: 1.35,
      ceHeight: 2.1,
      minBoom: 8 * DEG,
      maxBoom: 90 * DEG,
      tackHeight: 0.55,
      // No reef points: in a blow there is nothing to do but let the sail flap.
      reefs: 0,
      shape: 'lateen',
    },
  ],

  keel: {
    // Daggerboard, fully down.
    area: 0.19,
    section: sectionFromAspectRatio(5.0, { stallAngle: 14 * DEG, stallWidth: 2.5 * DEG, cd0: 0.012, efficiency: 0.85 }),
    x: 0.3,
    depth: 0.45,
  },

  rudder: {
    area: 0.095,
    section: sectionFromAspectRatio(4.5, { stallAngle: 15 * DEG, stallWidth: 3 * DEG, cd0: 0.014, efficiency: 0.85 }),
    x: -1.9,
    depth: 0.3,
    maxAngle: 35 * DEG,
    rate: 90 * DEG,
    downwash: 0.6,
  },

  // Low hull and one sailor sitting out on the side deck. Small as that is,
  // it is more than half of all the air drag when beating in a breeze.
  windage: { frontalArea: 0.7, lateralArea: 1.5, cd: 1.0, x: 0.15, height: 0.6 },

  // A lighter or heavier sailor, or a passenger.
  cargo: { min: -25, max: 90 },

  stability: {
    gm: 1.8,
    // A wide, flat hull is stiff at first, but its deck edge is under by
    // about 20 degrees and the righting arm cannot grow much past a third of the beam.
    gzMax: 0.42,
    // Flat on its side there is little left: the sailor's weight on the daggerboard.
    gz90: 0.1,
    // 77 kg sailor with their weight about 0.75 m outboard.
    crewMoment: 565,
    crewTime: 0.5,
    maxHeel: 86 * DEG,
    trimHeel: 4 * DEG,
    rollDamping: 0.6,
  },

  inertia: { yawGyradius: 0.25, rollGyradius: 0.5, addedSurge: 0.08, addedSway: 0.8, addedYaw: 0.5 },
};
