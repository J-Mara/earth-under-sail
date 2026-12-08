/** Every boat that can be sailed, in the order they are offered. */

import type { BoatSpec } from '../types';
import { catamaran } from './catamaran';
import { dinghy } from './dinghy';
import { galleon } from './galleon';
import { longship } from './longship';
import { sloop } from './sloop';

export const BOATS: BoatSpec[] = [dinghy, sloop, catamaran, galleon, longship];

export function boatByName(name: string): BoatSpec | null {
  return BOATS.find((b) => b.name === name) ?? null;
}
