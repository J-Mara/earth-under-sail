/**
 * A simple 3D boat built from a BoatSpec: hull, mast, sails, rudder, keel
 * and a crew figure. Deliberately plain; its job is to make clear what the
 * boat and its sails are doing.
 *
 * Model axes follow three.js: +X starboard, +Y up, -Z forward.
 * The waterline is at Y = 0.
 */

import * as THREE from 'three';
import { freeboardOf } from '../sim/boat/dynamics';
import type { BoatSpec, BoatState, Controls, SailSpec, Telemetry } from '../sim/boat/types';

export interface BoatModel {
  /** Rotates with heading only: attach anything that should stay level (cameras, force arrows). */
  root: THREE.Group;
  /** Height of the top of the mast above the waterline, m. */
  mastTop: number;
  /** Height of the deck edge above the waterline, m. */
  freeboard: number;
  /** Height of the helmsman's eyes above the waterline, m. */
  eyeHeight: number;
  /** @param time seconds, for animation */
  update(state: BoatState, controls: Controls, tel: Telemetry, time: number): void;
  /** Hide the crew figure when the camera is sitting where they are. */
  setCrewVisible(visible: boolean): void;
  /** 0 at night to 1 by day. The sails are slightly self-lit so their shaded side reads as white; at night that glow is turned down. */
  setDaylight(level: number): void;
}

const HULL_COLOUR = 0xf2efe6;
const DECK_COLOUR = 0xd8d2c4;
/** A wooden ship: tarred planking, scrubbed decks, flax sails. */
const SHIP_HULL_COLOUR = 0x5b4630;
const SHIP_DECK_COLOUR = 0xa98b5f;
const FLAX_COLOUR = 0xe9dfc6;
const SPAR_COLOUR = 0x8a8f94;
const SAIL_COLOUR = 0xfdfbf5;
const FOIL_COLOUR = 0x6b4f35;
/** A spinnaker is drawn as a curved sheet of this many panels each way. */
const SPINNAKER_GRID = 7;

/** Something that redraws one sail each frame. */
type SailDrawer = (boom: number, hoist: number, luffing: boolean, time: number) => void;

export function createBoatModel(spec: BoatSpec): BoatModel {
  const root = new THREE.Group();
  const pitched = new THREE.Group(); // bow up and down over the waves
  const heeled = new THREE.Group(); // everything that leans with the boat
  root.add(pitched);
  pitched.add(heeled);

  const loa = spec.hull.lwl * 1.07;
  const freeboard = freeboardOf(spec);
  const sternZ = loa * 0.47; // model Z of the transom (aft is +Z)
  const ship = spec.sails.some((sail) => sail.square); // a square-rigged vessel: wooden
  const longship = ship && spec.oars !== undefined; // an open, double-ended ship under oars and one sail: no castles
  const style: HullStyle = longship ? 'longship' : ship ? 'ship' : 'yacht';
  const yacht = spec.hull.lwl > 6 && !ship; // big enough to have a cabin and a fixed keel
  const twin = spec.hull.hulls;
  // Where each hull's centreline is, metres to starboard: one hull, or a catamaran's two.
  const sides = twin ? [-twin.spacing / 2, twin.spacing / 2] : [0];
  for (const side of sides) {
    const hull = buildHull(twin ? twin.beam / 2 : spec.hull.beam / 2, spec.hull.draft, loa, freeboard, sternZ, style);
    hull.position.x = side;
    heeled.add(hull);
  }
  if (twin) heeled.add(buildBridgeDeck(twin.spacing, loa, freeboard, sternZ));
  else if (longship) heeled.add(buildPosts(loa, freeboard, sternZ));
  else if (ship) heeled.add(buildCastles(spec, loa, freeboard, sternZ));
  else if (yacht) heeled.add(buildCabin(spec, freeboard));

  // ---- Sails ----
  const drawers: SailDrawer[] = [];
  /** How far up a lowering mast is, 0 to 1, as last drawn. */
  let mastStanding = 1;
  const sailMaterials: THREE.MeshStandardMaterial[] = [];
  let mastTop = 0;
  let mastX = spec.sails[0]?.pivotX ?? 0;
  // One mast for each place sails are carried, as tall as the highest sail on it.
  const masts = new Map<number, number>();
  const topOf = (sail: SailSpec): number => {
    const foot = sail.tackHeight ?? freeboard + 0.35;
    const peak = sail.headHeight ?? 3 * sail.ceHeight - 2 * foot;
    return sail.shape === 'lateen' ? peak * 0.68 : sail.square ? peak + 0.6 : peak;
  };
  for (const sail of spec.sails) {
    if (sail.headX !== undefined || sail.onBowsprit) continue;
    masts.set(sail.pivotX, Math.max(masts.get(sail.pivotX) ?? 0, topOf(sail)));
  }
  const sparMaterial = new THREE.MeshStandardMaterial({ color: ship ? 0x6f563a : SPAR_COLOUR });
  // A mast that can be lowered: everything aloft hangs from a hinge at its foot and is laid back along the deck.
  const rig = new THREE.Group();
  const aloft = new THREE.Group();
  const footX = spec.sails[0]?.pivotX ?? 0;
  rig.position.set(0, freeboard, -footX);
  aloft.position.set(0, -freeboard, footX);
  rig.add(aloft);
  heeled.add(rig);
  for (const [x, top] of masts) {
    if (top > mastTop) {
      mastTop = top;
      mastX = x;
    }
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(top * 0.006 + 0.012, top * 0.008 + 0.016, top - freeboard, 8), sparMaterial);
    mast.position.set(0, freeboard + (top - freeboard) / 2, -x);
    aloft.add(mast);
  }

  for (const sail of spec.sails) {
    // Slightly self-lit so the shaded side of the sail still reads as white.
    const colour = sail.colour ?? (ship ? FLAX_COLOUR : SAIL_COLOUR);
    const material = new THREE.MeshStandardMaterial({
      color: colour,
      emissive: sail.colour || ship ? new THREE.Color(colour).multiplyScalar(0.35) : new THREE.Color(0x6f6d68),
      side: THREE.DoubleSide,
      roughness: 0.9,
      transparent: true,
      opacity: 0.94,
    });
    sailMaterials.push(material);

    if (sail.shape === 'headsail' || sail.shape === 'spinnaker') {
      drawers.push(buildFlyingSail(sail, freeboard, material, heeled));
      continue;
    }
    const boomHeight = sail.tackHeight ?? freeboard + 0.35;
    // Without a stated height, put the triangle's centroid at the centre of effort.
    const peak = sail.headHeight ?? 3 * sail.ceHeight - 2 * boomHeight;
    // The sail swings about its mast. Its local +Z runs aft along the boom (or along the yard's leeward arm).
    const group = new THREE.Group();
    group.position.set(0, 0, -sail.pivotX);
    aloft.add(group);

    if (sail.square) {
      // A square sail: a yard slung across the mast, the cloth hanging from it.
      const half = (sail.foot ?? Math.sqrt(sail.area)) / 2;
      const yard = spar(new THREE.Vector3(0, peak, -half * 1.08), new THREE.Vector3(0, peak, half * 1.08), 0.05 + half * 0.012, sparMaterial);
      const corners = [new THREE.Vector3(0, peak, -half), new THREE.Vector3(0, peak, half), new THREE.Vector3(0, boomHeight, half * 0.94), new THREE.Vector3(0, boomHeight, -half * 0.94)];
      const geometry = new THREE.BufferGeometry().setFromPoints([corners[0], corners[1], corners[2], corners[0], corners[2], corners[3]]);
      geometry.computeVertexNormals();
      // Furled, the cloth is gathered up to the yard.
      const cloth = new THREE.Group();
      cloth.position.y = peak;
      const sheet = new THREE.Mesh(geometry, material);
      sheet.position.y = -peak;
      cloth.add(sheet);
      group.add(cloth, yard);
      if (sail.onBowsprit) {
        // No mast: the yard hangs under a spar reaching out over the bow.
        const bow = sternZ - loa;
        heeled.add(spar(new THREE.Vector3(0, freeboard + 0.8, bow + loa * 0.1), new THREE.Vector3(0, peak + 0.4, -sail.pivotX - 1.5), 0.16, sparMaterial));
      }
      drawers.push((boom, hoist) => {
        group.rotation.y = boom;
        // Before the mast comes down the yard is lowered to the deck and stowed, sail and all: it is simply not drawn.
        group.visible = mastStanding > 0.985;
        cloth.scale.y = Math.max(0.04, hoist);
        material.opacity = 0.94;
      });
      continue;
    }

    // A sail on a mast, swinging about it on a boom (or, for a lateen, a pair of spars).
    const lateen = sail.shape === 'lateen';
    const boomLength = sail.foot ?? sail.ceArm * (lateen ? 2.15 : 3);
    // Lateen: both spars cross the mast, with part of the sail ahead of it.
    const forward = lateen ? -boomLength * 0.3 : 0;
    const tack = new THREE.Vector3(0, boomHeight, forward);
    const clew = new THREE.Vector3(0, boomHeight + 0.04 * boomLength, forward + boomLength);
    const head = new THREE.Vector3(0, peak, lateen ? forward + boomLength * 0.42 : 0.05);
    const geometry = new THREE.BufferGeometry().setFromPoints([tack, clew, head]);
    geometry.computeVertexNormals();
    // The cloth is in a group of its own so it can be gathered down onto the boom when lowered.
    const cloth = new THREE.Group();
    cloth.position.y = boomHeight;
    const sheet = new THREE.Mesh(geometry, material);
    sheet.position.y = -boomHeight;
    cloth.add(sheet);
    const sparRadius = 0.018 + boomLength * 0.004;
    group.add(cloth, spar(tack, clew, sparRadius, sparMaterial));
    if (lateen) {
      const yard = spar(tack, head, sparRadius, sparMaterial);
      yard.position.y -= boomHeight;
      cloth.add(yard);
    }
    drawers.push((boom, hoist, luffing, time) => {
      // A luffing sail is doing nothing: it flaps, and dulls a little.
      const flap = luffing ? Math.sin(time * 23) * 0.07 + Math.sin(time * 37) * 0.03 : 0;
      group.rotation.y = boom + flap;
      cloth.scale.y = Math.max(0.03, hoist);
      material.opacity = luffing ? 0.75 : 0.94;
    });
  }
  if (mastTop === 0) mastTop = freeboard + 1;

  // ---- Masthead wind vane: points to where the apparent wind comes from ----
  const vane = new THREE.Group();
  const vaneSize = Math.max(1, mastTop / 5);
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.06 * vaneSize, 0.45 * vaneSize, 8), new THREE.MeshStandardMaterial({ color: 0xe2483b }));
  arrow.rotation.x = -Math.PI / 2; // cone tip towards -Z (forward)
  vane.add(arrow);
  vane.position.set(0, mastTop + 0.25 * vaneSize, -mastX);
  aloft.add(vane);

  // ---- Rudder and tiller ----
  // (A catamaran has a rudder and a keel under each hull.)
  const rudder = new THREE.Group();
  rudder.position.set(0, 0, -spec.rudder.x);
  const bladeDepth = spec.rudder.depth * 2.2;
  const bladeChord = spec.rudder.area / sides.length / bladeDepth;
  const thickness = 0.03 + spec.hull.lwl * 0.004;
  const foilMaterial = new THREE.MeshStandardMaterial({ color: FOIL_COLOUR });
  for (const side of sides) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(thickness, bladeDepth + 0.3, bladeChord), foilMaterial);
    // A longship is steered by a big oar hung on its starboard quarter (which is where "starboard", the steering side, comes from).
    blade.position.set(longship ? spec.hull.beam * 0.36 : side, (0.3 - bladeDepth) / 2, bladeChord / 2);
    rudder.add(blade);
  }
  if (!twin && !ship) {
    const tiller = new THREE.Mesh(new THREE.BoxGeometry(thickness, thickness, spec.hull.lwl * 0.2), foilMaterial);
    tiller.position.set(0, freeboard + 0.12 + (yacht ? 0.5 : 0), -spec.hull.lwl * 0.1);
    rudder.add(tiller);
  }
  heeled.add(rudder);

  // ---- Keel or daggerboard ----
  const boardDepth = spec.keel.depth * 2;
  const boardChord = Math.min(spec.hull.lwl * 0.9, spec.keel.area / sides.length / boardDepth);
  const fixed = yacht || ship || twin !== undefined;
  for (const side of sides) {
    const board = new THREE.Mesh(new THREE.BoxGeometry(fixed ? 0.18 : 0.03, boardDepth, boardChord), new THREE.MeshStandardMaterial({ color: ship ? SHIP_HULL_COLOUR : fixed ? 0x3c4650 : FOIL_COLOUR }));
    board.position.set(side, -boardDepth / 2, -spec.keel.x);
    heeled.add(board);
  }

  // ---- Crew ----
  const crew = new THREE.Group();
  const jacket = new THREE.MeshStandardMaterial({ color: 0xd9542b });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.42, 4, 8), jacket);
  body.position.y = 0.42;
  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 8), new THREE.MeshStandardMaterial({ color: 0xe8c39e }));
  headMesh.position.y = 0.86;
  crew.add(body, headMesh);
  heeled.add(crew);
  // On a dinghy the sailor's weight is the ballast and they hike right out; on anything bigger the helmsman just shifts across the cockpit.
  const big = yacht || ship || twin !== undefined;
  const crewReach = twin ? twin.spacing * 0.3 : ship ? spec.hull.beam * 0.2 : yacht ? spec.hull.beam * 0.3 : spec.hull.beam * 0.5 + 0.2;
  const crewZ = big ? spec.hull.lwl * 0.33 : spec.hull.lwl * 0.12;
  const crewLean = big ? 0.15 : 0.5;
  // A ship's helmsman stands on the high deck aft.
  const crewHeight = longship ? freeboard - 0.35 : ship ? freeboard + 2.2 : twin ? freeboard + 0.45 : freeboard + (yacht ? 0.25 : 0);

  // ---- Oars ----
  // (Pale ash, so they show against the dark hull and the water.)
  const oars = spec.oars ? buildOars(spec, loa, freeboard, sternZ, style, new THREE.MeshStandardMaterial({ color: 0xd8c39a, roughness: 0.8 })) : null;
  if (oars) heeled.add(oars.group);
  let strokePhase = 0;
  let lastTime = 0;

  return {
    root,
    mastTop,
    freeboard,
    // Sitting in a small boat or a cockpit; standing at the helm of a ship.
    eyeHeight: crewHeight + (ship ? 1.6 : yacht || twin ? 1.1 : 0.9),
    setCrewVisible(visible) {
      crew.visible = visible;
    },
    setDaylight(level) {
      for (const material of sailMaterials) material.emissiveIntensity = 0.25 + 0.75 * level;
    },
    update(state, controls, tel, time) {
      // The mast, if it lowers: tipped back until it lies along the deck.
      mastStanding = spec.loweringMast ? Math.min(1, Math.max(0, controls.mast)) : 1;
      rig.rotation.x = (1 - mastStanding) * MAST_DOWN;
      if (oars) {
        // The harder they row, the quicker the stroke: about ten a minute paddling, twenty-five flat out.
        const effort = tel.rowing.effort;
        const dt = Math.min(0.1, Math.max(0, time - lastTime));
        lastTime = time;
        strokePhase += dt * 2 * Math.PI * (0.17 + 0.25 * effort);
        oars.update(effort > 0.005, strokePhase);
      }
      root.rotation.y = -state.heading;
      pitched.rotation.x = state.pitch;
      heeled.rotation.z = -state.heel;
      for (let i = 0; i < drawers.length; i++) drawers[i](state.boom[i], controls.hoist[i] ?? 1, tel.luffing[i], time + i);
      rudder.rotation.y = state.rudder;
      vane.rotation.y = -tel.awa;
      // state.crew = +1 means hiked out to port, which is -X.
      crew.position.set(-state.crew * crewReach, crewHeight, crewZ);
      crew.rotation.z = state.crew * crewLean;
    },
  };
}

/**
 * A sail with no boom, set ahead of the mast: a jib or genoa, or a
 * spinnaker. Its forward corner (the tack) is fixed at the bow and its top
 * at the mast; only the after corner (the clew) moves, in or out with the
 * sheet. The cloth is redrawn every frame between those three corners.
 */
function buildFlyingSail(sail: SailSpec, freeboard: number, material: THREE.MeshStandardMaterial, parent: THREE.Group): SailDrawer {
  const spinnaker = sail.shape === 'spinnaker';
  const foot = sail.foot ?? sail.ceArm * 2.6;
  const tackHeight = sail.tackHeight ?? freeboard + 0.25;
  const headHeight = sail.headHeight ?? 3 * sail.ceHeight - 2 * tackHeight;
  const tack = new THREE.Vector3(0, tackHeight, -sail.pivotX);
  const head = new THREE.Vector3(0, headHeight, -(sail.headX ?? sail.pivotX - foot * 0.9));
  const clew = new THREE.Vector3();
  const top = new THREE.Vector3();

  // A flat triangle for a jib; a grid of points, bellied out, for a spinnaker.
  const n = spinnaker ? SPINNAKER_GRID : 1;
  const positions = new Float32Array((n + 1) * (n + 1) * 3);
  const index: number[] = [];
  for (let v = 0; v < n; v++) {
    for (let u = 0; u < n; u++) {
      const a = v * (n + 1) + u;
      index.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(index);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  parent.add(mesh);

  return (boom, hoist, luffing, time) => {
    mesh.visible = hoist > 0.03;
    if (!mesh.visible) return;
    const flap = luffing ? Math.sin(time * 21) * 0.06 + Math.sin(time * 34) * 0.03 : 0;
    const angle = boom + flap;
    clew.set(tack.x + Math.sin(angle) * foot, tackHeight + (spinnaker ? 0 : 0.12 * foot), tack.z + Math.cos(angle) * foot);
    // Part-hoisted, the top is only part-way up the stay.
    top.copy(tack).lerp(head, hoist);
    // The belly of a spinnaker fills out to leeward and ahead: at right angles to the line from tack to clew.
    const side = angle >= 0 ? 1 : -1;
    const bellyX = side * Math.cos(angle);
    const bellyZ = -side * Math.sin(angle);
    const depth = spinnaker ? foot * (luffing ? 0.08 : 0.3) * hoist : 0;
    for (let v = 0; v <= n; v++) {
      const fv = v / n; // 0 along the foot, 1 at the head
      for (let u = 0; u <= n; u++) {
        const fu = u / n; // 0 at the tack, 1 at the clew
        const k = (v * (n + 1) + u) * 3;
        const footX = tack.x + (clew.x - tack.x) * fu;
        const footY = tack.y + (clew.y - tack.y) * fu;
        const footZ = tack.z + (clew.z - tack.z) * fu;
        const belly = depth * Math.sin(Math.PI * fu) * Math.sin(Math.PI * Math.min(1, fv * 1.15 + 0.12));
        positions[k] = footX + (top.x - footX) * fv + bellyX * belly;
        positions[k + 1] = footY + (top.y - footY) * fv;
        positions[k + 2] = footZ + (top.z - footZ) * fv + bellyZ * belly;
      }
    }
    geometry.getAttribute('position').needsUpdate = true;
    geometry.computeVertexNormals();
    material.opacity = luffing ? 0.75 : 0.94;
  };
}

/** A thin cylinder between two points. */
function spar(a: THREE.Vector3, b: THREE.Vector3, radius: number, material?: THREE.Material): THREE.Mesh {
  const length = a.distanceTo(b);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 6), material ?? new THREE.MeshStandardMaterial({ color: SPAR_COLOUR }));
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  return mesh;
}

/** A low cabin amidships, which is most of what makes a yacht look like one. */
function buildCabin(spec: BoatSpec, freeboard: number): THREE.Mesh {
  const length = spec.hull.lwl * 0.36;
  const width = spec.hull.beam * 0.52;
  const height = 0.42;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(width, height, length), new THREE.MeshStandardMaterial({ color: DECK_COLOUR, roughness: 0.7 }));
  cabin.position.set(0, freeboard + height / 2 + 0.05, spec.hull.lwl * 0.02);
  return cabin;
}

/** A catamaran's bridge deck, joining the hulls clear of the water, with the cabin on top of it. */
function buildBridgeDeck(spacing: number, loa: number, freeboard: number, sternZ: number): THREE.Group {
  const group = new THREE.Group();
  const clearance = Math.min(0.75, freeboard * 0.55);
  const length = loa * 0.62;
  const middleZ = sternZ - loa * 0.42;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(spacing, freeboard - clearance, length), new THREE.MeshStandardMaterial({ color: HULL_COLOUR, roughness: 0.7 }));
  deck.position.set(0, (freeboard + clearance) / 2, middleZ);
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(spacing * 0.92, 0.85, length * 0.6), new THREE.MeshStandardMaterial({ color: DECK_COLOUR, roughness: 0.7 }));
  cabin.position.set(0, freeboard + 0.45, middleZ + length * 0.08);
  // The forward crossbeam, where the forestay comes down.
  const beam = spar(new THREE.Vector3(-spacing / 2, freeboard, sternZ - loa * 0.9), new THREE.Vector3(spacing / 2, freeboard, sternZ - loa * 0.9), 0.09);
  group.add(deck, cabin, beam);
  return group;
}

/** The high decks at either end of an old ship: a forecastle, and a taller sterncastle stepping up aft. */
function buildCastles(spec: BoatSpec, loa: number, freeboard: number, sternZ: number): THREE.Group {
  const group = new THREE.Group();
  const timber = new THREE.MeshStandardMaterial({ color: SHIP_HULL_COLOUR, roughness: 0.85 });
  const planking = new THREE.MeshStandardMaterial({ color: SHIP_DECK_COLOUR, roughness: 0.9 });
  const block = (length: number, width: number, height: number, z: number, base: number) => {
    const body = new THREE.Mesh(new THREE.BoxGeometry(width, height, length), timber);
    body.position.set(0, base + height / 2, z);
    const top = new THREE.Mesh(new THREE.BoxGeometry(width * 0.96, 0.08, length * 0.98), planking);
    top.position.set(0, base + height + 0.04, z);
    group.add(body, top);
  };
  const beam = spec.hull.beam;
  // Half deck and poop, each shorter and narrower than the one below.
  block(loa * 0.34, beam * 0.78, 1.5, sternZ - loa * 0.17, freeboard);
  block(loa * 0.2, beam * 0.66, 1.3, sternZ - loa * 0.1, freeboard + 1.5);
  block(loa * 0.16, beam * 0.62, 1.2, sternZ - loa * 0.86, freeboard);
  return group;
}

type HullStyle = 'yacht' | 'ship' | 'longship';
/** How far back a lowered mast is tipped, radians: nearly flat along the deck. */
const MAST_DOWN = 1.42;

/** Width of the hull at a point along it (0 at the stern, 1 at the bow), as a share of its greatest width. */
function halfBeamShare(t: number, style: HullStyle): number {
  // A longship is double-ended: it comes to a point at the stern as at the bow, and is widest in the
  // middle, like a willow leaf. Other hulls carry their width aft to a transom.
  if (style === 'longship') return Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, t))), 0.9);
  return Math.pow(Math.sin(Math.PI * (0.25 + 0.75 * t)), 0.8);
}

/** Height of the deck edge at a point along the hull (0 at the stern, 1 at the bow). */
function sheerAt(t: number, freeboard: number, style: HullStyle): number {
  // The bow rises a little. An old ship's deck sweeps up at both ends, and a longship's sweeps up steeply into its stem and stern posts.
  if (style === 'longship') return freeboard * (1 + 1.3 * Math.abs(2 * t - 1) ** 3.5);
  if (style === 'ship') return freeboard * (1 + 0.5 * (2 * t - 1) ** 2);
  return freeboard * (1 + 0.25 * t * t);
}

/** The tall curved posts at a longship's bow and stern. */
function buildPosts(loa: number, freeboard: number, sternZ: number): THREE.Group {
  const group = new THREE.Group();
  const timber = new THREE.MeshStandardMaterial({ color: SHIP_HULL_COLOUR, roughness: 0.85 });
  for (const end of [-1, 1]) {
    // -1 is the bow (towards -Z), +1 the stern.
    const z = end < 0 ? sternZ - loa : sternZ;
    const base = new THREE.Vector3(0, freeboard * 2.1, z);
    const mid = new THREE.Vector3(0, freeboard * 3.1, z + end * loa * 0.012);
    const top = new THREE.Vector3(0, freeboard * 3.7, z - end * loa * 0.012);
    group.add(spar(base, mid, 0.09, timber), spar(mid, top, 0.07, timber));
  }
  return group;
}

/**
 * A bank of oars down each side. Each is a pole through the ship's side,
 * pivoting there: the rower swings the inboard end, and the blade sweeps
 * the other way through the water, lifts, and swings back.
 */
function buildOars(spec: BoatSpec, loa: number, freeboard: number, sternZ: number, style: HullStyle, material: THREE.Material) {
  const o = spec.oars!;
  const group = new THREE.Group();
  const perSide = Math.max(1, Math.floor(o.count / 2));
  const pivots: { pivot: THREE.Group; side: number }[] = [];
  const outboard = o.length * 0.72;
  const height = freeboard * 0.8;
  // Angled down from the ship's side so the blade is just under the water.
  const dip = Math.asin(Math.min(0.9, (height + 0.25) / outboard));
  for (let k = 0; k < perSide; k++) {
    const x = o.span[0] + ((o.span[1] - o.span[0]) * (k + 0.5)) / perSide; // metres ahead of the middle
    const z = -x;
    const t = (sternZ - z) / loa;
    const half = (spec.hull.beam / 2) * halfBeamShare(t, style);
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * half, height, z);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, o.length, 5), material);
      // Lying along the pivot's own X axis, with most of its length outboard.
      pole.rotation.z = Math.PI / 2;
      pole.position.x = side * (outboard - o.length / 2);
      const blade = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.2, 0.05), material);
      blade.position.x = side * (outboard - 0.45);
      const arm = new THREE.Group();
      arm.rotation.z = -side * dip;
      arm.add(pole, blade);
      pivot.add(arm);
      group.add(pivot);
      pivots.push({ pivot, side });
    }
  }
  group.visible = false;
  return {
    group,
    /** @param rowing false ships the oars (they are not drawn); @param phase where in the stroke they are, radians */
    update(rowing: boolean, phase: number) {
      group.visible = rowing;
      if (!rowing) return;
      // Blades swing aft in the water (the first half of the stroke), then lift and swing forward in the air.
      const swing = 0.42 * Math.cos(phase);
      const lift = Math.max(0, -Math.sin(phase)) * 0.16;
      for (const { pivot, side } of pivots) {
        pivot.rotation.y = side * swing;
        pivot.rotation.z = side * lift;
      }
    },
  };
}

/** A faceted hull lofted through cross-sections from stern to bow. */
function buildHull(halfBeam: number, draft: number, loa: number, freeboard: number, sternZ: number, style: HullStyle): THREE.Group {
  const ship = style !== 'yacht';
  // (A longship's long curve to a point at each end needs more sections to look like one.)
  const stations = style === 'longship' ? 30 : 14;
  // Each section: port deck edge, port chine, keel, starboard chine, starboard deck edge.
  const sections: THREE.Vector3[][] = [];
  for (let i = 0; i <= stations; i++) {
    const t = i / stations; // 0 at the stern, 1 at the bow
    const b = halfBeam * halfBeamShare(t, style);
    // A longship is as fine and shallow at the stern as at the bow.
    const d = style === 'longship' ? draft * Math.pow(Math.sin(Math.PI * (0.06 + 0.88 * t)), 0.5) : draft * Math.pow(Math.sin(Math.PI * (0.12 + 0.86 * t)), 0.7);
    // The bow rises a little. An old ship's deck sweeps up at both ends.
    const sheer = sheerAt(t, freeboard, style);
    const z = sternZ - t * loa;
    // A longship's sides flare out from a narrow bottom; other hulls are fuller below.
    const bilge = style === 'longship' ? 0.6 : 0.82;
    sections.push([
      new THREE.Vector3(-b, sheer, z),
      new THREE.Vector3(-b * bilge, -d * 0.45, z),
      new THREE.Vector3(0, -d, z),
      new THREE.Vector3(b * bilge, -d * 0.45, z),
      new THREE.Vector3(b, sheer, z),
    ]);
  }

  const hull: THREE.Vector3[] = [];
  const deck: THREE.Vector3[] = [];
  const quad = (out: THREE.Vector3[], a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => out.push(a, b, c, a, c, d);
  for (let i = 0; i < stations; i++) {
    const s0 = sections[i];
    const s1 = sections[i + 1];
    for (let k = 0; k < 4; k++) quad(hull, s0[k], s1[k], s1[k + 1], s0[k + 1]);
    quad(deck, s0[4], s1[4], s1[0], s0[0]);
  }
  // Transom. (A longship has none: its planks meet at the sternpost.)
  const stern = sections[0];
  if (style !== 'longship') hull.push(stern[0], stern[1], stern[2], stern[0], stern[2], stern[4], stern[2], stern[3], stern[4]);

  const group = new THREE.Group();
  const mesh = (points: THREE.Vector3[], colour: number) => {
    const g = new THREE.BufferGeometry().setFromPoints(points);
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: colour, flatShading: true, side: THREE.DoubleSide, roughness: 0.7 }));
  };
  group.add(mesh(hull, ship ? SHIP_HULL_COLOUR : HULL_COLOUR), mesh(deck, ship ? SHIP_DECK_COLOUR : DECK_COLOUR));
  return group;
}
