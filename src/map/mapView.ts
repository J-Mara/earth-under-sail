/**
 * The globe map: a true globe projection with OpenStreetMap-based tiles.
 * Used to pick locations, show the boat, and (later) plan routes.
 */

import { Map as MapLibreMap, Marker, NavigationControl, ScaleControl, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { geodesicDirect, geodesicInverse } from '../sim/geo/geodesy';
import { FlowOverlay } from './flowOverlay';
import { DEG } from '../sim/units';
// MapLibre runs tile decoding in a web worker. Let the bundler package it.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

setWorkerUrl(workerUrl);

/** Free vector tiles and style from OpenFreeMap (OpenStreetMap data, no API key). */
const STYLE_URL = 'https://tiles.openfreemap.org/styles/fiord';

const OPEN_METEO_CREDIT = '<a href="https://open-meteo.com/" target="_blank" rel="noopener">Weather data by Open-Meteo.com</a>';
/** The wind overlay's grid: NOAA's GFS model, served by PacIOOS (see data/windGrid.ts). PacIOOS asks to be acknowledged. */
const WIND_GRID_CREDIT = 'Wind overlay: NOAA GFS via <a href="https://www.pacioos.hawaii.edu/" target="_blank" rel="noopener">PacIOOS</a>';

export interface MapViewOptions {
  /** Called with degrees when the user clicks the map. */
  onPick: (latDeg: number, lonDeg: number) => void;
  center?: [lonDeg: number, latDeg: number];
  zoom?: number;
}

export class MapView {
  readonly map: MapLibreMap;
  /** Wind or current drawn over the map as moving streaks. */
  readonly flow: FlowOverlay;
  private pin: Marker | null = null;
  private boat: Marker | null = null;
  private anchor: Marker | null = null;
  private waypointMarkers: Marker[] = [];
  private ready: Promise<void>;

  constructor(container: HTMLElement, opts: MapViewOptions) {
    this.map = new MapLibreMap({
      container,
      style: STYLE_URL,
      center: opts.center ?? [-35.9, 25.25],
      zoom: opts.zoom ?? 1.6,
      attributionControl: { compact: false, customAttribution: [OPEN_METEO_CREDIT, WIND_GRID_CREDIT] },
      maxPitch: 0,
      dragRotate: false,
    });
    this.map.addControl(new NavigationControl({ showCompass: false }), 'bottom-left');
    this.map.addControl(new ScaleControl({ unit: 'nautical' }), 'bottom-left');
    this.map.touchZoomRotate.disableRotation();

    this.ready = new Promise((resolve) => {
      this.map.on('style.load', () => {
        this.map.setProjection({ type: 'globe' });
        this.map.setSky({ 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.6, 5, 0.3, 7, 0] });
        this.recolour();
        this.addGridLayer();
        this.addVoyageLayers();
        resolve();
      });
    });

    this.flow = new FlowOverlay(this.map);
    this.map.on('click', (e) => opts.onPick(e.lngLat.lat, wrapLon(e.lngLat.lng)));
    this.map.getCanvas().style.cursor = 'crosshair';
  }

  /** Place (or move) the pin. */
  setPin(latDeg: number, lonDeg: number): void {
    if (!this.pin) {
      this.pin = new Marker({ color: '#f4b942' }).setLngLat([lonDeg, latDeg]).addTo(this.map);
    } else {
      this.pin.setLngLat([lonDeg, latDeg]);
    }
  }

  /**
   * Show the boat's position and heading (degrees).
   * @param recentre move the map to the boat if it is out of view
   */
  setBoat(latDeg: number, lonDeg: number, headingDeg: number, recentre = false): void {
    if (!this.boat) {
      const element = document.createElement('div');
      element.className = 'boat-marker';
      element.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M12 2 C17 8 17 16 15 22 L9 22 C7 16 7 8 12 2 Z" /></svg>';
      this.boat = new Marker({ element, rotationAlignment: 'map' }).setLngLat([lonDeg, latDeg]).addTo(this.map);
    }
    this.boat.setLngLat([lonDeg, latDeg]).setRotation(headingDeg);
    // Bring the boat into view if it has sailed off the visible part of the map.
    if (recentre && !this.map.getBounds().contains([lonDeg, latDeg])) this.map.easeTo({ center: [lonDeg, latDeg], duration: 800 });
  }

  /**
   * Draw the planned route: numbered waypoints joined by great-circle legs,
   * starting from the boat if there is one.
   * @param waypoints positions in radians
   * @param next index of the waypoint being sailed to; earlier ones are drawn faded
   * @param radius how near the boat must come to a waypoint for it to count as reached, metres.
   *   Drawn to scale as a ring round each one, so it only shows when zoomed well in.
   */
  async setRoute(waypoints: { lat: number; lon: number }[], from: { lat: number; lon: number } | null, next: number, radius: number): Promise<void> {
    await this.ready;
    for (const marker of this.waypointMarkers) marker.remove();
    this.waypointMarkers = waypoints.map((w, i) => {
      const element = document.createElement('div');
      element.className = `waypoint-marker${i < next ? ' is-passed' : ''}`;
      element.textContent = String(i + 1);
      return new Marker({ element }).setLngLat([w.lon / DEG, w.lat / DEG]).addTo(this.map);
    });

    const ahead = waypoints.slice(next);
    const stops = from ? [from, ...ahead] : ahead;
    const line: [number, number][] = [];
    for (let i = 0; i + 1 < stops.length; i++) appendGreatCircle(line, stops[i], stops[i + 1]);
    this.map.getSource<GeoJSONSource>('route-line')?.setData(lineFeature(line));
    this.map.getSource<GeoJSONSource>('route-rings')?.setData({
      type: 'FeatureCollection',
      features: ahead.map((w) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring(w, radius)] } })),
    });
  }

  /** Show where the anchor lies (degrees), or pass null when it is up. */
  setAnchor(at: { latDeg: number; lonDeg: number } | null): void {
    if (!at) {
      this.anchor?.remove();
      this.anchor = null;
      return;
    }
    if (!this.anchor) {
      const element = document.createElement('div');
      element.className = 'anchor-marker';
      element.textContent = '⚓';
      element.title = 'Anchor';
      this.anchor = new Marker({ element, anchor: 'bottom' }).setLngLat([at.lonDeg, at.latDeg]).addTo(this.map);
    }
    this.anchor.setLngLat([at.lonDeg, at.latDeg]);
  }

  /** Draw where the boat has been. Points are [longitude, latitude] in degrees. */
  async setTrack(points: [number, number][]): Promise<void> {
    await this.ready;
    // Keep longitudes continuous so a track across the date line is not drawn the long way round.
    const line: [number, number][] = [];
    for (const [lon, lat] of points) line.push([line.length ? unwrap(lon, line[line.length - 1][0]) : lon, lat]);
    this.map.getSource<GeoJSONSource>('track-line')?.setData(lineFeature(line));
  }

  /** Show the data grid points that the pin's values are blended from. */
  async setGridPoints(points: { lat: number; lon: number }[]): Promise<void> {
    await this.ready;
    const source = this.map.getSource<GeoJSONSource>('grid-points');
    source?.setData({
      type: 'FeatureCollection',
      features: points.map((p) => ({
        type: 'Feature',
        properties: {},
        geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      })),
    });
  }

  flyTo(latDeg: number, lonDeg: number, zoom?: number): void {
    this.map.flyTo({ center: [lonDeg, latDeg], zoom: zoom ?? Math.max(this.map.getZoom(), 4), duration: 1200 });
  }

  resize(): void {
    this.map.resize();
  }

  /** The stock style has land and sea almost the same shade. A chart needs them distinct. */
  private recolour(): void {
    type ColourProperty = 'background-color' | 'fill-color' | 'line-color' | 'text-color';
    const paint: [layer: string, property: ColourProperty, value: string][] = [
      ['background', 'background-color', '#46525f'],
      ['water', 'fill-color', '#0d2a45'],
      ['waterway', 'line-color', '#0d2a45'],
      ['landcover_wood', 'fill-color', 'rgba(74, 100, 86, 0.55)'],
      ['landcover_ice_shelf', 'fill-color', '#8fa3b5'],
      ['park', 'fill-color', 'rgba(74, 100, 86, 0.4)'],
      ['water_name', 'text-color', '#7d9bb8'],
    ];
    for (const [layer, property, value] of paint) {
      if (this.map.getLayer(layer)) this.map.setPaintProperty(layer, property, value);
    }
  }

  private addVoyageLayers(): void {
    this.map.addSource('track-line', { type: 'geojson', data: lineFeature([]) });
    this.map.addLayer({
      id: 'track-line',
      type: 'line',
      source: 'track-line',
      paint: { 'line-color': '#fdfbf5', 'line-width': 2, 'line-opacity': 0.75 },
    });
    this.map.addSource('route-line', { type: 'geojson', data: lineFeature([]) });
    this.map.addLayer({
      id: 'route-line',
      type: 'line',
      source: 'route-line',
      paint: { 'line-color': '#f4b942', 'line-width': 2, 'line-dasharray': [2, 2] },
    });
    // How close counts as "there", true to scale.
    this.map.addSource('route-rings', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    this.map.addLayer({
      id: 'route-rings',
      type: 'fill',
      source: 'route-rings',
      paint: { 'fill-color': 'rgba(244, 185, 66, 0.18)', 'fill-outline-color': '#f4b942' },
    });
  }

  private addGridLayer(): void {
    this.map.addSource('grid-points', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    this.map.addLayer({
      id: 'grid-points',
      type: 'circle',
      source: 'grid-points',
      minzoom: 5,
      paint: {
        'circle-radius': 4,
        'circle-color': 'rgba(244, 185, 66, 0.25)',
        'circle-stroke-color': '#f4b942',
        'circle-stroke-width': 1.5,
      },
    });
  }
}

const wrapLon = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;

const lineFeature = (coordinates: [number, number][]) => ({
  type: 'Feature' as const,
  properties: {},
  geometry: { type: 'LineString' as const, coordinates },
});

/** A circle on the globe round a point (radians), as a closed loop of [longitude, latitude] in degrees. */
function ring(centre: { lat: number; lon: number }, radius: number): [number, number][] {
  const points: [number, number][] = [];
  for (let k = 0; k <= 48; k++) {
    const p = geodesicDirect(centre, ((k % 48) / 48) * 2 * Math.PI, radius);
    const lonDeg = p.lon / DEG;
    points.push([points.length ? unwrap(lonDeg, points[0][0]) : lonDeg, p.lat / DEG]);
  }
  return points;
}

/** Shift a longitude by whole turns to sit within 180 degrees of the previous one. */
const unwrap = (lonDeg: number, previous: number): number => lonDeg + 360 * Math.round((previous - lonDeg) / 360);

/**
 * Add the shortest path between two points to a line, as many short
 * segments. On a globe the shortest path is a great circle, which is a
 * curve on most flat maps, so it cannot be drawn as one straight stroke.
 */
function appendGreatCircle(line: [number, number][], a: { lat: number; lon: number }, b: { lat: number; lon: number }): void {
  const leg = geodesicInverse(a, b);
  const pieces = Math.min(96, Math.max(1, Math.ceil(leg.distance / 40_000)));
  const push = (lat: number, lon: number) => {
    const lonDeg = lon / DEG;
    line.push([line.length ? unwrap(lonDeg, line[line.length - 1][0]) : lonDeg, lat / DEG]);
  };
  if (line.length === 0) push(a.lat, a.lon);
  for (let k = 1; k <= pieces; k++) {
    if (k === pieces) push(b.lat, b.lon);
    else {
      const p = geodesicDirect(a, leg.initialBearing, (leg.distance * k) / pieces);
      push(p.lat, p.lon);
    }
  }
}
