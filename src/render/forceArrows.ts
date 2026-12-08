/**
 * Arrows on the boat showing what is pushing it: one for each force, drawn
 * where that force acts, plus the wind and the boat's own motion.
 *
 * Forces are drawn as their horizontal parts, to one scale, so they can be
 * compared by eye: the sail's sideways push against the keel's, the drive
 * against the drag. Steady sailing is when they cancel and the white
 * "net force" arrow shrinks to nothing.
 */

import * as THREE from 'three';
import type { BoatSpec, ForceArrow } from '../sim/boat/types';
import { RHO_AIR } from '../sim/units';
import type { World } from '../sim/world';
import { FORCE_ARROWS, MOTION_ARROWS, type ArrowKind } from '../ui/forceLegend';

/** Wind speed, m/s, drawn as an arrow one boat length long. */
const SPEED_PER_LENGTH = 8;
/** Arrows shorter than this fraction of the boat's length are not drawn; longer than this many lengths are cut off. */
const SHORTEST = 0.04;
const LONGEST = 3;

const UP = new THREE.Vector3(0, 1, 0);

/** One arrow: a shaft and a head, pointed and stretched as needed. */
class Arrow {
  readonly group = new THREE.Group();
  private readonly shaft: THREE.Mesh;
  private readonly head: THREE.Mesh;
  private readonly direction = new THREE.Vector3();

  constructor(colour: number, private readonly radius: number) {
    // Drawn over everything else, so an arrow inside the hull or behind a sail can still be seen.
    const material = new THREE.MeshBasicMaterial({ color: colour, depthTest: false, transparent: true, opacity: 0.95, fog: false });
    this.shaft = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 8), material);
    this.head = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 10), material);
    this.shaft.renderOrder = this.head.renderOrder = 10;
    this.group.add(this.shaft, this.head);
    this.group.visible = false;
  }

  /** Draw from a point (model axes) along a direction, `length` metres long. Zero length hides it. */
  set(x: number, y: number, z: number, dx: number, dy: number, dz: number, length: number): void {
    const size = Math.hypot(dx, dy, dz);
    this.group.visible = length > 0 && size > 0;
    if (!this.group.visible) return;
    this.direction.set(dx / size, dy / size, dz / size);
    const headLength = Math.min(0.4 * length, 7 * this.radius);
    const shaftLength = length - headLength;
    this.group.position.set(x, y, z);
    this.group.quaternion.setFromUnitVectors(UP, this.direction);
    this.shaft.scale.set(this.radius, shaftLength, this.radius);
    this.shaft.position.y = shaftLength / 2;
    this.head.scale.set(2.6 * this.radius, headLength, 2.6 * this.radius);
    this.head.position.y = shaftLength + headLength / 2;
  }
}

export class ForceArrows {
  /** Add to the boat's un-heeled frame: it turns with the heading, but the arrows stay level. */
  readonly group = new THREE.Group();
  /** Force, N, drawn as an arrow one boat length long. */
  readonly forceScale: number;

  private readonly length: number;
  private readonly sails: Arrow[];
  private readonly arrows: Record<string, Arrow> = {};

  /** @param mastTop height of the masthead above the water, m, where the wind arrows are drawn */
  constructor(
    private readonly spec: BoatSpec,
    private readonly mastTop: number,
  ) {
    this.length = spec.hull.lwl;
    // Scale to the boat: roughly the pull of its working sails in a fresh breeze.
    let area = 0;
    for (const sail of spec.sails) if (!sail.downwind) area += sail.area;
    this.forceScale = 0.5 * RHO_AIR * SPEED_PER_LENGTH ** 2 * area * 1.2;

    const radius = this.length * 0.011;
    const make = (kind: ArrowKind) => {
      const arrow = new Arrow(kind.colour, radius);
      this.group.add(arrow.group);
      return arrow;
    };
    const sailKind = FORCE_ARROWS.find((k) => k.key === 'sail')!;
    this.sails = spec.sails.map(() => make(sailKind));
    for (const kind of [...FORCE_ARROWS, ...MOTION_ARROWS]) if (kind.key !== 'sail') this.arrows[kind.key] = make(kind);
    this.group.visible = false;
  }

  update(world: World): void {
    if (!this.group.visible) return;
    const f = world.telemetry.forces;
    let netX = 0;
    let netY = 0;
    const force = (arrow: Arrow, a: ForceArrow) => {
      netX += a.x;
      netY += a.y;
      this.place(arrow, a.px, a.py, a.pz, a.x, a.y, Math.hypot(a.x, a.y) / this.forceScale);
    };
    f.sails.forEach((a, i) => force(this.sails[i], a));
    force(this.arrows.keel, f.keel);
    force(this.arrows.rudder, f.rudder);
    force(this.arrows.hull, f.hull);
    force(this.arrows.windage, f.windage);
    force(this.arrows.waves, f.waves);
    force(this.arrows.anchor, f.anchor);
    force(this.arrows.oars, f.oars);
    this.place(this.arrows.net, 0, 0, 0.25, netX, netY, Math.hypot(netX, netY) / this.forceScale);

    // Wind and the boat's own motion, to one speed scale, so the three make the sailor's "wind triangle".
    const t = world.telemetry;
    const s = world.state;
    const mastX = this.spec.sails[0]?.pivotX ?? 0;
    const top = this.mastTop + 0.08 * this.length;
    // The dial angles say where the wind comes FROM; the air itself moves the opposite way.
    this.place(this.arrows.trueWind, mastX, 0, top, -Math.cos(t.twa), -Math.sin(t.twa), t.tws / SPEED_PER_LENGTH);
    this.place(this.arrows.apparentWind, mastX, 0, top, -Math.cos(t.awa), -Math.sin(t.awa), t.aws / SPEED_PER_LENGTH);
    const course = t.cog - s.heading;
    this.place(this.arrows.course, 0.55 * this.length, 0, 0.4, Math.cos(course), Math.sin(course), t.sog / SPEED_PER_LENGTH);
  }

  /**
   * @param px,py,pz where it acts in boat axes: forward, to starboard, up
   * @param fx,fy its direction in boat axes: forward, to starboard
   * @param lengths how long to draw it, in boat lengths
   */
  private place(arrow: Arrow, px: number, py: number, pz: number, fx: number, fy: number, lengths: number): void {
    const shown = lengths < SHORTEST ? 0 : Math.min(lengths, LONGEST) * this.length;
    // Boat axes (forward, starboard, up) to model axes (+X starboard, +Y up, -Z forward).
    arrow.set(py, pz, -px, fy, 0, -fx, shown);
  }
}
