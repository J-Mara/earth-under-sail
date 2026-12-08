/**
 * What a boat is (BoatSpec), where it is and how it is moving (BoatState),
 * what the sailor is doing (Controls) and what the instruments read
 * (Telemetry).
 *
 * Axes: x forward, y to starboard, measured from the centre of gravity.
 * Heights are above the waterline, depths below it. SI units, radians.
 */

import type { FoilSection } from './foil';

export interface SailSpec {
  name: string;
  /** Sail area, m^2. */
  area: number;
  section: FoilSection;
  /** Fore-and-aft position of the mast (the boom's pivot). */
  pivotX: number;
  /**
   * Distance from the pivot back along the boom to the sail's centre of effort.
   * (Not used for a jib or genoa: with its tack and head both fixed on the
   * centreline, its centre is worked out from its three corners instead.)
   */
  ceArm: number;
  /** Height of the centre of effort above the waterline. */
  ceHeight: number;
  /** Boom angle off the centreline with the sheet hauled right in. */
  minBoom: number;
  /** Boom angle off the centreline with the sheet eased right out. */
  maxBoom: number;
  /**
   * True for a sail set ahead of the mast (jib, genoa). Running before the
   * wind it sits in the mainsail's wind shadow and does very little.
   */
  blanketed?: boolean;
  /**
   * True for a light sail meant only for sailing off the wind (a spinnaker).
   * It starts lowered, and the autopilot takes it down if the wind comes ahead.
   */
  downwind?: boolean;
  /**
   * How many reefs the sail can take: rows of ties, or turns of a roller,
   * that make it smaller for strong winds. Three if not stated. Zero for a
   * sail that is all or nothing, like a beach dinghy's.
   */
  reefs?: number;
  /**
   * Length of the sail's lower edge (along the boom, or from tack to clew), m.
   * Decides where the after corner of a headsail is, and so how far a boom
   * behind it can swing before it fetches up against the cloth.
   */
  foot?: number;
  /**
   * Height of the lower forward corner (the tack) above the waterline, m.
   * A reefed sail shrinks down towards this, taking its centre of effort with it.
   */
  tackHeight?: number;
  /**
   * For sails set ahead of a mast on a stay (jib, genoa, spinnaker): the
   * fore-and-aft position of the mast their top corner is hoisted to.
   * Leave out for a sail carried on a mast and boom of its own.
   */
  headX?: number;
  /** For a square sail: how fast the crew can haul its yard round, radians per second. A big ship's heavy yards go round slowly (the default); one light sail goes quickly. */
  braceRate?: number;
  /**
   * A square sail hung from a yard across the mast. Its "boom angle" is the
   * angle of the yard's leeward end aft of straight across... measured, like
   * every other sail's, from the centreline: `maxBoom` (about 90 degrees) is
   * squared right across for running, `minBoom` is braced as sharp as the
   * rigging allows. The yard is held by braces at both ends, so unlike a
   * boom it does not swing free: it stays where it is put, and with the wind
   * on its front the sail is "aback", pressed against the mast.
   */
  square?: boolean;

  // ---- Drawing only: none of these affect the physics ----
  /** True for a sail set under the bowsprit (a spritsail): it is drawn hanging from that spar, with no mast of its own. */
  onBowsprit?: boolean;
  /** Outline used to draw the sail. */
  shape?: 'lateen' | 'bermuda' | 'gaff' | 'headsail' | 'spinnaker' | 'square';
  /** Height of the top corner above the waterline, m. */
  headHeight?: number;
  /** Cloth colour, as 0xRRGGBB. */
  colour?: number;
}

/** A sail as presently set: full, reefed, or part-way up. */
export interface SailSet {
  /** Area drawing, m^2. */
  area: number;
  /** Height of its centre of effort above the waterline, m. */
  ceHeight: number;
  /** Distance from its pivot to its centre of effort, m. */
  ceArm: number;
  /** Length of its lower edge, m. */
  foot: number;
}

/**
 * What is left of a sail when only part of it is set.
 *
 * Reefing takes cloth off the bottom, so what remains is a smaller sail of
 * the same shape sitting on the boom: its centre is lower and closer to the
 * mast. That is why a reef helps so much: it cuts the heeling force, the
 * height it acts at, and the lever that turns the boat into the wind, all at
 * once.
 *
 * @param hoist share of the sail's area that is set, 0 to 1
 */
export function sailAsSet(sail: SailSpec, hoist: number, out: SailSet): SailSet {
  const h = Math.min(1, Math.max(0, hoist));
  // Area goes with the square of a triangle's size.
  const size = Math.sqrt(h);
  const tack = sail.tackHeight ?? 0.3 * sail.ceHeight;
  out.area = sail.area * h;
  out.ceHeight = tack + (sail.ceHeight - tack) * size;
  out.ceArm = sail.ceArm * size;
  out.foot = (sail.foot ?? 2.6 * sail.ceArm) * size;
  return out;
}

export interface AppendageSpec {
  /** Area, m^2. */
  area: number;
  section: FoilSection;
  /** Fore-and-aft position of its centre of pressure. */
  x: number;
  /** Depth of its centre of pressure below the waterline. */
  depth: number;
  /**
   * For a keel: its fore-and-aft length, m, if it is a long one. The longer
   * the keel, the harder the boat is to turn. If left out it is worked out
   * from the area and depth, which is right for a fin.
   */
  length?: number;
  /**
   * For a long keel: where the middle of its length is, fore and aft. Give
   * this and the keel's grip on the water moves with the way the boat is going
   * (see `keelGrip` in dynamics.ts): at `x` while the boat sails ahead, here when
   * it is pushed bodily sideways, and as far aft of here again when it
   * goes astern. Leave it out for a fin, which is too short for it to matter.
   */
  centre?: number;
}

export interface RudderSpec extends AppendageSpec {
  /** Largest rudder angle either way, radians. */
  maxAngle: number;
  /** How fast the helm can be put over, radians per second. */
  rate: number;
  /**
   * How much the keel ahead straightens the flow reaching the rudder, 0 to 1.
   * At 0.6 the rudder feels only 40% of the boat's leeway, so with the helm
   * centred it carries little load, as on a real boat.
   */
  downwash: number;
}

/**
 * Oars, and the people who pull them.
 *
 * A rower is an engine of a known size. Kept up for hours, a fit adult
 * manages something like a tenth of a horsepower; for a minute or two,
 * several times that. The difference comes out of a reserve that is soon
 * used up and takes many minutes of easy work to come back. So a crew can
 * row all day at a steady stroke, or sprint, but not sprint all day.
 */
export interface OarSpec {
  /** Number of oars, one rower to each. */
  count: number;
  /** Power at the oar one rower can keep up for hours, W. */
  steadyPower: number;
  /** The most one rower can put out in a short burst, W. */
  sprintPower: number;
  /** How much work above the steady rate a rower has in them before they are spent, J. */
  reserve: number;
  /**
   * Share of the rowers' work that ends up pushing the ship. The rest goes
   * into stirring the water and swinging heavy oars to and fro. Push times
   * speed is power, so the same effort gives a hard shove to a slow ship
   * and a light one to a fast ship: which is why doubling the effort adds
   * only a quarter to the speed, and why oars add little to a ship already
   * moving fast under sail.
   */
  efficiency: number;
  /**
   * The hardest all the oars together can push with the crew flat out, N:
   * what limits them when the ship is stopped or barely moving. At any rate
   * short of flat out it is in proportion.
   */
  fullPull: number;
  /**
   * Rowing wants flat water. Up to the first height of wind-driven waves
   * (significant height, m) the oars work unhampered; by the second the
   * blades are missing the water or being snatched by it, and rowing is
   * no use at all.
   */
  calmSea: number;
  roughSea: number;

  // ---- Drawing only ----
  /** Length of an oar, m, and the part of the hull's length the oars are spread along (metres ahead of the middle, aft end to forward end). */
  length: number;
  span: [aft: number, forward: number];
}

/** A mast that can be taken down, as a longship's can: unstepped and laid along the deck. */
export interface LoweringMastSpec {
  /** How long the crew take to lower or raise it, seconds. */
  time: number;
  /** The share of the boat's wind drag that goes when the mast, yard and rigging are down: areas in m^2, taken off `windage`. */
  frontalArea: number;
  lateralArea: number;
}

/**
 * Which of the limits on rowing are in force. All of them are real, and all
 * can be switched off to see what each one does.
 */
export interface RowingRules {
  /** Rowers tire: hard rowing draws on a reserve, and when it is gone only the steady rate is left. */
  tiring: boolean;
  /** Rough water makes the oars less effective, and finally useless. */
  roughWater: boolean;
  /** The oars cannot be worked with the sail set. */
  notUnderSail: boolean;
  /** Taking the mast down, or putting it up, takes as long as it really does (most of half an hour). Off: a quarter of a minute. */
  slowMast: boolean;
}

/** Every limit in force. */
export const ALL_ROWING_RULES: RowingRules = { tiring: true, roughWater: true, notUnderSail: true, slowMast: true };
/** What a new voyage starts with: everything but the long wait for the mast, which is true to life and no fun. */
export const DEFAULT_ROWING_RULES: RowingRules = { ...ALL_ROWING_RULES, slowMast: false };

export interface HullSpec {
  /** Waterline length, m. Sets the speed at which wave-making drag climbs. */
  lwl: number;
  beam: number;
  /** Draught of the hull body itself, without board or keel. */
  draft: number;
  /** Height of the deck edge above the water, m. If left out, a fifth of the beam. */
  freeboard?: number;
  /**
   * For a catamaran: the distance between the centrelines of its two hulls,
   * and the width of each, m. `beam` is then the overall width. Used for
   * drawing; the stability and resistance that go with two hulls are in the
   * other figures.
   */
  hulls?: { spacing: number; beam: number };
  /** Wetted surface area, m^2. Sets skin friction. */
  wettedArea: number;
  /** Multiplier on skin friction for hull shape (about 1.05 to 1.2). */
  formFactor: number;
  /**
   * Wave-making ("residuary") resistance as a fraction of the boat's weight,
   * tabulated against Froude number (speed / sqrt(g * waterline length)).
   * This curve is the main tuning handle for top speed.
   */
  residuary: [froude: number, resistanceOverWeight: number][];
  /** Underwater side-on area of the hull body, m^2. Resists being pushed sideways. */
  lateralArea: number;
  /** Drag coefficient for sideways flow across the hull. */
  crossflowCd: number;
  /** How much head seas slow the boat. About 1 to 2; higher for light, bluff boats. */
  waveDrag: number;
}

export interface BoatSpec {
  name: string;
  description: string;
  /** Total mass afloat, crew and gear included, kg. */
  mass: number;
  /**
   * How close to the wind the boat makes its best progress upwind, radians.
   * Used by the route navigator when beating. Measured with `bestUpwind`.
   */
  pointing: number;
  /**
   * True for a vessel that changes tack by "wearing": turning away from the
   * wind and round through a run, stern to the wind, instead of tacking
   * with its bow through the wind. Square-rigged ships do, because head to wind
   * their sails are pressed back against the masts and stop them dead.
   */
  wears?: boolean;
  hull: HullSpec;
  sails: SailSpec[];
  /** Keel, centreboard or daggerboard. */
  keel: AppendageSpec;
  rudder: RudderSpec;
  /** Wind drag on everything that is not a sail: hull topsides, crew, spars. */
  windage: {
    frontalArea: number;
    lateralArea: number;
    cd: number;
    /** Fore-and-aft position of its centre. Forward of centre makes the bow blow off. */
    x: number;
    height: number;
  };
  /** Oars and rowers, if it can be rowed. */
  oars?: OarSpec;
  /** Set if the mast can be taken down. */
  loweringMast?: LoweringMastSpec;
  /**
   * How the automatic helmsman steers the boat, if the usual way does not suit:
   * `gain` is how much helm is given for a heading error (rudder command per
   * radian; 2.5 if not stated) and `damping` how firmly a swing is checked
   * (per radian a second; 1.5). A big ship answers its helm slowly and
   * carries on swinging, so it wants less of the first and more of the second.
   * `patience` is how slowly a standing amount of helm is settled on, as a
   * multiple of the usual time: a ship takes a minute to show what it needs.
   */
  helm?: { gain: number; damping: number; patience?: number };
  /**
   * Weight that can be put aboard or taken off, kg, relative to `mass`:
   * stores, water, passengers, cargo. See `withCargo`.
   */
  cargo?: { min: number; max: number };
  /**
   * How the crew shorten sail as the wind rises: a list of sail plans, from
   * everything set to storm canvas, each giving the share of every sail to
   * carry (in the order of `sails`). Without it, all the working sails are
   * reefed together. Sails marked `downwind` are left out of it: they are
   * set and struck separately.
   */
  sailPlans?: number[][];
  /**
   * The most wind across the deck (apparent wind, m/s) in which each sail
   * plan in turn should be carried: the first figure is the limit for full
   * sail, the second for the first reduced plan, and so on. For vessels
   * that give no warning by heeling (a catamaran) or whose gear, not their
   * stability, is the limit (an old ship). Without it the crew go only by
   * how hard pressed the boat is.
   */
  reefWinds?: number[];
  stability: {
    /**
     * Metacentric height, m: how stiffly the boat resists the first few
     * degrees of heel. Comes from the hull's width and how low its weight sits.
     */
    gm: number;
    /**
     * Largest righting arm the hull's shape can give, m. The stiffness above
     * does not go on for ever: once the deck edge is under and the bilge is
     * out, leaning further stops helping. Roughly a third of the beam.
     */
    gzMax: number;
    /**
     * Righting arm with the boat lying flat on its side, m. Large for a
     * yacht with a heavy keel (which is what pulls it back up); small for a
     * dinghy, where it stands for the sailor's weight on the daggerboard.
     * Always positive here, so a knocked-down boat comes back up.
     */
    gz90: number;
    /** Largest righting moment the crew can add by hiking out, N m. Zero for a ship. */
    crewMoment: number;
    /** How quickly the crew shifts their weight, seconds. */
    crewTime: number;
    /**
     * Heel at which the mast meets the water. The boat goes no further: this
     * is the one place the "boats cannot capsize" rule is enforced. Up to
     * here it heels as far as wind and waves push it.
     */
    maxHeel: number;
    /** Heel the auto-trim accepts before easing sheets to spill wind. */
    trimHeel: number;
    /** Roll damping as a fraction of critical. */
    rollDamping: number;
  };
  inertia: {
    /** Yaw radius of gyration as a fraction of waterline length. */
    yawGyradius: number;
    /** Roll radius of gyration, m. */
    rollGyradius: number;
    /** Water dragged along when accelerating, as fractions of the boat's mass / inertia. */
    addedSurge: number;
    addedSway: number;
    addedYaw: number;
  };
}

export interface BoatState {
  /** Geodetic latitude and longitude, radians. */
  lat: number;
  lon: number;
  /** True heading, radians clockwise from north. */
  heading: number;
  /** Speed through the water: forward, and sideways to starboard, m/s. */
  u: number;
  v: number;
  /** Yaw rate, rad/s, positive turning to starboard. */
  r: number;
  /** Heel angle, radians, positive with the starboard side down. */
  heel: number;
  heelRate: number;
  /** Where the crew are sitting: +1 hiked right out to port (holding down a heel to starboard), -1 to starboard. */
  crew: number;
  /** Rudder angle, radians, positive steers to starboard. */
  rudder: number;
  /** Boom angle of each sail, radians, positive out to starboard. */
  boom: number[];
  /** Riding the waves: height above the mean sea level (m) and bow-up pitch angle (radians). */
  heave: number;
  pitch: number;
  /**
   * How much the rowers have left: 1 fresh, 0 spent (the reserve of effort
   * above their steady rate, as a share). Stays at 1 on a boat without oars.
   */
  stamina: number;
  /** Distance sailed through the water, m. */
  log: number;
  /** Running totals of movement over the ground, m. Used by the renderer to scroll the sea. */
  east: number;
  north: number;
}

export interface Controls {
  /** Helm: -1 hard to port, +1 hard to starboard. */
  rudder: number;
  /** Sheet for each sail: 0 hauled in tight, 1 eased right out. */
  sheet: number[];
  /** How much of each sail is set: 0 lowered, 1 fully hoisted. */
  hoist: number[];
  /**
   * Backing each sail: the crew pushing its boom out against the wind,
   * -1 fully out to port, +1 to starboard, 0 not at all. The wind then
   * shoves the bow sideways and the boat astern, which is how a boat stuck
   * head to wind ("in irons") is got sailing again.
   */
  back: number[];
  /**
   * How hard the crew are asked to row: 0 oars shipped, 1 flat out. It is a
   * share of each rower's sprint power, so the rate that can be kept up all
   * day is some way short of half. Ignored on a boat without oars.
   */
  oars: number;
  /** How far up the mast is, on a boat whose mast lowers: 1 standing, 0 laid along the deck. No sail can be set unless it is right up. */
  mast: number;
}

export interface Telemetry {
  /** Speed through the water, m/s. */
  speed: number;
  /** Leeway: angle between where the bow points and where the boat goes through the water. */
  leeway: number;
  /** Speed and course over the ground. */
  sog: number;
  cog: number;
  /** True wind at 10 m: speed and the direction it comes from. */
  tws: number;
  twd: number;
  /** True wind angle off the bow, positive on the starboard side. */
  twa: number;
  /**
   * Apparent wind: the true wind as felt on the moving boat, speed and angle
   * off the bow. Given at the same 10 m height as the true wind, so that
   * true wind minus the boat's own motion equals apparent wind exactly.
   * (The sails, lower down, feel a little less: see `windShear`.)
   */
  aws: number;
  awa: number;
  /** Speed made good directly to windward (negative when running downwind), m/s. */
  vmg: number;
  /** Forward and sideways force from the sails, N. */
  drive: number;
  side: number;
  /** Total heeling moment, N m. */
  heelingMoment: number;
  /** Angle of attack of each sail, radians. */
  sailAlpha: number[];
  /** True when a sail is flapping uselessly along the wind. */
  luffing: boolean[];
  /** Each force on the boat, for drawing. */
  forces: {
    sails: ForceArrow[];
    keel: ForceArrow;
    rudder: ForceArrow;
    /** Hull drag: friction, wave-making, and resistance to sliding sideways. */
    hull: ForceArrow;
    windage: ForceArrow;
    /** Push from the slope of the waves, and the drag of punching into them. */
    waves: ForceArrow;
    /** Pull of the anchor line. */
    anchor: ForceArrow;
    /** Push of the oars. */
    oars: ForceArrow;
  };
  /** What the rowers are doing. All zero on a boat without oars. */
  rowing: {
    /** How hard they are actually rowing, as a share of sprint power: less than asked for if they are spent or the sail is in the way. */
    effort: number;
    /** Power going into the oars, all rowers together, W. */
    power: number;
    /** Push on the ship, N. */
    thrust: number;
    /** How much of their effort the sea lets through: 1 in flat water, 0 when it is too rough to row. */
    grip: number;
    /** Why they are not rowing as asked, if they are not: the sail is set, they are spent, or it is too rough. */
    held: '' | 'sail' | 'spent' | 'sea';
  };
}

/**
 * One force on the boat: its horizontal components in the boat's axes
 * (newtons, x forward, y to starboard) and the point it acts at (metres
 * forward, to starboard and above the waterline).
 */
export interface ForceArrow {
  x: number;
  y: number;
  px: number;
  py: number;
  pz: number;
}

/** A pull or push from outside the boat (the anchor line), in the boat's axes, N. */
export interface ExternalForce {
  x: number;
  y: number;
  /** Fore-and-aft position it acts at, m. A pull at the bow swings the boat to face it. */
  atX: number;
}

export function createState(spec: BoatSpec, lat = 0, lon = 0, heading = 0): BoatState {
  return {
    lat, lon, heading,
    u: 0, v: 0, r: 0,
    heel: 0, heelRate: 0, crew: 0,
    rudder: 0,
    boom: spec.sails.map(() => 0),
    heave: 0, pitch: 0,
    stamina: 1,
    log: 0, east: 0, north: 0,
  };
}

export function createControls(spec: BoatSpec): Controls {
  return {
    rudder: 0,
    sheet: spec.sails.map(() => 0.5),
    // Working sails start hoisted; a spinnaker stays in its bag until asked for.
    hoist: spec.sails.map((sail) => (sail.downwind ? 0 : 1)),
    back: spec.sails.map(() => 0),
    oars: 0,
    mast: 1,
  };
}

export function createTelemetry(spec: BoatSpec): Telemetry {
  return {
    speed: 0, leeway: 0, sog: 0, cog: 0,
    tws: 0, twd: 0, twa: 0, aws: 0, awa: 0, vmg: 0,
    drive: 0, side: 0, heelingMoment: 0,
    sailAlpha: spec.sails.map(() => 0),
    luffing: spec.sails.map(() => false),
    forces: {
      sails: spec.sails.map(noForce),
      keel: noForce(), rudder: noForce(), hull: noForce(), windage: noForce(), waves: noForce(), anchor: noForce(), oars: noForce(),
    },
    rowing: { effort: 0, power: 0, thrust: 0, grip: 1, held: '' },
  };
}

const noForce = (): ForceArrow => ({ x: 0, y: 0, px: 0, py: 0, pz: 0 });

/**
 * The same boat carrying more or less weight: stores, water, passengers.
 *
 * A heavier boat sits deeper, so more of its hull is wet (more friction),
 * and it pushes more water aside (more wave-making drag, which is tabulated
 * per unit of weight and so scales by itself). It also accelerates more
 * slowly and, with the extra weight stowed low, stands up to its sails
 * better. Light, it is quicker in gentle winds and livelier in strong ones.
 *
 * @param extra kilograms added to (or, if negative, taken from) the boat's standard mass
 */
export function withCargo(spec: BoatSpec, extra: number): BoatSpec {
  const range = spec.cargo;
  const added = range ? Math.min(range.max, Math.max(range.min, extra)) : 0;
  if (added === 0) return spec;
  const ratio = (spec.mass + added) / spec.mass;
  // Wetted area grows with the two-thirds power of displacement, as for any similar shape scaled up.
  const area = Math.pow(ratio, 2 / 3);
  return {
    ...spec,
    mass: spec.mass + added,
    hull: { ...spec.hull, wettedArea: spec.hull.wettedArea * area, lateralArea: spec.hull.lateralArea * area, draft: spec.hull.draft * Math.cbrt(ratio) },
  };
}
