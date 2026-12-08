import { describe, expect, it } from 'vitest';
import { dinghy } from '../src/sim/boat/boats/dinghy';
import { HeadingHold, bestSheets } from '../src/sim/boat/autopilot';
import { hullResistance, interpolateTable, rightingArm, stepBoat } from '../src/sim/boat/dynamics';
import { foilCoefficients, foilForce } from '../src/sim/boat/foil';
import { steadyState } from '../src/sim/boat/polar';
import { createControls, createState, createTelemetry, withCargo } from '../src/sim/boat/types';
import { ManualEnvironment } from '../src/sim/env/manual';
import { vecFrom, vecToward } from '../src/sim/env/types';
import { geodesicInverse } from '../src/sim/geo/geodesy';
import { DEG, KNOT, RHO_AIR, wrapPi } from '../src/sim/units';
import { PHYSICS_DT, World } from '../src/sim/world';

const DT = 0.01;
const sail = dinghy.sails[0].section;

/** Sail for a while with fixed controls. */
function run(opts: { heading: number; windKn: number; windFrom?: number; sheet?: number; rudder?: number; u?: number; seconds: number; hoist?: number }) {
  const s = createState(dinghy, 0, 0, opts.heading);
  s.u = opts.u ?? 0;
  const c = createControls(dinghy);
  c.sheet[0] = opts.sheet ?? 0.5;
  c.rudder = opts.rudder ?? 0;
  c.hoist[0] = opts.hoist ?? 1;
  const tel = createTelemetry(dinghy);
  const wind = vecFrom(opts.windKn * KNOT, opts.windFrom ?? 0);
  for (let i = 0; i < opts.seconds / DT; i++) stepBoat(dinghy, s, c, wind, null, DT, tel);
  return { s, tel };
}

describe('foil model', () => {
  const c = { cl: 0, cd: 0 };

  it('is symmetric: reversing the angle reverses the lift and keeps the drag', () => {
    for (const deg of [3, 12, 25, 60, 120, 170]) {
      const a = { ...foilCoefficients(deg * DEG, sail, c) };
      const b = { ...foilCoefficients(-deg * DEG, sail, c) };
      expect(b.cl).toBeCloseTo(-a.cl, 12);
      expect(b.cd).toBeCloseTo(a.cd, 12);
    }
  });

  it('makes no lift when streaming along the flow: a rigid foil then drags very little, a sail flaps and drags like a flag', () => {
    foilCoefficients(0, dinghy.keel.section, c);
    expect(c.cl).toBe(0);
    expect(c.cd).toBeLessThan(0.03);
    // A fluttering flag has a drag coefficient of about 0.2, three or four times that of the same cloth held taut.
    foilCoefficients(0, sail, c);
    expect(c.cl).toBe(0);
    expect(c.cd).toBeGreaterThan(0.15);
    expect(c.cd).toBeLessThan(0.3);
    // Trimmed and drawing, the flapping has stopped and the extra drag with it.
    const working = { ...foilCoefficients(12 * DEG, sail, c) };
    foilCoefficients(12 * DEG, { ...sail, luffDrag: 0 }, c);
    expect(working.cd).toBeCloseTo(c.cd, 12);
  });

  it('peaks at a believable lift coefficient for a soft sail, then stalls', () => {
    let peak = 0;
    let peakAt = 0;
    for (let deg = 0; deg <= 90; deg += 0.5) {
      foilCoefficients(deg * DEG, sail, c);
      if (c.cl > peak) [peak, peakAt] = [c.cl, deg];
    }
    expect(peak).toBeGreaterThan(0.9);
    expect(peak).toBeLessThan(1.6);
    expect(peakAt).toBeGreaterThan(12);
    expect(peakAt).toBeLessThan(40);
  });

  it('acts like a flat plate when square to the wind', () => {
    foilCoefficients(90 * DEG, sail, c);
    expect(Math.abs(c.cl)).toBeLessThan(0.01);
    expect(c.cd).toBeCloseTo(1.2 + sail.cd0, 2);
  });

  it('drives a boat forward when sheeted for a beam reach', () => {
    // Wind from the starboard beam: air moving to port (-y). Boom 45 degrees out to port.
    const f = foilForce(0, -6, 45 * DEG, 7, RHO_AIR, sail, { x: 0, y: 0, alpha: 0 });
    expect(f.x).toBeGreaterThan(50); // forward
    expect(f.y).toBeLessThan(0); // and pushed to leeward
  });
});

describe('hull resistance', () => {
  it('rises steeply approaching hull speed', () => {
    const at3 = hullResistance(dinghy, 3 * KNOT);
    const at5 = hullResistance(dinghy, 5 * KNOT);
    expect(at3).toBeGreaterThan(5);
    expect(at5 / at3).toBeGreaterThan(3.5); // much more than the (5/3)^2 = 2.8 of friction alone
  });

  it('interpolates and extends its lookup table', () => {
    const table: [number, number][] = [[0, 0], [1, 10], [2, 30]];
    expect(interpolateTable(table, 0.5)).toBeCloseTo(5);
    expect(interpolateTable(table, 1.5)).toBeCloseTo(20);
    expect(interpolateTable(table, 3)).toBeCloseTo(50);
    expect(interpolateTable(table, -1)).toBe(0);
  });
});

describe('dinghy behaviour', () => {
  it('reaches a steady, believable speed on a beam reach in 10 knots', () => {
    const s = createState(dinghy, 0, 0, 90 * DEG);
    const c = createControls(dinghy);
    c.sheet[0] = 0.5;
    const tel = createTelemetry(dinghy);
    const helm = new HeadingHold();
    const wind = vecFrom(10 * KNOT, 0);
    for (let i = 0; i < 6000; i++) {
      c.rudder = helm.update(s, 90 * DEG, DT);
      stepBoat(dinghy, s, c, wind, null, DT, tel);
    }
    expect(tel.speed / KNOT).toBeGreaterThan(3);
    expect(tel.speed / KNOT).toBeLessThan(6.5);
    expect(Math.abs(s.heel) / DEG).toBeLessThan(10);
  });

  it('left alone with the helm centred, rounds up towards the wind and slows', () => {
    const { s, tel } = run({ heading: 90 * DEG, windKn: 10, sheet: 0.5, seconds: 60, u: 3 });
    // Weather helm: the bow has swung north of east, towards the northerly wind.
    expect(wrapPi(s.heading - 90 * DEG)).toBeLessThan(-10 * DEG);
    expect(tel.speed / KNOT).toBeLessThan(3.5);
  });

  it('heels away from the wind and the crew hike to windward', () => {
    // Heading east with a northerly: wind on the port side, so heel to starboard.
    const { s } = run({ heading: 90 * DEG, windKn: 22, sheet: 0.25, seconds: 8, u: 2 });
    expect(s.heel).toBeGreaterThan(0);
    expect(s.crew).toBeGreaterThan(0.9);
    expect(s.boom[0]).toBeGreaterThan(0); // boom out to starboard, the leeward side
  });

  it('behaves as a mirror image on the other tack', () => {
    const port = run({ heading: 90 * DEG, windKn: 12, sheet: 0.4, seconds: 40 });
    const stbd = run({ heading: 270 * DEG, windKn: 12, sheet: 0.4, seconds: 40 });
    expect(stbd.tel.speed).toBeCloseTo(port.tel.speed, 6);
    expect(stbd.s.heel).toBeCloseTo(-port.s.heel, 6);
    expect(stbd.s.boom[0]).toBeCloseTo(-port.s.boom[0], 6);
  });

  it('stops when the wind dies: no energy from nowhere', () => {
    const { tel } = run({ heading: 0, windKn: 0, u: 3, seconds: 120 });
    expect(tel.speed).toBeLessThan(0.1);
  });

  it('cannot sail straight into the wind', () => {
    const { s, tel } = run({ heading: 0, windKn: 12, sheet: 0, u: 2, seconds: 60 });
    // Either stopped and blowing backwards, or fallen off the wind; never driving upwind.
    const madeGoodNorth = s.north;
    expect(madeGoodNorth).toBeLessThan(25);
    expect(tel.vmg / KNOT).toBeLessThan(0.5);
  });

  it('turns the way the rudder is put', () => {
    const right = run({ heading: 90 * DEG, windKn: 8, sheet: 0.5, rudder: 0.3, u: 2, seconds: 3 });
    const left = run({ heading: 90 * DEG, windKn: 8, sheet: 0.5, rudder: -0.3, u: 2, seconds: 3 });
    expect(wrapPi(right.s.heading - 90 * DEG)).toBeGreaterThan(5 * DEG);
    expect(wrapPi(left.s.heading - 90 * DEG)).toBeLessThan(-5 * DEG);
  });

  it('lets the sail stream out and loses drive when the sheet is let fly', () => {
    const { tel } = run({ heading: 60 * DEG, windKn: 12, sheet: 1, seconds: 20, u: 3 });
    expect(tel.luffing[0]).toBe(true);
    // (Not quite nothing: a flapping sail drags, and that drag is a small push downwind.)
    expect(Math.abs(tel.drive)).toBeLessThan(25);
  });

  it('gybes: the boom crosses when the wind crosses the stern', () => {
    const s = createState(dinghy, 0, 0, 170 * DEG); // running, wind just on the port quarter
    s.u = 2;
    const c = createControls(dinghy);
    c.sheet[0] = 1;
    const wind = vecFrom(10 * KNOT, 0);
    for (let i = 0; i < 500; i++) stepBoat(dinghy, s, c, wind, null, DT);
    expect(s.boom[0]).toBeGreaterThan(60 * DEG); // boom to starboard
    s.heading = 230 * DEG; // turn so the wind comes well round onto the starboard quarter
    for (let i = 0; i < 500; i++) stepBoat(dinghy, s, c, wind, null, DT);
    expect(s.boom[0]).toBeLessThan(-40 * DEG); // boom has come across to port
  });

  it('is never rolled past mast-in-the-water, even in a hurricane', () => {
    const { s, tel } = run({ heading: 90 * DEG, windKn: 80, sheet: 0, seconds: 30 });
    for (const v of [s.lat, s.lon, s.heading, s.u, s.v, s.r, s.heel, tel.speed]) expect(Number.isFinite(v)).toBe(true);
    expect(Math.abs(s.heel)).toBeLessThan(dinghy.stability.maxHeel + 12 * DEG);
  });

  it('is knocked flat by a squall with the sheet made fast, and comes back up when it passes', () => {
    const s = createState(dinghy, 0, 0, 90 * DEG);
    s.u = 2;
    const c = createControls(dinghy);
    c.sheet[0] = 0.3;
    const helm = new HeadingHold(dinghy);
    let worst = 0;
    // Held on a beam reach so it cannot escape by rounding up into the wind.
    const squall = vecFrom(45 * KNOT, 0);
    for (let i = 0; i < 1500; i++) {
      c.rudder = helm.update(s, 90 * DEG, DT);
      stepBoat(dinghy, s, c, squall, null, DT);
      worst = Math.max(worst, Math.abs(s.heel));
    }
    expect(worst / DEG).toBeGreaterThan(50); // well over on its side...
    expect(worst).toBeLessThan(dinghy.stability.maxHeel + 5 * DEG); // ...but not past mast-in-the-water
    const breeze = vecFrom(6 * KNOT, 0);
    for (let i = 0; i < 2000; i++) stepBoat(dinghy, s, c, breeze, null, DT);
    expect(Math.abs(s.heel) / DEG).toBeLessThan(8);
  });

  it('stands up to a fresh breeze when the sail is trimmed for it', () => {
    const r = steadyState(dinghy, 22 * KNOT, 90 * DEG);
    expect(Math.abs(r.heel) / DEG).toBeLessThan(15);
  });

  it('drifts with the current when there is no wind', () => {
    const s = createState(dinghy, 0, 0, 0);
    const c = createControls(dinghy);
    const tel = createTelemetry(dinghy);
    const current = vecToward(1, 90 * DEG);
    for (let i = 0; i < 2000; i++) stepBoat(dinghy, s, c, { east: 0, north: 0 }, current, DT, tel);
    expect(tel.sog).toBeGreaterThan(0.9);
    // Mostly east. Not exactly: being carried along makes a breeze of its own, and the boat sails on it a little.
    expect(tel.cog / DEG).toBeGreaterThan(65);
    expect(tel.cog / DEG).toBeLessThan(115);
    expect(s.east).toBeGreaterThan(18);
  });

  it('drifts downwind under bare poles', () => {
    const { s, tel } = run({ heading: 90 * DEG, windKn: 25, hoist: 0, seconds: 60 });
    expect(s.north).toBeLessThan(-5); // northerly wind pushes it south
    expect(tel.sog / KNOT).toBeLessThan(3.5);
  });
});

describe('stability', () => {
  it('has a righting arm that starts at the stated stiffness, peaks, and stays positive to a knockdown', () => {
    const st = dinghy.stability;
    expect(rightingArm(dinghy, 1 * DEG) / (1 * DEG)).toBeCloseTo(st.gm, 1);
    let peak = 0;
    let peakAt = 0;
    for (let deg = 1; deg <= 90; deg++) {
      const gz = rightingArm(dinghy, deg * DEG);
      expect(gz).toBeGreaterThan(0);
      if (gz > peak) [peak, peakAt] = [gz, deg];
    }
    expect(peak).toBeLessThanOrEqual(st.gzMax + st.gz90);
    expect(peakAt).toBeGreaterThan(15);
    expect(peakAt).toBeLessThan(50);
    expect(rightingArm(dinghy, 90 * DEG)).toBeCloseTo(st.gz90, 6);
    expect(rightingArm(dinghy, -30 * DEG)).toBeCloseTo(-rightingArm(dinghy, 30 * DEG), 12);
  });
});

describe('instruments', () => {
  it('reports true wind, apparent wind and boat speed that add up', () => {
    // Running dead before 20 knots: the apparent wind is the true wind less the boat's own speed.
    const s = createState(dinghy, 0, 0, 180 * DEG);
    s.u = 3;
    const c = createControls(dinghy);
    c.sheet[0] = 1;
    const tel = createTelemetry(dinghy);
    const helm = new HeadingHold(dinghy);
    const wind = vecFrom(20 * KNOT, 0);
    for (let i = 0; i < 4000; i++) {
      c.rudder = helm.update(s, 180 * DEG, DT);
      stepBoat(dinghy, s, c, wind, null, DT, tel);
    }
    expect(tel.sog / KNOT).toBeGreaterThan(4);
    expect(tel.tws / KNOT).toBeCloseTo(20, 6);
    expect(tel.aws).toBeCloseTo(tel.tws - tel.sog, 1);
    expect(Math.abs(tel.awa) / DEG).toBeGreaterThan(170);

    // On a beam reach the three form a right-angled triangle.
    const reach = createState(dinghy, 0, 0, 90 * DEG);
    reach.u = 2.3;
    stepBoat(dinghy, reach, createControls(dinghy), vecFrom(10 * KNOT, 0), null, DT, tel);
    expect(tel.aws).toBeCloseTo(Math.hypot(tel.tws, tel.sog), 1);
  });

  it('reports each force, and they sum to what moves the boat', () => {
    const { tel } = run({ heading: 90 * DEG, windKn: 12, sheet: 0.45, seconds: 30, u: 2 });
    const f = tel.forces;
    expect(f.sails[0].x).toBeCloseTo(tel.drive, 9);
    expect(f.sails[0].x).toBeGreaterThan(20); // driving forward
    expect(f.hull.x).toBeLessThan(-5); // drag holding it back
    // Sail pushes to leeward (starboard here); the board pushes back to windward.
    expect(f.sails[0].y).toBeGreaterThan(0);
    expect(f.keel.y).toBeLessThan(0);
    expect(f.sails[0].pz).toBeGreaterThan(1.5);
    expect(f.keel.pz).toBeLessThan(0);
  });
});

describe('loading', () => {
  it('makes a boat heavier and slower to get going, within its limits', () => {
    const light = withCargo(dinghy, -1000);
    const heavy = withCargo(dinghy, 1000);
    expect(light.mass).toBe(dinghy.mass + dinghy.cargo!.min);
    expect(heavy.mass).toBe(dinghy.mass + dinghy.cargo!.max);
    expect(heavy.hull.wettedArea).toBeGreaterThan(dinghy.hull.wettedArea);
    expect(withCargo(dinghy, 0)).toBe(dinghy);
    // In a light breeze the heavy boat is the slower one.
    expect(steadyState(heavy, 6 * KNOT, 90 * DEG).speed).toBeLessThan(steadyState(light, 6 * KNOT, 90 * DEG).speed - 0.05);
  });
});

describe('autopilot helpers', () => {
  it('holds a heading', () => {
    const s = createState(dinghy, 0, 0, 60 * DEG);
    s.u = 2;
    const c = createControls(dinghy);
    const helm = new HeadingHold();
    const wind = vecFrom(10 * KNOT, 0);
    for (let i = 0; i < 3000; i++) {
      if (i % 10 === 0) bestSheets(dinghy, s, wind, null, c.sheet);
      c.rudder = helm.update(s, 100 * DEG, DT);
      stepBoat(dinghy, s, c, wind, null, DT);
    }
    expect(Math.abs(wrapPi(s.heading - 100 * DEG)) / DEG).toBeLessThan(0.5);
  });

  it('trims in when close-hauled and eases right out on a run', () => {
    const close = steadyState(dinghy, 10 * KNOT, 50 * DEG);
    const run_ = steadyState(dinghy, 10 * KNOT, 175 * DEG);
    expect(close.sheet[0]).toBeLessThan(0.25);
    expect(run_.sheet[0]).toBeGreaterThan(0.85);
  });

  it('makes ground to windward', () => {
    const r = steadyState(dinghy, 10 * KNOT, 48 * DEG);
    expect(r.onCourse).toBe(true);
    expect(r.vmg / KNOT).toBeGreaterThan(1.5);
    expect(r.leeway / DEG).toBeGreaterThan(1);
    expect(r.leeway / DEG).toBeLessThan(10);
  });
});

describe('anchoring', () => {
  const RODE = 15;
  const fromAnchor = (world: World) => geodesicInverse(world.state, world.anchor!).distance;

  it('brings a moving boat up short and holds it, lying head to wind', () => {
    const env = new ManualEnvironment().setWind(20 * KNOT, 0);
    const world = new World(env, { lat: 35 * DEG, lon: -40 * DEG, heading: 90 * DEG, time: 0 });
    world.state.u = 2.5;
    world.controls.sheet[0] = 1;
    world.dropAnchor(RODE);
    let furthest = 0;
    let hardestPull = 0;
    for (let i = 0; i < 300; i++) {
      world.advance(1);
      furthest = Math.max(furthest, fromAnchor(world));
      const pull = world.telemetry.forces.anchor;
      hardestPull = Math.max(hardestPull, Math.hypot(pull.x, pull.y));
    }
    // Never further than the line, the half-length of the boat, and a little stretch.
    expect(furthest).toBeLessThan(RODE + 0.5 * dinghy.hull.lwl + 1.5);
    expect(fromAnchor(world)).toBeGreaterThan(RODE - 1); // lying back on a tight line
    expect(world.telemetry.sog).toBeLessThan(0.6);
    // The bow points up into the northerly wind, give or take the yawing every anchored boat does.
    expect(Math.abs(wrapPi(world.state.heading)) / DEG).toBeLessThan(35);
    // The line snatches tight and falls slack by turns, so look at the hardest pull rather than the last.
    expect(hardestPull).toBeGreaterThan(10);
  });

  it('holds against a current, and lets the boat go when weighed', () => {
    const env = new ManualEnvironment().setWind(0, 0).setCurrent(1.5, 90 * DEG);
    const world = new World(env, { lat: -20 * DEG, lon: 170 * DEG, heading: 0, time: 0 });
    world.controls.hoist[0] = 0;
    world.dropAnchor(RODE);
    for (let i = 0; i < 240; i++) world.advance(1);
    expect(fromAnchor(world)).toBeLessThan(RODE + 0.5 * dinghy.hull.lwl + 1.5);
    expect(world.telemetry.sog).toBeLessThan(0.2);
    const anchor = { ...world.anchor! };
    world.weighAnchor();
    for (let i = 0; i < 120; i++) world.advance(1);
    expect(geodesicInverse(world.state, anchor).distance).toBeGreaterThan(100);
  });
});

describe('World', () => {
  it('moves the boat over the globe at the speed the log shows', () => {
    const env = new ManualEnvironment().setWind(10 * KNOT, 0);
    const world = new World(env, { lat: 35 * DEG, lon: -40 * DEG, heading: 90 * DEG, time: 0 });
    const start = { lat: world.state.lat, lon: world.state.lon };
    let steps = 0;
    for (let i = 0; i < 120; i++) steps += world.advance(1);
    expect(Math.abs(steps - 120 / PHYSICS_DT)).toBeLessThanOrEqual(1);
    expect(world.time).toBeCloseTo(120_000, 0);
    const moved = geodesicInverse(start, world.state).distance;
    expect(moved).toBeGreaterThan(50);
    // Distance over the globe matches distance summed in the local frame.
    expect(moved).toBeCloseTo(Math.hypot(world.state.east, world.state.north), 0);
  });

  it('gives the same result whatever the frame rate', () => {
    const make = () => new World(new ManualEnvironment().setWind(12 * KNOT, 20 * DEG), { heading: 100 * DEG, time: 0 });
    const a = make();
    const b = make();
    for (let i = 0; i < 600; i++) a.advance(1 / 60);
    for (let i = 0; i < 100; i++) b.advance(1 / 10);
    expect(b.state.lat).toBeCloseTo(a.state.lat, 12);
    expect(b.state.heading).toBeCloseTo(a.state.heading, 9);
    expect(b.state.u).toBeCloseTo(a.state.u, 9);
  });
});
