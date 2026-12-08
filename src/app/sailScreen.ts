/**
 * The sailing screen: runs the simulation, draws it, and turns keyboard and
 * on-screen controls into helm and sheet movements.
 */

import type { LandTiles } from '../data/landTiles';
import { DAILY_CAP, DAILY_LIMIT, DataLimitError, clockTime } from '../data/budget';
import { windClimate } from '../data/windClimate';
import { MOST_DAYS_AT_ONCE, OpenMeteoView, type OpenMeteoEnvironment } from '../data/openMeteo';
import { LAND_VIEW_RADIUS } from '../render/landMesh';
import { SailScene } from '../render/sailScene';
import { Autopilot, bestSheets } from '../sim/boat/autopilot';
import { BOATS, boatByName } from '../sim/boat/boats';
import { REEF_STEPS, SailHandler, reefsIn } from '../sim/boat/sailHandling';
import { DEFAULT_ROWING_RULES, withCargo, type BoatSpec, type OarSpec } from '../sim/boat/types';
import { ClimateEnvironment, FallbackEnvironment } from '../sim/env/climate';
import { GustyEnvironment } from '../sim/env/gusts';
import { ManualEnvironment } from '../sim/env/manual';
import { EARTH_MEAN_RADIUS } from '../sim/geo/geodesy';
import { RouteNavigator, arrivalRadiusFor, type Waypoint } from '../sim/route';
import { fromDir, speedOf } from '../sim/env/types';
import { advanceTowards } from '../sim/catchUp';
import { DAY_MS, DEG, HOUR_MS, KNOT, NAUTICAL_MILE, clamp, wrapTau } from '../sim/units';
import { World } from '../sim/world';
import { el } from '../ui/conditionsPanel';
import { formatBearing, formatUtc } from '../ui/format';
import { Hud, strokeName, type ConditionsMode } from '../ui/hud';
import { Input } from './input';
import { loadVoyage, saveVoyage, type SavedVoyage } from './persistence';

/** Where a new session starts if no place was picked on the map: mid North Atlantic. */
const DEFAULT_START = { lat: 35 * DEG, lon: -40 * DEG };
/** East: a beam reach in the northerly wind a session starts with. */
const START_HEADING = 90 * DEG;
/** A new session starts with a little way on, as if just pushed off, m/s. */
const START_SPEED = 1.5;
/** How fast the keyboard moves the helm and sheet, in full travels per second. */
const HELM_RATE = 1.4;
const HELM_RETURN_RATE = 2.2;
/** Below this boat speed (m/s) the keys can use the rudder's full travel. */
const HELM_FULL_SPEED = 2.5;
const SHEET_RATE = 0.45;
/** How fast the held heading changes while A or D is pressed, radians per second. */
const HEADING_ADJUST_RATE = 12 * DEG;
/** How often to check that live data is loaded around the boat, ms. */
const LIVE_CHECK_INTERVAL = 4000;
/**
 * How far apart the points are at which the boat's weather is read, by how
 * fast the boat is covering the map: [a pace, the spacing in degrees above that pace].
 * The pace is world size times time speed: 1 for a boat on the full-size
 * globe in real time. See `SailScreen.dataSpacing`.
 */
const PACE_SPACINGS: [number, number][] = [[4, 0.5], [20, 1], [100, 2], [400, 5], [2000, 10], [10_000, 15]];
/** How often to check that the land map is loaded around the boat, ms. */
const LAND_CHECK_INTERVAL = 1500;
/** Fine shoreline detail is loaded when land is within this distance, metres. */
const LAND_RADIUS = 2500;
/** How fast the crew can swing the bow round by hand when aground, radians per second. */
const PUSH_OFF_RATE = 30 * DEG;
/** A live voyage this far behind the real clock (ms) is fast-forwarded to catch up. */
const CATCH_UP_THRESHOLD = 5000;
/** Real milliseconds per frame spent fast-forwarding, leaving the rest for drawing. */
const CATCH_UP_FRAME_BUDGET = 12;
/** Only mention catching up on screen if the time away was longer than this, ms. */
const CATCH_UP_ANNOUNCE = 60_000;
/** After a failed download, wait this long before trying again, ms. */
const RETRY_DELAY = 5000;
/** How often the voyage is saved, ms. */
const SAVE_INTERVAL = 3000;
/** How fast a sail goes up or comes down, as a fraction of the whole sail per second. */
const HOIST_RATE = 0.3;
/** With land this close (m) the boat ties up to it instead of anchoring, on this much line (m). */
const MOOR_DISTANCE = 40;
const MOORING_LINE = 6;
/** Anchor line let out: this many boat lengths, and never less than this many metres. */
const ANCHOR_SCOPE = 4;
const ANCHOR_MIN_RODE = 15;
/** The rates of rowing the keys step through, given the steady rate (all as shares of a sprint): oars in, easy, steady, hard, flat out. */
const strokes = (oars: OarSpec): number[] => {
  const steady = oars.steadyPower / oars.sprintPower;
  return [0, 0.6 * steady, steady, steady + 0.45 * (1 - steady), 1];
};
/** Unless "mast takes its real time" is switched on, the mast goes up or down in this long, seconds. */
const QUICK_MAST = 15;
/** How long a one-off message stays on screen, ms. */
const NOTICE_TIME = 7000;
/** The track drawn on the map gets a new point every this many metres to begin with... */
const TRACK_SPACING = 300;
/** ...and is thinned out, doubling that spacing, whenever it grows past this many points. */
const TRACK_LIMIT = 3000;

export class SailScreen {
  readonly element: HTMLElement;
  readonly world: World;

  private readonly scene: SailScene;
  private readonly hud: Hud;
  private readonly input = new Input();
  private readonly manualEnv = new ManualEnvironment().setWind(10 * KNOT, 0);
  // The boat feels each source of conditions through a layer that adds gusts and shifts.
  private readonly manualGusty = new GustyEnvironment(this.manualEnv);
  private readonly liveGusty: GustyEnvironment;
  /** The wind typical of the place and season: a wind source in its own right, and what real weather falls back on when no more can be had. */
  private readonly typicalGusty = new GustyEnvironment(new ClimateEnvironment(windClimate()));
  /** The real weather, with the typical wind standing in wherever there is none once the allowance of data is spent. */
  private readonly liveOrTypical: FallbackEnvironment;
  /** The real weather as the boat is given it: read at points spaced to suit how fast the boat is covering the map (`dataSpacing`). */
  private readonly boatData: OpenMeteoView;
  /** Set while the allowance of free weather data is used up: when it is worth asking again (ms, as `Date.now`). */
  private dataOut: { until: number } | null = null;
  /** The share of the allowance at which a warning was last given, so each is given once. */
  private warnedAt = 0;
  /** The line saying how much data has been used, and when (performance.now) it was last worked out. */
  private dataUseLine = '';
  private dataUseAt = -Infinity;
  /** The boat as designed; `world.spec` is this boat as presently loaded. */
  private baseSpec: BoatSpec;
  /** Extra weight aboard, kg. */
  private cargoKg = 0;
  /** How many times smaller than the real one the globe being sailed on is. */
  private scale = 1;
  private crew: Autopilot;
  /** The hands who decide how much sail to carry, when that is left to them. */
  private sailCrew: SailHandler;
  private autoSails = true;
  /** The last thing the sail crew said they did, so each change is announced once. */
  private crewSaid = '';
  private readonly sailing = { twa: 0, awa: 0, aws: 0, helmOverloaded: false };
  private readonly navigator: RouteNavigator;
  /** While true nothing moves and no time passes for the boat. */
  private paused = false;
  /** True if the "anchor" is a line made fast to the shore. */
  private ashore = false;
  /** How much of each sail is wanted set: 1 all of it, less when reefed, 0 lowered. The sails follow at the speed a crew can haul. */
  private hoistTarget: number[] = [];
  /** Whether the mast is wanted up (1) or down (0), on a boat whose mast lowers. It follows at the speed the crew can manage. */
  private mastTarget = 1;
  /** Which sail the sheet keys work, or null for all of them. */
  private selectedSail: number | null = null;
  /** What is drawn in the sailing view. */
  private view = { dayNight: true, wind: true, forces: false, menuHidden: false };
  /** A one-off message and when (performance.now) it expires. */
  private notice = { text: '', until: 0 };
  /** True while the autopilot is sailing the planned route. */
  private following = false;
  private sinceNavigation = Infinity;
  private routeDone = false;
  /** Where the boat has been: [longitude, latitude] in degrees, oldest first. */
  private trackPoints: [number, number][] = [];
  private trackSpacing = TRACK_SPACING;
  /** False while another screen is in front: the voyage carries on, but nothing is drawn. */
  private visible = false;

  private mode: ConditionsMode = 'manual';
  /** Simulated seconds the voyage's clock is owed but has not yet been sailed, when time is running fast. */
  private owed = 0;
  // A new session starts with the computer steering and trimming, so the
  // boat is already sailing well. Press H or T (or just steer) to take over.
  private autoTrim = true;
  private heldHeading: number | null = START_HEADING;
  private timeScale = 1;
  private running = false;
  private lastFrame = 0;
  private trimTimer = 0;
  private lastLiveCheck = 0;
  private lastLandCheck = -Infinity;
  private liveError = '';
  /** Set when the boat has just been placed and should be turned onto a reach once the wind is known. */
  private awaitingWind = false;
  /** While catching up: how far behind the voyage was when it began, ms. Zero otherwise. */
  private catchUpAway = 0;
  private dataRequest: Promise<void> | null = null;
  private nextDataAttempt = 0;
  private lastSave = 0;
  private lastLayout = 0;
  /** True once this screen has been opened, so an untouched default boat is never saved as a voyage. */
  private everShown = false;
  /** True if a saved voyage was found and restored at start-up. */
  readonly resumed: boolean;

  constructor(
    private readonly liveEnv: OpenMeteoEnvironment,
    private readonly land: LandTiles,
  ) {
    this.element = el('div', 'screen sail-screen');
    const canvas = el('canvas', 'sail-canvas');
    this.element.append(canvas);

    const saved = loadVoyage(BOATS);
    this.baseSpec = (saved && boatByName(saved.boat)) || BOATS[0];
    this.cargoKg = saved?.cargo ?? 0;

    // Start on a beam reach: wind from the north, boat heading east.
    this.boatData = new OpenMeteoView(liveEnv);
    this.liveOrTypical = new FallbackEnvironment(this.boatData, new ClimateEnvironment(windClimate()));
    this.liveGusty = new GustyEnvironment(this.liveOrTypical);
    this.world = new World(this.manualGusty, { ...DEFAULT_START, heading: START_HEADING, spec: withCargo(this.baseSpec, this.cargoKg) });
    this.world.state.u = START_SPEED;
    this.world.pilot = (world, dt) => this.pilot(world, dt);
    this.crew = new Autopilot(this.world.spec);
    this.sailCrew = new SailHandler(this.world.spec);
    this.navigator = new RouteNavigator(this.world.spec.pointing);

    this.world.land = land;
    this.scene = new SailScene(canvas);
    this.scene.setLand(land);

    this.hud = new Hud({
      onAutoTrim: (on) => (this.autoTrim = on),
      onAutoSails: (on) => this.setAutoSails(on),
      onSheet: (sail, value) => this.setSheet(sail, value),
      onReef: (sail, more) => this.reef(sail, more),
      onMenu: (hidden) => this.setView({ menuHidden: hidden }),
      onOars: (effort) => this.setOars(effort),
      onRowStep: (step) => this.row(step),
      onMast: (up) => this.setMast(up),
      onRowingRule: (rule, on) => {
        this.world.rowing[rule] = on;
        this.save();
      },
      onHoldHeading: (on) => this.setHold(on),
      onCamera: () => this.scene.toggleCamera(),
      onReset: () => this.reset(),
      onTimeScale: (scale) => (this.timeScale = scale),
      onConditions: (mode) => this.setMode(mode),
      onHistoryStart: (time) => this.startHistory(time),
      onManualWind: (speedKn, fromDeg) => this.manualEnv.setWind(speedKn * KNOT, fromDeg * DEG),
      onGusts: (on) => (this.manualGusty.strength = this.liveGusty.strength = this.typicalGusty.strength = on ? 1 : 0),
      onWaves: (on) => (this.world.wavesEnabled = on),
      onSkipCatchUp: () => this.skipCatchUp(),
      onFollowRoute: (on) => this.setFollowing(on),
      onCentreView: () => this.scene.centreView(),
      onPause: (on) => this.setPaused(on),
      onAnchor: (down) => this.setAnchor(down),
      onHoist: (sail, up) => this.setHoist(sail, up),
      onSelectSail: (sail) => (this.selectedSail = sail),
      onBoat: (name) => this.changeBoat(name),
      onWorldScale: (scale) => this.setWorldScale(scale),
      onCargo: (kg) => this.setCargo(kg),
      onDayNight: (on) => this.setView({ dayNight: on }),
      onShowWind: (on) => this.setView({ wind: on }),
      onShowForces: (on) => this.setView({ forces: on }),
    });
    this.element.append(this.hud.element);
    this.adoptBoat();

    this.input.on('t', () => (this.autoTrim = !this.autoTrim));
    this.input.on('g', () => this.setAutoSails(!this.autoSails));
    this.input.on('m', () => this.setView({ menuHidden: !this.view.menuHidden }));
    this.input.on('o', () => this.row(1));
    this.input.on('i', () => this.row(-1));
    this.input.on('y', () => this.setMast(this.mastTarget < 0.5));
    this.input.on(',', () => this.reef(this.selectedSail, false));
    this.input.on('.', () => this.reef(this.selectedSail, true));
    this.input.on('h', () => this.setHold(this.heldHeading === null));
    this.input.on('f', () => this.setFollowing(!this.following));
    this.input.on('c', () => this.scene.toggleCamera());
    this.input.on('b', () => this.scene.centreView());
    this.input.on('r', () => this.reset());
    this.input.on('p', () => this.setPaused(!this.paused));
    this.input.on('x', () => this.setAnchor(this.world.anchor === null));
    this.input.on('l', () => this.setHoist(null, !this.workingSailsUp));
    this.input.on('k', () => this.toggleSpinnaker());
    this.input.on('v', () => this.setView({ forces: !this.view.forces }));
    this.input.on('0', () => (this.selectedSail = null));
    for (let i = 0; i < 6; i++) {
      this.input.on(String(i + 1), () => {
        if (i < this.world.spec.sails.length && this.world.spec.sails.length > 1) this.selectedSail = i;
      });
    }
    this.input.enabled = false;

    new ResizeObserver(() => this.scene.resize()).observe(canvas);
    canvas.addEventListener('dblclick', () => this.scene.centreView());

    this.resumed = saved !== null;
    if (saved) this.restore(saved);
    // Save on the way out, so the time away can be sailed through on return.
    window.addEventListener('pagehide', () => this.save());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.save();
    });
  }

  /** Bring to the front. The voyage starts running the first time this is called, and then never stops. */
  show(): void {
    this.everShown = true;
    this.visible = true;
    this.input.enabled = true;
    this.scene.resize();
    if (!this.running) {
      this.running = true;
      this.lastFrame = performance.now();
      requestAnimationFrame((t) => this.frame(t));
    }
  }

  /** Another screen is coming to the front. The boat sails on under whatever autopilot is set. */
  hide(): void {
    this.visible = false;
    this.input.enabled = false;
    this.save();
  }

  // ---- What the map screen needs to know and do ----

  /** The boat's position and heading (radians), or null if no voyage has begun. */
  get boat(): { lat: number; lon: number; heading: number } | null {
    return this.everShown ? this.world.state : null;
  }

  get route(): Waypoint[] {
    return this.navigator.waypoints;
  }

  /** Index of the waypoint the boat is heading for. */
  get nextWaypoint(): number {
    return this.navigator.next;
  }

  get track(): [number, number][] {
    return this.trackPoints;
  }

  /** How near a waypoint the boat must come for it to count as reached, in metres on the real globe. */
  get arrivalRadius(): number {
    return this.navigator.arrivalRadius * this.scale;
  }

  /** How many times smaller than the real one the globe being sailed on is. */
  get worldScale(): number {
    return this.scale;
  }

  /** The voyage's own clock (ms), if it is sailing in the past; null if its time is simply now. */
  get clock(): number | null {
    return this.mode === 'history' ? this.world.time : null;
  }

  /** Where the anchor lies (radians), or null if it is up. */
  get anchor(): { lat: number; lon: number } | null {
    return this.world.anchor;
  }

  // ---- The boat itself ----

  /** Everything that has to be rebuilt when the boat being sailed changes. */
  private adoptBoat(): void {
    const spec = this.world.spec;
    this.crew = new Autopilot(spec);
    this.sailCrew = new SailHandler(spec);
    this.crewSaid = '';
    this.navigator.pointing = spec.pointing;
    this.navigator.arrivalRadius = arrivalRadiusFor(spec.hull.lwl);
    // A ship that wears loses ground every time it goes about: long legs, and not often. A square
    // sail that is tacked takes minutes over it too, and loses its way each time.
    const squareRigged = spec.sails.some((sail) => sail.square);
    this.navigator.tackCorridor = (spec.wears ? 35 : squareRigged ? 25 : 12) * DEG;
    this.navigator.minTackInterval = spec.wears ? 1200 : squareRigged ? 600 : 90;
    this.scene.setBoat(spec);
    this.hoistTarget = [...this.world.controls.hoist];
    this.mastTarget = this.world.controls.mast < 0.5 ? 0 : 1;
    this.selectedSail = null;
    this.hud.setBoat(this.baseSpec, BOATS, this.cargoKg);
  }

  /** Step off one boat and onto another, in the same place. */
  private changeBoat(name: string): void {
    const spec = boatByName(name);
    if (!spec || spec === this.baseSpec) return;
    this.baseSpec = spec;
    this.cargoKg = 0;
    this.world.setBoat(spec);
    this.world.weighAnchor();
    this.ashore = false;
    this.adoptBoat();
    this.autoTrim = true;
    this.autoSails = true;
    this.setHold(true);
    this.save();
  }

  /**
   * Sail on a smaller (or the full-size) globe. The boat stays where it is;
   * from now on each metre it sails carries it `scale` metres over the map.
   */
  private setWorldScale(scale: number): void {
    this.scale = Math.max(1, scale);
    this.world.setScale(this.scale);
    this.manualGusty.worldScale = this.liveGusty.worldScale = this.typicalGusty.worldScale = this.scale;
    this.navigator.scale = this.scale;
    this.land.setScale(this.scale);
    // The land in view is now a different stretch of coast: fetch it straight away.
    this.lastLandCheck = -Infinity;
    this.sinceNavigation = Infinity;
    this.save();
  }

  private setCargo(kg: number): void {
    this.cargoKg = kg;
    this.world.setBoat(withCargo(this.baseSpec, kg), true);
  }

  private setView(change: Partial<typeof this.view>): void {
    Object.assign(this.view, change);
    this.scene.setView(this.view);
  }

  private say(text: string): void {
    this.notice = { text, until: performance.now() + NOTICE_TIME };
  }

  // ---- Sails up and down, anchor, pause ----

  /** True if any of the everyday sails (not a spinnaker) is up or on its way up. */
  private get workingSailsUp(): boolean {
    return this.world.spec.sails.some((sail, i) => !sail.downwind && this.hoistTarget[i] > 0.05);
  }

  /**
   * Hand the choice of sails to the crew, or take it back. They carry on
   * from whatever is set now: a reef tied in by hand stays in until they
   * judge it can come out.
   */
  private setAutoSails(on: boolean): void {
    this.autoSails = on;
    if (!on) return;
    const sails = this.world.spec.sails;
    // The deepest reef in any working sail says which of their sail plans is nearest to what is set.
    let least = 1;
    sails.forEach((sail, i) => {
      if (!sail.downwind && this.hoistTarget[i] > 0.05) least = Math.min(least, this.hoistTarget[i]);
    });
    let level = 0;
    while (level < REEF_STEPS.length - 1 && REEF_STEPS[level] > least + 0.05) level++;
    this.sailCrew.reset(Math.min(level, this.sailCrew.levels - 1), sails.some((sail, i) => sail.downwind && this.hoistTarget[i] > 0.5));
    this.crewSaid = '';
    // Sails lowered altogether are hoisted: asking the crew to handle the sails means wanting some up.
    if (!this.workingSailsUp) this.say('The crew are hoisting sail.');
  }

  /**
   * Hoist or lower a sail. With `sail` null: lower everything, or hoist the
   * working sails (a spinnaker is only ever set on purpose).
   * @param byHand false when the program is doing it (starting a new voyage), so the crew keep charge of the sails
   */
  private setHoist(sail: number | null, up: boolean, byHand = true): void {
    if (up && this.mastTarget < 0.5) {
      if (byHand) this.say('The mast is down: raise it (Y) before setting sail.');
      return;
    }
    if (byHand) this.autoSails = false;
    const sails = this.world.spec.sails;
    for (let i = 0; i < sails.length; i++) {
      if (sail === null ? !up || !sails[i].downwind : i === sail) this.hoistTarget[i] = up ? 1 : 0;
    }
  }

  /**
   * Reef, or shake a reef out. With `sail` null it is every working sail
   * that is up. Doing this by hand takes the sails back from the crew.
   * @param more true for more sail (shake out), false for less (reef)
   */
  private reef(sail: number | null, more: boolean): void {
    this.autoSails = false;
    const sails = this.world.spec.sails;
    let changed = '';
    let reefable = false;
    for (let i = 0; i < sails.length; i++) {
      const reefs = reefsIn(sails[i]);
      if (reefs === 0 || (sail !== null && sail !== i) || this.hoistTarget[i] <= 0.05) continue;
      reefable = true;
      // The step nearest to what is set now, then one along.
      let step = 0;
      for (let k = 1; k <= reefs; k++) {
        if (Math.abs(REEF_STEPS[k] - this.hoistTarget[i]) < Math.abs(REEF_STEPS[step] - this.hoistTarget[i])) step = k;
      }
      const next = clamp(step + (more ? -1 : 1), 0, reefs);
      if (next === step) continue;
      this.hoistTarget[i] = REEF_STEPS[next];
      changed = next === 0 ? 'Reefs shaken out.' : `${more ? 'Shaking out' : 'Reefing'}: ${next} reef${next === 1 ? '' : 's'} in.`;
    }
    if (changed) this.say(changed);
    else if (!reefable && !more) this.say('This sail has no reefs: all you can do in a blow is ease the sheet (W) or lower it (L).');
  }

  // ---- Oars and the mast ----

  /** Row a step harder or easier: oars in, easy, steady, hard, flat out. */
  private row(step: 1 | -1): void {
    const oars = this.world.spec.oars;
    if (!oars) return;
    const levels = strokes(oars);
    const now = this.world.controls.oars;
    // The step nearest to the present rate, then one along.
    let nearest = 0;
    for (let k = 1; k < levels.length; k++) if (Math.abs(levels[k] - now) < Math.abs(levels[nearest] - now)) nearest = k;
    this.setOars(levels[clamp(nearest + step, 0, levels.length - 1)]);
  }

  /** Set how hard the crew row: 0 oars in, 1 flat out. */
  private setOars(effort: number): void {
    const oars = this.world.spec.oars;
    if (!oars) return;
    const before = this.world.controls.oars;
    this.world.controls.oars = clamp(effort, 0, 1);
    this.routeDone = false;
    const steady = oars.steadyPower / oars.sprintPower;
    const sailSet = this.world.controls.hoist.some((share) => share > 0.05);
    if (this.world.controls.oars > 0 && sailSet && this.world.rowing.notUnderSail) {
      this.say('The oars cannot be worked with the sail set: lower it (L) and they will row.');
    } else if (strokeName(before, steady) !== strokeName(this.world.controls.oars, steady)) {
      const name = strokeName(this.world.controls.oars, steady);
      const note: Record<string, string> = {
        'Oars in': 'Oars in.',
        Easy: 'Rowing easy: a stroke they could keep up all day and still have breath to talk.',
        Steady: 'Rowing a steady stroke: the most they can keep up for hours.',
        Hard: 'Rowing hard: faster, but they cannot keep it up for long.',
        Sprint: 'Rowing flat out! A few minutes of this and they are spent.',
      };
      this.say(note[name] ?? name);
    }
  }

  /**
   * Take the mast down, or put it back up. A longship's mast is not fixed:
   * the crew can unstep it and lay it along the deck, sail and all, which
   * leaves far less for a headwind to push against while they row.
   */
  private setMast(up: boolean): void {
    if (!this.world.spec.loweringMast || up === this.mastTarget > 0.5) return;
    const minutes = Math.round(this.mastTime / 60);
    const how = this.world.rowing.slowMast ? ` It takes about ${minutes} minutes, as it did on the real ship ("Mast takes its real time" in the settings).` : '';
    // Whatever was being rowed towards or sailed for, this is a new start.
    this.routeDone = false;
    if (up) {
      this.mastTarget = 1;
      this.say(`Raising the mast.${how} Hoist the sail (L) once it is standing.`);
    } else {
      // The sail comes down first.
      this.setHoist(null, false);
      this.mastTarget = 0;
      this.say(`Lowering the sail and the mast.${how}`);
    }
    this.save();
  }

  /** How long the mast takes to go up or down just now, seconds. */
  private get mastTime(): number {
    const real = this.world.spec.loweringMast?.time ?? QUICK_MAST;
    return this.world.rowing.slowMast ? real : Math.min(real, QUICK_MAST);
  }

  /** Set one sail's sheet directly (dragging its bar). Taking a sheet in hand ends auto-trim. */
  private setSheet(sail: number, value: number): void {
    if (sail < 0 || sail >= this.world.controls.sheet.length) return;
    this.autoTrim = false;
    this.world.controls.sheet[sail] = clamp(value, 0, 1);
  }

  /**
   * Set the spinnaker, or take it in. The headsail comes down as it goes up
   * (it would only hang in the spinnaker's wind shadow) and goes back up after.
   */
  private toggleSpinnaker(): void {
    const sails = this.world.spec.sails;
    const i = sails.findIndex((sail) => sail.downwind);
    if (i < 0) return;
    this.autoSails = false;
    if (this.hoistTarget[i] > 0.5) {
      this.dropSpinnaker();
      return;
    }
    sails.forEach((sail, k) => {
      if (sail.downwind) this.hoistTarget[k] = 1;
      else if (sail.blanketed) this.hoistTarget[k] = 0;
    });
  }

  /**
   * Drop the anchor, or tie up to the shore if it is close by, or get under
   * way again. Parking the boat also lets the sheets fly and stands the
   * autopilot down, so it stops rather than sailing round its anchor.
   */
  private setAnchor(down: boolean): void {
    if (!down) {
      if (this.world.anchor) this.say(this.ashore ? 'Cast off.' : 'Anchor up.');
      this.world.weighAnchor();
      this.ashore = false;
      return;
    }
    this.ashore = this.world.aground || this.world.landWithin(MOOR_DISTANCE);
    const rode = this.ashore ? MOORING_LINE : Math.max(ANCHOR_MIN_RODE, ANCHOR_SCOPE * this.world.spec.hull.lwl);
    this.world.dropAnchor(rode);
    this.following = false;
    this.heldHeading = null;
    this.autoTrim = false;
    this.routeDone = false;
    this.world.controls.sheet.fill(1);
    this.world.controls.back.fill(0);
    this.world.controls.oars = 0;
    this.say(this.ashore ? `Made fast to the shore on ${rode} m of line.` : `Anchor down with ${Math.round(rode)} m of line.`);
    this.save();
  }

  /**
   * Stop the clock, or start it again. A paused voyage is not sailed through
   * afterwards: the boat stays where it was, and a live voyage simply picks
   * up the wind and sea of the moment it resumes.
   */
  private setPaused(on: boolean): void {
    if (on === this.paused) return;
    this.paused = on;
    if (!on) {
      this.lastFrame = performance.now();
      if (this.mode === 'live') {
        this.world.time = Date.now();
        this.catchUpAway = 0;
        this.lastLiveCheck = 0;
        // If the wind for this moment is not downloaded yet, forget the old wind rather than sail on in it.
        const s = this.world.state;
        if (!this.boatData.isLoaded(s.lat, s.lon, this.world.time)) this.world.setEnvironment(this.liveGusty);
      }
    }
    this.save();
  }

  /** Replace the planned route. Following carries on if there is still somewhere to go. */
  setRoute(waypoints: Waypoint[]): void {
    // Waypoints already reached stay reached, so adding one more does not send the boat back to the first.
    this.navigator.setRoute(waypoints, Math.min(this.navigator.next, waypoints.length));
    this.routeDone = false;
    if (waypoints.length === 0) this.following = false;
    this.sinceNavigation = Infinity;
    this.save();
  }

  /** Hand the boat to the navigator, or take it back. */
  private setFollowing(on: boolean): void {
    if (on && this.navigator.finished) return;
    this.following = on;
    this.routeDone = false;
    if (on) {
      this.autoTrim = true;
      if (this.heldHeading === null) this.heldHeading = this.world.state.heading;
      this.crew.reset();
      this.sinceNavigation = Infinity;
    }
  }

  /** Last waypoint reached: let the sail fly so the boat stops, and wait for the sailor. */
  private arrive(): void {
    this.following = false;
    this.routeDone = true;
    this.heldHeading = null;
    this.autoTrim = false;
    this.world.controls.sheet.fill(1);
    this.world.controls.back.fill(0);
    this.world.controls.oars = 0;
  }

  private recordTrack(): void {
    const s = this.world.state;
    const last = this.trackPoints[this.trackPoints.length - 1];
    const lonDeg = s.lon / DEG;
    const latDeg = s.lat / DEG;
    if (last) {
      const east = wrapDeg(lonDeg - last[0]) * DEG * Math.cos(s.lat) * EARTH_MEAN_RADIUS;
      const north = (latDeg - last[1]) * DEG * EARTH_MEAN_RADIUS;
      if (Math.hypot(east, north) < this.trackSpacing) return;
    }
    this.trackPoints.push([lonDeg, latDeg]);
    if (this.trackPoints.length > TRACK_LIMIT) {
      this.trackPoints = this.trackPoints.filter((_, i) => i % 2 === 0);
      this.trackSpacing *= 2;
    }
  }

  private save(): void {
    if (!this.everShown) return;
    const { state, controls } = this.world;
    saveVoyage({
      version: 1,
      savedAt: Date.now(),
      time: this.world.time,
      mode: this.mode,
      manualWind: this.hud.manualWind,
      boat: this.baseSpec.name,
      state: { ...state, boom: [...state.boom] },
      // Sails part-way up or down are saved as where they were going.
      controls: { rudder: controls.rudder, sheet: [...controls.sheet], hoist: [...this.hoistTarget], back: controls.back.map(() => 0), oars: controls.oars, mast: this.mastTarget },
      rowing: { ...this.world.rowing },
      autoTrim: this.autoTrim,
      autoSails: this.autoSails,
      heldHeading: this.heldHeading,
      gusts: this.liveGusty.strength > 0,
      waves: this.world.wavesEnabled,
      route: this.navigator.waypoints,
      nextWaypoint: this.navigator.next,
      following: this.following,
      track: this.trackPoints,
      trackSpacing: this.trackSpacing,
      paused: this.paused,
      anchor: this.world.anchor ? { ...this.world.anchor, ashore: this.ashore } : null,
      cargo: this.cargoKg,
      worldScale: this.scale,
      timeScale: this.timeScale,
      view: { ...this.view },
    });
  }

  private restore(saved: SavedVoyage): void {
    Object.assign(this.world.state, saved.state, { boom: [...saved.state.boom] });
    Object.assign(this.world.controls, { rudder: saved.controls.rudder, sheet: [...saved.controls.sheet], hoist: [...saved.controls.hoist], oars: saved.controls.oars, mast: saved.controls.mast });
    this.hoistTarget = [...saved.controls.hoist];
    this.mastTarget = saved.controls.mast;
    this.world.rowing = { ...(saved.rowing ?? DEFAULT_ROWING_RULES) };
    this.hud.setRowingRules(this.world.rowing);
    this.hud.setManualWind(saved.manualWind.speedKn, saved.manualWind.fromDeg);
    if (saved.view) {
      this.view.forces = saved.view.forces;
      this.view.menuHidden = saved.view.menuHidden ?? false;
    }
    this.hud.setOptions({ gusts: saved.gusts, waves: saved.waves, dayNight: saved.view?.dayNight ?? true, wind: saved.view?.wind ?? true });
    this.scene.setView(this.view);
    this.setWorldScale(saved.worldScale ?? 1);
    this.hud.setWorldScale(this.scale);
    this.world.anchor = saved.anchor ? { lat: saved.anchor.lat, lon: saved.anchor.lon, rode: saved.anchor.rode } : null;
    this.ashore = saved.anchor?.ashore ?? false;
    this.paused = saved.paused ?? false;
    this.hud.setConditionsMode(saved.mode);
    if (saved.mode === 'history') this.hud.setHistoryStart(saved.time);
    this.setMode(saved.mode);
    if (saved.mode !== 'live') {
      this.timeScale = saved.timeScale ?? 1;
      this.hud.setTimeScale(this.timeScale);
    }
    this.autoTrim = saved.autoTrim;
    this.setAutoSails(saved.autoSails ?? true);
    this.heldHeading = saved.heldHeading;
    this.navigator.setRoute(saved.route ?? [], saved.nextWaypoint ?? 0);
    this.following = (saved.following ?? false) && !this.navigator.finished;
    this.trackPoints = saved.track ?? [];
    this.trackSpacing = saved.trackSpacing ?? TRACK_SPACING;
    // A live voyage keeps its old clock: the frame loop sees it is behind and sails through the gap.
    this.world.time = saved.mode === 'live' ? Math.min(saved.time, Date.now()) : saved.time;
  }

  private skipCatchUp(): void {
    this.world.time = Date.now();
    this.catchUpAway = 0;
  }

  /** Put the boat at a place (radians) and sail there under live conditions. */
  sailFrom(lat: number, lon: number): void {
    this.world.placeBoat(lat, lon, START_HEADING, START_SPEED);
    // The shore of the new place is wanted now, not at the next routine look.
    this.lastLandCheck = -Infinity;
    this.autoTrim = true;
    this.autoSails = true;
    this.setHold(true);
    this.hud.setConditionsMode('live');
    this.setMode('live');
    this.awaitingWind = true;
    this.catchUpAway = 0;
    // A new voyage: a fresh track, and the planned route (if any) starts from its first waypoint.
    this.trackPoints = [];
    this.trackSpacing = TRACK_SPACING;
    this.navigator.setRoute(this.navigator.waypoints);
    this.following = false;
    this.routeDone = false;
    this.makeReady();
  }

  /** Anchor up, working sails up, clock running: ready to sail. */
  private makeReady(): void {
    this.world.weighAnchor();
    this.ashore = false;
    this.setHoist(null, true, false);
    for (let i = 0; i < this.hoistTarget.length; i++) {
      if (this.world.spec.sails[i].downwind) this.hoistTarget[i] = 0;
      this.world.controls.hoist[i] = this.hoistTarget[i];
    }
    this.sailCrew.reset();
    this.crewSaid = '';
    // Oars in, mast standing, crew fresh.
    this.world.controls.oars = 0;
    this.world.controls.mast = this.mastTarget = 1;
    this.world.state.stamina = 1;
    this.setPaused(false);
  }

  /** Point the boat across the wind (a beam reach), the easiest point of sail to get going on. */
  private turnAcrossWind(): void {
    const wind = this.world.conditions?.wind;
    if (!wind) return;
    this.awaitingWind = false;
    if (speedOf(wind) < 0.3) return;
    this.world.state.heading = wrapTau(fromDir(wind) + Math.PI / 2);
    this.setHold(true);
  }

  private setMode(mode: ConditionsMode): void {
    this.mode = mode;
    this.liveError = '';
    this.owed = 0;
    this.catchUpAway = 0;
    if (mode === 'live') {
      this.timeScale = 1;
      this.world.time = Date.now();
      this.world.setEnvironment(this.liveGusty);
      this.lastLiveCheck = 0;
    } else if (mode === 'history') {
      // The same source of weather, asked about another day.
      this.world.time = Math.min(this.hud.historyStart, Date.now() - HOUR_MS);
      this.world.setEnvironment(this.liveGusty);
      this.lastLiveCheck = 0;
    } else {
      // Neither of these needs anything fetched. (The typical wind goes by the voyage's own clock for the time of year.)
      this.world.setEnvironment(mode === 'typical' ? this.typicalGusty : this.manualGusty);
    }
  }

  /** True while the wind is the real world's, which has to be fetched. */
  private get needsData(): boolean {
    return this.mode === 'live' || this.mode === 'history';
  }

  /** Note that the allowance of free weather data is used up (until a time), or that there is data to be had again (null). */
  private setDataOut(out: { until: number } | null): void {
    this.dataOut = out;
    // With no more real weather to be had, the wind typical of the season stands in wherever there is none.
    this.liveOrTypical.active = out !== null;
  }

  /** Set the voyage's clock to a past moment and sail on from where the boat is, in the conditions of that time. */
  private startHistory(time: number): void {
    this.hud.setHistoryStart(Math.min(time, Date.now() - HOUR_MS));
    this.hud.setConditionsMode('history');
    this.setMode('history');
    this.say(`Sailing on from ${formatUtc(this.world.time)}, in the wind and sea of that day.`);
    this.save();
  }

  /**
   * Let time pass. With hand-set wind, or the weather of the past, it may be
   * run many times faster than life: the same physics, as many steps a
   * frame as there is time for. Past weather has to be downloaded as the
   * clock reaches it, so the voyage waits whenever that has not arrived.
   */
  private runClock(now: number, dt: number): void {
    if (!this.needsData && this.timeScale <= 4) {
      this.world.advance(dt * this.timeScale);
      return;
    }
    // Never owe more than about half a second's worth: if the computer cannot keep up, time just runs a little slower.
    this.owed = Math.min(this.owed + dt * this.timeScale, 0.5 * this.timeScale + 0.2);
    const s = this.world.state;
    const past = this.mode === 'history';
    // (With the allowance of data used up there is nothing to wait for: the boat sails on in the wind typical of the season.)
    const ready = past ? (time: number) => (this.dataOut !== null || this.boatData.isLoaded(s.lat, s.lon, time)) && this.land.isLand(s.lat, s.lon) !== null : () => true;
    const before = this.world.time;
    const progress = advanceTowards(this.world, before + this.owed * 1000, ready, CATCH_UP_FRAME_BUDGET);
    this.owed = Math.max(0, this.owed - (this.world.time - before) / 1000);
    if (progress === 'waiting') {
      this.owed = 0;
      this.requestLiveData(now);
      this.land.ensure(s.lat, s.lon, LAND_RADIUS * this.scale, LAND_VIEW_RADIUS * this.scale).catch(() => undefined);
    }
    // Sailed all the way up to the present: carry on in live conditions.
    if (past && this.world.time >= Date.now() - 2000) {
      this.hud.setConditionsMode('live');
      this.setMode('live');
      this.say('Caught up with the present: sailing on in live conditions.');
    }
  }

  private setHold(on: boolean): void {
    this.heldHeading = on ? this.world.state.heading : null;
    this.crew.reset();
    this.routeDone = false;
    // Taking the helm, or setting a heading by hand, takes the boat back from the navigator.
    this.following = false;
  }

  private reset(): void {
    const s = this.world.state;
    this.world.placeBoat(s.lat, s.lon, START_HEADING, START_SPEED);
    this.world.controls.rudder = 0;
    this.world.controls.sheet.fill(0.5);
    this.world.controls.back.fill(0);
    this.autoTrim = true;
    this.autoSails = true;
    this.setHold(true);
    this.awaitingWind = true;
    this.makeReady();
  }

  /** Called before every physics step: the parts of the crew's job the computer is doing. */
  private pilot(world: World, dt: number): void {
    const c = world.conditions;
    if (this.following && c) {
      // The navigator looks at the chart once a second and names a heading.
      this.sinceNavigation += dt;
      if (this.sinceNavigation >= 1) {
        const s = world.state;
        const t = world.telemetry;
        // Under oars alone the wind's direction is no obstacle: the ship can be rowed straight at the mark.
        const underSail = world.controls.hoist.some((share) => share > 0.05);
        const heading = this.navigator.update({ lat: s.lat, lon: s.lon, heading: s.heading, cog: t.cog, sog: t.sog }, underSail ? c.wind : STILL_AIR, Math.min(this.sinceNavigation, 5));
        this.sinceNavigation = 0;
        if (heading === null) this.arrive();
        else this.heldHeading = heading;
      }
    }
    if (this.heldHeading !== null) {
      // (Right at a pole the heading held is "straight on", or the boat could never leave: see `World.carryHeading`.)
      this.heldHeading = world.carryHeading(this.heldHeading);
      this.crew.update(world.spec, world.state, c?.wind ?? null, c?.current ?? null, this.heldHeading, world.controls, dt, this.autoTrim);
    } else if (this.autoTrim && c) {
      this.trimTimer += dt;
      if (this.trimTimer >= 0.1) {
        this.trimTimer = 0;
        bestSheets(world.spec, world.state, c.wind, c.current, world.controls.sheet, world.controls.hoist);
      }
    }
    this.handleSails(world, dt);
    this.recordTrack();
  }

  /** The crew choose the sails if that is left to them, and sails go up and down at the speed a crew can haul. */
  private handleSails(world: World, dt: number): void {
    const hoist = world.controls.hoist;
    // The mast goes up and down at the crew's pace, and only comes down once the sail is off it.
    const lowering = world.spec.loweringMast;
    if (lowering) {
      const sailOff = hoist.every((share) => share < 0.02);
      const target = this.mastTarget < 0.5 && !sailOff ? world.controls.mast : this.mastTarget;
      world.controls.mast += clamp(target - world.controls.mast, -dt / this.mastTime, dt / this.mastTime);
    }
    // At anchor, with the mast down, or with everything lowered on purpose, there is nothing for them to decide.
    if (this.autoSails && !world.anchor && !this.routeDone && this.mastTarget > 0.5) {
      const t = world.telemetry;
      this.sailing.twa = t.twa;
      this.sailing.awa = t.awa;
      this.sailing.aws = t.aws;
      this.sailing.helmOverloaded = this.heldHeading !== null && this.crew.overloaded;
      this.sailCrew.update(world.spec, world.state, world.conditions?.wind ?? null, world.conditions?.current ?? null, this.sailing, dt);
      this.sailCrew.plan(this.hoistTarget);
      if (this.sailCrew.reason !== this.crewSaid) {
        this.crewSaid = this.sailCrew.reason;
        if (this.crewSaid) this.say(this.crewSaid);
      }
    }
    // No sail goes up a mast that is not standing.
    const standing = !lowering || world.controls.mast > 0.999;
    for (let i = 0; i < hoist.length; i++) {
      const target = standing ? (this.hoistTarget[i] ?? 1) : Math.min(hoist[i], this.hoistTarget[i] ?? 1);
      hoist[i] += clamp(target - hoist[i], -HOIST_RATE * dt, HOIST_RATE * dt);
    }
  }

  /** Take the spinnaker down and put the headsail back up in its place. */
  private dropSpinnaker(): void {
    this.world.spec.sails.forEach((sail, i) => {
      if (sail.downwind) this.hoistTarget[i] = 0;
      else if (sail.blanketed) this.hoistTarget[i] = 1;
    });
  }

  private applyInput(dt: number): void {
    const c = this.world.controls;
    const port = this.input.isDown('a', 'ArrowLeft');
    const starboard = this.input.isDown('d', 'ArrowRight');
    const steer = (starboard ? 1 : 0) - (port ? 1 : 0);

    if (this.world.aground) {
      // Stuck on the shore, the rudder does nothing: the crew push the bow round instead.
      this.world.state.heading = wrapTau(this.world.state.heading + steer * PUSH_OFF_RATE * dt);
      if (this.heldHeading !== null) this.heldHeading = this.world.state.heading;
    } else if (this.following) {
      // The navigator has the helm. Press F or H to take it back.
    } else if (this.heldHeading !== null) {
      // With the heading held, the steering keys turn the dial instead of the rudder.
      this.heldHeading = wrapTau(this.heldHeading + steer * HEADING_ADJUST_RATE * dt);
    } else if (steer !== 0) {
      // Nobody puts the helm hard over at speed: the faster the boat, the less rudder a key press asks for.
      const reach = clamp(HELM_FULL_SPEED / Math.max(this.world.telemetry.speed, 0.01), 0.3, 1);
      c.rudder = clamp(c.rudder + steer * HELM_RATE * dt, -reach, reach);
    } else {
      // Let go and the helm comes back to the middle.
      const back = HELM_RETURN_RATE * dt;
      c.rudder = Math.abs(c.rudder) <= back ? 0 : c.rudder - Math.sign(c.rudder) * back;
    }

    // Pushing the boom out by hand ("backing" the sail) to get out of irons. The autopilot does its own.
    if (this.heldHeading === null) {
      const back = (this.input.isDown('e') ? 1 : 0) - (this.input.isDown('q') ? 1 : 0);
      c.back.fill(back);
    }

    const ease = this.input.isDown('w', 'ArrowUp');
    const trim = this.input.isDown('s', 'ArrowDown');
    if (ease || trim) {
      this.autoTrim = false; // taking the sheet in hand
      const change = ((ease ? 1 : 0) - (trim ? 1 : 0)) * SHEET_RATE * dt;
      for (let i = 0; i < c.sheet.length; i++) {
        if (this.selectedSail === null || this.selectedSail === i) c.sheet[i] = clamp(c.sheet[i] + change, 0, 1);
      }
    }
  }

  /** In live mode, keep data loaded around the boat as it moves and as time passes. */
  private keepLiveDataLoaded(now: number): void {
    if (!this.needsData || now - this.lastLiveCheck < LIVE_CHECK_INTERVAL) return;
    this.lastLiveCheck = now;
    this.requestLiveData(now);
  }

  /**
   * Ask for conditions around the boat from the voyage's clock onwards. One request at a time.
   *
   * This is where the free allowance of data is spent, so it asks for as
   * much as a call will buy and then leaves well alone:
   *  - A call costs the same for a fortnight as for an hour, so a fortnight
   *    is asked for (or up to six hours ahead of the present, where the
   *    forecast is revised every few hours anyway).
   *  - A point that already holds data is not asked about again until the
   *    clock is close to the end of what it holds. (Before, every simulated
   *    day fetched every point afresh, which is what made fast time so
   *    hungry.)
   */
  private requestLiveData(now: number): void {
    if (this.dataRequest || now < this.nextDataAttempt) return;
    if (this.dataOut && Date.now() < this.dataOut.until) return;
    const { lat, lon } = this.world.state;
    const t = this.world.time;
    const from = t - HOUR_MS;
    // The service deals in whole days: this many of them, ending at midday on the last so that the count is not one over.
    const lastDay = Math.floor(from / DAY_MS) + MOST_DAYS_AT_ONCE - 1;
    const end = Math.min(lastDay * DAY_MS + 12 * HOUR_MS, Date.now() + 6 * HOUR_MS);
    // How far ahead of the clock the data must reach: far enough that the next lot arrives before it is needed.
    const speed = this.mode === 'history' ? this.timeScale : 1;
    const ahead = this.catchUpAway > 0 ? 6 * HOUR_MS : Math.max(2 * HOUR_MS, speed * 30_000);
    this.dataRequest = this.boatData
      .ensure(lat, lon, from, end, 1, Math.min(end, t + ahead))
      .then(
        () => {
          this.liveError = '';
          this.setDataOut(null);
          this.warnOfDataUse();
        },
        (err: unknown) => {
          if (err instanceof DataLimitError && err.refusal.limit !== 'minute') {
            // Nothing more to be had for now. The voyage carries on: in the real weather as far as that is held, then in the wind typical of the season.
            this.setDataOut({ until: err.refusal.until });
            this.liveError = '';
            return;
          }
          this.liveError = err instanceof Error ? err.message : String(err);
          const wait = err instanceof DataLimitError ? err.refusal.until - Date.now() : RETRY_DELAY;
          this.nextDataAttempt = performance.now() + Math.max(1000, wait);
        },
      )
      .finally(() => (this.dataRequest = null));
  }

  /**
   * How far apart, in degrees, the points are at which the boat's weather is read.
   *
   * At an ordinary pace it is a quarter of a degree (15 nautical miles),
   * about what the weather models themselves resolve. But every line of
   * that lattice the boat crosses means asking for more data, and the boat can
   * be made to cross them very fast indeed: a hundred times faster on a
   * world a hundredth the size, six hundred times faster again with time
   * sped up. Left alone, that spent a whole day's allowance in minutes.
   *
   * So the faster the boat covers the map, the wider the lattice. Nothing is
   * lost that the boat could have felt: on a small world the weather's features
   * are that much smaller compared with the boat, and in fast time they
   * go by that much quicker. The wind at each point is still the real
   * wind there; it is what lies between the points that is smoothed over.
   */
  private dataSpacing(): number {
    const speed = this.mode === 'history' ? this.timeScale : 1;
    // How many times faster than a boat on the real ocean, in real time, this boat is covering the map.
    const pace = this.scale * speed;
    let spacing = 0.25;
    for (const [upTo, degrees] of PACE_SPACINGS) {
      if (pace > upTo) spacing = degrees;
    }
    // Towards a pole the meridians crowd together, and a quarter of a degree of longitude shrinks to yards.
    const latitude = Math.abs(this.world.state.lat) / DEG;
    if (latitude > 88) spacing = Math.max(spacing, 5);
    else if (latitude > 80) spacing = Math.max(spacing, 1);
    return spacing;
  }

  /** Say so, once each, as the day's allowance of data passes a half, three quarters and nine tenths used. */
  private warnOfDataUse(): void {
    const used = this.liveEnv.budget.lastDay;
    const share = used / DAILY_CAP;
    const level = share >= 0.9 ? 0.9 : share >= 0.75 ? 0.75 : share >= 0.5 ? 0.5 : 0;
    if (level > this.warnedAt) {
      const quickest = this.scale > 1 || this.timeScale > 1 ? ' Fast time and small worlds use it quickest.' : '';
      this.say(`${Math.round(level * 100)}% of the day's free weather data is used (${formatCount(used)} of ${formatCount(DAILY_CAP)} calls).${quickest} When it runs out the voyage carries on in the wind typical of the season.`);
    }
    this.warnedAt = level;
  }

  /** The line under the weather credit: how much data has been used, and how finely the weather is being read. */
  private dataUseText(): string {
    // (Worked out once a second, not every frame: the count lives in the browser's storage.)
    const now = performance.now();
    if (now - this.dataUseAt < 1000) return this.dataUseLine;
    this.dataUseAt = now;
    const budget = this.liveEnv.budget;
    const spacing = this.boatData.spacingDeg;
    const read = spacing > 0.25 ? ` Weather read every ${spacing}° at this pace.` : '';
    this.dataUseLine = `Data calls, last 24 hours: ${formatCount(budget.lastDay)} of ${formatCount(DAILY_LIMIT)} (${formatCount(budget.lastHour)} in the last hour).${read}`;
    return this.dataUseLine;
  }

  /**
   * Fast-forward a live voyage that has fallen behind the real clock: after
   * the page was closed, the computer slept, or the tab sat in the background.
   */
  private catchUp(now: number, behind: number): void {
    if (this.catchUpAway === 0) this.catchUpAway = behind;
    const s = this.world.state;
    const ready = (time: number) => (this.dataOut !== null || this.boatData.isLoaded(s.lat, s.lon, time)) && this.land.isLand(s.lat, s.lon) !== null;
    const progress = advanceTowards(this.world, Date.now(), ready, CATCH_UP_FRAME_BUDGET);
    if (progress === 'done') {
      this.catchUpAway = 0;
    } else if (progress === 'waiting') {
      this.requestLiveData(now);
      this.land.ensure(s.lat, s.lon, LAND_RADIUS * this.scale, LAND_VIEW_RADIUS * this.scale).catch(() => undefined);
    }
  }

  /** Keep the land map loaded around the boat. */
  private keepLandLoaded(now: number): void {
    if (now - this.lastLandCheck < LAND_CHECK_INTERVAL) return;
    this.lastLandCheck = now;
    const { lat, lon } = this.world.state;
    // A failed download just means no land is drawn for now; it is tried again shortly.
    this.land.ensure(lat, lon, LAND_RADIUS * this.scale, LAND_VIEW_RADIUS * this.scale).catch(() => undefined);
  }

  private frame(now: number): void {
    // A long gap between frames (the tab was in the background) is not sailed
    // in one step; a live voyage notices it is behind and catches up instead.
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;

    this.keepLandLoaded(now);
    if (!this.paused) {
      if (this.visible) this.applyInput(dt);
      // The lattice the weather is read on follows the pace: a change of speed or of world size wants new data at once.
      const spacing = this.dataSpacing();
      if (spacing !== this.boatData.spacingDeg) {
        this.boatData.spacingDeg = spacing;
        this.lastLiveCheck = 0;
      }
      this.keepLiveDataLoaded(now);
      const behind = this.mode === 'live' ? Date.now() - this.world.time : 0;
      if (this.mode === 'live' && (this.catchUpAway > 0 || behind > CATCH_UP_THRESHOLD)) {
        this.catchUp(now, behind);
      } else {
        this.runClock(now, dt);
      }
    }

    if (this.awaitingWind) this.turnAcrossWind();
    if (now - this.lastSave > SAVE_INTERVAL) {
      this.lastSave = now;
      this.save();
    }
    if (this.visible) {
      // Keep the boat framed above the control panel, whatever size that is just now.
      if (now - this.lastLayout > 500) {
        this.lastLayout = now;
        this.scene.setBottomInset(this.hud.controlsHeight);
      }
      // Paused, the picture holds still too (but the camera can still be swung round).
      this.scene.render(this.world, this.paused ? 0 : dt);
      this.hud.update(this.world, {
        autoTrim: this.autoTrim,
        autoSails: this.autoSails,
        menuHidden: this.view.menuHidden,
        heldHeading: this.heldHeading,
        camera: this.scene.mode === 'chase' ? 'astern' : 'helm',
        message: this.statusMessage(now),
        dataUse: this.needsData ? this.dataUseText() : '',
        catchUp: this.catchUpAway > CATCH_UP_ANNOUNCE ? { awayMs: this.catchUpAway, remainingMs: Date.now() - this.world.time } : null,
        route: { available: !this.navigator.finished, following: this.following, text: this.routeText() },
        paused: this.paused,
        anchored: this.world.anchor ? (this.ashore ? 'shore' : 'anchor') : null,
        canMoor: this.world.aground || this.world.landWithin(MOOR_DISTANCE),
        selectedSail: this.selectedSail,
        hoistTarget: this.hoistTarget,
        showForces: this.view.forces,
        forceScale: this.scene.forceScale,
        worldScale: this.scale,
        rowing: this.rowingStatus(),
        mastUp: this.world.spec.loweringMast ? this.mastTarget > 0.5 : null,
      });
    }
    requestAnimationFrame((t) => this.frame(t));
  }

  /** What the instruments need to know about the rowers, or null on a boat without oars. */
  private rowingStatus() {
    const oars = this.world.spec.oars;
    if (!oars) return null;
    const r = this.world.telemetry.rowing;
    return { asked: this.world.controls.oars, effort: r.effort, stamina: this.world.state.stamina, grip: r.grip, steady: oars.steadyPower / oars.sprintPower, tiring: this.world.rowing.tiring };
  }

  /** One line on progress along the route, for the instruments. */
  private routeText(): string {
    const total = this.navigator.waypoints.length;
    if (total === 0) return 'No route planned. Add waypoints on the Map tab.';
    if (this.navigator.finished) return 'Route complete.';
    const p = this.navigator.progress;
    const remaining = this.navigator.remainingDistance(this.world.state);
    if (!this.following || !p) return `Route planned: ${total} waypoint${total === 1 ? '' : 's'}, ${formatNmi(remaining)} to go. Press F to follow it.`;
    // Times use the speed of approach averaged over the last several seconds, so they do not flicker with every wave.
    const speed = p.closingAverage;
    const leg = `Waypoint ${p.next + 1} of ${total}: ${formatNmi(p.distance)} at ${formatBearing(p.bearing)}`;
    const how = p.beating ? `, beating on ${p.tack} tack` : '';
    const eta = speed > 0.2 ? `, about ${formatEta(p.distance / speed)}` : '';
    const whole = `Whole route: ${formatNmi(remaining)} to go` + (speed > 0.2 ? `, about ${formatEta(remaining / speed)} at this rate` : '');
    return `${leg}${how}${eta}\n${whole}`;
  }

  private statusMessage(now: number): string {
    if (this.needsData) {
      if (this.liveError) return this.liveError;
      const s = this.world.state;
      if (this.dataOut && !this.boatData.isLoaded(s.lat, s.lon, this.world.time)) {
        return `The free weather data is used up for now (more from ${clockTime(this.dataOut.until)}). Sailing on in the wind typical of this place and season, not the real wind.`;
      }
      if (this.mode === 'history' && !this.boatData.isLoaded(s.lat, s.lon, this.world.time)) return `Fetching the wind and sea of ${formatUtc(this.world.time)}…`;
      if (!this.world.conditions) return 'Loading live conditions for this spot…';
    }
    if (now < this.notice.until) return this.notice.text;
    const sailsDown = this.world.controls.hoist.every((h) => h < 0.05);
    if (this.world.anchor) {
      const lying = this.ashore ? 'Tied up to the shore' : 'At anchor';
      const undo = this.ashore ? 'X casts off' : 'X weighs anchor';
      return sailsDown ? `${lying}, sails down. ${undo}.` : `${lying}. Lower the sails (L) to lie quietly; ${undo}.`;
    }
    if (this.routeDone) return 'Arrived at the end of the route. The sails are eased: trim in (S) or press T to sail on.';
    // The rowers, when they cannot do what is asked of them.
    const oars = this.world.spec.oars;
    const rowing = this.world.telemetry.rowing;
    if (oars && this.world.controls.oars > 0) {
      if (rowing.held === 'sail') return 'The oars cannot be worked with the sail set: lower it (L) and they will row.';
      if (rowing.held === 'sea') return 'Too rough to row: the oars cannot get a grip in this sea.';
      if (rowing.held === 'spent') return 'The rowers are spent: a steady stroke is all they have until they get their wind back.';
      if (rowing.grip < 0.75) return `Hard going in this chop: only ${Math.round(rowing.grip * 100)}% of the rowers' work is reaching the water.`;
    }
    if (this.crew.inIrons) {
      return this.world.spec.sails.some((sail) => sail.square)
        ? 'Head to wind with the sail shaking: it will lose its way, fall off, and fill on the new tack.'
        : 'In irons: backing the sail to get going again.';
    }
    if (this.world.onLand) return 'This spot is on dry land. Sail off it, or pick a place on the water from the Map tab.';
    if (this.world.aground) return 'Aground. Use A / D to push the bow round towards open water.';
    if (sailsDown && oars && this.world.controls.oars > 0) return '';
    const mast = this.world.controls.mast;
    if (this.world.spec.loweringMast && mast > 0.001 && mast < 0.999) {
      const left = (this.mastTarget > 0.5 ? 1 - mast : mast) * this.mastTime;
      const minutes = Math.ceil(left / 60);
      return `${this.mastTarget > 0.5 ? 'Raising' : 'Lowering'} the mast${left > 90 ? `: about ${minutes} minutes to go.` : '.'}`;
    }
    if (sailsDown && this.mastTarget < 0.5) return 'Mast down. Row with O, or raise it again with Y.';
    if (sailsDown) return oars ? 'Sail down: drifting. Press L to hoist it, or O to row.' : 'Sails down: drifting. Press L to hoist them.';
    const t = this.world.telemetry;
    if (t.tws < 0.3) return 'No wind.';
    const heel = Math.abs(this.world.state.heel);
    if (heel > 50 * DEG) return this.world.waves.breakerActive ? 'Knocked flat by a breaking sea!' : 'Knocked down! Ease the sheets (W) to let it come back up.';
    // Left to the sailor, the sails are the sailor's to shorten.
    if (!this.autoSails && (this.crew.overloaded || heel > 1.4 * this.world.spec.stability.trimHeel)) {
      return 'Overpowered: reef (the comma key), or ease the sheets (W). G hands the sails to the crew.';
    }
    const main = this.world.controls.hoist.findIndex((h) => h > 0.5);
    if (main >= 0 && t.luffing[main]) return Math.abs(t.twa) < 35 * DEG ? 'Head to wind: bear away to fill the sail.' : 'Sail luffing: trim in (S).';
    if (t.speed < 0.3 && Math.abs(t.twa) < 40 * DEG) return 'In irons: too close to the wind.';
    return '';
  }
}

const wrapDeg = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;
const STILL_AIR = { east: 0, north: 0 };

/** Distance in nautical miles, with finer steps close in. */
/** A whole number with its thousands marked off: 12,345. */
const formatCount = (n: number): string => Math.round(n).toLocaleString('en-GB');

function formatNmi(metres: number): string {
  const nmi = metres / NAUTICAL_MILE;
  return `${nmi.toFixed(nmi < 10 ? 2 : nmi < 100 ? 1 : 0)} nmi`;
}

function formatEta(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${Math.max(1, minutes)} min`;
  const hours = minutes / 60;
  return hours < 48 ? `${hours.toFixed(1)} h` : `${(hours / 24).toFixed(1)} days`;
}
