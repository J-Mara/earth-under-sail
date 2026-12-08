/**
 * Keeping within Open-Meteo's free allowance.
 *
 * The free service allows each internet address 10,000 "calls" in a day,
 * 5,000 in an hour and 600 in a minute. (A call is roughly one place asked
 * about; `estimateCost` below shows how they are weighed.) Go over, and the service
 * refuses everything until the period is out, which would stop a voyage
 * dead.
 *
 * So the app keeps its own count and stops asking a little short of each
 * limit. The count is kept in the browser's storage, so it survives
 * closing the page and is shared by every tab of the app. It is a count
 * of the last 24 hours, not of "today": Open-Meteo does not say when its
 * day begins, and a count that is never over in any 24 hours cannot be
 * over in any day, whenever that day starts.
 *
 * What it cannot see: calls made from the same internet address by another
 * browser, another computer, or a copy of the app on another web address.
 * The gap left below each limit is for those. If the service refuses us
 * anyway, we take its word and stop until the period it names is over.
 */

/** Open-Meteo's own limits for the free service. */
export const DAILY_LIMIT = 10_000;
export const HOURLY_LIMIT = 5_000;
export const MINUTE_LIMIT = 600;

/** Where we stop, short of each limit. */
export const DAILY_CAP = 9_000;
export const HOURLY_CAP = 4_500;
export const MINUTE_CAP = 500;
/**
 * The map's overlays stop this far short of the caps, so that looking at
 * the map can never use up what a voyage needs.
 */
const KEPT_FOR_SAILING = { day: 2_500, hour: 1_500, minute: 60 };

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
/** Hours of spending remembered. One more than a day's worth, so that the count errs on the high side. */
const HOURS_KEPT = 25;
const STORAGE_KEY = 'earth-under-sail.dataCalls.v1';

/** What the data is for. Sailing comes first. */
export type Spender = 'sailing' | 'overlay';

/** The part of the browser's storage this needs (so that tests can stand in for it). */
export interface BudgetStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface Refusal {
  /** Which allowance is in the way. */
  limit: 'day' | 'hour' | 'minute';
  /** When it is worth asking again, ms since the Unix epoch. */
  until: number;
}

/** Thrown in place of making a request that the allowance does not cover. */
export class DataLimitError extends Error {
  constructor(readonly refusal: Refusal) {
    super(
      refusal.limit === 'minute'
        ? 'Asking for weather data too quickly: waiting a moment.'
        : `The allowance of free weather data is used up for now (more from ${clockTime(refusal.until)}).`,
    );
    this.name = 'DataLimitError';
  }
}

interface Tally {
  /** Calls charged in each clock hour: [hours since the epoch, calls]. */
  hours: [number, number][];
  /** Calls charged in each clock minute of the last hour: [minutes since the epoch, calls]. */
  minutes: [number, number][];
  /** Set when the service itself has refused us. */
  blocked: Refusal | null;
}

export interface DataBudgetOptions {
  /** Where the count is kept. Default: the browser's local storage, or nowhere if there is none. */
  store?: BudgetStore | null;
  now?: () => number;
  /** A budget that counts but never refuses, for tests of other things. */
  unlimited?: boolean;
}

export class DataBudget {
  private readonly store: BudgetStore | null;
  private readonly now: () => number;
  private readonly unlimited: boolean;
  private tally: Tally = { hours: [], minutes: [], blocked: null };

  constructor(opts: DataBudgetOptions = {}) {
    this.store = opts.store === undefined ? browserStore() : opts.store;
    this.now = opts.now ?? Date.now;
    this.unlimited = opts.unlimited ?? false;
    this.read();
  }

  /** Calls charged in the last 24 hours (or a little over: it never under-counts). */
  get lastDay(): number {
    this.read();
    return sum(this.tally.hours);
  }

  /** Calls charged in the last hour. */
  get lastHour(): number {
    this.read();
    return sum(this.tally.minutes);
  }

  /** Calls charged in this clock minute and the one before. */
  get lastMinute(): number {
    this.read();
    const minute = Math.floor(this.now() / MINUTE_MS);
    return sum(this.tally.minutes.filter(([m]) => m >= minute - 1));
  }

  /** How many more calls may be made for now, for sailing. */
  get left(): number {
    return Math.max(0, Math.min(DAILY_CAP - this.lastDay, HOURLY_CAP - this.lastHour));
  }

  /**
   * Why a request costing about `cost` calls may not be made now, or null
   * if it may.
   */
  refusal(cost: number, spender: Spender = 'sailing'): Refusal | null {
    if (this.unlimited) return null;
    this.read();
    const now = this.now();
    const blocked = this.tally.blocked;
    if (blocked && blocked.until > now) return blocked;
    const kept = spender === 'overlay' ? KEPT_FOR_SAILING : { day: 0, hour: 0, minute: 0 };

    const dayRoom = DAILY_CAP - kept.day - sum(this.tally.hours);
    if (cost > dayRoom) return { limit: 'day', until: whenRoom(this.tally.hours, cost - dayRoom, HOURS_KEPT * HOUR_MS, HOUR_MS, now) };

    const hourRoom = HOURLY_CAP - kept.hour - sum(this.tally.minutes);
    if (cost > hourRoom) return { limit: 'hour', until: whenRoom(this.tally.minutes, cost - hourRoom, 61 * MINUTE_MS, MINUTE_MS, now) };

    const minute = Math.floor(now / MINUTE_MS);
    if (this.lastMinute + cost > MINUTE_CAP - kept.minute) return { limit: 'minute', until: (minute + 1) * MINUTE_MS + 2000 };
    return null;
  }

  /** Count a request that was made. */
  spend(cost: number): void {
    // Read first: another tab may have spent since we last looked.
    this.read();
    const now = this.now();
    add(this.tally.hours, Math.floor(now / HOUR_MS), cost);
    add(this.tally.minutes, Math.floor(now / MINUTE_MS), cost);
    this.write();
  }

  /**
   * The service itself said no (its reply to a request over the limit names
   * the period: "Daily", "Hourly" or "Minutely API request limit exceeded").
   * Somebody else at this address has been spending, or our count is off.
   * Ask nothing more until that period is over.
   */
  serverRefused(reason: string): Refusal {
    const now = this.now();
    let refusal: Refusal;
    if (/dail|tomorrow/i.test(reason)) {
      // Until the next midnight, universal time, which is the latest "tomorrow" can begin... and at least an hour.
      refusal = { limit: 'day', until: Math.max(now + HOUR_MS, (Math.floor(now / (24 * HOUR_MS)) + 1) * 24 * HOUR_MS) };
    } else if (/hour/i.test(reason)) {
      refusal = { limit: 'hour', until: Math.max(now + 10 * MINUTE_MS, (Math.floor(now / HOUR_MS) + 1) * HOUR_MS) };
    } else {
      refusal = { limit: 'minute', until: now + 65_000 };
    }
    this.read();
    this.tally.blocked = refusal;
    this.write();
    return refusal;
  }

  /** Bring the count up to date: take in what other tabs have spent, and forget what is too old to matter. */
  private read(): void {
    if (this.store) {
      try {
        const saved = JSON.parse(this.store.getItem(STORAGE_KEY) ?? 'null') as Partial<Tally> | null;
        if (saved && Array.isArray(saved.hours) && Array.isArray(saved.minutes)) {
          this.tally = { hours: saved.hours.filter(isPair), minutes: saved.minutes.filter(isPair), blocked: isRefusal(saved.blocked) ? saved.blocked : null };
        }
      } catch {
        // Storage that cannot be read is treated as empty: the count carries on in memory.
      }
    }
    const now = this.now();
    const hour = Math.floor(now / HOUR_MS);
    const minute = Math.floor(now / MINUTE_MS);
    this.tally.hours = this.tally.hours.filter(([h]) => h > hour - HOURS_KEPT && h <= hour);
    this.tally.minutes = this.tally.minutes.filter(([m]) => m > minute - 61 && m <= minute);
    if (this.tally.blocked && this.tally.blocked.until <= now) this.tally.blocked = null;
  }

  private write(): void {
    try {
      this.store?.setItem(STORAGE_KEY, JSON.stringify(this.tally));
    } catch {
      // A full or forbidden store: the count carries on in memory for this session.
    }
  }
}

/**
 * How many calls a request to Open-Meteo will be charged, worked out from
 * its address before it is sent. (Measured against the service's own
 * reckoning, which it reports with each reply: one call for each place,
 * times a tenth of the number of variables if that is more than one, times
 * the number of fortnights asked for if that is more than one.)
 */
export function estimateCost(url: string): number {
  const query = new URL(url).searchParams;
  const places = (query.get('latitude') ?? '').split(',').length;
  const variables = (query.get('hourly') ?? '').split(',').length;
  const start = Date.parse(query.get('start_date') ?? '');
  const end = Date.parse(query.get('end_date') ?? '');
  const days = Number.isFinite(start) && Number.isFinite(end) ? Math.round((end - start) / (24 * HOUR_MS)) + 1 : 7;
  return places * Math.max(1, (variables / 10) * Math.max(1, days / 14));
}

/** When enough of the oldest spending will have been forgotten to make room for `need` more calls. */
function whenRoom(slots: [number, number][], need: number, keptMs: number, slotMs: number, now: number): number {
  let freed = 0;
  for (const [slot, cost] of [...slots].sort((a, b) => a[0] - b[0])) {
    freed += cost;
    if (freed >= need) return Math.max(now + MINUTE_MS, slot * slotMs + keptMs);
  }
  return now + keptMs;
}

function add(slots: [number, number][], slot: number, cost: number): void {
  const last = slots.find(([s]) => s === slot);
  if (last) last[1] += cost;
  else slots.push([slot, cost]);
}

const sum = (slots: [number, number][]): number => slots.reduce((total, [, cost]) => total + cost, 0);
const isPair = (x: unknown): x is [number, number] => Array.isArray(x) && x.length === 2 && Number.isFinite(x[0]) && Number.isFinite(x[1]);
const isRefusal = (x: unknown): x is Refusal =>
  typeof x === 'object' && x !== null && Number.isFinite((x as Refusal).until) && ['day', 'hour', 'minute'].includes((x as Refusal).limit);

function browserStore(): BudgetStore | null {
  try {
    // (Only in a browser. Node has a `localStorage` of its own these days, which complains when touched.)
    return typeof window === 'undefined' || typeof window.localStorage === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** A time of day as the reader's own clock shows it, with the day if it is not today. */
export function clockTime(ms: number): string {
  const when = new Date(ms);
  const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return when.toDateString() === new Date().toDateString() ? time : `${time} tomorrow`;
}
