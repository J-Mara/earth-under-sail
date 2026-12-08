/**
 * A Viking longship: thirty metres of open, shallow, clinker-built hull,
 * one square sail of wool on a mast that can be taken down, and thirty
 * oars a side.
 *
 * It is long, narrow and light, so it slips along easily: with the wind
 * free it is the fastest boat here in a breeze. What it is not is
 * weatherly or dry. With one square sail and a keel a hand's breadth deep
 * it makes about two knots to windward at best, and its side stands less
 * than a metre out of the water.
 *
 * Under oars it is rowed by sixty: about five knots at a stroke a trained
 * crew can keep up for hours, and six and a half flat out for the couple
 * of minutes they can stand it. Those are a trained crew's figures, at the
 * top of what is said of such ships and above anything yet timed aboard a
 * reconstruction (this ship's own, with a volunteer crew, averaged two and
 * a half): `tests/rowing.test.ts` sets out the evidence. Oars are for flat
 * water: in a chop the blades miss or are snatched, and in a real sea they
 * cannot be used at all. Rowing into a wind, the mast and rigging are
 * nearly half of what the wind has to push on, which is one reason the
 * mast was made to come down.
 *
 * It tacks. A spar called a beitass holds the forward lower corner of the
 * sail out ahead and to windward, which keeps the sail's leading edge taut
 * and lets the ship lie about sixty degrees off the wind. It does not help the
 * ship through the wind: one square sail cannot drive it round, so the ship luffs,
 * stops, drifts astern while its head falls off, and fills on the other
 * side. A tack takes minutes, and real crews did not always bring it off.
 *
 * Dimensions are modelled on Skuldelev 2, a warship built near Dublin in
 * 1042 and found in Roskilde Fjord, as reconstructed full size by the
 * Viking Ship Museum in Roskilde and sailed to Dublin and back in 2007 and
 * 2008: 29.3 m long, 3.8 m beam, 0.95 m draught, 25 tonnes with its crew of
 * sixty, a 112 m^2 sail on a 14.5 m mast, 60 oars. (The museum's published
 * figures. Its waterline length and the length of its oars are not
 * published and are estimated here.) Performance targets, and where each
 * comes from, are in `tests/polar.longship.test.ts` and `tests/rowing.test.ts`.
 */

import { DEG, KNOT } from '../../units';
import { sectionFromAspectRatio } from '../foil';
import type { BoatSpec } from '../types';

/** Where the mast stands, metres ahead of the middle of the ship. */
const MAST_X = 1.0;

export const longship: BoatSpec = {
  name: 'Viking longship',
  description: '30 m open warship: one square sail, sixty oars, and a mast that comes down. Fast off the wind, rowed in a calm',
  // Hull, rig and oars 10.4 tonnes, stone ballast 4.4, gear and stores 5.4, and sixty people.
  mass: 25_000,
  // A single square sail, even with its forward corner held out on a beitass, will not lie closer than this.
  pointing: 60 * DEG,

  hull: {
    lwl: 26.5,
    beam: 3.8,
    draft: 0.75,
    freeboard: 0.8,
    wettedArea: 68,
    // Overlapping planks, each standing proud of the next, and a steering oar over the side: a rougher hull than a smooth one.
    formFactor: 1.35,
    // Seven times as long as it is wide, and light: it makes little
    // wave, and there is no wall at "hull speed" until well over ten knots.
    residuary: [
      [0.0, 0.0], [0.15, 0.0006], [0.2, 0.0018], [0.25, 0.0042], [0.3, 0.0072],
      [0.35, 0.01], [0.4, 0.0135], [0.45, 0.018], [0.5, 0.023], [0.6, 0.034], [0.8, 0.055],
    ],
    lateralArea: 20,
    crossflowCd: 1.1,
    // Light, flexible and low: a head sea stops it and comes aboard.
    waveDrag: 1.8,
  },

  sails: [
    {
      name: 'Sail',
      area: 112,
      // Wool, wider than it is tall, on a single yard.
      section: sectionFromAspectRatio(1.3, { stallAngle: 28 * DEG, stallWidth: 7 * DEG, cd0: 0.11, efficiency: 0.65, cn90: 1.2, liftScale: 0.92, luffDrag: 0.1 }),
      pivotX: MAST_X,
      ceArm: 0,
      ceHeight: 7.0,
      // The forward corner is held out on a spar (the beitass), which lets the yard be braced sharper than a galleon's.
      minBoom: 32 * DEG,
      maxBoom: 90 * DEG,
      square: true,
      // One sail and sixty pairs of hands: the yard comes round smartly.
      braceRate: 12 * DEG,
      shape: 'square',
      // Hung from a 12 m yard.
      foot: 11.6,
      tackHeight: 2.2,
      headHeight: 11.9,
      colour: 0xc98a5a,
    },
  ],

  keel: {
    // A plank keel a hand deep along the whole bottom, and the long hull
    // itself: a great deal of side, very little depth.
    area: 22,
    // (Its skin friction is already counted with the hull's, so almost none is added here.)
    // The drag that comes with a long hull's side force is about half the force times the angle the hull
    // is making through the water, much less than a short fin of the same shallow depth would pay:
    // that is what the high "efficiency" here stands for.
    section: sectionFromAspectRatio(0.1, { stallAngle: 24 * DEG, stallWidth: 6 * DEG, cd0: 0.002, efficiency: 2.0 }),
    x: 2.0,
    // The middle of that length: where the water takes hold when the ship is pushed sideways (see `keelGrip`).
    // Without this the ship lay head to wind under bare poles, going astern, where a real ship lies across the wind.
    centre: 0,
    depth: 0.5,
    // Its keel is curved up at the ends (rockered), so less of its length resists a turn than a straight keel's would.
    length: 14,
  },

  rudder: {
    // A steering oar hung on the starboard quarter, reaching below the keel.
    area: 1.0,
    section: sectionFromAspectRatio(3, { stallAngle: 16 * DEG, stallWidth: 3 * DEG, cd0: 0.014, efficiency: 0.85 }),
    x: -11.6,
    depth: 0.9,
    maxAngle: 35 * DEG,
    rate: 25 * DEG,
    downwash: 0.3,
  },

  helm: { gain: 2.2, damping: 3, patience: 4 },

  // A low hull, sixty people, and the mast, yard and rigging. The split
  // between hull and rig comes from the museum's trial of rowing into a
  // fresh wind, where taking the mast down nearly doubled the ship's speed (the
  // volunteer crew made two knots with it down and barely more than one
  // with it up; a stronger crew is slowed less either way).
  windage: { frontalArea: 8, lateralArea: 34, cd: 1.0, x: 0.3, height: 1.3 },
  // Twenty-eight minutes to get it down and twenty-four to get it up again, when the real crew tried it.
  // (Only used with "mast takes its real time" switched on: otherwise it takes a quarter of a minute.)
  loweringMast: { time: 26 * 60, frontalArea: 3.5, lateralArea: 5 },

  oars: {
    count: 60,
    // About what a fit, practised adult can keep up for hours...
    steadyPower: 85,
    // ...and what the same person can do for a couple of minutes on a heavy oar with no room for a long stroke.
    sprintPower: 200,
    // Enough for two minutes flat out: much what is measured on rowing machines.
    reserve: 14_000,
    // The hardest heave from a standstill: about seven kilograms of push from each rower.
    fullPull: 4200,
    // Six tenths of the rowers' work drives the ship; the rest stirs the water and swings the oars.
    // This is a trained crew with well-matched oars, and it is the one number that sets the ship's speed
    // under oars: about five knots at the steady stroke. At 0.35 the ship would make a little over four,
    // which is nearer what has actually been timed (see `tests/rowing.test.ts`).
    efficiency: 0.6,
    // A ripple is nothing; in a short sea of a metre or so the oars jam in their ports and rowing is given up.
    calmSea: 0.25,
    roughSea: 1.25,
    length: 5.2,
    span: [-9.5, 9.5],
  },

  // Reefed from about twenty knots across the deck; three reefs in a gale.
  reefWinds: [20 * KNOT, 27 * KNOT, 34 * KNOT],

  cargo: { min: -3000, max: 4000 },

  stability: {
    gm: 1.1,
    gzMax: 0.45,
    gz90: 0.25,
    // Two dozen of the crew sitting up on the windward side.
    crewMoment: 24_000,
    crewTime: 4,
    maxHeel: 80 * DEG,
    // The lee side is only a metre high: it is sailed nearly upright.
    trimHeel: 8 * DEG,
    rollDamping: 0.4,
  },

  inertia: { yawGyradius: 0.27, rollGyradius: 1.3, addedSurge: 0.05, addedSway: 0.7, addedYaw: 0.6 },
};
