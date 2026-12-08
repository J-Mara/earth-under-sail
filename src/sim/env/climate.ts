/**
 * The wind typical of the place and the time of year.
 *
 * Real weather has to be fetched, and there is only so much of it to be had
 * for free. This is what the boat sails in when none is wanted or none can
 * be had: the wind that a place usually gets in that month, worked out from
 * thirty years of records (see `data/windClimate.ts` for where they come
 * from). It needs no network, so time can be run as fast as the computer
 * will go, anywhere, for as long as you like.
 *
 * Two things are known for each place and month:
 *  - the average wind as an arrow (its east and north parts averaged), and
 *  - the average wind speed.
 * Where the wind is steady they nearly agree: in the trade winds the
 * arrow is almost as long as the speed. Where it is changeable they do
 * not: in the North Atlantic in January the speed averages 21 knots but
 * the arrow is only 12 long, because gales from every quarter partly
 * cancel. The difference says how much the wind there swings about.
 *
 * So the wind given here is the average arrow, plus a swinging part just big
 * enough that the speed averages out about right. The swinging part turns
 * slowly through the compass and drifts eastward, taking four or five days
 * to go by, as the depressions of the middle latitudes do. It is made up,
 * and it repeats: this is typical weather, not a forecast and not history.
 * In the trades there is hardly any of it; in the westerlies the wind backs
 * and veers and now and then falls light, as it does.
 *
 * There is no sea state or current in it. The sea is worked out from the
 * wind, as it is for a wind set by hand.
 */

import { DAY_MS, DEG } from '../units';
import type { Conditions, Environment } from './types';

/** The wind's averages on a grid: for each of twelve months, rows of latitude from 90 S northward, columns of longitude from 0 eastward. */
export interface WindClimate {
  /** Degrees between grid points. */
  spacing: number;
  nLat: number;
  nLon: number;
  /** The average wind as an arrow: towards the east and the north, m/s. */
  east: Float32Array;
  north: Float32Array;
  /** The average wind speed, m/s. */
  speed: Float32Array;
}

/**
 * The swinging part of the wind is two turning arrows: how long each takes
 * to turn once (days), and how many times the pattern repeats round the
 * globe (positive: it drifts east). Whole numbers, or there would be a seam
 * in the wind where longitude 180 meets -180. Eight round the globe is 45
 * degrees from one depression to the next, drifting east ten degrees a day.
 */
const SWINGS = [
  { share: 0.8, days: 4.6, round: 8 },
  { share: 0.6, days: 7.9, round: -5 },
];
const TAU = 2 * Math.PI;

export class ClimateEnvironment implements Environment {
  constructor(private readonly climate: WindClimate) {}

  sample(lat: number, lon: number, time: number): Conditions {
    const average = this.averages(lat, lon, time);
    // How much swinging it takes for the speed to average what it should.
    const steady = Math.hypot(average.east, average.north);
    // (Fading out towards the poles, where the meridians meet and a pattern counted in longitude would be crammed into a few miles.)
    const swing = Math.sqrt(Math.max(0, average.speed * average.speed - steady * steady)) * Math.min(1, Math.cos(lat) / 0.26);
    let east = average.east;
    let north = average.north;
    const days = time / DAY_MS;
    for (let k = 0; k < SWINGS.length; k++) {
      const s = SWINGS[k];
      // (The last terms stop the pattern being the same at every latitude.)
      const phase = (TAU * days) / s.days - s.round * lon + (k === 0 ? 1.7 * Math.sin(3 * lat) : 2.3 * Math.cos(2 * lat) + 1);
      east += swing * s.share * Math.sin(phase);
      north += swing * s.share * Math.cos(phase);
    }
    return {
      time,
      wind: { east, north },
      gust: null,
      current: null,
      seaLevel: null,
      waves: null,
      windWaves: null,
      swell: null,
      seaTemp: null,
      airTemp: null,
      pressure: null,
      precipitation: null,
      cloudCover: null,
      visibility: null,
    };
  }

  /** The average wind (as an arrow) and the average wind speed at a place, for the time of year. */
  averages(lat: number, lon: number, time: number): { east: number; north: number; speed: number } {
    const c = this.climate;
    // Each month's figures stand for the middle of that month; in between, blend the two nearest.
    const date = new Date(time);
    const month = date.getUTCMonth();
    const daysInMonth = new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0)).getUTCDate();
    const through = month + (date.getUTCDate() - 1 + date.getUTCHours() / 24) / daysInMonth - 0.5;
    const m0 = (Math.floor(through) + 12) % 12;
    const m1 = (m0 + 1) % 12;
    const fm = through - Math.floor(through);

    const gy = Math.min(c.nLat - 1, Math.max(0, (lat / DEG + 90) / c.spacing));
    const j0 = Math.min(c.nLat - 2, Math.floor(gy));
    const fy = gy - j0;
    const gx = ((((lon / DEG) % 360) + 360) % 360) / c.spacing;
    const i0 = Math.floor(gx) % c.nLon;
    const i1 = (i0 + 1) % c.nLon;
    const fx = gx - Math.floor(gx);

    const size = c.nLat * c.nLon;
    const a = j0 * c.nLon + i0, b = j0 * c.nLon + i1, d = a + c.nLon, e = b + c.nLon;
    const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wd = (1 - fx) * fy, we = fx * fy;
    const blend = (field: Float32Array): number => {
      const at = (m: number) => wa * field[m * size + a] + wb * field[m * size + b] + wd * field[m * size + d] + we * field[m * size + e];
      return at(m0) * (1 - fm) + at(m1) * fm;
    };
    return { east: blend(c.east), north: blend(c.north), speed: blend(c.speed) };
  }

  ensure(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Conditions from one source, and from a stand-in wherever the first has
 * none, once the stand-in has been called for. (The real weather, and the
 * typical wind when no more real weather can be had.)
 */
export class FallbackEnvironment implements Environment {
  /** Whether the stand-in may be used just now. */
  active = false;

  constructor(private readonly first: Environment, private readonly standIn: Environment) {}

  sample(lat: number, lon: number, time: number): Conditions | null {
    return this.first.sample(lat, lon, time) ?? (this.active ? this.standIn.sample(lat, lon, time) : null);
  }

  ensure(lat: number, lon: number, startTime: number, endTime: number): Promise<void> {
    return this.first.ensure(lat, lon, startTime, endTime);
  }
}
