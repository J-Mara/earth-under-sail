/** Where the land is. Implemented from map tiles in `src/data/landTiles.ts`. */
export interface LandSource {
  /**
   * Whether a point (radians) is on land. Lakes and rivers count as water.
   * `null` means the map for that area has not been loaded yet.
   */
  isLand(lat: number, lon: number): boolean | null;
  /** Goes up by one each time more of the map arrives, so views know to redraw. */
  readonly version: number;
}
