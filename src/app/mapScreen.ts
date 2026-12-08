/**
 * The map screen: globe, pin, conditions panel and time scrubber.
 * Stage 1 of the project: "drop a pin anywhere and read every condition".
 */

import { DataLimitError } from '../data/budget';
import { FlowData, type FlowKind } from '../data/flowField';
import { WindGrid } from '../data/windGrid';
import type { LandTiles } from '../data/landTiles';
import type { OpenMeteoEnvironment } from '../data/openMeteo';
import { FLOW_SCALES } from '../map/flowOverlay';
import { MapView } from '../map/mapView';
import { geodesicInverse } from '../sim/geo/geodesy';
import type { Waypoint } from '../sim/route';
import { DEG, HOUR_MS, NAUTICAL_MILE } from '../sim/units';
import { ConditionsPanel, el } from '../ui/conditionsPanel';
import { formatLocal, formatUtc } from '../ui/format';

/** How far the time scrubber reaches either side of now, hours. */
const HOURS_BACK = 24;
const HOURS_AHEAD = 72;
/** After the map stops moving, wait this long before fetching an overlay for the new view, ms. */
const OVERLAY_SETTLE = 700;
/** Redraw the overlay from loaded data when the time shown has moved on this much, ms. */
const OVERLAY_TIME_STEP = 10 * 60_000;
/**
 * The data service allows 600 calls a minute. The overlay is the one thing
 * that could run into that (by zooming about quickly), which would also stop
 * the pin and the boat getting their data, so it holds itself below.
 */
const OVERLAY_CALLS_PER_MINUTE = 420;
/**
 * Overlay data is asked for this far ahead, though the time slider only
 * reaches HOURS_AHEAD. The extra day costs nothing (a call is a call) and
 * means the data still covers the slider tomorrow, instead of all of it
 * needing to be fetched again as soon as the clock passes midnight.
 */
const OVERLAY_HOURS_FETCHED = HOURS_AHEAD + 24;
/** After a failed overlay download, try again this many times, this long apart (ms), before waiting for the map to be moved. */
const OVERLAY_RETRIES = 4;
const OVERLAY_RETRY_DELAY = 6000;
/** Where the choice of overlay is remembered between visits. */
const OVERLAY_KEY = 'earth-under-sail.overlay';
type OverlayChoice = FlowKind | 'off';

/** What the map needs from the voyage (provided by the sail screen). */
export interface VoyageAccess {
  /** Boat position and heading in radians, or null before any voyage has begun. */
  readonly boat: { lat: number; lon: number; heading: number } | null;
  readonly route: Waypoint[];
  readonly nextWaypoint: number;
  /** [longitude, latitude] in degrees. */
  readonly track: [number, number][];
  /** How near a waypoint the boat must come for it to count as reached, metres. */
  readonly arrivalRadius: number;
  /** Where the anchor lies (radians), or null if it is up. */
  readonly anchor: { lat: number; lon: number } | null;
  /** How many times smaller than the real one the globe being sailed on is (1 = true to scale). */
  readonly worldScale: number;
  /** The voyage's own clock (ms) if it is sailing in the past, or null if its time is now. */
  readonly clock: number | null;
  setRoute(waypoints: Waypoint[]): void;
}

export class MapScreen {
  readonly element: HTMLElement;
  private readonly mapView: MapView;
  private readonly panel = new ConditionsPanel();
  private readonly slider: HTMLInputElement;
  private readonly timeLabel: HTMLElement;
  private readonly offsetLabel: HTMLElement;
  private readonly usageLabel: HTMLElement;
  private readonly nowButton: HTMLButtonElement;
  private readonly sailButton: HTMLButtonElement;
  private routeSummary!: HTMLElement;
  private planButton!: HTMLButtonElement;
  private undoButton!: HTMLButtonElement;
  private clearButton!: HTMLButtonElement;
  /** True while map clicks add waypoints instead of moving the pin. */
  private planning = false;
  private showing = false;

  /** Pinned point in radians, or null. */
  private pin: { lat: number; lon: number } | null = null;
  private offsetHours = 0;
  /** Increases with every pick so a slow download for an old pin is ignored. */
  private pickSerial = 0;

  /** The cards down the left of the map: route planning, and what to show. */
  private readonly cards = el('div', 'map-cards');
  private readonly flowData: FlowData;
  /** The wind overlay's first choice of data: one grid for the whole globe, the same at every zoom. */
  private readonly windGrid = new WindGrid();
  /** True if the wind now drawn came from that grid (and not from Open-Meteo's points). */
  private overlayFromGrid = false;
  private overlay: OverlayChoice = 'wind';
  private overlayButtons = new Map<OverlayChoice, HTMLButtonElement>();
  private overlayLegend!: HTMLElement;
  private overlayStatus!: HTMLElement;
  private overlayTimer = 0;
  /** Increases with every overlay request so a slow one for an old view is ignored. */
  private overlaySerial = 0;
  private overlayTime = 0;
  /** Data calls spent on overlays lately: when (ms) and how many. */
  private overlaySpend: { at: number; cost: number }[] = [];
  /** How many times in a row the overlay has failed to download. */
  private overlayFailures = 0;
  private overlayChecked = 0;

  constructor(
    private readonly env: OpenMeteoEnvironment,
    private readonly land: LandTiles,
    private readonly voyage: VoyageAccess,
    /** Called with radians when the user asks to sail from the pinned point. */
    private readonly onSailHere: (lat: number, lon: number) => void,
  ) {
    this.element = el('div', 'screen map-screen');
    const mapContainer = el('div', 'map');
    this.element.append(mapContainer, this.panel.element);

    this.sailButton = el('button', 'button sail-here', 'Sail from here');
    this.sailButton.type = 'button';
    this.sailButton.hidden = true;
    this.sailButton.addEventListener('click', () => {
      if (this.pin) this.onSailHere(this.pin.lat, this.pin.lon);
    });
    // Above the readings, so it is never pushed out of sight on a small window.
    this.panel.element.insertBefore(this.sailButton, this.panel.element.children[2] ?? null);

    const bar = el('div', 'timebar');
    this.timeLabel = el('span', 'time-label');
    this.offsetLabel = el('span', 'time-offset');
    this.slider = el('input', 'time-slider');
    this.slider.type = 'range';
    this.slider.min = String(-HOURS_BACK);
    this.slider.max = String(HOURS_AHEAD);
    this.slider.step = '0.25';
    this.slider.value = '0';
    this.slider.setAttribute('aria-label', 'Time offset from now, hours');
    this.nowButton = el('button', 'time-now', 'Now');
    this.nowButton.type = 'button';
    this.usageLabel = el('span', 'usage');
    const labels = el('div', 'time-labels');
    labels.append(this.timeLabel, this.offsetLabel);
    bar.append(labels, this.slider, this.nowButton, this.usageLabel);
    this.element.append(bar);

    this.slider.addEventListener('input', () => {
      this.offsetHours = Number(this.slider.value);
      this.refresh();
    });
    this.nowButton.addEventListener('click', () => {
      this.offsetHours = 0;
      this.slider.value = '0';
      this.refresh();
    });

    this.mapView = new MapView(mapContainer, { onPick: (lat, lon) => this.onMapClick(lat, lon) });
    this.flowData = new FlowData(env);
    this.element.append(this.cards);
    this.buildRouteCard();
    this.buildOverlayControls();
    this.mapView.map.on('moveend', () => this.scheduleOverlay());

    const start = parseHash(location.hash);
    if (start) {
      void this.pick(start.lat, start.lon);
      this.mapView.map.jumpTo({ center: [start.lon, start.lat], zoom: 5 });
    }

    // Let a link or a typed address move the pin: #latitude,longitude in degrees.
    window.addEventListener('hashchange', () => {
      const target = parseHash(location.hash);
      if (target) void this.pick(target.lat, target.lon);
    });

    // Conditions change continuously, so keep the readout ticking.
    setInterval(() => this.refresh(), 1000);
    this.refresh();
  }

  /** Called when this screen comes to the front. */
  onShow(): void {
    this.showing = true;
    this.mapView.resize();
    this.drawVoyage(true);
    this.scheduleOverlay();
  }

  onHide(): void {
    this.showing = false;
    this.setPlanning(false);
  }

  private onMapClick(latDeg: number, lonDeg: number): void {
    if (this.planning) {
      this.voyage.setRoute([...this.voyage.route, { lat: latDeg * DEG, lon: lonDeg * DEG }]);
      this.drawVoyage(false);
    } else {
      void this.pick(latDeg, lonDeg);
    }
  }

  // ---- Route planning ----

  private buildRouteCard(): void {
    const card = el('div', 'route-card');
    card.append(el('h3', 'group-title', 'Route'));
    this.routeSummary = el('p', 'route-summary');
    const buttons = el('div', 'route-buttons');
    this.planButton = this.routeButton('Add waypoints', () => this.setPlanning(!this.planning));
    this.undoButton = this.routeButton('Undo', () => {
      this.voyage.setRoute(this.voyage.route.slice(0, -1));
      this.drawVoyage(false);
    });
    this.clearButton = this.routeButton('Clear', () => {
      this.voyage.setRoute([]);
      this.setPlanning(false);
      this.drawVoyage(false);
    });
    buttons.append(this.planButton, this.undoButton, this.clearButton);
    card.append(this.routeSummary, buttons);
    this.cards.append(card);
  }

  // ---- Wind and current drawn over the map ----

  private buildOverlayControls(): void {
    try {
      const saved = localStorage.getItem(OVERLAY_KEY);
      if (saved === 'wind' || saved === 'current' || saved === 'off') this.overlay = saved;
    } catch {
      // Storage blocked: start with the default.
    }
    const card = el('div', 'overlay-card');
    card.append(el('h3', 'group-title', 'Show on the map'));
    const buttons = el('div', 'route-buttons');
    for (const [choice, label] of [['wind', 'Wind'], ['current', 'Currents'], ['off', 'Nothing']] as [OverlayChoice, string][]) {
      const button = this.routeButton(label, () => this.setOverlay(choice));
      this.overlayButtons.set(choice, button);
      buttons.append(button);
    }
    this.overlayLegend = el('div', 'overlay-legend');
    this.overlayStatus = el('p', 'route-summary overlay-status');
    card.append(buttons, this.overlayLegend, this.overlayStatus);
    this.cards.append(card);
    this.setOverlay(this.overlay);
  }

  private setOverlay(choice: OverlayChoice): void {
    this.overlay = choice;
    try {
      localStorage.setItem(OVERLAY_KEY, choice);
    } catch {
      // Not remembered, then.
    }
    for (const [name, button] of this.overlayButtons) button.classList.toggle('is-on', name === choice);
    this.overlayLegend.replaceChildren();
    if (choice === 'off') {
      this.overlaySerial++;
      this.mapView.flow.setField(null);
      this.overlayStatus.textContent = 'Click the map to read every condition at a point.';
      return;
    }
    // The colour scale, in knots.
    const bands = FLOW_SCALES[choice];
    bands.forEach((band, i) => {
      const cell = el('span', 'overlay-band', i === bands.length - 1 ? `${bands[i - 1].upTo}+` : String(i === 0 ? 0 : bands[i - 1].upTo));
      cell.style.borderTopColor = band.colour;
      this.overlayLegend.append(cell);
    });
    this.overlayLegend.append(el('span', 'overlay-unit', 'kn'));
    void this.loadOverlay();
  }

  /** The view has changed: fetch the overlay for it once the map has been still for a moment. */
  private scheduleOverlay(): void {
    window.clearTimeout(this.overlayTimer);
    if (this.overlay === 'off' || !this.showing) return;
    this.overlayFailures = 0;
    // Straight away, draw what is already held for the new view (from this lattice or a coarser one).
    this.showOverlay(this.overlay);
    this.overlayTimer = window.setTimeout(() => void this.loadOverlay(), OVERLAY_SETTLE);
  }

  private async loadOverlay(): Promise<void> {
    const kind = this.overlay;
    if (kind === 'off' || !this.showing) return;
    window.clearTimeout(this.overlayTimer);
    const serial = ++this.overlaySerial;
    const box = this.mapView.flow.viewBox();
    const now = Date.now();
    const what = kind === 'wind' ? 'wind' : 'currents';
    // (All times of day and date here are the map's own: the voyage's, if it is sailing in the past.)
    const base = this.baseTime;
    const from = base - HOURS_BACK * HOUR_MS;
    const mustReach = base + HOURS_AHEAD * HOUR_MS;
    // Show at once whatever is already loaded for this view, then fill in the rest.
    this.showOverlay(kind, box);
    // Wind comes from the whole-globe grid when that can be had: the same picture at every zoom, and no data calls.
    const time = this.displayTime;
    if (kind === 'wind' && this.windGrid.usable(time)) {
      if (this.windGrid.has(box, time)) {
        this.overlayStatus.textContent = this.overlayNote(kind);
        return;
      }
      this.overlayStatus.textContent = 'Loading wind for this view…';
      try {
        await this.windGrid.load(box, time);
        if (serial !== this.overlaySerial) return;
        this.showOverlay(kind, box);
        this.overlayStatus.textContent = this.overlayNote(kind);
        return;
      } catch {
        // The grid's server is not answering, or has nothing for this time: fall back on Open-Meteo's points, below.
        if (serial !== this.overlaySerial) return;
      }
    }
    const needed = this.flowData.missing(kind, box, from, mustReach);
    if (needed === 0) {
      this.overlayStatus.textContent = this.overlayNote(kind);
      return;
    }
    this.overlaySpend = this.overlaySpend.filter((s) => now - s.at < 60_000);
    const lately = this.overlaySpend.reduce((sum, s) => sum + s.cost, 0);
    if (lately + needed > OVERLAY_CALLS_PER_MINUTE && lately > 0) {
      // What is on screen stays on screen meanwhile.
      this.overlayStatus.textContent = `More detail for this view in a moment (pacing downloads to stay within the data service's limits)…`;
      this.overlayTimer = window.setTimeout(() => void this.loadOverlay(), 5000);
      return;
    }
    this.overlayStatus.textContent = `Loading ${what} for this view…`;
    const before = this.env.usage.cost;
    try {
      await this.flowData.load(kind, box, from, base + OVERLAY_HOURS_FETCHED * HOUR_MS, mustReach);
    } catch (err) {
      // Parts of the view may have arrived even so: draw them, and try again shortly for the rest.
      if (serial !== this.overlaySerial) return;
      this.showOverlay(kind, box);
      this.overlayFailures++;
      const why = err instanceof Error ? err.message : String(err);
      if (err instanceof DataLimitError && err.refusal.limit !== 'minute') {
        // Not worth trying again soon. (The overlays stop well short of the allowance: what is left is kept for sailing.)
        this.overlayStatus.textContent = `No more ${what} can be loaded for now: the map's share of the free weather data is used, and the rest is kept for sailing. What is loaded stays on screen.`;
      } else if (this.overlayFailures <= OVERLAY_RETRIES) {
        this.overlayStatus.textContent = `Could not load all of the ${what} (${why}). Trying again…`;
        this.overlayTimer = window.setTimeout(() => void this.loadOverlay(), OVERLAY_RETRY_DELAY);
      } else {
        this.overlayStatus.textContent = `Could not load the ${what}: ${why}. Move the map to try again.`;
      }
      return;
    } finally {
      this.overlaySpend.push({ at: Date.now(), cost: this.env.usage.cost - before });
    }
    this.overlayFailures = 0;
    if (serial !== this.overlaySerial) return;
    this.showOverlay(kind, box);
    this.overlayStatus.textContent = this.overlayNote(kind);
  }

  private overlayNote(kind: FlowKind): string {
    if (kind === 'current') return 'Surface currents, tides included, at the time shown below. Sea only. Click the map for exact values at a point.';
    return this.overlayFromGrid
      ? "Wind 10 m above the sea, from NOAA's GFS model: the three-hourly step nearest the time shown below. Click the map for exact values at a point."
      : 'Wind 10 m above the sea, at the time shown below. A broad picture when zoomed out: click the map for exact values at a point.';
  }

  private showOverlay(kind: FlowKind, box = this.mapView.flow.viewBox()): void {
    this.overlayTime = this.displayTime;
    const grid = kind === 'wind' ? this.windGrid.field(box, this.overlayTime) : null;
    this.overlayFromGrid = grid !== null;
    this.mapView.flow.setField(grid ?? this.flowData.field(kind, box, this.overlayTime));
  }

  private routeButton(label: string, onClick: () => void): HTMLButtonElement {
    const button = el('button', 'button', label);
    button.type = 'button';
    button.addEventListener('click', onClick);
    return button;
  }

  private setPlanning(on: boolean): void {
    this.planning = on;
    this.planButton.textContent = on ? 'Done' : 'Add waypoints';
    this.planButton.classList.toggle('is-on', on);
    this.drawVoyage(false);
  }

  /** Redraw the boat, its track and the route, and refresh the route summary. */
  private drawVoyage(recentre: boolean): void {
    const { boat, route, nextWaypoint } = this.voyage;
    if (boat) this.mapView.setBoat(boat.lat / DEG, boat.lon / DEG, boat.heading / DEG, recentre);
    void this.mapView.setTrack(this.voyage.track);
    const radius = this.voyage.arrivalRadius;
    void this.mapView.setRoute(route, boat, nextWaypoint, radius);
    const anchor = this.voyage.anchor;
    this.mapView.setAnchor(anchor && boat ? { latDeg: anchor.lat / DEG, lonDeg: anchor.lon / DEG } : null);

    const ahead = route.slice(nextWaypoint);
    let distance = 0;
    let at = boat ?? ahead[0];
    for (const w of ahead) {
      distance += geodesicInverse(at, w).distance;
      at = w;
    }
    const nmi = distance / NAUTICAL_MILE;
    const miles = (n: number) => `${n < 100 ? n.toFixed(1) : n.toFixed(0)} nmi`;
    // On a shrunken globe the map still shows real distances; the boat has less far to sail.
    const scale = this.voyage.worldScale;
    const length = scale > 1 ? `${miles(nmi)} on the map (${miles(nmi / scale)} to sail with the world at 1/${scale} size)` : miles(nmi);
    // Say how exactly a waypoint is sailed to: it matters when threading a harbour mouth.
    const within = `The boat turns for the next waypoint once it is within ${Math.round(radius)} m of one (the ring drawn round each, to scale).`;
    if (this.planning) this.routeSummary.textContent = `Click the map to add waypoints. ${route.length} so far, ${length}. ${within}`;
    else if (route.length === 0) this.routeSummary.textContent = 'No route. Add waypoints, then press F on the Sail tab to have the boat follow them.';
    else if (ahead.length === 0) this.routeSummary.textContent = `All ${route.length} waypoints reached.`;
    else this.routeSummary.textContent = `${ahead.length} of ${route.length} waypoints to go, ${length}${boat ? ' from the boat' : ''}. ${within}`;
    this.undoButton.disabled = route.length === 0;
    this.clearButton.disabled = route.length === 0;
  }

  /** What "now" means on the map: the real present, or the voyage's own time if it is sailing in the past. */
  private get baseTime(): number {
    return this.voyage.clock ?? Date.now();
  }

  private get displayTime(): number {
    return this.baseTime + this.offsetHours * HOUR_MS;
  }

  private async pick(latDeg: number, lonDeg: number): Promise<void> {
    const serial = ++this.pickSerial;
    const pin = { lat: latDeg * DEG, lon: lonDeg * DEG };
    this.pin = pin;
    this.mapView.setPin(latDeg, lonDeg);
    void this.mapView.setGridPoints(this.env.weather.cornersOf(latDeg, lonDeg));
    history.replaceState(null, '', `#${latDeg.toFixed(4)},${lonDeg.toFixed(4)}`);

    if (!this.env.isLoaded(pin.lat, pin.lon, this.displayTime)) this.panel.showLoading(pin.lat, pin.lon);
    // Find out whether the pin is on land. If the map cannot be fetched, the ocean data decides instead.
    void this.land.ensure(pin.lat, pin.lon, 300).then(() => serial === this.pickSerial && this.refresh(), () => undefined);
    try {
      const now = this.baseTime;
      await this.env.ensure(pin.lat, pin.lon, now - HOURS_BACK * HOUR_MS, now + HOURS_AHEAD * HOUR_MS);
    } catch (err) {
      if (serial === this.pickSerial) this.panel.showError(err instanceof Error ? err.message : String(err));
      return;
    }
    if (serial === this.pickSerial) this.refresh();
  }

  private refresh(): void {
    const t = this.displayTime;
    this.timeLabel.textContent = `${formatUtc(t)}  ·  ${formatLocal(t)} local`;
    const past = this.voyage.clock !== null;
    // Sailing in the past, the map shows the voyage's day: "later" there is on record too, not a forecast.
    this.offsetLabel.textContent =
      this.offsetHours === 0 ? (past ? 'Voyage time' : 'Live') : `${this.offsetHours > 0 ? (past ? 'Later +' : 'Forecast +') : (past ? 'Earlier −' : 'Past −')}${formatOffset(Math.abs(this.offsetHours))}`;
    this.offsetLabel.classList.toggle('is-live', this.offsetHours === 0);
    this.nowButton.disabled = this.offsetHours === 0;
    // The count is of the last 24 hours and is kept between sessions (see data/budget.ts).
    this.usageLabel.textContent = `Data calls, last 24 hours: ${Math.round(this.env.budget.lastDay).toLocaleString('en-GB')} of 10,000`;

    // The boat keeps sailing while the map is up: follow it.
    if (this.showing) this.drawVoyage(false);
    // Keep the overlay in step with the time shown, as the clock runs or the slider is dragged.
    if (this.showing && this.overlay !== 'off' && Math.abs(t - this.overlayTime) > OVERLAY_TIME_STEP) {
      this.showOverlay(this.overlay);
      // The wind grid is fetched a step at a time: when the time shown moves on to a step not yet here, go and get it.
      if (this.overlay === 'wind' && this.windGrid.usable(t) && !this.windGrid.has(this.mapView.flow.viewBox(), t)) this.scheduleOverlay();
      // A voyage in the past with time running fast outruns what was fetched: fetch more as it goes.
      if (past && Date.now() - this.overlayChecked > 8000) {
        this.overlayChecked = Date.now();
        void this.loadOverlay();
      }
    }

    if (!this.pin) return;
    const c = this.env.sample(this.pin.lat, this.pin.lon, t);
    if (!c) {
      // Never leave values from another time on screen.
      this.panel.showLoading(this.pin.lat, this.pin.lon);
      this.sailButton.hidden = true;
      return;
    }
    // Only offer to sail where there is water. The land map knows best (and
    // includes lakes); until it has loaded, go by whether there is ocean data.
    const onLand = this.land.isLand(this.pin.lat, this.pin.lon);
    const hasOceanData = c.current !== null || c.waves !== null;
    this.sailButton.hidden = onLand === null ? !hasOceanData : onLand;
    this.panel.setPlace(onLand === null ? null : onLand ? 'land' : hasOceanData ? 'sea' : 'inland water');
    const later = this.env.sample(this.pin.lat, this.pin.lon, t + 10 * 60_000);
    const rate = c.seaLevel !== null && later && later.seaLevel !== null ? (later.seaLevel - c.seaLevel) * 6 : null;
    this.panel.show(this.pin.lat, this.pin.lon, c, rate);
  }
}

function formatOffset(hours: number): string {
  if (hours >= 24) return `${Math.floor(hours / 24)} d ${Math.round(hours % 24)} h`;
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function parseHash(hash: string): { lat: number; lon: number } | null {
  const m = /^#(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(hash);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

