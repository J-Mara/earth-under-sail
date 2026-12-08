/**
 * Sky, sunlight and stars for the sailing view.
 *
 * With the day-and-night option on, the scene is lit by where the sun really
 * is at the boat's position and time: bright blue day, a warm low sun at dawn
 * and dusk, and a moonlit-blue night with stars. Night is kept light enough
 * to sail by, since seeing what the boat is doing matters more than realism.
 */

import * as THREE from 'three';
import { sunPosition } from '../sim/sun';

const DEG = Math.PI / 180;

/** The look of the scene at one height of the sun. Values between are blended. */
interface Look {
  /** Sun elevation this look applies at, degrees. */
  at: number;
  sky: number;
  sunColour: number;
  /** Strength of the direct light (sun, or the moon at night). */
  direct: number;
  /** Colour and strength of the light from the whole sky. */
  ambientColour: number;
  ambient: number;
  stars: number;
}

const LOOKS: Look[] = [
  { at: -14, sky: 0x101a36, sunColour: 0xa9bdec, direct: 0.7, ambientColour: 0x9fb4e6, ambient: 0.9, stars: 1 },
  { at: -6, sky: 0x33426f, sunColour: 0xa9bdec, direct: 0.5, ambientColour: 0xa6b4dc, ambient: 1.0, stars: 0.5 },
  { at: -1, sky: 0xd58f6c, sunColour: 0xff9a5c, direct: 0.7, ambientColour: 0xe6c4b4, ambient: 1.2, stars: 0 },
  { at: 4, sky: 0xdcc3a6, sunColour: 0xffc58a, direct: 1.5, ambientColour: 0xe8e2dc, ambient: 1.35, stars: 0 },
  { at: 14, sky: 0xa9cfe8, sunColour: 0xfff3dc, direct: 2.2, ambientColour: 0xe8f3ff, ambient: 1.5, stars: 0 },
];
const NIGHT = LOOKS[0];
const DAY = LOOKS[LOOKS.length - 1];
/** With day and night switched off: a fixed afternoon sun. */
const FIXED_SUN = new THREE.Vector3(-60, 120, 40).normalize();
/** At night the direct light is the moon, kept high so everything stays readable. */
const MOON = new THREE.Vector3(0.35, 0.8, 0.45).normalize();
/** How far away the sun's disc and the stars are drawn, metres. Inside the camera's far limit. */
const SKY_DISTANCE = 26000;
const STAR_COUNT = 700;

export class Sky {
  /** Add this to the scene. */
  readonly group = new THREE.Group();
  /** 0 at night to 1 in full daylight: lets other things (sail glow) dim to match. */
  daylight = 1;

  private readonly hemisphere = new THREE.HemisphereLight(DAY.ambientColour, 0x24506e, DAY.ambient);
  private readonly direct = new THREE.DirectionalLight(DAY.sunColour, DAY.direct);
  private readonly sunDisc: THREE.Mesh;
  private readonly stars: THREE.Points;
  private readonly skyColour = new THREE.Color(DAY.sky);
  private readonly a = new THREE.Color();
  private readonly b = new THREE.Color();

  constructor(private readonly scene: THREE.Scene) {
    scene.background = this.skyColour;
    this.group.add(this.hemisphere, this.direct);

    // The sun itself: a bright disc with a soft glow, never dimmed by fog.
    this.sunDisc = new THREE.Mesh(
      new THREE.CircleGeometry(SKY_DISTANCE * 0.022, 32),
      new THREE.MeshBasicMaterial({ color: 0xfff6dd, fog: false, transparent: true, map: makeGlow(), depthWrite: false }),
    );
    this.group.add(this.sunDisc);

    // Stars: fixed points scattered over the dome of the sky, above the horizon only.
    const positions = new Float32Array(STAR_COUNT * 3);
    let seed = 2024;
    const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < STAR_COUNT; i++) {
      const azimuth = random() * 2 * Math.PI;
      const up = 0.03 + 0.97 * random(); // sine of the elevation: uniform over the dome
      const flat = Math.sqrt(1 - up * up);
      positions[i * 3] = Math.sin(azimuth) * flat * SKY_DISTANCE;
      positions[i * 3 + 1] = up * SKY_DISTANCE;
      positions[i * 3 + 2] = Math.cos(azimuth) * flat * SKY_DISTANCE;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.stars = new THREE.Points(geometry, new THREE.PointsMaterial({ color: 0xdfe8ff, size: 2.2, sizeAttenuation: false, fog: false, transparent: true, opacity: 0, depthWrite: false }));
    this.stars.frustumCulled = false;
    this.stars.visible = false;
    this.group.add(this.stars);
  }

  /**
   * Light the scene for a moment and place.
   * @param cycle false for permanent daylight
   * @param timeMs simulation time, ms since the Unix epoch
   * @param lat,lon the boat's position, radians
   */
  update(cycle: boolean, timeMs: number, lat: number, lon: number): void {
    if (!cycle) {
      this.apply(DAY, DAY, 0, FIXED_SUN, false);
      return;
    }
    const sun = sunPosition(timeMs, lat, lon);
    const height = sun.elevation / DEG;
    // Find the two looks either side of the sun's height.
    let k = 0;
    while (k < LOOKS.length - 2 && height > LOOKS[k + 1].at) k++;
    const lo = LOOKS[k];
    const hi = LOOKS[k + 1];
    const t = Math.min(1, Math.max(0, (height - lo.at) / (hi.at - lo.at)));
    // Scene axes: +X east, +Y up, -Z north.
    const flat = Math.cos(sun.elevation);
    const direction = new THREE.Vector3(Math.sin(sun.azimuth) * flat, Math.sin(sun.elevation), -Math.cos(sun.azimuth) * flat);
    this.apply(lo, hi, t, direction, true);
  }

  private apply(lo: Look, hi: Look, t: number, sun: THREE.Vector3, showSun: boolean): void {
    const mix = (x: number, y: number) => x + (y - x) * t;
    this.skyColour.copy(this.a.set(lo.sky)).lerp(this.b.set(hi.sky), t);
    const fog = this.scene.fog;
    if (fog) fog.color.copy(this.skyColour);

    this.hemisphere.color.copy(this.a.set(lo.ambientColour)).lerp(this.b.set(hi.ambientColour), t);
    this.hemisphere.intensity = mix(lo.ambient, hi.ambient);
    this.direct.color.copy(this.a.set(lo.sunColour)).lerp(this.b.set(hi.sunColour), t);
    this.direct.intensity = mix(lo.direct, hi.direct);
    // Sunlight while the sun is up (or just below, lighting the sky); moonlight otherwise.
    const sunLit = sun.y > -0.05;
    this.direct.position.copy(sunLit ? sun : MOON).multiplyScalar(200);
    if (sunLit && sun.y < 0.06) this.direct.position.y = 0.06 * 200; // a sun on the horizon still lights the tops of things

    this.sunDisc.visible = showSun && sun.y > -0.03;
    this.sunDisc.position.copy(sun).multiplyScalar(SKY_DISTANCE);
    this.sunDisc.lookAt(0, 0, 0);
    (this.sunDisc.material as THREE.MeshBasicMaterial).color.copy(this.direct.color).lerp(this.b.set(0xffffff), 0.5);

    const stars = mix(lo.stars, hi.stars);
    this.stars.visible = stars > 0.01;
    (this.stars.material as THREE.PointsMaterial).opacity = stars;
    this.daylight = Math.min(1, Math.max(0, (this.hemisphere.intensity - NIGHT.ambient) / (DAY.ambient - NIGHT.ambient)));
  }
}

/** A disc that is solid in the middle and fades out to nothing: the sun and its glare. */
function makeGlow(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  const gradient = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
  gradient.addColorStop(0.22, 'rgba(255, 255, 255, 1)');
  gradient.addColorStop(0.3, 'rgba(255, 255, 255, 0.35)');
  gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
  g.fillStyle = gradient;
  g.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}
