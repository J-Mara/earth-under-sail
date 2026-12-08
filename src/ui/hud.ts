/**
 * Instruments and controls drawn over the 3D view: speed, heading, a wind
 * dial, helm and sheet indicators, and the settings for the session.
 */

import { windShear } from '../sim/boat/dynamics';
import { reefsIn } from '../sim/boat/sailHandling';
import type { BoatSpec, RowingRules } from '../sim/boat/types';
import type { World } from '../sim/world';
import { DEG, KNOT } from '../sim/units';
import { el } from './conditionsPanel';
import { FORCE_ARROWS, MOTION_ARROWS, cssColour } from './forceLegend';
import { formatBearing, formatLat, formatLon, formatUtc } from './format';

export interface HudCallbacks {
  onAutoTrim(on: boolean): void;
  /** Hand the choice of sails (reefing, spinnaker) to the crew, or take it back. */
  onAutoSails(on: boolean): void;
  /** Set one sail's sheet directly: 0 hauled right in, 1 eased right out. */
  onSheet(sail: number, value: number): void;
  /** Reef one sail (`more` false: less sail) or shake a reef out of it (`more` true). */
  onReef(sail: number, more: boolean): void;
  /** Show or hide the buttons and settings, leaving only the helm and sheet bars. */
  onMenu(hidden: boolean): void;
  /** Set how hard the crew row: 0 oars in, 1 flat out. */
  onOars(effort: number): void;
  /** Row a step harder (+1) or easier (-1). */
  onRowStep(step: 1 | -1): void;
  /** Take the mast down, or put it back up. */
  onMast(up: boolean): void;
  /** Switch one of the limits on rowing on or off. */
  onRowingRule(rule: keyof RowingRules, on: boolean): void;
  onHoldHeading(on: boolean): void;
  onCamera(): void;
  /** Swing the camera back to directly behind the boat. */
  onCentreView(): void;
  onReset(): void;
  onTimeScale(scale: number): void;
  onConditions(mode: ConditionsMode): void;
  /** Sail in the real conditions of a past moment (ms since the Unix epoch, UTC). */
  onHistoryStart(time: number): void;
  /** Wind speed in knots and the direction it blows from in degrees. */
  onManualWind(speedKn: number, fromDeg: number): void;
  onGusts(on: boolean): void;
  onWaves(on: boolean): void;
  /** Give up fast-forwarding through time away and jump to the present. */
  onSkipCatchUp(): void;
  onFollowRoute(on: boolean): void;
  onPause(on: boolean): void;
  /** Drop the anchor (or make fast to the shore), or get it up again. */
  onAnchor(down: boolean): void;
  /** Hoist or lower one sail, or with `sail` null all the working sails. */
  onHoist(sail: number | null, up: boolean): void;
  /** Choose which sail the sheet keys work: an index, or null for all. */
  onSelectSail(sail: number | null): void;
  onBoat(name: string): void;
  /** Sail on a globe this many times smaller than the real one (1 = true to scale). */
  onWorldScale(scale: number): void;
  /** Extra weight aboard, kg. */
  onCargo(kg: number): void;
  onDayNight(on: boolean): void;
  onShowWind(on: boolean): void;
  onShowForces(on: boolean): void;
}

export interface HudStatus {
  autoTrim: boolean;
  autoSails: boolean;
  /** True when the buttons and settings are tucked away. */
  menuHidden: boolean;
  /** Heading being held, radians, or null when steering by hand. */
  heldHeading: number | null;
  camera: string;
  message: string;
  /** A line on how much weather data has been used, shown with the credit while real weather is in use. */
  dataUse: string;
  /** Set while fast-forwarding through time spent away: how long that was, and how much is left, ms. */
  catchUp: { awayMs: number; remainingMs: number } | null;
  /** The planned route: whether there is one to follow, whether it is being followed, and a line of progress. */
  route: { available: boolean; following: boolean; text: string };
  paused: boolean;
  /** 'anchor' when lying to an anchor, 'shore' when tied up to the land, null when free. */
  anchored: 'anchor' | 'shore' | null;
  /** True if land is near enough to tie up to instead of anchoring. */
  canMoor: boolean;
  /** Which sail the sheet keys work: an index, or null for all of them. */
  selectedSail: number | null;
  /** How much of each sail is wanted set: 1 all of it, less when reefed, 0 lowered. */
  hoistTarget: number[];
  showForces: boolean;
  /** Force, in newtons, shown by an arrow one boat length long. */
  forceScale: number;
  /** How many times smaller than the real one the globe being sailed on is. */
  worldScale: number;
  /** The rowers, on a boat with oars: what is asked of them, what they are giving, and what they have left. Null otherwise. */
  rowing: { asked: number; effort: number; stamina: number; grip: number; steady: number; tiring: boolean } | null;
  /** On a boat whose mast lowers: whether it is wanted up. Null otherwise. */
  mastUp: boolean | null;
}

/** A name for a rate of rowing, given the rate that can be kept up all day (both as shares of a sprint). */
export function strokeName(effort: number, steady: number): string {
  if (effort <= 0.005) return 'Oars in';
  if (effort < 0.85 * steady) return 'Easy';
  if (effort <= 1.05 * steady) return 'Steady';
  if (effort < 0.97) return 'Hard';
  return 'Sprint';
}

/** The switches in the settings card that can be set from code (restoring a saved voyage). */
export interface HudOptions {
  gusts: boolean;
  waves: boolean;
  dayNight: boolean;
  wind: boolean;
}

const TIME_SCALES = [1, 2, 5, 10, 30, 60, 120, 300, 600];
/** The earliest date historical wind is to be had for: the start of the reanalysis the data service draws on. */
const EARLIEST_HISTORY = '1940-01-02T00:00';

/** Where the wind comes from: set by hand, the real world now, or the real world at a past time. */
export type ConditionsMode = 'manual' | 'typical' | 'live' | 'history';

/** A moment as the text a date-and-time box wants, in UTC: "2024-03-09T14:30". */
const toInputTime = (ms: number): string => new Date(ms).toISOString().slice(0, 16);
/** Sizes of world on offer: the globe is this many times smaller than the real one. */
const WORLD_SCALES = [1, 2, 5, 10, 20, 50, 100];

interface SailRow {
  name: HTMLButtonElement;
  bar: HTMLElement;
  fill: HTMLElement;
  /** Reef controls: less sail, a note of how much is set, more sail. Empty for a sail that is never reefed. */
  reef: HTMLElement;
  reefText: HTMLElement | null;
  hoist: HTMLButtonElement;
}

/** What to call a sail carrying this share of its area. */
function reefName(share: number): string {
  if (share > 0.9) return 'Full';
  if (share > 0.62) return '1 reef';
  if (share > 0.42) return '2 reefs';
  return '3 reefs';
}

export class Hud {
  readonly element: HTMLElement;
  private readonly speed: HTMLElement;
  private readonly readouts: Record<string, HTMLElement> = {};
  private readonly dialRose: SVGGElement;
  private readonly dialTrue: SVGGElement;
  private readonly dialApparent: SVGGElement;
  private readonly windText: HTMLElement;
  private readonly rudderMark: HTMLElement;
  private readonly bars: HTMLElement;
  private sailRows: SailRow[] = [];
  private readonly message: HTMLElement;
  private readonly position: HTMLElement;
  private readonly autoTrimButton: HTMLButtonElement;
  private readonly autoSailsButton: HTMLButtonElement;
  private readonly menuButton: HTMLButtonElement;
  private readonly sheetHint: HTMLElement;
  private readonly settings: HTMLElement;
  private readonly mastButton: HTMLButtonElement;
  private readonly rowingToggles: HTMLElement;
  private readonly rowingInputs: Record<keyof RowingRules, HTMLInputElement>;
  /** The oars' row in the panel, on a boat that has them. */
  private oarRow: { label: HTMLElement; bar: HTMLElement; fill: HTMLElement; tick: HTMLElement; steps: HTMLElement; text: HTMLElement; crew: HTMLElement } | null = null;
  private readonly controlsCard: HTMLElement;
  private readonly menuParts: HTMLElement[] = [];
  private readonly holdButton: HTMLButtonElement;
  private readonly cameraButton: HTMLButtonElement;
  private readonly routeButton: HTMLButtonElement;
  private readonly sailsButton: HTMLButtonElement;
  private readonly anchorButton: HTMLButtonElement;
  private readonly pauseButton: HTMLButtonElement;
  private readonly forcesButton: HTMLButtonElement;
  private readonly routeLine: HTMLElement;
  private readonly timeSelect: HTMLSelectElement;
  private readonly manualControls: HTMLElement;
  private readonly modeSelect: HTMLSelectElement;
  private readonly worldSelect: HTMLSelectElement;
  private readonly historyControls: HTMLElement;
  private readonly typicalNote: HTMLElement;
  private readonly historyInput: HTMLInputElement;
  private readonly boatSelect: HTMLSelectElement;
  private readonly boatBlurb: HTMLElement;
  private readonly cargo: { row: HTMLLabelElement; input: HTMLInputElement };
  private readonly credit: HTMLAnchorElement;
  private readonly dataUse: HTMLElement;
  private readonly catchUp: HTMLElement;
  private readonly catchUpText: HTMLElement;
  private readonly catchUpFill: HTMLElement;
  private readonly paused: HTMLElement;
  private readonly legend: HTMLElement;
  private readonly legendScale: HTMLElement;
  private readonly windInputs: HTMLInputElement[];
  private readonly optionInputs: Record<keyof HudOptions, HTMLInputElement>;

  constructor(private readonly callbacks: HudCallbacks) {
    this.element = el('div', 'hud');

    // ---- Top left: speed and navigation numbers ----
    const nav = el('div', 'hud-card hud-nav');
    const speedRow = el('div', 'hud-speed');
    this.speed = el('span', 'hud-speed-value', '0.0');
    speedRow.append(this.speed, el('span', 'hud-speed-unit', 'kn'));
    nav.append(speedRow);
    const grid = el('div', 'hud-grid');
    for (const [id, label] of [['hdg', 'Heading'], ['cog', 'Course'], ['sog', 'Over ground'], ['vmg', 'To windward'], ['heel', 'Heel'], ['leeway', 'Leeway']]) {
      const value = el('span', 'hud-value', '–');
      grid.append(el('span', 'hud-label', label), value);
      this.readouts[id] = value;
    }
    this.position = el('div', 'hud-position');
    nav.append(grid, this.position);

    // ---- Left, under the numbers: what the arrows on the boat mean ----
    this.legend = el('div', 'hud-card hud-legend');
    this.legend.hidden = true;
    this.legend.append(el('div', 'hud-legend-title', 'Forces on the boat'));
    for (const kind of FORCE_ARROWS) this.legend.append(legendRow(kind.label, kind.hint, kind.colour));
    this.legendScale = el('div', 'hud-legend-note');
    this.legend.append(this.legendScale, el('div', 'hud-legend-title', 'Motion'));
    for (const kind of MOTION_ARROWS) this.legend.append(legendRow(kind.label, kind.hint, kind.colour));
    this.legend.append(el('div', 'hud-legend-note', 'Wind arrows point the way the air moves.'));

    // ---- Top right: wind dial ----
    const wind = el('div', 'hud-card hud-wind');
    wind.innerHTML = DIAL_SVG;
    this.dialRose = wind.querySelector('.dial-rose')!;
    this.dialTrue = wind.querySelector('.dial-true')!;
    this.dialApparent = wind.querySelector('.dial-apparent')!;
    this.windText = el('div', 'hud-wind-text');
    wind.append(this.windText);

    // ---- Bottom: helm, sheets, buttons ----
    const controls = el('div', 'hud-card hud-controls');
    this.controlsCard = controls;
    const rudderBar = el('div', 'hud-bar hud-rudder');
    this.rudderMark = el('div', 'hud-bar-mark');
    rudderBar.append(this.rudderMark);
    this.bars = el('div', 'hud-bars');
    // Says which sails the sheet keys are working, and tucks the rest of the panel away.
    this.sheetHint = el('span', 'hud-label hud-sheet-hint');
    this.menuButton = this.button('Hide menu  M', () => this.callbacks.onMenu(this.menuButton.dataset.hidden !== 'true'));
    this.menuButton.classList.add('hud-hoist');
    this.menuButton.title = 'Tuck the buttons and settings away, leaving just the helm and the sheets. M brings them back.';
    this.bars.append(el('span', 'hud-label', 'Helm  A / D'), rudderBar, this.sheetHint, this.menuButton);

    const sailing = el('div', 'hud-buttons');
    this.autoTrimButton = this.button('Auto-trim  T', () => this.callbacks.onAutoTrim(!this.autoTrimButton.classList.contains('is-on')));
    this.autoTrimButton.title = 'The crew work the sheets: each sail let out or hauled in to suit the wind. They do not change which sails are set.';
    this.autoSailsButton = this.button('Auto-sails  G', () => this.callbacks.onAutoSails(!this.autoSailsButton.classList.contains('is-on')));
    this.autoSailsButton.title =
      'The crew choose how much sail to carry: they reef as the wind rises, shake the reefs out as it eases, and set a spinnaker when the wind is aft and light enough. Reefing or hoisting anything yourself takes the job back.';
    this.holdButton = this.button('Hold heading  H', () => this.callbacks.onHoldHeading(!this.holdButton.classList.contains('is-on')));
    this.routeButton = this.button('Follow route  F', () => this.callbacks.onFollowRoute(!this.routeButton.classList.contains('is-on')));
    this.sailsButton = this.button('Lower sails  L', () => this.callbacks.onHoist(null, this.sailsButton.dataset.up !== 'true'));
    this.anchorButton = this.button('Drop anchor  X', () => this.callbacks.onAnchor(!this.anchorButton.classList.contains('is-on')));
    this.mastButton = this.button('Lower mast  Y', () => this.callbacks.onMast(this.mastButton.dataset.up !== 'true'));
    this.mastButton.title = 'Take the mast down and lay it along the deck, sail and all: less for a headwind to push against when rowing. The sail cannot be set until it is back up.';
    this.mastButton.hidden = true;
    sailing.append(this.autoTrimButton, this.autoSailsButton, this.holdButton, this.routeButton, this.sailsButton, this.mastButton, this.anchorButton);

    const viewing = el('div', 'hud-buttons');
    this.pauseButton = this.button('Pause  P', () => this.callbacks.onPause(!this.pauseButton.classList.contains('is-on')));
    this.cameraButton = this.button('Camera  C', () => this.callbacks.onCamera());
    const centreButton = this.button('Centre view  B', () => this.callbacks.onCentreView());
    centreButton.title = 'Swing the camera back to directly behind the boat. Double-clicking the view does the same.';
    this.forcesButton = this.button('Forces  V', () => this.callbacks.onShowForces(!this.forcesButton.classList.contains('is-on')));
    this.forcesButton.title = 'Draw arrows on the boat for each force acting on it, and for the wind.';
    const resetButton = this.button('Restart  R', () => this.callbacks.onReset());
    this.timeSelect = el('select', 'hud-select');
    this.timeSelect.setAttribute('aria-label', 'Time speed');
    for (const scale of TIME_SCALES) {
      const option = el('option', undefined, `${scale}× time`);
      option.value = String(scale);
      this.timeSelect.append(option);
    }
    this.timeSelect.addEventListener('change', () => {
      this.callbacks.onTimeScale(Number(this.timeSelect.value));
      this.timeSelect.blur();
    });
    viewing.append(this.pauseButton, this.cameraButton, centreButton, this.forcesButton, resetButton, this.timeSelect);
    this.message = el('div', 'hud-message');
    this.routeLine = el('div', 'hud-route');
    controls.append(this.bars, sailing, viewing, this.routeLine, this.message);
    this.menuParts.push(sailing, viewing, this.routeLine);

    // ---- Bottom right: the boat, and where the conditions come from ----
    const settings = el('div', 'hud-card hud-settings');
    this.settings = settings;
    this.boatSelect = el('select', 'hud-select');
    this.boatSelect.setAttribute('aria-label', 'Boat');
    this.boatSelect.addEventListener('change', () => {
      this.callbacks.onBoat(this.boatSelect.value);
      this.boatSelect.blur();
    });
    this.boatBlurb = el('div', 'hud-blurb');
    this.cargo = this.slider('Load', 0, 1, 0, (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v)} kg`);
    this.cargo.row.title = 'Extra weight aboard: stores, water, passengers. A heavier boat is steadier and slower to get going.';
    this.cargo.input.addEventListener('input', () => this.callbacks.onCargo(Number(this.cargo.input.value)));

    const mode = el('select', 'hud-select');
    mode.setAttribute('aria-label', 'Source of wind and current');
    for (const [value, label] of [['manual', 'Wind: set by hand'], ['typical', 'Wind: typical for the season'], ['live', 'Wind: live, real world'], ['history', 'Wind: real world, in the past']]) {
      const option = el('option', undefined, label);
      option.value = value;
      mode.append(option);
    }
    this.manualControls = el('div', 'hud-manual');
    const speedSlider = this.slider('Wind speed', 0, 40, 10, (v) => `${v} kn`);
    const dirSlider = this.slider('Wind from', 0, 355, 0, (v) => `${String(v).padStart(3, '0')}°`, 5);
    const emit = () => this.callbacks.onManualWind(Number(speedSlider.input.value), Number(dirSlider.input.value));
    speedSlider.input.addEventListener('input', emit);
    dirSlider.input.addEventListener('input', emit);
    this.manualControls.append(speedSlider.row, dirSlider.row);
    // ---- Sailing in the past: a date and time to start from ----
    this.historyControls = el('div', 'hud-history');
    this.historyControls.hidden = true;
    this.historyInput = el('input', 'hud-date');
    this.historyInput.type = 'datetime-local';
    this.historyInput.min = EARLIEST_HISTORY;
    this.historyInput.setAttribute('aria-label', 'Date and time to sail from, UTC');
    // A month ago, at midday, to begin with.
    this.historyInput.value = toInputTime(Math.floor((Date.now() - 30 * 86_400_000) / 86_400_000) * 86_400_000 + 12 * 3_600_000);
    const go = this.button('Go', () => {
      const time = Date.parse(`${this.historyInput.value}:00Z`);
      if (Number.isFinite(time)) this.callbacks.onHistoryStart(time);
    });
    go.title = 'Set the clock to this moment (UTC) and sail on from where the boat is, in the wind and sea that were really there.';
    const dateRow = el('div', 'hud-history-row');
    dateRow.append(this.historyInput, go);
    this.historyControls.append(
      dateRow,
      el(
        'div',
        'hud-blurb',
        'Times are UTC. Wind is on record back to 1940; currents and tides from 2022, and measured waves from late 2021 (before that the sea is worked out from the wind). Time can be run fast: see the time speed among the buttons.',
      ),
    );
    this.typicalNote = el(
      'div',
      'hud-blurb',
      'The wind this place usually gets at this time of year, worked out from thirty years of records, with weather that comes and goes over a few days. Typical, not real: steady in the trade winds, changeable in the westerlies. Nothing is fetched, so it uses no data calls and time can be run fast for as long as you like. No currents or tides. (Averages: NCEP/NCAR Reanalysis, NOAA PSL.)',
    );
    this.typicalNote.hidden = true;
    mode.addEventListener('change', () => {
      const value = mode.value as ConditionsMode;
      this.setConditionsMode(value);
      this.callbacks.onConditions(value);
      mode.blur();
    });
    this.modeSelect = mode;

    this.worldSelect = el('select', 'hud-select');
    this.worldSelect.setAttribute('aria-label', 'Size of the world');
    this.worldSelect.title =
      'Shrinks the globe, and nothing else. The boat, its speed, the wind, the waves and the currents stay exactly as they really are where the boat is. ' +
      'But places are closer together: at 1/20 size an ocean is crossed in a twentieth of the time. Can be changed at any moment; the boat stays where it is on the map.';
    for (const scale of WORLD_SCALES) {
      const option = el('option', undefined, scale === 1 ? 'World: true size' : `World: 1/${scale} size`);
      option.value = String(scale);
      this.worldSelect.append(option);
    }
    this.worldSelect.addEventListener('change', () => {
      this.callbacks.onWorldScale(Number(this.worldSelect.value));
      this.worldSelect.blur();
    });
    const toggles = el('div', 'hud-toggles');
    const gusts = this.checkbox('Gusts and shifts', true, (on) => this.callbacks.onGusts(on));
    const waves = this.checkbox('Waves', true, (on) => this.callbacks.onWaves(on));
    const dayNight = this.checkbox('Day and night', true, (on) => this.callbacks.onDayNight(on));
    dayNight.row.title = 'Light the scene by where the sun really is at the boat’s position and time. Off: always daylight.';
    const showWind = this.checkbox('Show wind', true, (on) => this.callbacks.onShowWind(on));
    showWind.row.title = 'Streaks over the water that move with the wind, gusts and all.';
    toggles.append(gusts.row, waves.row, dayNight.row, showWind.row);
    // ---- The limits on rowing, each of which can be switched off to see what it does ----
    this.rowingToggles = el('div', 'hud-toggles hud-rowing-rules');
    this.rowingToggles.hidden = true;
    const tiring = this.checkbox('Rowers tire', true, (on) => this.callbacks.onRowingRule('tiring', on));
    tiring.row.title = 'Rowing harder than the steady stroke uses up the crew, and they need a long easy spell to get it back. Off: they can sprint for ever.';
    const rough = this.checkbox('Rough water hampers oars', true, (on) => this.callbacks.onRowingRule('roughWater', on));
    rough.row.title = 'In a chop the oars lose their grip, and in a real sea rowing is impossible. Off: the oars work the same in any sea.';
    const noSail = this.checkbox('No rowing under sail', true, (on) => this.callbacks.onRowingRule('notUnderSail', on));
    noSail.row.title = 'The oars cannot be worked with the sail set. Off: row and sail at once.';
    const slowMast = this.checkbox('Mast takes its real time', false, (on) => this.callbacks.onRowingRule('slowMast', on));
    slowMast.row.title = 'On: lowering or raising the mast takes as long as it took the crew of the real reconstruction, nearly half an hour. Off: a quarter of a minute.';
    this.rowingToggles.append(el('span', 'hud-label hud-rules-title', 'Limits (switch off to try without)'), tiring.row, rough.row, noSail.row, slowMast.row);
    this.rowingInputs = { tiring: tiring.input, roughWater: rough.input, notUnderSail: noSail.input, slowMast: slowMast.input };
    this.windInputs = [speedSlider.input, dirSlider.input];
    this.optionInputs = { gusts: gusts.input, waves: waves.input, dayNight: dayNight.input, wind: showWind.input };
    // Open-Meteo's terms ask for this credit wherever its data is shown.
    this.credit = el('a', 'hud-credit', 'Weather data by Open-Meteo.com');
    this.credit.href = 'https://open-meteo.com/';
    this.credit.target = '_blank';
    this.credit.rel = 'noopener';
    this.credit.hidden = true;
    this.dataUse = el('div', 'hud-credit hud-data-use');
    this.dataUse.title =
      'Open-Meteo gives each internet address 10,000 free data calls a day. The app keeps count and stops asking before the limit; the voyage then carries on in the wind typical of the season. Fast time and small worlds use data quickest, so the faster the boat covers the map the more widely spaced the points the weather is read at.';
    this.dataUse.hidden = true;
    settings.append(this.boatSelect, this.boatBlurb, this.cargo.row, mode, this.manualControls, this.typicalNote, this.historyControls, this.worldSelect, toggles, this.rowingToggles, this.credit, this.dataUse);

    // ---- Centre: shown while fast-forwarding through time away ----
    this.catchUp = el('div', 'hud-card hud-catchup');
    this.catchUp.hidden = true;
    this.catchUpText = el('div', 'hud-catchup-text');
    const track = el('div', 'hud-bar');
    this.catchUpFill = el('div', 'hud-bar-fill');
    track.append(this.catchUpFill);
    const skip = this.button('Skip to now', () => this.callbacks.onSkipCatchUp());
    this.catchUp.append(this.catchUpText, track, skip);

    // ---- Centre: shown while paused ----
    this.paused = el('div', 'hud-card hud-catchup hud-paused');
    this.paused.hidden = true;
    const resume = this.button('Carry on  P', () => this.callbacks.onPause(false));
    this.paused.append(
      el('div', 'hud-paused-title', 'Paused'),
      el('div', 'hud-catchup-text', 'The boat stays exactly here. When you carry on, the wind and sea will be whatever they are at that moment.'),
      resume,
    );

    this.element.append(nav, this.legend, wind, controls, settings, this.catchUp, this.paused);
  }

  /** Show a boat: its name in the chooser, a sheet and hoist control for each of its sails, and its loading range. */
  setBoat(spec: BoatSpec, boats: BoatSpec[], cargoKg: number): void {
    this.boatSelect.replaceChildren(
      ...boats.map((b) => {
        const option = el('option', undefined, `Boat: ${b.name}`);
        option.value = b.name;
        return option;
      }),
    );
    this.boatSelect.value = spec.name;
    this.boatSelect.hidden = boats.length < 2;
    this.boatBlurb.textContent = spec.description;

    this.cargo.row.hidden = !spec.cargo;
    if (spec.cargo) {
      const step = spec.cargo.max - spec.cargo.min > 400 ? 50 : 5;
      this.cargo.input.min = String(spec.cargo.min);
      this.cargo.input.max = String(spec.cargo.max);
      this.cargo.input.step = String(step);
      this.cargo.input.value = String(cargoKg);
      this.cargo.input.dispatchEvent(new Event('input'));
    }

    for (const row of this.sailRows) {
      row.name.remove();
      row.bar.remove();
      row.reef.remove();
      row.hoist.remove();
    }
    if (this.oarRow) for (const part of [this.oarRow.label, this.oarRow.bar, this.oarRow.steps, this.oarRow.crew]) part.remove();
    this.oarRow = null;
    this.mastButton.hidden = !spec.loweringMast;
    this.rowingToggles.hidden = !spec.oars;
    const several = spec.sails.length > 1;
    this.sailRows = spec.sails.map((sail, i) => {
      const name = el('button', 'hud-sail-name', several ? `${i + 1}  ${sail.name}` : sail.name);
      name.type = 'button';
      name.title = several
        ? 'Click, or press this sail’s number, to work its sheet alone with S and W. Click again, or press 0, for all the sails together.'
        : 'S hauls the sheet in, W eases it out.';
      name.addEventListener('click', () => {
        // Clicking the chosen sail again goes back to working all of them.
        if (several) this.callbacks.onSelectSail(name.classList.contains('is-selected') && !this.allSelected ? null : i);
        name.blur();
      });
      const bar = el('div', 'hud-bar hud-sheet');
      bar.title = sail.square
        ? 'The braces: drag left to haul the yard round sharp for sailing close to the wind, right to square it across for running.'
        : 'The sheet: drag left to haul the sail in, right to let it out. Only this sail moves.';
      const fill = el('div', 'hud-bar-fill');
      bar.append(fill);
      // Dragging along the bar sets this one sail's sheet, whatever the keys are working.
      const drag = (e: PointerEvent) => {
        const box = bar.getBoundingClientRect();
        this.callbacks.onSheet(i, Math.min(1, Math.max(0, (e.clientX - box.left) / Math.max(1, box.width))));
      };
      bar.addEventListener('pointerdown', (e) => {
        bar.setPointerCapture(e.pointerId);
        drag(e);
      });
      bar.addEventListener('pointermove', (e) => {
        if (bar.hasPointerCapture(e.pointerId)) drag(e);
      });

      const reef = el('span', 'hud-reef');
      let reefText: HTMLElement | null = null;
      if (reefsIn(sail) > 0) {
        const less = this.button('−', () => this.callbacks.onReef(i, false));
        less.title = 'Reef: make this sail smaller. (The comma key reefs the sails the sheet keys are working.)';
        const more = this.button('+', () => this.callbacks.onReef(i, true));
        more.title = 'Shake a reef out: make this sail bigger again. (The full stop key does the same.)';
        reefText = el('span', 'hud-reef-text', 'Full');
        reef.append(less, reefText, more);
      }
      const hoist = this.button('Lower', () => this.callbacks.onHoist(i, hoist.dataset.up !== 'true'));
      hoist.classList.add('hud-hoist');
      this.bars.append(name, bar, reef, hoist);
      return { name, bar, fill, reef, reefText, hoist };
    });
    if (spec.oars) this.buildOarRow(spec.oars.count);
    this.sheetNames = spec.sails.map((sail) => sail.name);
    this.bars.title = 'Stuck head to wind? Hold Q or E to push the boom out to port or starboard.';
  }

  private sheetNames: string[] = [];

  /** The oars' own row: how hard the crew are rowing, and how much they have left. */
  private buildOarRow(count: number): void {
    const label = el('span', 'hud-label', `Oars  I / O`);
    label.title = `${count} oars. O rows harder, I easier, down to oars in. Or drag the bar.`;
    const bar = el('div', 'hud-bar hud-sheet hud-oars');
    bar.title = 'How hard the crew row: drag right for more. The mark is the steady stroke, the most they can keep up all day. Past it they are spending themselves.';
    const fill = el('div', 'hud-bar-fill');
    const tick = el('div', 'hud-oars-tick');
    bar.append(fill, tick);
    const drag = (e: PointerEvent) => {
      const box = bar.getBoundingClientRect();
      const share = Math.min(1, Math.max(0, (e.clientX - box.left) / Math.max(1, box.width)));
      // Close enough to nothing is nothing: oars in.
      this.callbacks.onOars(share < 0.03 ? 0 : share);
    };
    bar.addEventListener('pointerdown', (e) => {
      bar.setPointerCapture(e.pointerId);
      drag(e);
    });
    bar.addEventListener('pointermove', (e) => {
      if (bar.hasPointerCapture(e.pointerId)) drag(e);
    });
    const steps = el('span', 'hud-reef');
    const easier = this.button('−', () => this.callbacks.onRowStep(-1));
    easier.title = 'Row easier (I).';
    const harder = this.button('+', () => this.callbacks.onRowStep(1));
    harder.title = 'Row harder (O).';
    const text = el('span', 'hud-reef-text', 'Oars in');
    steps.append(easier, text, harder);
    const crew = el('span', 'hud-crew', 'Crew fresh');
    crew.title = 'How much the rowers have left for hard rowing. It drains above the steady stroke and comes back slowly at or below it.';
    this.bars.append(label, bar, steps, crew);
    this.oarRow = { label, bar, fill, tick, steps, text, crew };
  }

  /** Set the switches for the limits on rowing from code (restoring a saved voyage). Does not fire the callbacks. */
  setRowingRules(rules: RowingRules): void {
    for (const key of Object.keys(this.rowingInputs) as (keyof RowingRules)[]) this.rowingInputs[key].checked = rules[key];
  }

  private allSelected = true;

  /** How much of the bottom of the screen the control panel covers, pixels. */
  get controlsHeight(): number {
    return this.controlsCard.offsetHeight + 14;
  }

  /** Set the hand-set wind sliders from code (restoring a saved voyage). */
  setManualWind(speedKn: number, fromDeg: number): void {
    this.windInputs[0].value = String(speedKn);
    this.windInputs[1].value = String(fromDeg);
    // Firing the same event as a drag updates the labels and the wind itself.
    for (const input of this.windInputs) input.dispatchEvent(new Event('input'));
  }

  /** Set the switches in the settings card from code. Each fires its callback, as a click would. */
  setOptions(options: HudOptions): void {
    for (const key of Object.keys(this.optionInputs) as (keyof HudOptions)[]) {
      this.optionInputs[key].checked = options[key];
      this.optionInputs[key].dispatchEvent(new Event('change'));
    }
  }

  /** Show the size of world in use (restoring a saved voyage). Does not fire the callback. */
  setWorldScale(scale: number): void {
    if (!WORLD_SCALES.includes(scale)) {
      const option = el('option', undefined, `World: 1/${scale} size`);
      option.value = String(scale);
      this.worldSelect.append(option);
    }
    this.worldSelect.value = String(scale);
  }

  /** Current hand-set wind: speed in knots and direction in degrees. */
  get manualWind(): { speedKn: number; fromDeg: number } {
    return { speedKn: Number(this.windInputs[0].value), fromDeg: Number(this.windInputs[1].value) };
  }

  /** Switch the conditions source from code (for example "Sail from here" on the map). */
  setConditionsMode(mode: ConditionsMode): void {
    this.modeSelect.value = mode;
    this.credit.hidden = this.dataUse.hidden = mode === 'manual' || mode === 'typical';
    this.manualControls.hidden = mode !== 'manual';
    this.typicalNote.hidden = mode !== 'typical';
    this.historyControls.hidden = mode !== 'history';
    // Live means now, and now only goes at one speed.
    this.timeSelect.disabled = mode === 'live';
    if (mode === 'live') this.timeSelect.value = '1';
    this.historyInput.max = toInputTime(Date.now());
  }

  /** Show the time speed in use (restoring a saved voyage). Does not fire the callback. */
  setTimeScale(scale: number): void {
    if (TIME_SCALES.includes(scale)) this.timeSelect.value = String(scale);
  }

  /** The moment typed into the date box for sailing in the past, ms since the Unix epoch (UTC). */
  get historyStart(): number {
    const time = Date.parse(`${this.historyInput.value}:00Z`);
    return Number.isFinite(time) ? time : Date.now() - 30 * 86_400_000;
  }

  /** Put a moment in the date box (restoring a saved voyage). */
  setHistoryStart(time: number): void {
    this.historyInput.value = toInputTime(time);
  }

  update(world: World, status: HudStatus): void {
    const t = world.telemetry;
    const s = world.state;
    this.speed.textContent = (t.speed / KNOT).toFixed(1);
    this.readouts.hdg.textContent = formatBearing(s.heading);
    this.readouts.cog.textContent = t.sog > 0.05 ? formatBearing(t.cog) : '–';
    this.readouts.sog.textContent = `${(t.sog / KNOT).toFixed(1)} kn`;
    this.readouts.vmg.textContent = `${(t.vmg / KNOT).toFixed(1)} kn`;
    this.readouts.heel.textContent = `${Math.abs(s.heel / DEG).toFixed(0)}°${Math.abs(s.heel) < 0.5 * DEG ? '' : s.heel > 0 ? ' stbd' : ' port'}`;
    this.readouts.leeway.textContent = `${Math.abs(t.leeway / DEG).toFixed(0)}°`;
    this.position.textContent =
      `${formatLat(s.lat)}  ${formatLon(s.lon)}\n${formatUtc(world.time)}` + (status.worldScale > 1 ? `\nWorld at 1/${status.worldScale} size` : '');

    // Dial is "head up": the boat points to the top, the compass rose turns under it.
    this.dialRose.setAttribute('transform', `rotate(${(-s.heading / DEG).toFixed(1)} 75 75)`);
    const hasWind = t.tws > 0.05;
    this.dialTrue.style.visibility = hasWind ? 'visible' : 'hidden';
    this.dialApparent.style.visibility = t.aws > 0.05 ? 'visible' : 'hidden';
    this.dialTrue.setAttribute('transform', `rotate(${(t.twa / DEG).toFixed(1)} 75 75)`);
    this.dialApparent.setAttribute('transform', `rotate(${(t.awa / DEG).toFixed(1)} 75 75)`);
    this.windText.innerHTML =
      `<span class="true">True ${(t.tws / KNOT).toFixed(1)} kn from ${formatBearing(t.twd)}</span>` +
      `<span class="apparent">Apparent ${(t.aws / KNOT).toFixed(1)} kn, ${Math.abs(t.awa / DEG).toFixed(0)}° ${t.awa >= 0 ? 'stbd' : 'port'}</span>` +
      `<span class="sea">Waves ${world.waves.significantHeight.toFixed(1)} m</span>`;
    const sail = world.spec.sails[0];
    if (sail) {
      const less = Math.round((1 - windShear(sail.ceHeight)) * 100);
      this.windText.title =
        `True and apparent wind are both given 10 m above the sea, the height forecasts use, so they and the boat’s speed add up. ` +
        `Wind is lighter near the water: at the middle of this boat’s ${sail.name.toLowerCase()}, ${sail.ceHeight.toFixed(1)} m up, it is about ${less}% less.`;
    }

    this.rudderMark.style.left = `${50 + (s.rudder / world.spec.rudder.maxAngle) * 50}%`;
    this.allSelected = status.selectedSail === null;
    let anyUp = false;
    for (let i = 0; i < this.sailRows.length; i++) {
      const row = this.sailRows[i];
      const share = status.hoistTarget[i] ?? 1;
      const up = share > 0.05;
      const working = !world.spec.sails[i].downwind;
      if (up && working) anyUp = true;
      row.fill.style.width = `${world.controls.sheet[i] * 100}%`;
      row.bar.classList.toggle('is-lowered', (world.controls.hoist[i] ?? 1) < 0.05);
      row.name.classList.toggle('is-selected', this.sailRows.length > 1 && (status.selectedSail === null || status.selectedSail === i));
      if (row.reefText) {
        row.reefText.textContent = up ? reefName(share) : '–';
        row.reefText.classList.toggle('is-reefed', up && share < 0.9);
      }
      row.hoist.dataset.up = String(up);
      row.hoist.textContent = up ? 'Lower' : 'Hoist';
      row.hoist.classList.toggle('is-on', up && !working);
    }
    this.sheetHint.textContent =
      this.sailRows.length < 2 ? 'Sheet  S in / W out' : `S / W: ${status.selectedSail === null ? 'all sails' : (this.sheetNames[status.selectedSail] ?? '').toLowerCase() + ' only'}`;
    this.sheetHint.title =
      this.sailRows.length < 2
        ? 'S hauls the sheet in, W eases it out. Or drag the bar.'
        : 'S hauls sheets in, W eases them out. Press a sail’s number (or click its name) to work that one alone, 0 for all. Or drag any sail’s bar.';
    this.sailsButton.dataset.up = String(anyUp);
    this.sailsButton.textContent = anyUp ? 'Lower sails  L' : 'Hoist sails  L';

    if (this.oarRow && status.rowing) {
      const r = status.rowing;
      this.oarRow.fill.style.width = `${r.asked * 100}%`;
      // Rowers who cannot give what is asked: show it.
      this.oarRow.fill.classList.toggle('is-short', r.effort < r.asked - 0.02);
      this.oarRow.tick.style.left = `${r.steady * 100}%`;
      this.oarRow.text.textContent = strokeName(r.asked, r.steady);
      this.oarRow.text.classList.toggle('is-reefed', r.asked > 1.05 * r.steady);
      this.oarRow.crew.textContent = !r.tiring ? 'Tireless' : r.stamina > 0.97 ? 'Crew fresh' : r.stamina < 0.03 ? 'Crew spent' : `Crew ${Math.round(r.stamina * 100)}%`;
      this.oarRow.crew.classList.toggle('is-low', r.tiring && r.stamina < 0.3);
    }
    if (status.mastUp !== null) {
      this.mastButton.dataset.up = String(status.mastUp);
      this.mastButton.textContent = status.mastUp ? 'Lower mast  Y' : 'Raise mast  Y';
      this.mastButton.classList.toggle('is-on', !status.mastUp);
    }
    this.autoTrimButton.classList.toggle('is-on', status.autoTrim);
    this.autoSailsButton.classList.toggle('is-on', status.autoSails);
    if (this.menuButton.dataset.hidden !== String(status.menuHidden)) {
      this.menuButton.dataset.hidden = String(status.menuHidden);
      this.menuButton.textContent = status.menuHidden ? 'Menu  M' : 'Hide menu  M';
      for (const part of this.menuParts) part.hidden = status.menuHidden;
      this.settings.hidden = status.menuHidden;
    }
    this.holdButton.classList.toggle('is-on', status.heldHeading !== null);
    this.holdButton.textContent = status.heldHeading === null ? 'Hold heading  H' : `Holding ${formatBearing(status.heldHeading)}  H`;
    this.cameraButton.textContent = `Camera: ${status.camera}  C`;
    this.message.textContent = status.message;
    if (this.dataUse.textContent !== status.dataUse) this.dataUse.textContent = status.dataUse;
    this.routeButton.classList.toggle('is-on', status.route.following);
    this.routeButton.disabled = !status.route.available;
    this.routeButton.textContent = status.route.following ? 'Following route  F' : 'Follow route  F';
    this.routeLine.textContent = status.route.text;
    this.anchorButton.classList.toggle('is-on', status.anchored !== null);
    this.anchorButton.textContent =
      status.anchored === 'shore' ? 'Cast off  X' : status.anchored === 'anchor' ? 'Weigh anchor  X' : status.canMoor ? 'Moor to shore  X' : 'Drop anchor  X';
    this.pauseButton.classList.toggle('is-on', status.paused);
    this.pauseButton.textContent = status.paused ? 'Paused  P' : 'Pause  P';
    this.forcesButton.classList.toggle('is-on', status.showForces);

    this.legend.hidden = !status.showForces;
    if (status.showForces) this.legendScale.textContent = `An arrow one boat length long is ${formatForce(status.forceScale)}.`;

    this.paused.hidden = !status.paused;
    this.catchUp.hidden = status.catchUp === null || status.paused;
    if (status.catchUp) {
      const { awayMs, remainingMs } = status.catchUp;
      this.catchUpText.textContent = `You were away ${formatDuration(awayMs)}. Sailing through it now: ${formatDuration(remainingMs)} to go.`;
      this.catchUpFill.style.width = `${Math.max(0, Math.min(100, 100 * (1 - remainingMs / Math.max(awayMs, 1))))}%`;
    }
  }

  private button(label: string, onClick: () => void): HTMLButtonElement {
    const b = el('button', 'hud-button', label);
    b.type = 'button';
    b.addEventListener('click', () => {
      onClick();
      b.blur(); // so the space bar and arrow keys keep steering, not pressing the button again
    });
    return b;
  }

  private checkbox(label: string, checked: boolean, onChange: (on: boolean) => void): { row: HTMLLabelElement; input: HTMLInputElement } {
    const row = el('label', 'hud-check');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.addEventListener('change', () => {
      onChange(input.checked);
      input.blur();
    });
    row.append(input, el('span', 'hud-label', label));
    return { row, input };
  }

  private slider(label: string, min: number, max: number, value: number, format: (v: number) => string, step = 1) {
    const row = el('label', 'hud-slider');
    const input = el('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    const text = el('span', 'hud-value', format(value));
    input.addEventListener('input', () => (text.textContent = format(Number(input.value))));
    input.addEventListener('change', () => input.blur());
    row.append(el('span', 'hud-label', label), input, text);
    return { row, input };
  }
}

function legendRow(label: string, hint: string, colour: number): HTMLElement {
  const row = el('div', 'hud-legend-row');
  const swatch = el('span', 'hud-legend-swatch');
  swatch.style.background = cssColour(colour);
  row.append(swatch, el('span', 'hud-label', label));
  row.title = hint;
  return row;
}

/** "350 N" or "4.2 kN", with the everyday equivalent in kilograms of push. */
function formatForce(newtons: number): string {
  const kg = newtons / 9.81;
  const weight = kg >= 100 ? `${Math.round(kg / 10) * 10} kg` : `${Math.round(kg)} kg`;
  return `${newtons >= 1000 ? `${(newtons / 1000).toFixed(1)} kN` : `${Math.round(newtons / 10) * 10} N`} (the weight of ${weight})`;
}

/** "3 d 4 h", "7 h 42 min", "12 min" or "40 s". */
function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 90) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/** Wind dial: 150 x 150, centre (75, 75). Arrows are drawn at the top and rotated into place. */
const DIAL_SVG = `
<svg viewBox="0 0 150 150" width="150" height="150" role="img" aria-label="Wind direction relative to the boat">
  <circle cx="75" cy="75" r="62" class="dial-ring" />
  <g class="dial-rose">
    <g class="dial-ticks">
      ${Array.from({ length: 12 }, (_, i) => `<line x1="75" y1="13" x2="75" y2="${i % 3 === 0 ? 22 : 18}" transform="rotate(${i * 30} 75 75)" />`).join('')}
    </g>
    <text x="75" y="35" class="dial-north">N</text>
    <text x="75" y="35" transform="rotate(90 75 75)">E</text>
    <text x="75" y="35" transform="rotate(180 75 75)">S</text>
    <text x="75" y="35" transform="rotate(270 75 75)">W</text>
  </g>
  <path d="M75 50 C84 62 84 88 80 100 L70 100 C66 88 66 62 75 50 Z" class="dial-boat" />
  <g class="dial-true"><path d="M75 30 L68 6 L75 11 L82 6 Z" /></g>
  <g class="dial-apparent"><path d="M75 44 L70 26 L75 30 L80 26 Z" /></g>
</svg>`;
