/**
 * The boat's equations of motion.
 *
 * Each step adds up the forces on the boat and moves it:
 *   sails      lift and drag from the apparent wind
 *   keel       lift that stops the boat sliding sideways (and its drag)
 *   rudder     the same, angled by the helm
 *   hull       skin friction, wave-making drag, sideways drag, turn damping
 *   windage    wind drag on hull, crew and spars
 *   stability  hull shape and crew weight resisting heel
 *
 * Four motions are simulated: forward (surge), sideways (sway), turning
 * (yaw) and heeling (roll). Pitch and heave arrive with waves in Stage 3.
 *
 * Velocities are through the WATER. A current simply carries the water,
 * and the boat with it, over the ground.
 */

import type { Vec2 } from '../env/types';
import type { SeaAtHull } from '../env/waves';
import { moveOnGlobe } from '../geo/geodesy';
import { GRAVITY, NU_WATER, RHO_AIR, RHO_WATER, clamp, wrapPi, wrapTau } from '../units';
import { PLATE_A, PLATE_B, foilForce, type Force2 } from './foil';
import { ALL_ROWING_RULES, sailAsSet, type AppendageSpec, type BoatSpec, type BoatState, type Controls, type ExternalForce, type OarSpec, type RowingRules, type SailSet, type SailSpec, type Telemetry } from './types';

/** Wind speed grows with height above the sea: speed ~ height^0.11 (neutral air over open water). */
const WIND_SHEAR_EXPONENT = 0.11;
/**
 * How far "by the lee" a boat can run (wind on the same side as the boom)
 * before the wind gets behind the sail and throws it across: a gybe.
 */
const GYBE_BY_THE_LEE = (25 * Math.PI) / 180;
/** Fastest the boom swings under wind pressure, rad/s. */
const BOOM_RATE = 3.0;
/** A sail within this angle of the apparent wind is luffing. */
const LUFF_ANGLE = (4 * Math.PI) / 180;
/** How fast a crew can haul the yards of a square-rigged ship round, rad/s. */
const BRACE_RATE = (5 * Math.PI) / 180;
/** Drag coefficients of a hull struck by the white water of a breaking crest: side-on, and end-on. */
const BREAKER_CD_SIDE = 1.0;
const BREAKER_CD_END = 0.45;

/** With this share of their reserve left, rowers begin to flag; they cannot sprint on nothing. */
const FLAGGING = 0.12;
/** A sail counts as set, and in the rowers' way, with more than this share of it up. */
const SAIL_SET = 0.05;
/**
 * How fast a spent rower's reserve comes back, as a time in seconds. It is
 * quickest at rest and slower the nearer the work is to the steady rate
 * (Skiba and others, 2012, measured on cyclists: about six minutes for
 * two-thirds of it at rest, about a quarter of an hour while still working fairly hard).
 */
function recoveryTime(belowSteady: number): number {
  return 316 + 546 * Math.exp(-0.01 * belowSteady);
}

/** How hard the rowers can row at most just now, as a share of sprint power, given what they have left. */
export function rowingLimit(oars: OarSpec, stamina: number): number {
  const steady = oars.steadyPower / oars.sprintPower;
  return steady + (1 - steady) * clamp(stamina / FLAGGING, 0, 1);
}

/** How much of the rowers' effort a sea lets through: 1 in flat water, 0 when it is too rough to row. */
export function oarGrip(oars: OarSpec, chop: number): number {
  const t = clamp((chop - oars.calmSea) / (oars.roughSea - oars.calmSea), 0, 1);
  return 1 - t * t * (3 - 2 * t);
}

const f: Force2 = { x: 0, y: 0, alpha: 0 };
const set: SailSet = { area: 0, ceHeight: 0, ceArm: 0, foot: 0 };
const other: SailSet = { area: 0, ceHeight: 0, ceArm: 0, foot: 0 };

/** Height of the deck edge above the water, m: stated, or a fifth of the beam. */
export function freeboardOf(spec: BoatSpec): number {
  return spec.hull.freeboard ?? Math.max(0.22, spec.hull.beam * 0.2);
}

/**
 * How far out a boom can swing before it fetches up against a headsail.
 *
 * A big jib (a genoa) reaches back past the mast, outside the mainsail. Ease
 * the mainsail while the genoa is sheeted in and the boom comes up against
 * the genoa's cloth: it cannot pass through it. This returns the widest
 * angle sail `i` can take, given where the headsails are.
 *
 * @param boom the angle of every sail (BoatState.boom)
 * @param hoist how much of every sail is set (Controls.hoist)
 */
export function boomStop(spec: BoatSpec, i: number, boom: readonly number[], hoist: readonly number[]): number {
  const sail = spec.sails[i];
  let stop = sail.maxBoom;
  if (sail.headX !== undefined || sail.square) return stop;
  for (let j = 0; j < spec.sails.length; j++) {
    const head = spec.sails[j];
    const up = hoist[j] ?? 1;
    // Only a sail set on a stay from this same mast, and far enough up to be in the way.
    if (j === i || head.headX === undefined || up < 0.15 || Math.abs(head.headX - sail.pivotX) > 0.5) continue;
    // On the other side of the boat it is out of the way.
    if (boom[i] * boom[j] < 0) continue;
    sailAsSet(head, up, other);
    const angle = Math.abs(boom[j]);
    const behindMast = sail.pivotX - (head.pivotX - other.foot * Math.cos(angle));
    if (behindMast <= 0.1) continue; // its after corner is ahead of the mast: no overlap
    stop = Math.min(stop, Math.atan2(other.foot * Math.sin(angle), behindMast));
  }
  return Math.max(stop, sail.minBoom);
}

/** Wind speed at a height relative to the standard 10 m measurement. */
export function windShear(height: number): number {
  return Math.pow(Math.max(height, 0.5) / 10, WIND_SHEAR_EXPONENT);
}

/** Total straight-line hull resistance at a speed through the water, newtons. */
export function hullResistance(spec: BoatSpec, speed: number): number {
  if (speed < 1e-4) return 0;
  const h = spec.hull;
  // Skin friction: ITTC 1957 line, with a form factor for hull shape.
  const reynolds = Math.max((speed * 0.7 * h.lwl) / NU_WATER, 1e4);
  const cf = 0.075 / (Math.log10(reynolds) - 2) ** 2;
  const friction = 0.5 * RHO_WATER * h.wettedArea * cf * h.formFactor * speed * speed;
  // Wave-making: looked up against Froude number.
  const froude = speed / Math.sqrt(GRAVITY * h.lwl);
  return friction + spec.mass * GRAVITY * interpolateTable(h.residuary, froude);
}

/** Piecewise-linear lookup, continuing the last segment's slope beyond the end of the table. */
export function interpolateTable(table: [number, number][], x: number): number {
  const n = table.length;
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < n; i++) {
    if (x <= table[i][0] || i === n - 1) {
      const [x0, y0] = table[i - 1];
      const [x1, y1] = table[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return table[n - 1][1];
}

/**
 * Righting arm at a heel angle, m: how far sideways the hull's buoyancy has
 * moved from under the boat's weight. Weight times this arm is the moment
 * pushing the boat back upright.
 *
 * It rises steeply at first (the boat is stiff), flattens off as the deck
 * edge goes under, then falls away as the boat lies over, leaving only what
 * a low keel (or a sailor standing on the board) provides when flat on its
 * side. It never goes negative before the mast reaches the water, so a boat
 * knocked flat by a gust comes back up once the gust has passed.
 */
export function rightingArm(spec: BoatSpec, heel: number): number {
  const st = spec.stability;
  const s = Math.sin(heel);
  const c = Math.max(0, Math.cos(heel));
  return st.gzMax * Math.tanh(((st.gm - st.gz90) * s) / st.gzMax) * c + st.gz90 * s;
}

/** The largest heeling moment the boat resists at a given heel angle, crew hiked right out, N m. */
export function rightingMoment(spec: BoatSpec, heel: number): number {
  return spec.stability.crewMoment * Math.cos(heel) + spec.mass * GRAVITY * rightingArm(spec, heel);
}

/**
 * Where along the boat a keel's sideways grip on the water acts.
 *
 * A keel is not a point, and where the water takes hold of it depends on
 * how the boat is moving. Sailing ahead and making a little leeway, a hull or a
 * long keel grips mostly with its leading part: that is `x`, ahead of the
 * middle. Pushed bodily sideways, the water bears on the whole length
 * alike, and the grip is at the middle. Going astern it is the stern that
 * leads, and the grip is as far aft of the middle as it was ahead of it.
 *
 * It matters most when a ship is lying stopped. If the grip stayed forward
 * whatever the ship did, one with no sail set would swing head to wind like a
 * weathervane and sit there going astern, and no sail at either end could
 * be made to turn it. As it is, a stopped ship lies across the wind and drifts, as
 * real ones do, and a sail set right forward or right aft swings it.
 *
 * While the water flows smoothly over the keel the grip stays at `x`, as
 * the lift of any foil stays a quarter of the way back from its leading
 * edge. Once it has stalled the grip follows Rayleigh's result for a flat
 * plate held at an angle to a stream: at the middle when square-on, and
 * towards whichever edge leads otherwise.
 *
 * @param alpha the angle the water meets the keel at, radians (0 going straight ahead, pi going straight astern)
 */
export function keelGrip(keel: AppendageSpec, alpha: number): number {
  if (keel.centre === undefined) return keel.x;
  const mag = Math.abs(wrapPi(alpha));
  // The same share of smooth flow that the keel's lift and drag are worked out with.
  const attached = 1 / (1 + Math.exp((mag - keel.section.stallAngle) / keel.section.stallWidth));
  const plate = (4 * Math.cos(mag)) / (4 + Math.PI * Math.sin(mag));
  return keel.centre + (keel.x - keel.centre) * (attached + (1 - attached) * plate);
}

/** How many lengths a long keel is cut into to work out how hard it is to turn. */
const KEEL_STRIPS = 12;

/**
 * How hard the water resists a long, stalled keel being turned: the sum,
 * along its length, of the push on each part times that part's distance
 * from the middle.
 *
 * When the ship turns, every part of its keel is swept sideways at its own
 * speed: the drift of the whole ship, plus or minus the swing of that part,
 * which is greatest at the ends. Each part is a strip of flat plate meeting
 * the water at its own angle, and is pushed on accordingly (by the same
 * plate rule the keel's own stalled force uses). The ends, swept fastest
 * and with the longest lever, do nearly all of it.
 *
 * Two cases can be checked by hand. Lying still and turning, it is turn
 * rate squared times half-length to the fourth, over two. Blown sideways
 * fast and turning slowly, it is four thirds of drift times turn rate times
 * half-length cubed: a ship drifting sideways, or moving ahead or astern,
 * is much harder to swing than one lying still.
 *
 * @param ahead speed through the water along the keel, m/s (either sign)
 * @param drift sideways speed of the middle of the keel, m/s
 * @param turn rate of turn, radians per second
 * @param half half the keel's length, m
 * @returns metres to the fifth per second squared, with the sign of `turn`; multiply by half the density, the plate's force coefficient and the keel's depth
 */
export function turningDrag(ahead: number, drift: number, turn: number, half: number): number {
  let sum = 0;
  for (let i = 0; i < KEEL_STRIPS; i++) {
    const x = half * ((2 * i + 1) / KEEL_STRIPS - 1);
    const across = drift + turn * x;
    const speed = Math.hypot(ahead, across);
    if (speed < 1e-9) continue;
    sum += ((speed * across) / (PLATE_A + (PLATE_B * Math.abs(across)) / speed)) * x;
  }
  return (sum * 2 * half) / KEEL_STRIPS;
}

/** A headsail starts to lose its wind to the mainsail with the apparent wind this far aft, and has lost most by the second angle. */
const BLANKET_START = (140 * Math.PI) / 180;
const BLANKET_FULL = (170 * Math.PI) / 180;
/** Share of the wind speed lost. Not all of it: a crew running dead downwind booms the jib out on the other side to catch what it can. */
const BLANKET_LOSS = 0.3;
/** Share of its wind a headsail loses with a spinnaker flying outside it. */
const SPINNAKER_LOSS = 0.8;

/**
 * Fraction of the wind speed a sail still feels, allowing for other sails in
 * the way. Running before the wind, a jib sits behind the mainsail and hangs
 * limp, which is why spinnakers exist.
 *
 * @param awa angle the apparent wind comes from, radians off the bow
 * @param hoist how much of each sail is set (Controls.hoist)
 */
export function sailShelter(spec: BoatSpec, sail: SailSpec, awa: number, hoist: readonly number[]): number {
  if (!sail.blanketed) return 1;
  // How much mainsail (any sail that is neither a headsail nor a spinnaker) is up to cast the shadow,
  // and how much spinnaker is flying in front.
  let shadow = 0;
  let spinnaker = 0;
  for (let i = 0; i < spec.sails.length; i++) {
    const other = spec.sails[i];
    const set = clamp(hoist[i] ?? 1, 0, 1);
    if (other.downwind) spinnaker = Math.max(spinnaker, set);
    else if (!other.blanketed) shadow = Math.max(shadow, set);
  }
  const t = clamp((Math.abs(awa) - BLANKET_START) / (BLANKET_FULL - BLANKET_START), 0, 1);
  // A spinnaker takes the headsail's wind at any angle, which is why the genoa comes down when it goes up.
  return (1 - BLANKET_LOSS * shadow * t * t * (3 - 2 * t)) * (1 - SPINNAKER_LOSS * spinnaker);
}

/**
 * Advance the boat by one time step.
 *
 * @param wind true wind 10 m up, local east/north, m/s
 * @param current surface current, local east/north, m/s, or null for still water
 * @param dt step length, seconds (0.01 or less keeps a light dinghy stable)
 * @param tel if given, filled with instrument readings
 * @param sea if given, the waves under the hull; without it the water is flat
 * @param pull if given, an outside force on the boat (the anchor line)
 * @param worldScale how many times smaller than the real one the globe being sailed on is (see World.scale)
 * @param rules which of the limits on rowing are in force
 */
export function stepBoat(
  spec: BoatSpec,
  s: BoatState,
  controls: Controls,
  wind: Vec2,
  current: Vec2 | null,
  dt: number,
  tel?: Telemetry,
  sea?: SeaAtHull,
  pull?: ExternalForce | null,
  worldScale = 1,
  rules: RowingRules = ALL_ROWING_RULES,
): void {
  const sinH = Math.sin(s.heading);
  const cosH = Math.cos(s.heading);
  const cosHeel = Math.cos(s.heel);

  // Wind and current in the boat's axes (x forward, y to starboard).
  const windX = wind.east * sinH + wind.north * cosH;
  const windY = wind.east * cosH - wind.north * sinH;
  const curX = current ? current.east * sinH + current.north * cosH : 0;
  const curY = current ? current.east * cosH - current.north * sinH : 0;
  // The boat's velocity over the ground, which is what the wind "sees".
  const groundX = s.u + curX;
  const groundY = s.v + curY;

  // Helm: the rudder follows the command at a limited rate.
  const rudderTarget = clamp(controls.rudder, -1, 1) * spec.rudder.maxAngle;
  s.rudder += clamp(rudderTarget - s.rudder, -spec.rudder.rate * dt, spec.rudder.rate * dt);

  // The boat's motion through the water right at the hull. In waves that
  // water is itself swinging to and fro, taking the boat with it.
  const wu = s.u - (sea ? sea.orbitX : 0);
  const wv = s.v - (sea ? sea.orbitY : 0);

  let X = 0; // forward force
  let Y = 0; // force to starboard
  let N = 0; // turning moment, positive to starboard
  let K = 0; // heeling moment, positive starboard side down
  let sailX = 0;
  let sailY = 0;
  // A mast that lowers: how far up it is.
  const mastUp = spec.loweringMast ? clamp(controls.mast ?? 1, 0, 1) : 1;
  let sailSet = false;

  // ---- Sails ----
  for (let i = 0; i < spec.sails.length; i++) {
    const sail = spec.sails[i];
    // (No sail can be set on a mast that is not standing.)
    const hoist = mastUp < 0.999 ? 0 : clamp(controls.hoist[i] ?? 1, 0, 1);
    if (hoist > SAIL_SET) sailSet = true;
    // A reefed sail is smaller, lower and closer to its mast.
    sailAsSet(sail, hoist, set);
    let shear = windShear(set.ceHeight);
    if (sail.blanketed) shear *= sailShelter(spec, sail, Math.atan2(-(windY * shear - groundY), -(windX * shear - groundX)), controls.hoist);
    // Apparent wind at the sail's centre of effort. Rolling moves the sail
    // through the air, which is what damps a boat's roll. Only the part of
    // the wind at right angles to the (heeled) mast does any work, so a boat
    // lying flat on its side has spilled all its wind.
    const ax = windX * shear - groundX;
    const ay = (windY * shear - groundY - s.heelRate * set.ceHeight) * cosHeel;

    foilForce(ax, ay, -s.boom[i], set.area, RHO_AIR, sail.section, f);
    // A square sail cannot swing to follow the wind, so when the wind gets
    // ahead of its yard (as the ship comes head to wind) it would be blown
    // back against the mast: "taken aback", a hard shove astern. A crew who
    // see it coming let the sheets fly, and the sail streams from its yard
    // and shakes instead. That is done here unless the sail is being held
    // aback on purpose (Q or E).
    if (sail.square && hoist > 0 && (controls.back[i] ?? 0) === 0 && f.alpha * s.boom[i] < 0) {
      foilForce(ax, ay, Math.atan2(-ay, -ax), set.area, RHO_AIR, sail.section, f);
    }

    // The boom swings to leeward under wind pressure until the sheet stops
    // it, or until the sail streams along the wind (angle of attack zero).
    // A headsail overlapping the mast stops it sooner.
    const sheeted = sail.minBoom + clamp(controls.sheet[i] ?? 0, 0, 1) * (sail.maxBoom - sail.minBoom);
    const limit = Math.min(sheeted, boomStop(spec, i, s.boom, controls.hoist));
    const alphaMag = Math.abs(f.alpha);
    const pressure = 0.5 * RHO_AIR * (ax * ax + ay * ay);
    const awa = Math.atan2(-ay, -ax); // side the wind is on: + starboard
    const boom = s.boom[i];
    const backing = clamp(controls.back[i] ?? 0, -1, 1);
    if (backing !== 0) {
      // The crew are holding the boom out by hand, whatever the wind wants.
      const held = backing * sail.maxBoom;
      s.boom[i] = boom + clamp(held - boom, -BOOM_RATE * dt, BOOM_RATE * dt);
    } else if (sail.square) {
      // A yard is held by braces at both ends: it goes where the crew haul
      // it and stays there, with its leeward end aft. When the wind changes
      // sides they haul it round, through square, as fast as they can.
      const target = (awa > 0 ? -1 : 1) * sheeted;
      const rate = sail.braceRate ?? BRACE_RATE;
      if (boom * target < 0) {
        let swung = boom + Math.sign(boom) * rate * dt;
        // Past square, the same yard position is described from the other side.
        if (Math.abs(swung) > Math.PI / 2) swung -= Math.sign(swung) * Math.PI;
        s.boom[i] = swung;
      } else {
        s.boom[i] = boom + clamp(target - boom, -rate * dt, rate * dt);
      }
    } else {
      const onWindwardSide = boom !== 0 && awa !== 0 && boom > 0 === awa > 0;
      let push: number;
      if (onWindwardSide && Math.PI - Math.abs(awa) > GYBE_BY_THE_LEE) {
        // Sail is aback, or too far by the lee: it blows across to the other side.
        push = boom > 0 ? -1 : 1;
      } else {
        push = (f.alpha < 0 ? -1 : 1) * Math.min(1, alphaMag / 0.15);
      }
      s.boom[i] = clamp(boom + push * Math.min(1, pressure / 5.5) * BOOM_RATE * dt, -limit, limit);
    }

    const sideH = f.y * cosHeel; // horizontal part of the side force
    // Where the sail's force acts. A sail on a boom: part-way out along the
    // boom. A jib: two of its three corners (the tack at the bow and the head
    // at the mast) stay on the centreline whatever the sheet does, so its
    // middle is only a third as far out to the side as its after corner.
    let ceX: number;
    let ceOut: number;
    if (sail.headX !== undefined && !sail.downwind) {
      ceX = (2 * sail.pivotX + sail.headX - set.foot * Math.cos(s.boom[i])) / 3;
      ceOut = (set.foot * Math.sin(s.boom[i])) / 3;
    } else {
      ceX = sail.pivotX - set.ceArm * Math.cos(s.boom[i]);
      ceOut = set.ceArm * Math.sin(s.boom[i]);
    }
    // Heeling carries the sail's centre of effort out to leeward, which
    // makes the boat want to turn up into the wind (weather helm).
    const ceY = ceOut * cosHeel + set.ceHeight * Math.sin(s.heel);
    X += f.x;
    Y += sideH;
    N += ceX * sideH - ceY * f.x;
    K += f.y * set.ceHeight;
    sailX += f.x;
    sailY += sideH;
    if (tel) {
      tel.sailAlpha[i] = f.alpha;
      // A square sail with the wind on its front is "aback", which is not the same as flapping.
      tel.luffing[i] = hoist > 0.05 && alphaMag < LUFF_ANGLE;
      setForce(tel.forces.sails[i], f.x, sideH, ceX, ceY, set.ceHeight * cosHeel);
    }
  }

  // ---- Keel or board ----
  let keelWorking = 1; // 1 while water flows smoothly over the keel, 0 once it has stalled
  {
    const k = spec.keel;
    const vLocal = wv + s.r * k.x - s.heelRate * k.depth;
    foilForce(-wu, -vLocal * cosHeel, 0, k.area, RHO_WATER, k.section, f);
    const stall = (Math.abs(f.alpha) - k.section.stallAngle) / k.section.stallAngle;
    keelWorking = 1 - clamp(stall, 0, 1);
    const sideH = f.y * cosHeel;
    // (On a long keel, where the water takes hold depends on which way the boat is moving through the water.)
    const gripX = keelGrip(k, f.alpha);
    X += f.x;
    Y += sideH;
    N += gripX * sideH;
    K -= f.y * k.depth;
    // A keel is not a point. When the boat turns, its forward end is swept
    // one way through the water and its after end the other, and both
    // resist. For a short fin that is next to nothing. For a keel as long
    // as the ship, this is what makes the ship so slow and steady in its turns.
    // (Spread evenly along the keel that would be length squared over twelve; a hull grips most at its ends, which makes it more.)
    const length = k.length ?? Math.min(spec.hull.lwl, k.area / (2 * k.depth));
    N -= 0.5 * RHO_WATER * k.area * k.section.liftSlope * Math.abs(wu) * ((length * length) / 8) * s.r * keelWorking;
    // That is while water flows smoothly along it. Stalled (stopped, sliding
    // sideways or going astern) a long keel is a plank being turned in the
    // water, every part of it dragged broadside at its own speed.
    if (k.centre !== undefined) {
      const drift = (wv + s.r * k.centre) * cosHeel; // sideways speed of the middle of the keel
      N -= 0.5 * RHO_WATER * k.section.cn90 * (k.area / length) * turningDrag(wu, drift, s.r, length / 2) * (1 - keelWorking);
    }
    // (Where it acts, for drawing: the keel swings out to windward as the boat heels.)
    if (tel) setForce(tel.forces.keel, f.x, sideH, gripX, -k.depth * Math.sin(s.heel), -k.depth * cosHeel);
  }

  // ---- Rudder ----
  {
    const rd = spec.rudder;
    // A working keel straightens the flow reaching the rudder. A stalled one
    // (boat sliding sideways, nearly stopped) does not, and the rudder then
    // meets the water square-on: far aft, it makes a slow boat's bow fall off the wind.
    const vLocal = wv * (1 - rd.downwash * keelWorking) + s.r * rd.x - s.heelRate * rd.depth;
    foilForce(-wu, -vLocal * cosHeel, -s.rudder, rd.area, RHO_WATER, rd.section, f);
    const sideH = f.y * cosHeel;
    X += f.x;
    Y += sideH;
    N += rd.x * sideH;
    K -= f.y * rd.depth;
    if (tel) setForce(tel.forces.rudder, f.x, sideH, rd.x, -rd.depth * Math.sin(s.heel), -rd.depth * cosHeel);
  }

  // ---- Hull ----
  {
    const h = spec.hull;
    const drag = -Math.sign(wu) * hullResistance(spec, Math.abs(wu));
    // Drag on the hull body when it is pushed sideways, and when it spins.
    const cross = 0.5 * RHO_WATER * h.crossflowCd;
    const sideways = -cross * h.lateralArea * wv * Math.abs(wv);
    X += drag;
    Y += sideways;
    N -= cross * (h.lateralArea / h.lwl) * (h.lwl ** 4 / 32) * s.r * Math.abs(s.r);
    if (tel) setForce(tel.forces.hull, drag, sideways, 0, 0, 0);
  }

  // ---- Waves ----
  let waveTilt = 0;
  if (sea) {
    // A boat on a slope of water slides down it, like a ball on a hill. On
    // the face of a following wave that is surfing; climbing a wave it slows.
    const weight = spec.mass * GRAVITY;
    // Head seas cost speed. Fades out when stopped so it cannot push the boat backwards.
    let fx = -weight * sea.slopeX - sea.addedResistance * clamp(wu / 0.5, -1, 1);
    let fy = -weight * sea.slopeY;
    if (sea.breakerDepth > 0) {
      // A breaking crest: a layer of white water moving at nearly the speed
      // of the wave strikes as much of the hull's side as it is deep. The
      // boat is shoved along with it. The keel, down in still water, is not,
      // and the boat trips over it: a small boat is thrown flat by a breaker
      // that only makes a big one lurch.
      const struck = Math.min(sea.breakerDepth, spec.hull.draft + freeboardOf(spec));
      const du = sea.breakerX - s.u;
      const dv = sea.breakerY - s.v;
      const half = 0.5 * RHO_WATER * struck;
      // (Never more push in one step than would bring the boat up to the water's own speed.)
      const most = (0.5 * spec.mass) / dt;
      fx += clamp(half * BREAKER_CD_END * spec.hull.beam * du * Math.abs(du), -most * Math.abs(du), most * Math.abs(du));
      const slap = clamp(half * BREAKER_CD_SIDE * spec.hull.lwl * dv * Math.abs(dv), -most * Math.abs(dv), most * Math.abs(dv));
      fy += slap;
      // The blow lands above the waterline, on the topsides.
      K += slap * 0.5 * struck;
    }
    X += fx;
    Y += fy;
    if (tel) setForce(tel.forces.waves, fx, fy, 0, 0, 0);
    // The hull tries to sit square to the water under it, so it rolls with the waves.
    waveTilt = Math.atan(sea.slopeY);
    s.heave = sea.heave;
    s.pitch = Math.atan(sea.slopeX);
  } else {
    s.heave = 0;
    s.pitch = 0;
    if (tel) setForce(tel.forces.waves, 0, 0, 0, 0, 0);
  }

  // ---- Windage ----
  {
    const w = spec.windage;
    const shear = windShear(w.height);
    const ax = windX * shear - groundX;
    const ay = windY * shear - groundY;
    const k = 0.5 * RHO_AIR * w.cd * Math.hypot(ax, ay);
    // With the mast, yard and rigging laid along the deck there is that much less for the wind to push on.
    const down = spec.loweringMast ? 1 - mastUp : 0;
    const fx = k * (w.frontalArea - down * (spec.loweringMast?.frontalArea ?? 0)) * ax;
    const fy = k * (w.lateralArea - down * (spec.loweringMast?.lateralArea ?? 0)) * ay;
    X += fx;
    Y += fy;
    N += w.x * fy;
    // As the boat lies over, its topsides come down towards the water and the wind's lever on them shrinks.
    K += fy * w.height * cosHeel;
    if (tel) setForce(tel.forces.windage, fx, fy, w.x, 0, w.height);
  }

  // ---- Oars ----
  if (spec.oars) {
    const o = spec.oars;
    let effort = clamp(controls.oars ?? 0, 0, 1);
    let held: '' | 'sail' | 'spent' | 'sea' = '';
    // The oars cannot be worked with the sail set: sheets, braces and the sail itself are in the rowers' way.
    if (effort > 0 && rules.notUnderSail && sailSet) {
      effort = 0;
      held = 'sail';
    }
    // Rowers who have used up their reserve can manage the steady stroke and no more.
    if (rules.tiring) {
      const most = rowingLimit(o, s.stamina);
      if (effort > most) {
        effort = most;
        held = 'spent';
      }
    }
    // In a chop the blades miss the water on one stroke and are buried by it on the next.
    const grip = rules.roughWater && sea ? oarGrip(o, sea.chop) : 1;
    if (effort > 0 && grip < 0.05) held = 'sea';

    const each = effort * o.sprintPower;
    const power = each * o.count;
    // Push times speed is power, and a fixed share of the rowers' power
    // reaches the water. So the same effort gives a hard shove to a slow
    // ship and a light one to a fast ship. From a standstill the push is
    // whatever the crew can heave on the oars.
    const thrust = grip * Math.min(o.fullPull * effort, (o.efficiency * power) / Math.max(wu, 0.2));
    X += thrust;

    if (rules.tiring) {
      // They tire whether or not the sea lets their work reach the water.
      if (each > o.steadyPower) s.stamina = Math.max(0, s.stamina - ((each - o.steadyPower) / o.reserve) * dt);
      else s.stamina = Math.min(1, s.stamina + ((1 - s.stamina) / recoveryTime(o.steadyPower - each)) * dt);
    } else {
      s.stamina = 1;
    }
    if (tel) {
      tel.rowing.effort = effort;
      tel.rowing.power = power;
      tel.rowing.thrust = thrust;
      tel.rowing.grip = grip;
      tel.rowing.held = held;
      setForce(tel.forces.oars, thrust, 0, 0, 0, 0.3);
    }
  }

  // ---- Anchor line or other outside pull ----
  if (pull) {
    X += pull.x;
    Y += pull.y;
    N += pull.atX * pull.y;
  }
  if (tel) setForce(tel.forces.anchor, pull ? pull.x : 0, pull ? pull.y : 0, pull ? pull.atX : 0, 0, 0.3);

  // ---- Heel ----
  const st = spec.stability;
  const stiffness = spec.mass * GRAVITY * st.gm;
  if (st.crewMoment > 0) {
    // The crew lean out against the heeling moment, as far as they can reach.
    const target = clamp(K / st.crewMoment, -1, 1);
    s.crew += (target - s.crew) * Math.min(1, dt / st.crewTime);
  }
  const rollInertia = spec.mass * spec.inertia.rollGyradius ** 2;
  // The hull rights itself relative to the water it sits on, which a wave may have tilted.
  let roll = K - s.crew * st.crewMoment * cosHeel - spec.mass * GRAVITY * rightingArm(spec, s.heel + waveTilt);
  roll -= 2 * st.rollDamping * Math.sqrt(stiffness * rollInertia) * s.heelRate;
  // Mast in the water. Rig and sails are not given any drag or buoyancy
  // there; the boat simply goes no further over, and rights itself when it can.
  const over = Math.abs(s.heel) - st.maxHeel;
  if (over > 0) roll -= Math.sign(s.heel) * 20 * stiffness * over;
  s.heelRate += (roll / rollInertia) * dt;
  s.heel += s.heelRate * dt;
  // However hard the blow (a breaking sea can be very hard), no further than a few degrees past that.
  const limit = st.maxHeel + 0.05;
  if (Math.abs(s.heel) > limit) {
    s.heel = Math.sign(s.heel) * limit;
    if (s.heelRate * s.heel > 0) s.heelRate = 0;
  }

  // ---- Surge, sway, yaw ----
  const massX = spec.mass * (1 + spec.inertia.addedSurge);
  const massY = spec.mass * (1 + spec.inertia.addedSway);
  const yawInertia = spec.mass * (spec.inertia.yawGyradius * spec.hull.lwl) ** 2 * (1 + spec.inertia.addedYaw);
  const du = X / massX + s.v * s.r;
  const dv = Y / massY - s.u * s.r;
  s.u += du * dt;
  s.v += dv * dt;
  s.r += (N / yawInertia) * dt;

  // ---- Move over the globe ----
  const gx = s.u + curX;
  const gy = s.v + curY;
  const velEast = gx * sinH + gy * cosH;
  const velNorth = gx * cosH - gy * sinH;
  // On a shrunken globe every metre sailed covers `worldScale` metres of the real one.
  const moved = moveOnGlobe(s, velEast * dt * worldScale, velNorth * dt * worldScale);
  s.lat = moved.lat;
  s.lon = moved.lon;
  s.heading = wrapTau(moved.heading + s.r * dt);
  s.east += velEast * dt;
  s.north += velNorth * dt;
  s.log += Math.hypot(s.u, s.v) * dt;

  if (tel) {
    tel.speed = Math.hypot(s.u, s.v);
    tel.leeway = Math.atan2(s.v, Math.abs(s.u) + 1e-6);
    tel.sog = Math.hypot(velEast, velNorth);
    tel.cog = wrapTau(Math.atan2(velEast, velNorth));
    tel.tws = Math.hypot(wind.east, wind.north);
    tel.twd = wrapTau(Math.atan2(-wind.east, -wind.north));
    tel.twa = wrapPi(tel.twd - s.heading);
    // Apparent wind at the same 10 m height as the true wind, so the two
    // readings and the boat's speed always add up.
    const ax = windX - gx;
    const ay = windY - gy;
    tel.aws = Math.hypot(ax, ay);
    tel.awa = Math.atan2(-ay, -ax);
    // Velocity over the ground resolved along the direction the wind comes from.
    tel.vmg = tel.tws > 1e-6 ? -(velEast * wind.east + velNorth * wind.north) / tel.tws : 0;
    tel.drive = sailX;
    tel.side = sailY;
    tel.heelingMoment = K;
  }
}

function setForce(out: { x: number; y: number; px: number; py: number; pz: number }, x: number, y: number, px: number, py: number, pz: number): void {
  out.x = x;
  out.y = y;
  out.px = px;
  out.py = py;
  out.pz = pz;
}
