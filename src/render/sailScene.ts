/**
 * The 3D sailing view: sea, sky, the boat and its wake, and two cameras.
 *
 * Everything is drawn relative to the boat, which sits at the scene origin.
 * The sea is scrolled underneath it. This keeps the numbers sent to the
 * graphics card small no matter where on the planet the boat is.
 *
 * Scene axes: +X east, +Y up, -Z north.
 */

import * as THREE from 'three';
import type { BoatSpec } from '../sim/boat/types';
import { WindPatch } from '../sim/env/gusts';
import type { LandSource } from '../sim/env/land';
import { WAVE_TRAINS } from '../sim/env/waves';
import { EARTH_MEAN_RADIUS } from '../sim/geo/geodesy';
import type { World } from '../sim/world';
import { createBoatModel, type BoatModel } from './boatModel';
import { ForceArrows } from './forceArrows';
import { LandMesh } from './landMesh';
import { Sky } from './sky';
import { WindStreaks } from './windStreaks';

export type CameraMode = 'chase' | 'helm';

const SKY = 0xa9cfe8;
const SEA = 0x1c5d86;
/** Size of one repeat of the sea texture, metres. */
const SEA_TILE = 48;
/** Width of the sea mesh, metres: out past where fog hides everything. */
const SEA_SIZE = 24000;
/** Fog: clear to FOG_NEAR, then fading until nothing shows beyond FOG_FAR, metres. */
const FOG_NEAR = 600;
const FOG_FAR = 9500;
/** Sea mesh: ring spacing near the boat, how far that fine spacing reaches, and where waves fade to flat, metres. */
const WAVE_RING_STEP = 1.5;
const WAVE_FINE_RADIUS = 90;
const WAVE_FADE_START = 350;
const WAVE_FADE_END = 700;
const WAKE_POINTS = 160;
const WAKE_INTERVAL = 0.25;
/** Where the chase camera sits until it is dragged somewhere else: a little off to one side, looking down slightly. */
const CHASE_HOME = { azimuth: 0, elevation: 0.32 };

/** What optional things are drawn. */
export interface ViewOptions {
  /** Light the scene by the real position of the sun; false for permanent daylight. */
  dayNight: boolean;
  /** Streaks showing the wind over the water. */
  wind: boolean;
  /** Arrows for the forces on the boat. */
  forces: boolean;
}

export class SailScene {
  mode: CameraMode = 'chase';

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(55, 1, 0.1, 30000);
  private readonly seaTexture: THREE.CanvasTexture;
  private readonly seaGeometry: THREE.BufferGeometry;
  /** How many of the sea's vertices (the ones nearest the boat) are moved by waves. */
  private readonly seaWaveVertices: number;
  /** Per vertex, 1 near the boat fading to 0 where the waves are flattened into the distance. */
  private readonly seaFade: Float32Array;
  private readonly wake: THREE.Points;
  private readonly wakeTrack: { east: number; north: number; age: number }[] = [];
  private wakeTimer = 0;
  private boat: BoatModel | null = null;
  private arrows: ForceArrows | null = null;
  private land: LandMesh | null = null;
  private readonly sky: Sky;
  private readonly streaks = new WindStreaks();
  private readonly windPatch = new WindPatch();
  private readonly anchorLine: THREE.Line;
  private readonly anchorBuoy: THREE.Mesh;
  private view: ViewOptions = { dayNight: true, wind: true, forces: false };
  private clock = 0;
  private seaIsFlat = false;
  /** Which side the helm camera sits: -1 port, +1 starboard. Eased so a tack does not snap the view. */
  private seat = -1;

  // Chase camera: angle round the boat (0 = dead astern), height angle, distance.
  private orbit = { ...CHASE_HOME, distance: 13 };
  // Helm camera: where the sailor is looking, relative to the bow.
  private look = { yaw: 0, pitch: -0.05 };

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

    this.scene.fog = new THREE.Fog(SKY, FOG_NEAR, FOG_FAR);
    this.sky = new Sky(this.scene);
    this.scene.add(this.sky.group, this.streaks.object);

    // The anchor line, and a small buoy floating over the anchor to show where it lies.
    this.anchorLine = new THREE.Line(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3)),
      new THREE.LineBasicMaterial({ color: 0xe9dcc0 }),
    );
    this.anchorLine.frustumCulled = false;
    this.anchorBuoy = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 8), new THREE.MeshStandardMaterial({ color: 0xf07a2b, roughness: 0.6 }));
    this.anchorLine.visible = this.anchorBuoy.visible = false;
    this.scene.add(this.anchorLine, this.anchorBuoy);

    this.seaTexture = makeSeaTexture();
    this.seaTexture.repeat.set(SEA_SIZE / SEA_TILE, SEA_SIZE / SEA_TILE);
    const seaMesh = buildSeaMesh();
    this.seaGeometry = seaMesh.geometry;
    this.seaWaveVertices = seaMesh.waveVertices;
    this.seaFade = seaMesh.fade;
    const sea = new THREE.Mesh(
      this.seaGeometry,
      new THREE.MeshStandardMaterial({ color: 0xffffff, map: this.seaTexture, roughness: 0.5, metalness: 0.05 }),
    );
    sea.frustumCulled = false;
    this.scene.add(sea);

    const wakeGeometry = new THREE.BufferGeometry();
    wakeGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(WAKE_POINTS * 3), 3));
    wakeGeometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(WAKE_POINTS * 3), 3));
    this.wake = new THREE.Points(
      wakeGeometry,
      new THREE.PointsMaterial({ size: 0.55, vertexColors: true, sizeAttenuation: true, map: makeFoamSprite(), transparent: true, depthWrite: false }),
    );
    this.wake.frustumCulled = false;
    this.scene.add(this.wake);

    this.bindMouse();
  }

  /** Draw land from this source around the boat. */
  setLand(source: LandSource): void {
    if (this.land) this.scene.remove(this.land.mesh);
    this.land = new LandMesh(source);
    this.scene.add(this.land.mesh);
  }

  setBoat(spec: BoatSpec): void {
    if (this.boat) this.scene.remove(this.boat.root);
    this.boat = createBoatModel(spec);
    this.boat.setCrewVisible(this.mode === 'chase');
    this.arrows = new ForceArrows(spec, this.boat.mastTop);
    this.arrows.group.visible = this.view.forces;
    this.boat.root.add(this.arrows.group);
    this.scene.add(this.boat.root);
    this.orbit.distance = spec.hull.lwl * 3.2;
    this.wakeTrack.length = 0;
  }

  toggleCamera(): CameraMode {
    this.mode = this.mode === 'chase' ? 'helm' : 'chase';
    this.boat?.setCrewVisible(this.mode === 'chase');
    return this.mode;
  }

  /** Put the camera back where it started: directly behind the boat, or at the helm looking ahead. */
  centreView(): void {
    Object.assign(this.orbit, CHASE_HOME);
    this.look.yaw = 0;
    this.look.pitch = -0.05;
  }

  setView(view: ViewOptions): void {
    this.view = { ...view };
    if (this.arrows) this.arrows.group.visible = view.forces;
  }

  /** Force, in newtons, shown by an arrow one boat length long. */
  get forceScale(): number {
    return this.arrows?.forceScale ?? 1;
  }

  resize(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width === 0 || height === 0) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    // Slide the whole picture up by half the height of the panel at the bottom, so the boat sits in the clear part of the view.
    const shift = Math.min(0.3 * height, this.inset / 2);
    if (shift > 0) this.camera.setViewOffset(width, height, 0, shift, width, height);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  private inset = 0;

  /** Say how much of the bottom of the view is covered by controls, in pixels, so the boat can be framed above them. */
  setBottomInset(pixels: number): void {
    if (Math.abs(pixels - this.inset) < 4) return;
    this.inset = pixels;
    this.resize();
  }

  /** Draw one frame. `dt` is real seconds since the last frame. */
  render(world: World, dt: number): void {
    if (!this.boat) return;
    const s = world.state;
    this.clock += dt;
    this.boat.update(s, world.controls, world.telemetry, this.clock);
    this.sky.update(this.view.dayNight, world.time, s.lat, s.lon);
    this.boat.setDaylight(this.sky.daylight);
    this.arrows?.update(world);

    // Scroll the sea under the boat. Texture V runs north.
    this.seaTexture.offset.set(frac(s.east / SEA_TILE), frac(s.north / SEA_TILE));
    this.updateSea(world);
    this.land?.update(world, dt);
    this.boat.root.position.y = s.heave;

    this.updateWake(world, dt);
    const windKnown = this.view.wind && this.windPatch.centre(world.env, s.lat, s.lon, world.time);
    this.streaks.update(world, windKnown ? this.windPatch : null, dt);
    this.updateAnchor(world);
    this.updateCamera(world);
    this.renderer.render(this.scene, this.camera);
  }

  /** Draw the anchor line from the bow to where the anchor lies, with a buoy over the spot. */
  private updateAnchor(world: World): void {
    const a = world.anchor;
    this.anchorLine.visible = this.anchorBuoy.visible = a !== null && this.boat !== null;
    if (!a || !this.boat) return;
    const s = world.state;
    const east = ((a.lon - s.lon) * EARTH_MEAN_RADIUS * Math.cos(s.lat)) / world.scale;
    const north = ((a.lat - s.lat) * EARTH_MEAN_RADIUS) / world.scale;
    const ahead = world.spec.hull.lwl * 0.5;
    const position = this.anchorLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    position.setXYZ(0, Math.sin(s.heading) * ahead, this.boat.freeboard + s.heave, -Math.cos(s.heading) * ahead);
    // The line runs down into the water towards the anchor; only the part above the surface shows.
    position.setXYZ(1, east, -3, -north);
    position.needsUpdate = true;
    this.anchorBuoy.position.set(east, world.waves.heightAt(east, north) + 0.05, -north);
  }

  /** Raise and tilt the sea's vertices to match the wave field around the boat. */
  private updateSea(world: World): void {
    const w = world.waves;
    const position = this.seaGeometry.getAttribute('position') as THREE.BufferAttribute;
    const normal = this.seaGeometry.getAttribute('normal') as THREE.BufferAttribute;
    const pos = position.array as Float32Array;
    const nor = normal.array as Float32Array;
    const flat = w.significantHeight < 0.005;
    if (flat && this.seaIsFlat) return;
    this.seaIsFlat = flat;

    for (let v = 0; v < this.seaWaveVertices; v++) {
      const east = pos[v * 3];
      const north = -pos[v * 3 + 2];
      let height = 0, slopeE = 0, slopeN = 0;
      for (let i = 0; i < WAVE_TRAINS; i++) {
        const a = w.amplitude[i];
        if (a < 1e-4) continue;
        const k = w.wavenumber[i];
        const arg = w.phase[i] + k * (w.dirEast[i] * east + w.dirNorth[i] * north);
        height += a * Math.cos(arg);
        const slope = -a * k * Math.sin(arg);
        slopeE += slope * w.dirEast[i];
        slopeN += slope * w.dirNorth[i];
      }
      const fade = this.seaFade[v];
      pos[v * 3 + 1] = height * fade;
      // Surface normal of y = height(x, z), remembering that north is -z.
      const nx = -slopeE * fade;
      const nz = slopeN * fade;
      const inv = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
      nor[v * 3] = nx * inv;
      nor[v * 3 + 1] = inv;
      nor[v * 3 + 2] = nz * inv;
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
  }

  private updateWake(world: World, dt: number): void {
    const s = world.state;
    this.wakeTimer += dt;
    if (this.wakeTimer >= WAKE_INTERVAL && world.telemetry.speed > 0.3) {
      this.wakeTimer = 0;
      // Dropped at the stern, which trails the centre of the boat.
      const aft = world.spec.hull.lwl * 0.45;
      this.wakeTrack.push({ east: s.east - Math.sin(s.heading) * aft, north: s.north - Math.cos(s.heading) * aft, age: 0 });
      if (this.wakeTrack.length > WAKE_POINTS) this.wakeTrack.shift();
    }
    const position = this.wake.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colour = this.wake.geometry.getAttribute('color') as THREE.BufferAttribute;
    const lifetime = WAKE_POINTS * WAKE_INTERVAL;
    for (let i = 0; i < WAKE_POINTS; i++) {
      const p = this.wakeTrack[i];
      if (!p) {
        position.setXYZ(i, 0, -50, 0); // parked out of sight
        continue;
      }
      p.age += dt;
      const de = p.east - s.east;
      const dn = p.north - s.north;
      position.setXYZ(i, de, world.waves.heightAt(de, dn) + 0.04, -dn);
      // Foam fades back into the sea colour. It is not lit by the sun, so dim it by hand at night.
      const fade = Math.max(0, 1 - p.age / lifetime);
      const light = 0.3 + 0.7 * this.sky.daylight;
      colour.setXYZ(i, lerp(0.16, 0.95, fade) * light, lerp(0.4, 0.97, fade) * light, lerp(0.55, 1.0, fade) * light);
    }
    position.needsUpdate = true;
    colour.needsUpdate = true;
  }

  private updateCamera(world: World): void {
    const s = world.state;
    if (this.mode === 'chase') {
      const { azimuth, elevation, distance } = this.orbit;
      // Bearing from the boat to the camera: astern, swung round by the orbit angle.
      const bearing = s.heading + Math.PI + azimuth;
      const flat = Math.cos(elevation) * distance;
      // Ride up and down with the boat, but only partly, so the swell is visible against the horizon.
      const lift = s.heave * 0.6;
      this.camera.position.set(Math.sin(bearing) * flat, Math.sin(elevation) * distance + 1 + lift, -Math.cos(bearing) * flat);
      this.camera.lookAt(0, 1.2 + s.heave, 0);
    } else {
      // Sitting at the helm on the windward side (opposite the boom), eyes level with the horizon.
      const boom = s.boom[0] ?? 0;
      if (Math.abs(boom) > 0.05) this.seat += ((boom > 0 ? -1 : 1) - this.seat) * 0.05;
      // A dinghy sailor sits amidships on the side deck; a yacht is steered from a cockpit near the stern.
      const yacht = world.spec.hull.lwl > 6;
      const aft = world.spec.hull.lwl * (yacht ? 0.36 : 0.2);
      const side = this.seat * world.spec.hull.beam * (yacht ? 0.3 : 0.36);
      const sinH = Math.sin(s.heading);
      const cosH = Math.cos(s.heading);
      const x = -sinH * aft + cosH * side;
      const z = cosH * aft + sinH * side;
      const eye = (this.boat?.eyeHeight ?? 1.15) + s.heave;
      this.camera.position.set(x, eye, z);
      const dir = s.heading + this.look.yaw;
      this.camera.lookAt(x + Math.sin(dir) * 10, eye + Math.sin(this.look.pitch) * 10, z - Math.cos(dir) * 10);
    }
  }

  private bindMouse(): void {
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    this.canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointerup', (e) => {
      dragging = false;
      this.canvas.releasePointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      if (this.mode === 'chase') {
        // Dragging takes hold of the scene and turns it, as on a 3D map: drag right
        // and the boat swings round to the right, the camera going the other way.
        this.orbit.azimuth += dx * 0.006;
        this.orbit.elevation = clamp(this.orbit.elevation + dy * 0.005, 0.03, 1.45);
      } else {
        this.look.yaw += dx * 0.004;
        this.look.pitch = clamp(this.look.pitch - dy * 0.003, -0.6, 0.9);
      }
    });
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (this.mode === 'chase') this.orbit.distance = clamp(this.orbit.distance * Math.exp(e.deltaY * 0.001), 4, 400);
      },
      { passive: false },
    );
  }
}

/**
 * The sea as a disc of rings centred on the boat: fine rings close in, where
 * waves need detail, and ever wider rings out to the horizon.
 */
function buildSeaMesh(): { geometry: THREE.BufferGeometry; waveVertices: number; fade: Float32Array } {
  const segments = 144;
  const radii: number[] = [];
  for (let r = WAVE_RING_STEP; r <= WAVE_FINE_RADIUS; r += WAVE_RING_STEP) radii.push(r);
  while (radii[radii.length - 1] < SEA_SIZE / 2) radii.push(radii[radii.length - 1] * 1.085);

  const count = 1 + radii.length * segments;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const fade = new Float32Array(count);
  const put = (v: number, x: number, z: number, r: number) => {
    position[v * 3] = x;
    position[v * 3 + 2] = z;
    normal[v * 3 + 1] = 1;
    uv[v * 2] = x / SEA_SIZE + 0.5;
    uv[v * 2 + 1] = -z / SEA_SIZE + 0.5;
    fade[v] = 1 - smoothstep(WAVE_FADE_START, WAVE_FADE_END, r);
  };
  put(0, 0, 0, 0);
  let waveVertices = 1;
  for (let ring = 0; ring < radii.length; ring++) {
    const r = radii[ring];
    for (let seg = 0; seg < segments; seg++) {
      const angle = (seg / segments) * Math.PI * 2;
      put(1 + ring * segments + seg, r * Math.sin(angle), -r * Math.cos(angle), r);
    }
    if (r < WAVE_FADE_END) waveVertices = 1 + (ring + 1) * segments;
  }

  const index: number[] = [];
  for (let seg = 0; seg < segments; seg++) index.push(0, 1 + ((seg + 1) % segments), 1 + seg);
  for (let ring = 0; ring < radii.length - 1; ring++) {
    for (let seg = 0; seg < segments; seg++) {
      const a = 1 + ring * segments + seg;
      const b = 1 + ring * segments + ((seg + 1) % segments);
      const c = a + segments;
      const d = b + segments;
      index.push(a, b, d, a, d, c);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(index);
  return { geometry, waveVertices, fade };
}

const smoothstep = (lo: number, hi: number, x: number): number => {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};

/** A tiling texture of soft streaks, enough to see the water moving past. */
function makeSeaTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  g.fillStyle = `#${SEA.toString(16).padStart(6, '0')}`;
  g.fillRect(0, 0, size, size);
  // Deterministic pseudo-random numbers, so the sea looks the same every run.
  let seed = 12345;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 900; i++) {
    const x = random() * size;
    const y = random() * size;
    const length = 6 + random() * 26;
    const light = random() > 0.45;
    g.strokeStyle = light ? `rgba(190, 225, 245, ${0.05 + random() * 0.16})` : `rgba(6, 30, 52, ${0.05 + random() * 0.14})`;
    g.lineWidth = 1 + random() * 2.5;
    const bend = (random() - 0.5) * 6;
    // Draw each streak nine times so it wraps cleanly at the tile edges.
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        g.beginPath();
        g.moveTo(x + ox, y + oy);
        g.quadraticCurveTo(x + ox + length / 2, y + oy + bend, x + ox + length, y + oy);
        g.stroke();
      }
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** A soft round dot for wake foam. */
function makeFoamSprite(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  const gradient = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
  gradient.addColorStop(0.6, 'rgba(255, 255, 255, 0.35)');
  gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
  g.fillStyle = gradient;
  g.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

const frac = (x: number): number => x - Math.floor(x);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
