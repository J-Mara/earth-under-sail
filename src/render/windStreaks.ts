/**
 * The wind made visible: short streaks drifting over the water around the
 * boat, each moving with the wind where it is. Their direction shows where
 * the wind is going, their length how hard it blows, and because every
 * streak feels its own gusts, a puff can be watched coming across the water.
 */

import * as THREE from 'three';
import type { WindPatch } from '../sim/env/gusts';
import type { Vec2 } from '../sim/env/types';
import type { World } from '../sim/world';

const COUNT = 360;
/** Streaks live within this distance of the boat, metres. */
const RADIUS = 170;
/** Heights above the water, metres. */
const MIN_HEIGHT = 0.5;
const MAX_HEIGHT = 7;
/** Each streak lasts this long, seconds, fading in and out. */
const MIN_LIFE = 2.5;
const MAX_LIFE = 5.5;
/** A streak's tail is where its head was this long ago, seconds: so its length is in proportion to the wind speed. */
const TRAIL = 0.5;
const OPACITY = 0.6;

export class WindStreaks {
  readonly object: THREE.LineSegments;
  private readonly east = new Float32Array(COUNT);
  private readonly north = new Float32Array(COUNT);
  private readonly height = new Float32Array(COUNT);
  private readonly age = new Float32Array(COUNT);
  private readonly life = new Float32Array(COUNT);
  private readonly position = new Float32Array(COUNT * 6);
  private readonly colour = new Float32Array(COUNT * 8);
  private readonly wind: Vec2 = { east: 0, north: 0 };

  constructor() {
    for (let i = 0; i < COUNT; i++) {
      this.spawn(i);
      this.age[i] = Math.random() * this.life[i]; // so they do not all fade in together at the start
    }
    // Two points per streak, each with a colour and an opacity. The tail end is fully transparent.
    for (let i = 0; i < COUNT * 2; i++) this.colour.set([0.94, 0.98, 1, 0], i * 4);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.position, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(this.colour, 4));
    this.object = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    this.object.frustumCulled = false;
    this.object.visible = false;
  }

  /**
   * @param patch the wind around the boat, already centred on it, or null to hide the streaks
   * @param dt seconds since the last frame (0 while paused: the streaks hold still)
   */
  update(world: World, patch: WindPatch | null, dt: number): void {
    this.object.visible = patch !== null;
    if (!patch) return;
    const tel = world.telemetry;
    // The scene is centred on the boat, so streaks slide past at the wind's velocity less the boat's own.
    const boatEast = tel.sog * Math.sin(tel.cog);
    const boatNorth = tel.sog * Math.cos(tel.cog);
    const w = this.wind;

    for (let i = 0; i < COUNT; i++) {
      patch.at(this.east[i], this.north[i], w);
      this.east[i] += (w.east - boatEast) * dt;
      this.north[i] += (w.north - boatNorth) * dt;
      this.age[i] += dt;
      const range2 = this.east[i] * this.east[i] + this.north[i] * this.north[i];
      if (this.age[i] > this.life[i] || range2 > RADIUS * RADIUS) {
        this.spawn(i);
        patch.at(this.east[i], this.north[i], w);
      }
      const e = this.east[i];
      const n = this.north[i];
      const y = world.waves.heightAt(e, n) + this.height[i];
      const p = i * 6;
      this.position[p] = e;
      this.position[p + 1] = y;
      this.position[p + 2] = -n;
      this.position[p + 3] = e - w.east * TRAIL;
      this.position[p + 4] = y;
      this.position[p + 5] = -(n - w.north * TRAIL);

      // Fade in and out over its life, and away towards the edge of the patch; fainter in light airs.
      const speed = Math.hypot(w.east, w.north);
      const edge = 1 - (e * e + n * n) / (RADIUS * RADIUS);
      const fade = Math.sin((Math.PI * this.age[i]) / this.life[i]);
      this.colour[i * 8 + 3] = OPACITY * fade * Math.max(0, edge) * Math.min(1, speed / 3);
    }
    this.object.geometry.getAttribute('position').needsUpdate = true;
    this.object.geometry.getAttribute('color').needsUpdate = true;
  }

  private spawn(i: number): void {
    // Evenly over the disc: the square root stops them bunching in the middle.
    const r = RADIUS * 0.98 * Math.sqrt(Math.random());
    const angle = Math.random() * 2 * Math.PI;
    this.east[i] = r * Math.sin(angle);
    this.north[i] = r * Math.cos(angle);
    // More of them low down, where they read against the water.
    this.height[i] = MIN_HEIGHT + (MAX_HEIGHT - MIN_HEIGHT) * Math.random() ** 2;
    this.age[i] = 0;
    this.life[i] = MIN_LIFE + (MAX_LIFE - MIN_LIFE) * Math.random();
  }
}
