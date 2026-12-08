/**
 * Keeping within the free allowance of weather data.
 *
 * Open-Meteo allows an internet address 10,000 data calls a day, 5,000 an
 * hour and 600 a minute, and refuses everything once a limit is passed.
 * The app must never get there: it keeps its own count, saved between
 * sessions, and stops asking short of each limit.
 */
import { describe, expect, it } from 'vitest';
import { DAILY_CAP, DAILY_LIMIT, DataBudget, DataLimitError, HOURLY_CAP, MINUTE_CAP, estimateCost, type BudgetStore } from '../src/data/budget';
import { MOST_DAYS_AT_ONCE, OpenMeteoEnvironment, OpenMeteoView, type FetchLike } from '../src/data/openMeteo';
import { DAY_MS, DEG, HOUR_MS } from '../src/sim/units';

const T0 = Date.UTC(2026, 11, 8, 9, 30, 0);
const MINUTE = 60_000;

/** A stand-in for the browser's storage. */
function memoryStore(): BudgetStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

/** A budget on a clock that the test moves by hand. */
function budgetAt(store: BudgetStore | null = memoryStore()) {
  const clock = { now: T0 };
  return { clock, budget: new DataBudget({ store, now: () => clock.now }) };
}

/** Spend a lot without tripping the limits on a minute or an hour: a steady 400 calls every ten minutes. */
function spendSteadily(budget: DataBudget, clock: { now: number }, calls: number): void {
  for (let spent = 0; spent < calls; spent += 400) {
    budget.spend(Math.min(400, calls - spent));
    clock.now += 10 * MINUTE;
  }
}

describe('the count of data calls', () => {
  it('is kept between sessions and shared between tabs', () => {
    const store = memoryStore();
    const first = budgetAt(store);
    first.budget.spend(37);
    first.budget.spend(9.2);
    // Another tab, or the page opened again later: a new budget on the same storage.
    const second = new DataBudget({ store, now: () => T0 + 5 * MINUTE });
    expect(second.lastDay).toBeCloseTo(46.2, 6);
    second.spend(100);
    expect(first.budget.lastDay).toBeCloseTo(146.2, 6);
  });

  it('forgets spending once it is more than a day old, and not before', () => {
    const { budget, clock } = budgetAt();
    budget.spend(500);
    clock.now += 23.9 * HOUR_MS;
    expect(budget.lastDay).toBe(500);
    clock.now += 1.2 * HOUR_MS;
    expect(budget.lastDay).toBe(0);
  });

  it('works with no storage at all, counting for the session', () => {
    const { budget } = budgetAt(null);
    budget.spend(12);
    expect(budget.lastDay).toBe(12);
  });

  it('shrugs off storage holding rubbish', () => {
    const store = memoryStore();
    store.data.set('earth-under-sail.dataCalls.v1', '{"hours":"many","minutes":[[1,2,3]]');
    const budget = new DataBudget({ store, now: () => T0 });
    expect(budget.lastDay).toBe(0);
    budget.spend(3);
    expect(budget.lastDay).toBe(3);
  });
});

describe('the limits', () => {
  it('stops short of the daily limit, and says when there will be room again', () => {
    const { budget, clock } = budgetAt();
    expect(DAILY_CAP).toBeLessThan(DAILY_LIMIT);
    spendSteadily(budget, clock, DAILY_CAP - 30);
    expect(budget.refusal(20)).toBeNull();
    const refusal = budget.refusal(40);
    expect(refusal?.limit).toBe('day');
    // The first calls were spent in the hour of T0. They are forgotten 25 clock hours on.
    const firstHour = Math.floor(T0 / HOUR_MS) * HOUR_MS;
    expect(refusal?.until).toBe(firstHour + 25 * HOUR_MS);
    clock.now = refusal!.until + 1000;
    expect(budget.refusal(40)).toBeNull();
  });

  it('can never be talked past the daily limit, however the spending is spread', () => {
    const { budget, clock } = budgetAt();
    let spent = 0;
    // Ask as greedily as possible for two days, in requests of every size.
    for (let k = 0; clock.now < T0 + 2 * DAY_MS; k++) {
      const cost = [1, 9.2, 37, 83, 240][k % 5];
      if (budget.refusal(cost) === null) {
        budget.spend(cost);
        spent += cost;
      }
      clock.now += 7000;
      // In any stretch of 24 hours the count must stay under Open-Meteo's limit.
      expect(budget.lastDay).toBeLessThanOrEqual(DAILY_CAP);
    }
    // And it did go on handing data out, as old spending was forgotten: more than one day's worth in two days.
    expect(spent).toBeGreaterThan(DAILY_CAP);
    expect(spent).toBeLessThan(2 * DAILY_LIMIT);
  });

  it('keeps the map overlays from spending what a voyage needs', () => {
    const { budget, clock } = budgetAt();
    spendSteadily(budget, clock, 7000);
    expect(budget.refusal(100, 'overlay')?.limit).toBe('day');
    expect(budget.refusal(100, 'sailing')).toBeNull();
  });

  it('holds to the hourly and minute limits too', () => {
    const { budget, clock } = budgetAt();
    budget.spend(MINUTE_CAP - 10);
    expect(budget.refusal(20)?.limit).toBe('minute');
    // A minute's refusal is soon over.
    clock.now = budget.refusal(20)!.until;
    clock.now += MINUTE;
    expect(budget.refusal(20)).toBeNull();
    // Keep on at 240 a minute, which the minute's limit allows, and the hour's limit is next.
    let refused = null;
    for (let m = 0; m < 40 && !refused; m++) {
      refused = budget.refusal(240);
      if (!refused) budget.spend(240);
      clock.now += MINUTE;
    }
    expect(refused?.limit).toBe('hour');
    expect(budget.lastHour).toBeLessThanOrEqual(HOURLY_CAP);
  });

  it('takes the service at its word when it refuses', () => {
    const { budget, clock } = budgetAt();
    const refusal = budget.serverRefused('Daily API request limit exceeded. Please try again tomorrow.');
    expect(refusal.limit).toBe('day');
    // Nothing more is asked until midnight, universal time.
    expect(refusal.until).toBe(Date.UTC(2026, 11, 9));
    expect(budget.refusal(1)?.limit).toBe('day');
    clock.now = refusal.until + 1;
    expect(budget.refusal(1)).toBeNull();
    expect(budget.serverRefused('Hourly API request limit exceeded. Please try again in the next hour.').limit).toBe('hour');
    clock.now += 2 * HOUR_MS;
    expect(budget.serverRefused('Minutely API request limit exceeded. Please try again in one minute.').limit).toBe('minute');
  });
});

describe('what a request costs', () => {
  const url = (places: number, variables: number, from: string, to: string) =>
    `https://api.open-meteo.com/v1/forecast?latitude=${Array(places).fill(1).join(',')}&longitude=${Array(places).fill(2).join(',')}&hourly=${Array(variables).fill('v').join(',')}&start_date=${from}&end_date=${to}`;

  it('is reckoned as Open-Meteo reckons it', () => {
    // Each of these was measured against the cost the service reported (2026-12-08).
    expect(estimateCost(url(1, 7, '2024-08-01', '2024-08-01'))).toBeCloseTo(1.0, 6);
    expect(estimateCost(url(1, 7, '2024-08-01', '2024-08-14'))).toBeCloseTo(1.0, 6);
    expect(estimateCost(url(1, 7, '2024-08-01', '2024-08-28'))).toBeCloseTo(1.4, 6);
    expect(estimateCost(url(1, 13, '2024-08-01', '2024-08-03'))).toBeCloseTo(1.3, 6);
    expect(estimateCost(url(1, 13, '2024-08-01', '2024-08-10'))).toBeCloseTo(1.3, 6);
    expect(estimateCost(url(1, 13, '2024-08-01', '2024-08-14'))).toBeCloseTo(1.3, 6);
    expect(estimateCost(url(1, 10, '2024-08-01', '2024-08-14'))).toBeCloseTo(1.0, 6);
    // And it is charged for each place asked about.
    expect(estimateCost(url(16, 8, '2024-08-01', '2024-08-14'))).toBeCloseTo(16, 6);
  });
});

/** A pretend Open-Meteo: flat wind everywhere, counting what it is asked. */
function pretendService(clock: { now: number }) {
  const log: { url: string; places: number }[] = [];
  let refuseWith: string | null = null;
  const fetchFn: FetchLike = async (url) => {
    const query = new URL(url).searchParams;
    const lats = query.get('latitude')!.split(',');
    const names = query.get('hourly')!.split(',');
    log.push({ url, places: lats.length });
    if (refuseWith) {
      return { ok: false, status: 429, headers: { get: () => null }, json: async () => ({ error: true, reason: refuseWith }) };
    }
    const start = Date.parse(query.get('start_date')!);
    const hours = Math.round((Date.parse(query.get('end_date')!) - start) / HOUR_MS) + 24;
    const time = Array.from({ length: hours }, (_, k) => start / 1000 + k * 3600);
    const hourly: Record<string, number[]> = { time };
    const hourly_units: Record<string, string> = {};
    for (const name of names) {
      hourly[name] = time.map(() => 5);
      hourly_units[name] = /speed|gust|velocity/.test(name) ? 'm/s' : 'x';
    }
    const body = lats.map(() => ({ hourly, hourly_units }));
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => (body.length === 1 ? body[0] : body) };
  };
  return { log, fetchFn, refuse: (reason: string | null) => void (refuseWith = reason), now: () => clock.now };
}

describe('asking Open-Meteo', () => {
  it('does not send a request the allowance does not cover', async () => {
    const clock = { now: T0 };
    const service = pretendService(clock);
    const budget = new DataBudget({ store: null, now: service.now });
    const env = new OpenMeteoEnvironment({ fetch: service.fetchFn, now: service.now, budget });
    spendSteadily(budget, clock, DAILY_CAP - 3);
    const sent = service.log.length;
    await expect(env.ensure(35 * DEG, -40 * DEG, clock.now, clock.now + HOUR_MS)).rejects.toBeInstanceOf(DataLimitError);
    expect(service.log.length).toBe(sent);
  });

  it('does not let requests that set off together share the last of the allowance', async () => {
    const clock = { now: T0 };
    const service = pretendService(clock);
    const budget = new DataBudget({ store: null, now: service.now });
    const env = new OpenMeteoEnvironment({ fetch: service.fetchFn, now: service.now, budget });
    spendSteadily(budget, clock, DAILY_CAP - 6);
    // Room for the weather's four places (4 calls) or the sea's (5.2), not both. They are asked for at the same moment.
    await expect(env.ensure(35 * DEG, -40 * DEG, clock.now, clock.now + HOUR_MS)).rejects.toBeInstanceOf(DataLimitError);
    expect(service.log.length).toBe(1);
    expect(budget.lastDay).toBeLessThanOrEqual(DAILY_CAP);
  });

  it('counts what it does send, and stops for the day if the service says the allowance is spent', async () => {
    const clock = { now: T0 };
    const service = pretendService(clock);
    const budget = new DataBudget({ store: null, now: service.now });
    const env = new OpenMeteoEnvironment({ fetch: service.fetchFn, now: service.now, budget });
    await env.ensure(35 * DEG, -40 * DEG, clock.now, clock.now + HOUR_MS);
    // Four places for the weather and four for the sea, the sea's thirteen variables weighing 1.3 each.
    expect(budget.lastDay).toBeCloseTo(4 + 4 * 1.3, 6);

    service.refuse('Daily API request limit exceeded. Please try again tomorrow.');
    await expect(env.ensure(10 * DEG, 10 * DEG, clock.now, clock.now + HOUR_MS)).rejects.toBeInstanceOf(DataLimitError);
    // After that nothing at all is sent until tomorrow.
    const sent = service.log.length;
    service.refuse(null);
    await expect(env.ensure(20 * DEG, 20 * DEG, clock.now, clock.now + HOUR_MS)).rejects.toBeInstanceOf(DataLimitError);
    expect(service.log.length).toBe(sent);
    clock.now = Date.UTC(2026, 11, 9, 0, 1);
    await env.ensure(20 * DEG, 20 * DEG, clock.now, clock.now + HOUR_MS);
    expect(service.log.length).toBeGreaterThan(sent);
  });
});

describe('data for a boat in fast time', () => {
  it('asks for a fortnight at once and is not back until the clock nears the end of it', async () => {
    // A voyage in the past, time running fast: the clock goes forward a day at a time.
    const clock = { now: Date.UTC(2026, 11, 8) };
    const service = pretendService(clock);
    const env = new OpenMeteoEnvironment({ fetch: service.fetchFn, now: service.now, budget: new DataBudget({ store: null, now: service.now }) });
    const view = new OpenMeteoView(env, 1);
    const start = Date.UTC(2024, 7, 1, 6);
    let requests = 0;
    const requestsOnDay: number[] = [];
    for (let day = 0; day < 30; day++) {
      const t = start + day * DAY_MS;
      const from = t - HOUR_MS;
      // (As `SailScreen.requestLiveData` works it out.)
      const end = (Math.floor(from / DAY_MS) + MOST_DAYS_AT_ONCE - 1) * DAY_MS + 12 * HOUR_MS;
      await view.ensure(35 * DEG, -40 * DEG, from, end, 1, Math.min(end, t + 5 * HOUR_MS));
      expect(view.isLoaded(35 * DEG, -40 * DEG, t)).toBe(true);
      requestsOnDay.push(service.log.length - requests);
      requests = service.log.length;
    }
    // Thirty days of sailing: data was fetched on three of them, not on all thirty.
    expect(requestsOnDay.filter((n) => n > 0).length).toBe(3);
    // Sixteen places each time, for the weather and for the sea.
    expect(service.log.every((r) => r.places === 16)).toBe(true);
    expect(env.budget.lastDay).toBeCloseTo(3 * 16 * (1 + 1.3), 3);
  });

  it('reads the weather at widely spaced points when asked to', async () => {
    const clock = { now: T0 };
    const service = pretendService(clock);
    const env = new OpenMeteoEnvironment({ fetch: service.fetchFn, now: service.now, budget: new DataBudget({ store: null, now: service.now }) });
    const view = new OpenMeteoView(env, 5);
    await view.ensure(37 * DEG, -42 * DEG, clock.now - HOUR_MS, clock.now + HOUR_MS, 0);
    const lats = new Set(service.log.flatMap((r) => new URL(r.url).searchParams.get('latitude')!.split(',')));
    const lons = new Set(service.log.flatMap((r) => new URL(r.url).searchParams.get('longitude')!.split(',')));
    expect([...lats].sort()).toEqual(['35', '40']);
    expect([...lons].sort()).toEqual(['-40', '-45']);
    // The boat is given a wind from them, and the fine lattice the map's pin reads is left untouched.
    expect(view.sample(37 * DEG, -42 * DEG, clock.now)).not.toBeNull();
    expect(env.sample(37 * DEG, -42 * DEG, clock.now)).toBeNull();
  });
});
