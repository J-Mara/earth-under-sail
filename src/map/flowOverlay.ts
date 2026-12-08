/**
 * Wind or current drawn over the map as drifting streaks, in the manner of
 * earth.nullschool.net (an inspiration only: no code is shared with it).
 *
 * A few hundred particles are scattered over the visible map. Each frame
 * every one is carried a little way by the flow where it is, and a short
 * line is drawn from where it was to where it is now. Older lines fade, so
 * each particle leaves a trail, and together the trails trace out the flow.
 * Colour shows speed.
 *
 * The streaks are drawn on a canvas laid over the map. Positions are kept
 * as latitude and longitude and turned into screen points by the map, so
 * they sit correctly on the globe whatever the view.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { sampleFlow, type Box, type FlowField, type FlowKind } from '../data/flowField';
import { DEG, KNOT } from '../sim/units';

/** One band of the colour scale: flows up to this speed (knots) are drawn in this colour. */
interface Band {
  upTo: number;
  colour: string;
}

export const FLOW_SCALES: Record<FlowKind, Band[]> = {
  wind: [
    { upTo: 4, colour: '#9db7d6' },
    { upTo: 8, colour: '#6fd3e8' },
    { upTo: 12, colour: '#69e09b' },
    { upTo: 17, colour: '#d7e85b' },
    { upTo: 22, colour: '#f7c043' },
    { upTo: 28, colour: '#f58a3c' },
    { upTo: 34, colour: '#ef5350' },
    { upTo: 48, colour: '#e056c8' },
    { upTo: Infinity, colour: '#ffffff' },
  ],
  current: [
    { upTo: 0.2, colour: '#9db7d6' },
    { upTo: 0.5, colour: '#6fd3e8' },
    { upTo: 1, colour: '#69e09b' },
    { upTo: 1.5, colour: '#d7e85b' },
    { upTo: 2.5, colour: '#f7c043' },
    { upTo: 4, colour: '#f58a3c' },
    { upTo: Infinity, colour: '#ef5350' },
  ],
};

/** A flow of this speed (m/s) crosses the screen at STREAK_SPEED pixels per second, whatever the zoom. */
const TYPICAL_SPEED: Record<FlowKind, number> = { wind: 8, current: 0.5 };
const STREAK_SPEED = 30;
/** One particle for about this many square pixels of map, within these limits. */
const AREA_PER_PARTICLE = 950;
const MIN_PARTICLES = 250;
const MAX_PARTICLES = 1300;
/** Particles are replaced after a few seconds so they do not all end up bunched where the flow converges. */
const MIN_LIFE = 2.5;
const MAX_LIFE = 6.5;
/** Share of each trail's brightness removed per frame. */
const FADE = 0.07;

export class FlowOverlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private field: FlowField | null = null;
  private count = 0;
  private lon = new Float32Array(0);
  private lat = new Float32Array(0);
  private age = new Float32Array(0);
  private life = new Float32Array(0);
  /** Where each particle was last drawn, CSS pixels; NaN if it has not been drawn yet. */
  private px = new Float32Array(0);
  private py = new Float32Array(0);
  private width = 0;
  private height = 0;
  private lastFrame = 0;
  private running = false;
  /** Screen pixels per degree of latitude at the middle of the view. */
  private pixelsPerDegree = 1;
  /** Cosine of the furthest angle from the centre of the view that is on the near side of the globe. */
  private horizonCos = -1;
  private centreLat = 0;
  private centreLon = 0;
  private readonly flow = { east: 0, north: 0 };
  private readonly paths: Path2D[] = [];

  constructor(private readonly map: MapLibreMap) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'flow-overlay';
    // Above the map itself, below the pin, boat and waypoint markers.
    const mapCanvas = map.getCanvas();
    mapCanvas.parentElement!.insertBefore(this.canvas, mapCanvas.nextSibling);
    this.ctx = this.canvas.getContext('2d')!;

    // While the map is being moved the old trails are in the wrong place: wipe them and start again.
    map.on('move', () => this.viewChanged());
    map.on('resize', () => this.viewChanged());
    this.viewChanged();
  }

  /** Show this flow, or nothing if null. */
  setField(field: FlowField | null): void {
    const changedKind = field?.kind !== this.field?.kind;
    this.field = field;
    if (!field || changedKind) this.clear();
    if (field && !this.running) {
      this.running = true;
      this.lastFrame = performance.now();
      requestAnimationFrame((t) => this.frame(t));
    }
  }

  /**
   * The part of the world in view, as a box of latitude and longitude, with a
   * little margin. On the globe this is at most the near hemisphere.
   */
  viewBox(): Box {
    this.measureView();
    // Angular radius of what is on screen: as far as the screen's corners, or the globe's horizon if that is nearer.
    let radius = 0;
    let wholeScreenIsMap = true;
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    const centreLat = this.centreLat / DEG;
    const centreLon = this.centreLon / DEG;
    const samples: [number, number][] = [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]];
    for (const [fx, fy] of samples) {
      const at = this.map.unproject([fx * this.width, fy * this.height]);
      const back = this.map.project(at);
      // A corner that is off the edge of the globe does not survive the round trip: the view reaches the horizon.
      const offGlobe = Math.hypot(back.x - fx * this.width, back.y - fy * this.height) > 2;
      if (offGlobe) wholeScreenIsMap = false;
      const angle = offGlobe ? Math.acos(this.horizonCos) : Math.min(Math.acos(this.horizonCos), angleBetween(this.centreLat, this.centreLon, at.lat * DEG, at.lng * DEG));
      radius = Math.max(radius, angle);
      const across = wrapLon(at.lng - centreLon);
      minLat = Math.min(minLat, at.lat);
      maxLat = Math.max(maxLat, at.lat);
      minLon = Math.min(minLon, across);
      maxLon = Math.max(maxLon, across);
    }
    const r = (radius / DEG) * 1.05;
    // Zoomed well in, the view is near enough a rectangle of latitude and longitude: use just that.
    if (wholeScreenIsMap && r < 25) {
      const padLat = 0.04 * (maxLat - minLat);
      const padLon = 0.04 * (maxLon - minLon);
      return {
        south: Math.max(-90, minLat - padLat),
        north: Math.min(90, maxLat + padLat),
        west: wrapLon(centreLon + minLon - padLon),
        east: wrapLon(centreLon + maxLon + padLon),
        centreLat,
        centreLon,
        radius: r,
      };
    }
    const south = Math.max(-90, centreLat - r);
    const north = Math.min(90, centreLat + r);
    // Near a pole, or zoomed right out, every longitude is in view.
    const widest = Math.max(Math.abs(south), Math.abs(north));
    const lonReach = widest >= 89 ? 180 : r / Math.cos(widest * DEG);
    const all = lonReach >= 179;
    return { south, north, west: all ? -180 : wrapLon(centreLon - lonReach), east: all ? 180 : wrapLon(centreLon + lonReach), centreLat, centreLon, radius: r };
  }

  private viewChanged(): void {
    this.measureView();
    this.clear();
    // After a change of zoom the particles are all bunched where the old view was (or strewn far outside the new one): scatter them afresh.
    const zoom = this.map.getZoom();
    if (Math.abs(zoom - this.lastZoom) > 0.25) {
      this.lastZoom = zoom;
      this.life.fill(-1);
    }
  }

  private lastZoom = NaN;

  /** Size the canvas to the map and work out the scale and the horizon of the present view. */
  private measureView(): void {
    const container = this.map.getContainer();
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.max(1, Math.round(width * ratio));
      this.canvas.height = Math.max(1, Math.round(height * ratio));
      this.canvas.style.width = `${width}px`;
      this.canvas.style.height = `${height}px`;
      this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      this.resizeParticles(Math.round(Math.min(MAX_PARTICLES, Math.max(MIN_PARTICLES, (width * height) / AREA_PER_PARTICLE))));
    }
    const centre = this.map.getCenter();
    this.centreLat = centre.lat * DEG;
    this.centreLon = centre.lng * DEG;
    // Scale: how many pixels a small step north covers at the centre of the view.
    const step = centre.lat > 0 ? -0.2 : 0.2;
    const a = this.map.project([centre.lng, centre.lat]);
    const b = this.map.project([centre.lng, centre.lat + step]);
    this.pixelsPerDegree = Math.max(1e-3, Math.hypot(b.x - a.x, b.y - a.y) / Math.abs(step));

    // Horizon: step away from the centre along a meridian until a point no longer
    // comes back from a trip to the screen and back, which means it is round the far side.
    const away = centre.lat > 0 ? -1 : 1;
    let visible = 0;
    let hidden = 90;
    for (let i = 0; i < 12; i++) {
      const mid = (visible + hidden) / 2;
      const lat = centre.lat + away * mid;
      const back = this.map.unproject(this.map.project([centre.lng, lat]));
      if (Math.abs(back.lat - lat) < 0.5 && Math.abs(wrapLon(back.lng - centre.lng)) < 0.5) visible = mid;
      else hidden = mid;
    }
    // If even 90 degrees away is in view, the map is flat (or nearly) and nothing is hidden.
    this.horizonCos = visible > 89 ? -1 : Math.cos(visible * 0.97 * DEG);
  }

  private resizeParticles(count: number): void {
    this.count = count;
    this.lon = new Float32Array(count);
    this.lat = new Float32Array(count);
    this.age = new Float32Array(count);
    this.life = new Float32Array(count).fill(-1); // every one due for placing
    this.px = new Float32Array(count).fill(NaN);
    this.py = new Float32Array(count).fill(NaN);
  }

  private clear(): void {
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.px.fill(NaN);
    this.py.fill(NaN);
  }

  /** Put a particle somewhere new: a random spot on the screen, turned into a place on the map. */
  private spawn(i: number): void {
    const at = this.map.unproject([Math.random() * this.width, Math.random() * this.height]);
    this.lon[i] = wrapLon(at.lng);
    this.lat[i] = Math.max(-89.5, Math.min(89.5, at.lat));
    this.age[i] = 0;
    this.life[i] = MIN_LIFE + Math.random() * (MAX_LIFE - MIN_LIFE);
    this.px[i] = NaN;
    this.py[i] = NaN;
  }

  private frame(now: number): void {
    const field = this.field;
    if (!field) {
      this.running = false;
      return;
    }
    requestAnimationFrame((t) => this.frame(t));
    const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    // Nothing to draw while the map screen is hidden behind the sailing view.
    if (this.canvas.offsetParent === null || this.width === 0) return;

    const ctx = this.ctx;
    // Fade what is there, so each streak leaves a tail that dies away.
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = `rgba(0, 0, 0, ${FADE})`;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.globalCompositeOperation = 'source-over';

    const bands = FLOW_SCALES[field.kind];
    for (let b = 0; b < bands.length; b++) this.paths[b] = new Path2D();
    // Degrees of latitude travelled per second by a flow of 1 m/s, sped up so it can be seen moving.
    const degreesPerMetrePerSecond = STREAK_SPEED / this.pixelsPerDegree / TYPICAL_SPEED[field.kind];
    const flow = this.flow;
    const sinC = Math.sin(this.centreLat);
    const cosC = Math.cos(this.centreLat);

    for (let i = 0; i < this.count; i++) {
      this.age[i] += dt;
      if (this.age[i] > this.life[i]) this.spawn(i);
      if (!sampleFlow(field, this.lat[i], this.lon[i], flow)) {
        // No data here (land, for currents): try somewhere else next frame.
        this.life[i] = -1;
        continue;
      }
      const latRad = this.lat[i] * DEG;
      this.lat[i] += flow.north * degreesPerMetrePerSecond * dt;
      this.lon[i] += (flow.east * degreesPerMetrePerSecond * dt) / Math.max(0.05, Math.cos(latRad));
      if (Math.abs(this.lat[i]) > 89.5) {
        this.life[i] = -1;
        continue;
      }
      // Skip anything round the back of the globe.
      const facing = sinC * Math.sin(latRad) + cosC * Math.cos(latRad) * Math.cos(this.lon[i] * DEG - this.centreLon);
      if (facing < this.horizonCos) {
        this.life[i] = -1;
        continue;
      }
      const p = this.map.project([this.lon[i], this.lat[i]]);
      const x0 = this.px[i];
      const y0 = this.py[i];
      this.px[i] = p.x;
      this.py[i] = p.y;
      if (p.x < -20 || p.y < -20 || p.x > this.width + 20 || p.y > this.height + 20) {
        this.life[i] = -1;
        continue;
      }
      if (x0 !== x0 || Math.hypot(p.x - x0, p.y - y0) > 30) continue; // first sighting, or a jump: no line
      const knots = Math.hypot(flow.east, flow.north) / KNOT;
      let band = 0;
      while (knots > bands[band].upTo) band++;
      this.paths[band].moveTo(x0, y0);
      this.paths[band].lineTo(p.x, p.y);
    }

    ctx.lineWidth = 1.4;
    ctx.lineCap = 'round';
    for (let b = 0; b < bands.length; b++) {
      ctx.strokeStyle = bands[b].colour;
      ctx.stroke(this.paths[b]);
    }
  }
}

/** Angle between two places as seen from the centre of the Earth, radians. Inputs in radians. */
function angleBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const c = Math.sin(lat1) * Math.sin(lat2) + Math.cos(lat1) * Math.cos(lat2) * Math.cos(lon2 - lon1);
  return Math.acos(Math.min(1, Math.max(-1, c)));
}

const wrapLon = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
