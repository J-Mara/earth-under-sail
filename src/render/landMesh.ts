/**
 * Land near the boat, drawn as simple low hills.
 *
 * The shoreline comes from the same land/water map that stops the boat, so
 * what you see is what you hit. Heights are NOT real: the ground simply
 * rises with distance from the water, enough to make a coast readable from
 * the helm. Real elevation data could replace this later.
 */

import * as THREE from 'three';
import type { LandSource } from '../sim/env/land';
import { meridionalRadius, primeVerticalRadius } from '../sim/geo/geodesy';
import type { World } from '../sim/world';

/**
 * The grid is fine near the boat and stretches with distance, so one mesh
 * gives a shoreline accurate to a boat length close by and still shows
 * headlands several kilometres off.
 */
const GRID = 241;
const HALF = (GRID - 1) / 2;
/** Metres between grid lines at the centre. */
const NEAR_STEP = 12;
/** Extra reach added by the stretch at the grid's edge, metres. Total reach is about 8.4 km. */
const FAR_REACH = 7000;
/** Rebuild once the boat has moved this far from where the land was last built, metres. */
const REBUILD_DISTANCE = 150;
/** Shortest time between rebuilds, seconds. */
const REBUILD_INTERVAL = 0.6;
/** Ground rises this many metres per metre inland, up to a cap. */
const SLOPE = 0.11;
const MAX_HEIGHT = 75;

/** Distance east (or north) of the centre for each grid line, metres. */
const OFFSET = Float32Array.from({ length: GRID }, (_, i) => {
  const k = i - HALF;
  return k * NEAR_STEP + Math.sign(k) * FAR_REACH * Math.abs(k / HALF) ** 3;
});

/** How far out the land mesh reaches, metres. The land map must be loaded at least this far. */
export const LAND_VIEW_RADIUS = OFFSET[GRID - 1];

export class LandMesh {
  readonly mesh: THREE.Mesh;
  private readonly position = new Float32Array(GRID * GRID * 3);
  private readonly colour = new Float32Array(GRID * GRID * 3);
  private readonly isLand = new Uint8Array(GRID * GRID);
  private readonly inland = new Float32Array(GRID * GRID);
  private builtVersion = -1;
  /** Where on the globe the mesh was last built round (radians), or null before the first build. */
  private built: { lat: number; lon: number } | null = null;
  private builtScale = 1;
  private sinceBuild = Infinity;

  constructor(private readonly land: LandSource) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.position, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(this.colour, 3));
    this.mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 }));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /**
   * Call every frame. Rebuilds when the map or the boat's position has changed enough.
   *
   * Where the mesh sits is worked out from the boat's latitude and longitude,
   * the same numbers that decide whether it is aground. (It used to go by the
   * running total of distance sailed. That starts again from nothing whenever
   * the boat is put somewhere new, so a boat moved a short way was drawn
   * among the shores of the place it had left, and could sail through them.)
   */
  update(world: World, dt: number): void {
    const s = world.state;
    this.sinceBuild += dt;
    let offset = this.built ? offsetFrom(this.built, s, this.builtScale) : null;
    const moved = offset ? Math.hypot(offset.east, offset.north) : Infinity;
    // A boat put down somewhere else altogether must not wait its turn: the old shore would hang in view.
    const due = this.sinceBuild >= REBUILD_INTERVAL || moved > 4 * REBUILD_DISTANCE;
    if (due && (this.land.version !== this.builtVersion || moved > REBUILD_DISTANCE || world.scale !== this.builtScale)) {
      this.build(s.lat, s.lon, world.scale);
      this.builtScale = world.scale;
      this.builtVersion = this.land.version;
      this.built = { lat: s.lat, lon: s.lon };
      this.sinceBuild = 0;
      offset = { east: 0, north: 0 };
    }
    // The mesh stays where it was built while the boat (the scene origin) moves on.
    if (offset) this.mesh.position.set(-offset.east, 0, offset.north);
  }

  /** @param scale how many times smaller than the real one the globe is: a metre in the scene is that many on the map */
  private build(lat0: number, lon0: number, scale: number): void {
    const perLat = scale / meridionalRadius(lat0);
    const perLon = scale / (primeVerticalRadius(lat0) * Math.max(0.01, Math.cos(lat0)));

    let any = false;
    for (let j = 0; j < GRID; j++) {
      const lat = lat0 + OFFSET[j] * perLat;
      for (let i = 0; i < GRID; i++) {
        const on = this.land.isLand(lat, lon0 + OFFSET[i] * perLon) === true ? 1 : 0;
        this.isLand[j * GRID + i] = on;
        any ||= on === 1;
      }
    }
    this.mesh.visible = any;
    if (!any) return;

    this.measureInland();

    const index: number[] = [];
    for (let j = 0; j < GRID; j++) {
      for (let i = 0; i < GRID; i++) {
        const v = j * GRID + i;
        const height = this.isLand[v] ? 0.5 + Math.min(MAX_HEIGHT, this.inland[v] * SLOPE) : -1.2;
        this.position[v * 3] = OFFSET[i];
        this.position[v * 3 + 1] = height;
        this.position[v * 3 + 2] = -OFFSET[j];
        shade(height, v, this.colour);
        if (i < GRID - 1 && j < GRID - 1) {
          const b = v + 1, c = v + GRID, d = c + 1;
          // Skip squares that are all water.
          if (this.isLand[v] || this.isLand[b] || this.isLand[c] || this.isLand[d]) index.push(v, b, d, v, d, c);
        }
      }
    }
    const geometry = this.mesh.geometry;
    geometry.setIndex(index);
    geometry.getAttribute('position').needsUpdate = true;
    geometry.getAttribute('color').needsUpdate = true;
    geometry.computeVertexNormals();
  }

  /** For every land point, roughly how many metres it is from the nearest water (two-pass distance transform). */
  private measureInland(): void {
    const d = this.inland;
    for (let v = 0; v < d.length; v++) d[v] = this.isLand[v] ? 1e9 : 0;
    // Sweep down-and-right, then up-and-left, each point taking the shortest route via a neighbour.
    for (let j = 0; j < GRID; j++) {
      const dy = j > 0 ? OFFSET[j] - OFFSET[j - 1] : 0;
      for (let i = 0; i < GRID; i++) {
        const v = j * GRID + i;
        if (d[v] === 0) continue;
        if (i > 0) d[v] = Math.min(d[v], d[v - 1] + OFFSET[i] - OFFSET[i - 1]);
        if (j > 0) {
          d[v] = Math.min(d[v], d[v - GRID] + dy);
          if (i > 0) d[v] = Math.min(d[v], d[v - GRID - 1] + Math.hypot(OFFSET[i] - OFFSET[i - 1], dy));
          if (i < GRID - 1) d[v] = Math.min(d[v], d[v - GRID + 1] + Math.hypot(OFFSET[i + 1] - OFFSET[i], dy));
        }
      }
    }
    for (let j = GRID - 1; j >= 0; j--) {
      const dy = j < GRID - 1 ? OFFSET[j + 1] - OFFSET[j] : 0;
      for (let i = GRID - 1; i >= 0; i--) {
        const v = j * GRID + i;
        if (d[v] === 0) continue;
        if (i < GRID - 1) d[v] = Math.min(d[v], d[v + 1] + OFFSET[i + 1] - OFFSET[i]);
        if (j < GRID - 1) {
          d[v] = Math.min(d[v], d[v + GRID] + dy);
          if (i < GRID - 1) d[v] = Math.min(d[v], d[v + GRID + 1] + Math.hypot(OFFSET[i + 1] - OFFSET[i], dy));
          if (i > 0) d[v] = Math.min(d[v], d[v + GRID - 1] + Math.hypot(OFFSET[i] - OFFSET[i - 1], dy));
        }
      }
    }
    // Land running off the edge of the grid has no water in sight: cap it rather than leave it "infinitely" inland.
    for (let v = 0; v < d.length; v++) if (d[v] > 1e8) d[v] = MAX_HEIGHT / SLOPE;
  }
}

/**
 * How far the boat is from a place, in metres east and north as the boat
 * measures them (on a shrunken globe, `scale` times less than on the map).
 */
function offsetFrom(from: { lat: number; lon: number }, s: { lat: number; lon: number }, scale: number): { east: number; north: number } {
  const dLon = ((((s.lon - from.lon + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  return {
    east: (dLon * primeVerticalRadius(from.lat) * Math.max(0.01, Math.cos(from.lat))) / scale,
    north: ((s.lat - from.lat) * meridionalRadius(from.lat)) / scale,
  };
}

/** Sand at the water's edge, then grass, then darker high ground. */
function shade(height: number, v: number, out: Float32Array): void {
  let r: number, g: number, b: number;
  if (height < 1.6) [r, g, b] = [0.83, 0.77, 0.58];
  else if (height < 14) [r, g, b] = [0.42, 0.58, 0.33];
  else if (height < 45) [r, g, b] = [0.3, 0.46, 0.27];
  else [r, g, b] = [0.4, 0.42, 0.36];
  // A little fixed variation so large areas are not one flat colour.
  const vary = 0.94 + 0.12 * (((v * 2654435761) >>> 0) / 4294967296);
  out[v * 3] = r * vary;
  out[v * 3 + 1] = g * vary;
  out[v * 3 + 2] = b * vary;
}
