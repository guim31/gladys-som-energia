// -----------------------------------------------------------------------------
// A complete test world: the SDK's fake Gladys, a fake Som Energia API serving
// the real fixtures, a settable clock and a temporary /data, with the
// integration wired on top through createApp — the very wiring index.js uses.
// -----------------------------------------------------------------------------

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { createApp } from '../../src/app.js';
import { CALENDAR_KEY } from '../../src/calendar.js';
import { addDays, localToUtc, marketDay } from '../../src/time.js';

// The integration logs its lifecycle; keep the test output readable
// (LOG_LEVEL is read on every log call). LOG_LEVEL=debug npm test shows them.
process.env.LOG_LEVEL ??= 'silent';

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`../fixtures/somenergia/${name}`, import.meta.url), 'utf8'));

/**
 * Real answers of api.somenergia.coop, read on 8 December 2026 at 10:00
 * (Madrid): the 2.0TD prices of the Península from 23 November to 8 December
 * (9 December not published yet: null), the surplus compensation prices, an
 * empty Baleares curve (every value null, as the API answered that day) and
 * the 400 of an unknown tariff.
 */
export const FIXTURES = {
  prices: fixture('indexed-2.0TD-peninsula.json'),
  compensation: fixture('compensation-peninsula.json'),
  empty: fixture('indexed-2.0TD-baleares-empty.json'),
  error: fixture('error-400-tariff.json'),
};

/** 7 December 2026, 10:30 in Madrid (CET, UTC+1), a Monday: tomorrow is known. */
export const DAY_TIME = '2026-12-07T09:30:00Z';

const HOUR = 3600000;
const TIMEZONES = {
  PENINSULA: 'Europe/Madrid',
  BALEARES: 'Europe/Madrid',
  CANARIAS: 'Atlantic/Canary',
};
const TARIFF_NAMES = ['2.0TD', '3.0TD', '3.0TDVE', '6.1TD', '6.1TDVE'];

/** start (ms) -> value, from a real curve. */
function valuesByStart(body, field) {
  const first = localToUtc(body.data.first_date, 'Europe/Madrid');
  return new Map(
    body.data.curves[field].map((value, index) => [first - HOUR + index * HOUR, value]),
  );
}
const PRICES = valuesByStart(FIXTURES.prices, 'price_euros_kwh');
const COMPENSATION = valuesByStart(FIXTURES.compensation, 'compensation_euros_kwh');

/**
 * An answer shaped like the real one at `at`: the window from 15 days ago to
 * tomorrow (local days of the zone), each hour taken from the real curves
 * (the Península only: the other zones are empty, as they were), null from
 * `until` on (not published yet). `fill(start)` gives a price to the hours
 * the real curves do not cover (the DST days): synthetic, said so.
 * @param {URL} url
 * @param {number} at ms
 * @param {string} [until] ISO date
 * @param {(start: number) => number | null} [fill]
 * @param {boolean} [islands] serve the mainland curves for the islands too
 */
export function answerFor(url, at, until, fill, islands = false) {
  const geoZone = url.searchParams.get('geo_zone');
  const compensation = url.pathname.endsWith('/compensation_indexed_prices');
  const tariff = url.searchParams.get('tariff');
  if (!Object.hasOwn(TIMEZONES, geoZone) || (!compensation && !TARIFF_NAMES.includes(tariff))) {
    return { status: 400, body: FIXTURES.error };
  }
  const timeZone = TIMEZONES[geoZone];
  const today = marketDay(new Date(at), timeZone);
  const firstDate = `${addDays(today, -15)} 01:00:00`;
  const lastDate = `${addDays(today, 2)} 00:00:00`;
  const first = localToUtc(firstDate, timeZone);
  const last = localToUtc(lastDate, timeZone);
  const source = compensation ? COMPENSATION : PRICES;
  const values = [];
  for (let end = first; end <= last; end += HOUR) {
    const start = end - HOUR;
    const served = geoZone === 'PENINSULA' || islands;
    const known = served ? (source.get(start) ?? fill?.(start) ?? null) : null;
    values.push(until && start >= new Date(until).getTime() ? null : known);
  }
  const field = compensation ? 'compensation_euros_kwh' : 'price_euros_kwh';
  const curves = { geo_zone: geoZone, maturity: values.map(() => null), [field]: values };
  if (!compensation) {
    curves.tariff = tariff;
  }
  return {
    status: 200,
    body: {
      data: { curves, first_date: firstDate, last_date: lastDate },
      state: true,
      status: 'ONLINE',
    },
  };
}

/**
 * A fake Som Energia API. `api.answer` is a function `(url) => { status, body }`
 * (by default shaped from the real curves at the clock's time, `api.until`
 * hiding the later hours); `api.down` makes every request fail like an
 * unreachable host, `api.compensationDown` the compensation requests only.
 * @param {object} [options]
 * @param {string} [options.until]
 * @param {() => number} [options.now]
 */
export function createFakeApi({ until, now = () => new Date(DAY_TIME).getTime() } = {}) {
  const api = {
    until,
    down: false,
    compensationDown: false,
    fill: undefined,
    requests: [],
    islands: false,
    answer: (url) => answerFor(url, now(), api.until, api.fill, api.islands),
    async fetch(url, init) {
      const parsed = new URL(url);
      api.requests.push({ url: parsed, headers: init?.headers });
      if (api.down || (api.compensationDown && parsed.pathname.includes('compensation'))) {
        throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
      }
      const { status, body } = api.answer(parsed);
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    /** Requests of the indexed prices only. */
    count() {
      return api.requests.filter((r) => r.url.pathname.endsWith('/indexed_prices')).length;
    },
  };
  return api;
}

/** A clock the test moves by hand. */
export function createClock(iso = DAY_TIME) {
  let current = new Date(iso).getTime();
  return {
    now: () => current,
    set(next) {
      current = new Date(next).getTime();
    },
    advance(ms) {
      current += ms;
    },
  };
}

/**
 * @param {object} [options]
 * @param {object} [options.config] raw integration config
 * @param {boolean} [options.created] the user already added the device
 * @param {string} [options.until] Som Energia knows the hours before this ISO date only
 * @param {string} [options.at] the clock, ISO
 * @param {boolean} [options.connect]
 * @param {string} [options.dataDir]
 * @param {(start: number) => number | null} [options.fill] synthetic prices
 *   for the hours the real curves do not cover
 */
export async function createWorld({
  config = {},
  created = true,
  until,
  at = DAY_TIME,
  connect = true,
  dataDir = mkdtempSync(join(tmpdir(), 'gladys-som-energia-')),
  fill,
} = {}) {
  const clock = createClock(at);
  const api = createFakeApi({ until, now: clock.now });
  api.fill = fill;
  const gladys = createFakeGladys({ config, energyCalendars: { [CALENDAR_KEY]: [] } });
  const app = createApp(gladys, { fetch: api.fetch, now: clock.now, timers: false, dataDir });
  const world = { gladys, api, clock, app, dataDir };
  if (created) {
    // The device as the user added it, before the integration connects.
    const { buildDevice } = await import('../../src/device.js');
    const { normalizeConfig } = await import('../../src/config.js');
    gladys.fake.devices = [buildDevice(gladys, normalizeConfig(config))];
  }
  if (connect) {
    await gladys.connect();
  }
  return world;
}

/** External id of a feature of the Som Energia device. */
export const featureId = (gladys, key) => gladys.externalIds('som-energia', 'indexed').feature(key);

/** The last state of a feature: a number, or the text of a text feature. */
export function last(gladys, key) {
  const id = featureId(gladys, key);
  const states = gladys.fake.states.filter((s) => s.device_feature_external_id === id);
  const state = states.at(-1);
  return state === undefined ? undefined : (state.text ?? state.state);
}
