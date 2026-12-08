// -----------------------------------------------------------------------------
// Som Energia open data API (no account, no key).
//
//   GET https://api.somenergia.coop/data/indexed_prices?tariff=2.0TD&geo_zone=PENINSULA
//   GET https://api.somenergia.coop/data/compensation_indexed_prices?geo_zone=PENINSULA
//
// The answer is a fixed window, from 15 days ago to tomorrow:
//
//   { "state": true, "status": "ONLINE", "data": {
//       "first_date": "2026-11-23 01:00:00", "last_date": "2026-12-10 00:00:00",
//       "curves": { "tariff": "2.0TD", "geo_zone": "PENINSULA",
//                   "price_euros_kwh": [0.257107, ..., null], "maturity": [null, ...] } } }
//
// One value per hour, in €/kWh. The dates are the local time of the zone
// (Europe/Madrid, Atlantic/Canary for CANARIAS) and mark the END of the hour:
// the first value is the hour 00:00-01:00 of the first day. The series is
// generated hour by hour in UTC between these two instants (Som Energia's
// webforms helper, `som_indexada_webforms_helpers.py`), so the days the clocks
// change simply hold 23 or 25 values. An hour not published yet (tomorrow
// before the afternoon, a whole zone some days) is `null`.
//
// A wrong parameter answers HTTP 400 with `{ state: false, error: { code,
// message } }`; no other parameter is accepted (no date range).
// -----------------------------------------------------------------------------

import { localToUtc } from './time.js';

const BASE_URL = 'https://api.somenergia.coop/data';
export const PRICES_URL = `${BASE_URL}/indexed_prices`;
export const COMPENSATION_URL = `${BASE_URL}/compensation_indexed_prices`;

/** The access tariffs of the indexed price (VE: the electric vehicle variants). */
export const TARIFFS = ['2.0TD', '3.0TD', '3.0TDVE', '6.1TD', '6.1TDVE'];

/** The electrical systems Som Energia prices, with the clock of their dates. */
export const ZONES = {
  peninsula: { geoZone: 'PENINSULA', timeZone: 'Europe/Madrid' },
  baleares: { geoZone: 'BALEARES', timeZone: 'Europe/Madrid' },
  canarias: { geoZone: 'CANARIAS', timeZone: 'Atlantic/Canary' },
};

const HOUR = 60 * 60 * 1000;
const USER_AGENT = 'gladys-som-energia (+https://github.com/guim31/gladys-som-energia)';

/** A failed request, with what the user can be told about it. */
export class SomEnergiaError extends Error {
  /**
   * @param {string} message
   * @param {{ kind: 'network' | 'http' | 'format', status?: number }} details
   */
  constructor(message, { kind, status }) {
    super(message);
    this.name = 'SomEnergiaError';
    this.kind = kind;
    this.status = status;
  }
}

async function getJson(url, { fetch, timeoutMs }) {
  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'timeout' : (err?.cause?.code ?? err?.message);
    throw new SomEnergiaError(`Som Energia unreachable (${reason})`, { kind: 'network' });
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    if (response.ok) {
      throw new SomEnergiaError('Som Energia sent an unreadable answer', { kind: 'format' });
    }
  }
  if (!response.ok || body?.state === false) {
    const detail = body?.error?.message;
    throw new SomEnergiaError(
      `Som Energia answered HTTP ${response.status}${detail ? ` (${String(detail).slice(0, 120)})` : ''}`,
      { kind: 'http', status: response.status },
    );
  }
  return body;
}

/**
 * Read the indexed prices of a tariff in a zone.
 * @param {object} options
 * @param {string} options.tariff one of TARIFFS
 * @param {keyof typeof ZONES} options.zone
 * @param {typeof fetch} [options.fetch]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<Array<{ start: Date, end: Date, price: number }>>} sorted
 *   hourly slots, price in €/kWh, the hours not published left out
 */
export async function fetchPrices({ tariff, zone, fetch = globalThis.fetch, timeoutMs = 15000 }) {
  const geo = ZONES[zone] ?? ZONES.peninsula;
  const url = new URL(PRICES_URL);
  url.searchParams.set('tariff', tariff);
  url.searchParams.set('geo_zone', geo.geoZone);
  const body = await getJson(url, { fetch, timeoutMs });
  return parseCurve(body, 'price_euros_kwh', geo.timeZone);
}

/**
 * Read the price Som Energia pays for the surplus of self-consumption.
 * @param {object} options
 * @param {keyof typeof ZONES} options.zone
 * @param {typeof fetch} [options.fetch]
 * @param {number} [options.timeoutMs]
 */
export async function fetchCompensation({ zone, fetch = globalThis.fetch, timeoutMs = 15000 }) {
  const geo = ZONES[zone] ?? ZONES.peninsula;
  const url = new URL(COMPENSATION_URL);
  url.searchParams.set('geo_zone', geo.geoZone);
  const body = await getJson(url, { fetch, timeoutMs });
  return parseCurve(body, 'compensation_euros_kwh', geo.timeZone);
}

/**
 * Turn an API answer into sorted hourly slots in €/kWh. A `null` (an hour not
 * published) or unreadable value is skipped: the other hours stay usable. A
 * series whose length does not match its dates is refused as a whole: its
 * hours could not be placed with certainty.
 * @param {unknown} body
 * @param {string} field the curve to read
 * @param {string} timeZone the clock of `first_date` and `last_date`
 */
export function parseCurve(body, field, timeZone) {
  const data = body?.data;
  const values = data?.curves?.[field];
  const first = localToUtc(data?.first_date, timeZone);
  const last = localToUtc(data?.last_date, timeZone);
  if (!Array.isArray(values) || first === null || last === null || last < first) {
    throw new SomEnergiaError('Som Energia sent an unexpected answer', { kind: 'format' });
  }
  const expected = (last - first) / HOUR + 1;
  if (values.length !== expected) {
    throw new SomEnergiaError(
      `Som Energia sent ${values.length} hourly values for ${expected} hours`,
      { kind: 'format' },
    );
  }
  const slots = [];
  values.forEach((value, index) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return;
    }
    // first_date is the end of the first hour.
    const start = first - HOUR + index * HOUR;
    slots.push({ start: new Date(start), end: new Date(start + HOUR), price: value });
  });
  return slots;
}
