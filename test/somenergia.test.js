// -----------------------------------------------------------------------------
// The Som Energia client, on real answers (test/fixtures/somenergia/), and the
// 2.0TD periods.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchCompensation, fetchPrices, parseCurve, SomEnergiaError } from '../src/somenergia.js';
import { localToUtc, marketTime, PERIOD, tariffPeriod } from '../src/time.js';
import { createFakeApi, FIXTURES } from './helpers/world.js';

const FIELD = 'price_euros_kwh';

test('the real answer: 16 days of hourly prices, tomorrow null and left out', () => {
  const slots = parseCurve(FIXTURES.prices, FIELD, 'Europe/Madrid');
  assert.equal(FIXTURES.prices.data.curves[FIELD].length, 408);
  assert.equal(slots.length, 384);
  // first_date 2026-11-23 01:00 is the END of the first hour.
  assert.equal(slots[0].start.toISOString(), '2026-11-22T23:00:00.000Z');
  assert.equal(marketTime(slots[0].start), '00:00');
  assert.equal(slots[0].price, 0.257107);
  assert.equal(slots[0].end - slots[0].start, 3600000);
  assert.equal(slots.at(-1).start.toISOString(), '2026-12-08T22:00:00.000Z'); // 23:00
  slots.slice(1).forEach((slot, index) => assert.ok(slot.start >= slots[index].end));
});

test('an empty curve (every value null, as the islands answered) is no price at all', () => {
  assert.deepEqual(parseCurve(FIXTURES.empty, FIELD, 'Europe/Madrid'), []);
});

test('unreadable values are skipped one by one, a malformed answer is refused', () => {
  const body = structuredClone(FIXTURES.prices);
  body.data.curves[FIELD][0] = 'x';
  body.data.curves[FIELD][1] = null;
  assert.equal(parseCurve(body, FIELD, 'Europe/Madrid').length, 382);
  // A length that does not match the dates: the hours cannot be placed.
  body.data.curves[FIELD].pop();
  assert.throws(() => parseCurve(body, FIELD, 'Europe/Madrid'), /407 hourly values for 408/);
  assert.throws(() => parseCurve(FIXTURES.error, FIELD, 'Europe/Madrid'), SomEnergiaError);
  assert.throws(() => parseCurve(null, FIELD, 'Europe/Madrid'), SomEnergiaError);
});

test('the dates of the Canary Islands are Canary time', () => {
  const slots = parseCurve(FIXTURES.prices, FIELD, 'Atlantic/Canary');
  assert.equal(slots[0].start.toISOString(), '2026-11-23T00:00:00.000Z');
});

test('local dates across the DST changes', () => {
  const iso = (text, zone = 'Europe/Madrid') => new Date(localToUtc(text, zone)).toISOString();
  assert.equal(iso('2026-03-29 01:00:00'), '2026-03-29T00:00:00.000Z'); // CET
  assert.equal(iso('2026-03-29 03:00:00'), '2026-03-29T01:00:00.000Z'); // CEST
  assert.equal(iso('2026-10-26 00:00:00'), '2026-10-25T23:00:00.000Z');
  assert.equal(iso('2026-07-01 12:00:00', 'Atlantic/Canary'), '2026-07-01T11:00:00.000Z');
  assert.equal(localToUtc('yesterday', 'Europe/Madrid'), null);
  assert.equal(localToUtc(undefined, 'Europe/Madrid'), null);
});

test('the requests: tariff and zone, no key, a User-Agent', async () => {
  const api = createFakeApi();
  const slots = await fetchPrices({ tariff: '3.0TDVE', zone: 'peninsula', fetch: api.fetch });
  assert.ok(slots.length > 300);
  const { url, headers } = api.requests[0];
  assert.equal(url.origin + url.pathname, 'https://api.somenergia.coop/data/indexed_prices');
  assert.equal(url.searchParams.get('tariff'), '3.0TDVE');
  assert.equal(url.searchParams.get('geo_zone'), 'PENINSULA');
  assert.match(headers['User-Agent'], /gladys-som-energia/);
  const surplus = await fetchCompensation({ zone: 'baleares', fetch: api.fetch });
  assert.deepEqual(surplus, []);
  assert.equal(api.requests[1].url.pathname, '/data/compensation_indexed_prices');
  assert.equal(api.requests[1].url.searchParams.get('geo_zone'), 'BALEARES');
});

test('HTTP 400, network errors, garbage: a SomEnergiaError saying why', async () => {
  const api = createFakeApi();
  await assert.rejects(
    fetchPrices({ tariff: 'FOO', zone: 'peninsula', fetch: api.fetch }),
    (err) =>
      err instanceof SomEnergiaError && err.status === 400 && /is not one of/.test(err.message),
  );
  api.down = true;
  await assert.rejects(
    fetchPrices({ tariff: '2.0TD', zone: 'peninsula', fetch: api.fetch }),
    /Som Energia unreachable \(ENOTFOUND\)/,
  );
  const garbage = async () => new Response('<html>', { status: 200 });
  await assert.rejects(
    fetchPrices({ tariff: '2.0TD', zone: 'peninsula', fetch: garbage }),
    /unreadable/,
  );
  const refused = async () =>
    new Response(JSON.stringify({ state: false, error: { message: 'maintenance' } }), {
      status: 200,
    });
  await assert.rejects(
    fetchPrices({ tariff: '2.0TD', zone: 'peninsula', fetch: refused }),
    /HTTP 200 \(maintenance\)/,
  );
});

test('2.0TD periods on a weekday, mainland and islands', () => {
  // Monday 7 December 2026, CET (UTC+1).
  const at = (hour) => new Date(Date.UTC(2026, 11, 7, hour - 1, 30));
  const day = Array.from({ length: 24 }, (_, hour) => tariffPeriod(at(hour), 'peninsula'));
  const { PUNTA: P, LLANO: L, VALLE: V } = PERIOD;
  assert.deepEqual(day, [V, V, V, V, V, V, V, V, L, L, P, P, P, P, L, L, L, L, P, P, P, P, L, L]);
  assert.deepEqual(
    Array.from({ length: 24 }, (_, hour) => tariffPeriod(at(hour), 'baleares')),
    day,
  );
  // Canary Islands: the same hours in their own time, an hour behind Madrid.
  assert.equal(tariffPeriod(at(10), 'canarias'), L); // 09:30 in Las Palmas
  assert.equal(tariffPeriod(at(11), 'canarias'), P);
});

test('weekends and fixed national holidays are valle all day', () => {
  const noon = (iso) => new Date(`${iso}T10:30:00Z`);
  assert.equal(tariffPeriod(noon('2026-12-05'), 'peninsula'), PERIOD.VALLE); // Saturday
  assert.equal(tariffPeriod(noon('2026-12-06'), 'peninsula'), PERIOD.VALLE); // Sunday
  assert.equal(tariffPeriod(noon('2026-10-12'), 'peninsula'), PERIOD.VALLE); // Fiesta Nacional, Monday
  assert.equal(tariffPeriod(noon('2026-12-08'), 'baleares'), PERIOD.VALLE); // Inmaculada, Tuesday
  assert.equal(tariffPeriod(noon('2026-04-03'), 'peninsula'), PERIOD.PUNTA); // Good Friday: no fixed date
});
