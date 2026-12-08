// -----------------------------------------------------------------------------
// When the integration asks Som Energia again, and who drives it: the
// container's own timer (Gladys#3198: the core may never call onPoll), the
// core's onPoll only as a fallback.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { createApp } from '../src/app.js';
import { buildDevice } from '../src/device.js';
import { normalizeConfig } from '../src/config.js';
import { FEATURE } from '../src/device.js';
import { CALENDAR_KEY } from '../src/calendar.js';
import { createFakeApi, createWorld, last } from './helpers/world.js';

const MINUTE = 60 * 1000;

/** Run one cycle a minute from the current clock, for `minutes`. */
async function runFor(world, minutes) {
  for (let i = 0; i < minutes; i += 1) {
    world.clock.advance(MINUTE);
    await world.app.cycle();
  }
}

test('in the morning: one request an hour (prices, then compensation)', async () => {
  const world = await createWorld({ at: '2026-12-07T07:00:00Z' }); // 08:00
  assert.equal(world.api.count(), 1);
  assert.equal(world.api.requests.length, 2);
  await runFor(world, 59);
  assert.equal(world.api.count(), 1);
  await runFor(world, 1);
  assert.equal(world.api.count(), 2);
  const { searchParams } = world.api.requests[0].url;
  assert.equal(searchParams.get('tariff'), '2.0TD');
  assert.equal(searchParams.get('geo_zone'), 'PENINSULA');
});

test('the refresh interval of the configuration', async () => {
  const world = await createWorld({
    at: '2026-12-07T07:00:00Z',
    config: { refresh_interval: '180' },
  });
  await runFor(world, 179);
  assert.equal(world.api.count(), 1);
  await runFor(world, 1);
  assert.equal(world.api.count(), 2);
});

test("from 14:00, every 15 minutes until tomorrow's prices are out, then hourly again", async () => {
  const world = await createWorld({
    at: '2026-12-07T12:55:00Z', // 13:55
    until: '2026-12-07T23:00:00Z',
  });
  const nudges = world.gladys.fake.widgetRefreshes.length;
  await runFor(world, 5); // 14:00: the 15-minute rule waits for 14:10
  assert.equal(world.api.count(), 1);
  await runFor(world, 10); // 14:10
  assert.equal(world.api.count(), 2);
  await runFor(world, 15); // 14:25
  assert.equal(world.api.count(), 3);
  assert.equal(world.gladys.fake.widgetRefreshes.length, nudges, 'nothing new, no widget nudge');

  world.api.until = undefined; // published
  await runFor(world, 15); // 14:40
  assert.equal(world.api.count(), 4);
  assert.equal(world.gladys.fake.widgetRefreshes.length, nudges + 1, 'new prices nudge the widget');
  assert.equal(last(world.gladys, FEATURE.TOMORROW_AVAILABLE), 1);
  await runFor(world, 59);
  assert.equal(world.api.count(), 4, 'hourly again');
  await runFor(world, 1);
  assert.equal(world.api.count(), 5);
});

test('a failure keeps the known prices and retries after 5, 10, 20 minutes', async () => {
  const world = await createWorld();
  const price = last(world.gladys, FEATURE.PRICE_NOW);
  assert.deepEqual(world.gladys.fake.connectionStatus, { connected: true });

  world.api.down = true;
  await runFor(world, 60);
  const attempts = () => world.api.count();
  assert.equal(attempts(), 2);
  assert.equal(world.gladys.fake.connectionStatus.connected, false);
  assert.match(world.gladys.fake.connectionStatus.message.en, /last known prices/);
  await runFor(world, 4);
  assert.equal(attempts(), 2);
  await runFor(world, 1);
  assert.equal(attempts(), 3);
  await runFor(world, 10);
  assert.equal(attempts(), 4);
  // The hour changed meanwhile: the current price follows the known data.
  assert.notEqual(last(world.gladys, FEATURE.PRICE_NOW), price);
  assert.equal(last(world.gladys, FEATURE.PRICE_NOW), 0.35718);

  world.api.down = false;
  await runFor(world, 20);
  assert.equal(attempts(), 5);
  assert.deepEqual(world.gladys.fake.connectionStatus, { connected: true });
  // The status is sent on a change only.
  assert.equal(world.gladys.fake.connectionStatuses.length, 3);
});

test('the compensation prices failing changes nothing else', async () => {
  const world = await createWorld();
  const surplus = last(world.gladys, FEATURE.COMPENSATION_NOW);
  world.api.compensationDown = true;
  await runFor(world, 60);
  assert.equal(world.api.count(), 2);
  assert.deepEqual(world.gladys.fake.connectionStatus, { connected: true });
  // 11:30: the compensation of 11:00 was known before the failure.
  assert.notEqual(last(world.gladys, FEATURE.COMPENSATION_NOW), surplus);
  assert.equal(last(world.gladys, FEATURE.COMPENSATION_NOW), 0.19785);
});

test('an empty curve (the islands, some days) says so in the Configuration screen', async () => {
  const world = await createWorld({ config: { zone: 'baleares' } });
  assert.equal(world.gladys.fake.connectionStatus.connected, false);
  assert.match(world.gladys.fake.connectionStatus.message.en, /no price for today/);
  assert.match(world.gladys.fake.connectionStatus.message.es, /ningún precio para hoy/);
  assert.equal(last(world.gladys, FEATURE.PRICE_NOW), undefined);
  assert.equal(last(world.gladys, FEATURE.TOMORROW_AVAILABLE), undefined);
  assert.equal(last(world.gladys, FEATURE.COMPENSATION_NOW), undefined);
  // The action says it in red.
  const ack = await world.gladys.fake.action('refresh');
  assert.equal(ack.success, false);
  assert.match(ack.error.fr, /ne publie aucun prix pour aujourd'hui/);
});

test('the "Refresh now" action reads Som Energia and reports what it got', async () => {
  const world = await createWorld();
  const ack = await world.gladys.fake.action('refresh');
  assert.equal(ack.success, true);
  assert.equal(world.api.count(), 2);
  assert.match(ack.data.message.en, /24 hours today, 24 hours tomorrow/);
  assert.match(ack.data.message.fr, /Prix actuel : 0,380 €\/kWh/);

  world.api.down = true;
  const failed = await world.gladys.fake.action('refresh');
  assert.equal(failed.success, false);
  assert.match(
    failed.error.es,
    /No se han podido leer los precios: Som Energia unreachable \(ENOTFOUND\)/,
  );
  assert.match(failed.error.fr, /Les prix n'ont pas pu être lus/);
});

test('the states refresh on the container timer alone, without onPoll', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date('2026-12-07T09:58:00Z') });
  const api = createFakeApi({ now: () => Date.now() });
  const gladys = createFakeGladys({ energyCalendars: { [CALENDAR_KEY]: [] } });
  gladys.fake.devices = [buildDevice(gladys, normalizeConfig())];
  t.mock.method(gladys, 'onPoll', () => {});
  const app = createApp(gladys, {
    fetch: api.fetch,
    dataDir: mkdtempSync(join(tmpdir(), 'gladys-som-energia-')),
  });
  await gladys.connect();
  assert.equal(last(gladys, FEATURE.PRICE_NOW), 0.37962); // 10:00-11:00

  // Two minutes later, 11:00 in Madrid: the timer alone moves the price.
  for (let i = 0; i < 3; i += 1) {
    t.mock.timers.tick(MINUTE);
    for (let j = 0; j < 20; j += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  assert.equal(last(gladys, FEATURE.PRICE_NOW), 0.35718);
  assert.equal(gladys.onPoll.mock.callCount(), 1, 'replaced by a mock: the core could not call it');
  app.stop();
});

test("the core's onPoll runs a cycle only when the timer missed one", async () => {
  const world = await createWorld();
  const device = world.gladys.fake.discoveredDevices[0];
  const before = world.api.count();
  world.clock.advance(MINUTE);
  assert.deepEqual(await world.gladys.fake.poll(device), { success: true });
  // A minute after the last cycle: skipped (it would not read anything anyway).
  world.clock.advance(61 * MINUTE);
  assert.deepEqual(await world.gladys.fake.poll(device), { success: true });
  assert.equal(world.api.count(), before + 1, 'the stalled timer is replaced');
});

test('a changed zone is read at once, even during a backoff', async () => {
  const world = await createWorld();
  world.api.down = true;
  world.clock.advance(61 * MINUTE);
  await world.app.cycle();
  world.api.down = false;
  const before = world.api.count();
  await world.gladys.fake.configUpdated({ zone: 'canarias' });
  assert.equal(world.api.count(), before + 1);
  assert.equal(world.api.requests.at(-1).url.searchParams.get('geo_zone'), 'CANARIAS');
});

test('a poll before the configuration is loaded runs nothing', async () => {
  const world = await createWorld({ connect: false });
  await world.gladys.fake.poll(buildDevice(world.gladys, normalizeConfig()));
  assert.equal(world.api.count(), 0);
});

test('the energy calendar receives every price once as two half hours, then only what changes', async () => {
  const world = await createWorld();
  const entries = world.gladys.fake.energyCalendars[CALENDAR_KEY];
  // Two days back (what the memory keeps) to the end of tomorrow: 86 hours.
  assert.equal(world.app.market.prices.length, 86);
  assert.equal(entries.length, 172);
  assert.deepEqual(entries[0], { starts_at: '2026-12-05T09:00:00.000Z', value: 0.27814 });
  assert.deepEqual(entries[1], { starts_at: '2026-12-05T09:30:00.000Z', value: 0.27814 });
  const calls = () =>
    world.gladys.fake.requests.filter((r) => r.path === '/energy/calendar').length;
  const before = calls();
  await runFor(world, 61);
  assert.equal(calls(), before, 'nothing new, nothing sent');
});

test('a calendar the core refuses is sent again after 15 minutes, not every minute', async () => {
  const api = createFakeApi({ now: () => new Date('2026-12-07T09:30:00Z').getTime() });
  const gladys = createFakeGladys({}); // no calendar declared: 403
  gladys.fake.devices = [buildDevice(gladys, normalizeConfig())];
  let now = new Date('2026-12-07T09:30:00Z').getTime();
  const app = createApp(gladys, {
    fetch: api.fetch,
    now: () => now,
    timers: false,
    dataDir: mkdtempSync(join(tmpdir(), 'gladys-som-energia-')),
  });
  await gladys.connect();
  const calls = () => gladys.fake.requests.filter((r) => r.path === '/energy/calendar').length;
  assert.equal(calls(), 1);
  for (let i = 0; i < 14; i += 1) {
    now += MINUTE;
    await app.cycle();
  }
  assert.equal(calls(), 1);
  now += MINUTE;
  await app.cycle();
  assert.equal(calls(), 2);
  // The states go out regardless.
  assert.equal(last(gladys, FEATURE.PRICE_NOW), 0.37962);
});

test('a changed zone during an outage still backs off', async () => {
  const world = await createWorld();
  world.api.down = true;
  await world.gladys.fake.configUpdated({ zone: 'canarias' });
  const before = world.api.count();
  await runFor(world, 4);
  assert.equal(world.api.count(), before, 'no request every minute');
  await runFor(world, 1);
  assert.equal(world.api.count(), before + 1);
});

test('an empty zone is not polled every 15 minutes in the afternoon', async () => {
  const world = await createWorld({ at: '2026-12-07T13:00:00Z', config: { zone: 'baleares' } });
  await runFor(world, 59);
  assert.equal(world.api.count(), 1);
  await runFor(world, 1);
  assert.equal(world.api.count(), 2);
});

test("tomorrow's prices are no longer awaited every 15 minutes after 23:00", async () => {
  const world = await createWorld({
    at: '2026-12-07T22:00:00Z', // 23:00
    until: '2026-12-07T23:00:00Z',
  });
  await runFor(world, 30);
  assert.equal(world.api.count(), 1);
});
