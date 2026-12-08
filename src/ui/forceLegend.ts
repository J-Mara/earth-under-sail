/**
 * The arrows that can be drawn on the boat to show what is pushing it, and
 * the colours they use. Shared by the 3D view (which draws them) and the
 * instrument panel (which explains them).
 */

export interface ArrowKind {
  key: 'sail' | 'oars' | 'keel' | 'rudder' | 'hull' | 'windage' | 'waves' | 'anchor' | 'net' | 'trueWind' | 'apparentWind' | 'course';
  label: string;
  /** What it means, for a tooltip. */
  hint: string;
  colour: number;
}

export const FORCE_ARROWS: ArrowKind[] = [
  { key: 'sail', label: 'Sail', hint: 'Force of the wind on each sail, at its centre. Part drives the boat; most pushes it sideways.', colour: 0xffa63d },
  { key: 'oars', label: 'Oars', hint: 'Push of the oars, on a boat that is being rowed.', colour: 0xe0a85a },
  { key: 'keel', label: 'Keel / board', hint: 'Sideways lift of the keel or board in the water, which stops the boat sliding to leeward.', colour: 0x58c79a },
  { key: 'rudder', label: 'Rudder', hint: 'Force on the rudder blade. It turns the boat, and drags when held hard over.', colour: 0xc58af9 },
  { key: 'hull', label: 'Hull drag', hint: 'Water resistance on the hull: friction, wave-making, and resistance to moving sideways.', colour: 0xff6b5e },
  { key: 'windage', label: 'Wind on hull', hint: 'Wind drag on the hull, crew and spars.', colour: 0xb8c4cf },
  { key: 'waves', label: 'Waves', hint: 'Push from the slope of the waves, and the drag of punching into them.', colour: 0x3fd0d4 },
  { key: 'anchor', label: 'Anchor line', hint: 'Pull of the anchor line on the bow.', colour: 0xd9b38c },
  { key: 'net', label: 'Net force', hint: 'All of the above added together. Zero when the boat is sailing steadily.', colour: 0xffffff },
];

export const MOTION_ARROWS: ArrowKind[] = [
  { key: 'trueWind', label: 'True wind', hint: 'The wind over the sea, at 10 m. The arrow points the way the air is moving.', colour: 0xf4b942 },
  { key: 'apparentWind', label: 'Apparent wind', hint: 'The wind felt on the moving boat: the true wind less the boat’s own motion.', colour: 0x6fc3ff },
  { key: 'course', label: 'Course over ground', hint: 'Where the boat is actually going, and how fast, including leeway and current.', colour: 0xf0f4f8 },
];

export const cssColour = (colour: number): string => `#${colour.toString(16).padStart(6, '0')}`;
