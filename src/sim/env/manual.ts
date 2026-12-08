import type { Conditions, Environment, Vec2, WaveTrain } from './types';
import { vecFrom, vecToward } from './types';

/**
 * Conditions set by hand: the same everywhere and constant until changed.
 * Used for flat-water testing, tuning and unit tests.
 */
export class ManualEnvironment implements Environment {
  wind: Vec2 = vecFrom(5, 0);
  gust: number | null = null;
  current: Vec2 | null = null;
  /** Leave both null to get a wind-driven sea worked out from the wind speed. */
  windWaves: WaveTrain | null = null;
  swell: WaveTrain | null = null;
  seaLevel: number | null = 0;

  /** Set the wind by speed (m/s) and the compass direction it blows from (radians). */
  setWind(speed: number, fromDirection: number): this {
    this.wind = vecFrom(speed, fromDirection);
    return this;
  }

  /** Set the current by speed (m/s) and the compass direction it flows towards (radians). */
  setCurrent(speed: number, towardDirection: number): this {
    this.current = speed > 0 ? vecToward(speed, towardDirection) : null;
    return this;
  }

  sample(_lat: number, _lon: number, time: number): Conditions {
    return {
      time,
      wind: this.wind,
      gust: this.gust,
      current: this.current,
      seaLevel: this.seaLevel,
      waves: null,
      windWaves: this.windWaves,
      swell: this.swell,
      seaTemp: null,
      airTemp: null,
      pressure: null,
      precipitation: null,
      cloudCover: null,
      visibility: null,
    };
  }

  ensure(): Promise<void> {
    return Promise.resolve();
  }
}
