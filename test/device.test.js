// -----------------------------------------------------------------------------
// The device and its states, built from the real fixtures through the whole
// wiring (fake Gladys + fake Som Energia API).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE } from '../src/device.js';
import { createWorld, DAY_TIME, last } from './helpers/world.js';

const keysOf = (device) => device.features.map((f) => f.external_id.split(':').at(-1));
// Synthetic prices for the DST days (the real curves cover late 2026 only):
// a different price for every UTC hour.
const synthetic = (start) => 0.2 + ((start / 3600000) % 24) / 100;

test('one device with a fixed id, French names by default', async () => {
  const { gladys } = await createWorld();
  const [device] = gladys.fake.discoveredDevices;
  assert.equal(device.name, 'Som Energia');
  assert.equal(device.model, 'Indexed 2.0TD');
  assert.equal(device.external_id, 'ext:test-integration:som-energia:indexed');
  assert.deepEqual(keysOf(device), Object.values(FEATURE));
  const names = Object.fromEntries(
    device.features.map((f) => [keysOf({ features: [f] })[0], f.name]),
  );
  assert.equal(names.price_now, 'Prix actuel (€/kWh)');
  assert.equal(names.tariff_period, 'Période 2.0TD (1 pointe, 3 creuse)');
  assert.equal(names.compensation_now, 'Compensation surplus (€/kWh)');
  for (const feature of device.features) {
    assert.equal(feature.read_only, true, `${feature.name} is a sensor`);
  }
});

test('3.0TD and 6.1TD: no 2.0TD period features', async () => {
  const { gladys } = await createWorld({ config: { tariff: '6.1TD' } });
  const [device] = gladys.fake.discoveredDevices;
  assert.equal(device.model, 'Indexed 6.1TD');
  assert.ok(!keysOf(device).includes(FEATURE.TARIFF_PERIOD));
  assert.ok(!keysOf(device).includes(FEATURE.TARIFF_PERIOD_NAME));
  assert.equal(last(gladys, FEATURE.PRICE_NOW), 0.37962);
});

test('the states at 10:30 on Monday 7 December 2026, mainland', async () => {
  const { gladys } = await createWorld({ at: DAY_TIME, config: { language: 'es' } });
  assert.equal(last(gladys, FEATURE.PRICE_NOW), 0.37962); // 10:00-11:00, 0.379615 €/kWh
  assert.equal(last(gladys, FEATURE.PRICE_NEXT), 0.35718);
  assert.equal(last(gladys, FEATURE.PRICE_AVG_TODAY), 0.34032);
  assert.equal(last(gladys, FEATURE.PRICE_MIN_TODAY), 0.27644);
  assert.equal(last(gladys, FEATURE.PRICE_MAX_TODAY), 0.45016);
  assert.equal(last(gladys, FEATURE.CHEAPEST_HOUR_TODAY), '05:00');
  assert.equal(last(gladys, FEATURE.CHEAPEST_HOUR_REMAINING), '14:00');
  assert.equal(last(gladys, FEATURE.PRICIEST_HOUR_TODAY), '18:00');
  assert.equal(last(gladys, FEATURE.PRICE_RANK_NOW), 20);
  assert.equal(last(gladys, FEATURE.TARIFF_PERIOD), 1); // punta 10-14
  assert.equal(last(gladys, FEATURE.TARIFF_PERIOD_NAME), 'Punta (P1)');
  assert.equal(last(gladys, FEATURE.TOMORROW_AVAILABLE), 1);
  assert.equal(last(gladys, FEATURE.PRICE_AVG_TOMORROW), 0.29362);
  assert.equal(last(gladys, FEATURE.PRICE_MIN_TOMORROW), 0.2541);
  assert.equal(last(gladys, FEATURE.PRICE_MAX_TOMORROW), 0.3315);
  assert.equal(last(gladys, FEATURE.CHEAPEST_HOUR_TOMORROW), '12:00');
  assert.equal(last(gladys, FEATURE.COMPENSATION_NOW), 0.21706);
});

test('the cheapest hour left moves once the cheapest one is over', async () => {
  const { gladys } = await createWorld({ at: '2026-12-07T15:30:00Z' }); // 16:30
  assert.equal(last(gladys, FEATURE.CHEAPEST_HOUR_TODAY), '05:00');
  assert.equal(last(gladys, FEATURE.CHEAPEST_HOUR_REMAINING), '23:00');
});

test('Canary Islands: their own day and clock, an hour behind', async () => {
  const world = await createWorld({ config: { zone: 'canarias' }, connect: false });
  world.api.islands = true;
  await world.gladys.connect();
  const { gladys, api } = world;
  assert.equal(api.requests[0].url.searchParams.get('geo_zone'), 'CANARIAS');
  assert.equal(last(gladys, FEATURE.PRICE_NOW), 0.37962);
  // The Canary day runs 01:00 to 01:00 in Madrid: the cheapest hour,
  // 05:00 in Madrid, is 04:00 in Las Palmas.
  assert.equal(last(gladys, FEATURE.CHEAPEST_HOUR_TODAY), '04:00');
  // 09:30 in Las Palmas: llano 08-10.
  assert.equal(last(gladys, FEATURE.TARIFF_PERIOD), 2);
});

test('in the morning, tomorrow is not published', async () => {
  const { gladys } = await createWorld({ until: '2026-12-07T23:00:00Z' });
  assert.equal(last(gladys, FEATURE.TOMORROW_AVAILABLE), 0);
  assert.equal(last(gladys, FEATURE.PRICE_AVG_TOMORROW), undefined);
  assert.equal(last(gladys, FEATURE.PRICE_NOW), 0.37962);
});

test('a changed tariff republishes every value, the device keeps its id', async () => {
  const { gladys, api } = await createWorld();
  const id = gladys.fake.discoveredDevices[0].external_id;
  const before = gladys.fake.states.length;
  await gladys.fake.configUpdated({ tariff: '3.0TD' });
  assert.equal(api.requests.at(-2).url.searchParams.get('tariff'), '3.0TD');
  assert.equal(gladys.fake.discoveredDevices.at(-1).external_id, id);
  // Same prices in the fixtures, all sent again, the periods no longer.
  assert.equal(gladys.fake.states.length - before, 15);
});

test('nothing is published before the user adds the device, everything once added', async () => {
  const { gladys } = await createWorld({ created: false });
  assert.equal(gladys.fake.states.length, 0);
  await gladys.fake.deviceCreated(gladys.fake.discoveredDevices[0]);
  assert.equal(gladys.fake.states.length, 17);
  assert.ok(gladys.fake.widgetRefreshes.length > 0, 'the widget is nudged');
});

test('an unchanged value is not sent again within the hour', async () => {
  const { gladys, app, clock } = await createWorld();
  const before = gladys.fake.states.length;
  clock.advance(60 * 1000);
  await app.cycle();
  assert.equal(gladys.fake.states.length, before);
  // The next hour: the current and next prices, the rank and the
  // compensation move, the period stays punta.
  clock.set('2026-12-07T10:00:30Z');
  await app.cycle();
  const ids = gladys.fake.states
    .slice(before)
    .map((s) => s.device_feature_external_id.split(':').at(-1));
  assert.deepEqual(ids.sort(), ['compensation_now', 'price_next', 'price_now', 'price_rank_now']);
});

test("at 23:30 the next hour is tomorrow's, when it is published", async () => {
  const late = '2026-12-07T22:30:00Z';
  const { gladys } = await createWorld({ at: late });
  assert.equal(last(gladys, FEATURE.PRICE_NEXT), 0.32054);

  const early = await createWorld({ at: late, until: '2026-12-07T23:00:00Z' });
  assert.equal(last(early.gladys, FEATURE.PRICE_NEXT), undefined);
  assert.equal(last(early.gladys, FEATURE.PRICE_NOW), 0.32777);
});

test('null values at the end of the day: the hours known before are kept', async () => {
  const { gladys, app, api, clock } = await createWorld();
  // The next answer loses the evening of today (seen on the real API).
  api.until = '2026-12-07T18:00:00Z';
  clock.advance(61 * 60 * 1000);
  await app.cycle();
  const { todaySlots, tomorrowSlots } = app.market.snapshot(app.config);
  assert.equal(todaySlots.length, 24);
  assert.equal(tomorrowSlots.length, 24);
  assert.equal(last(gladys, FEATURE.PRICE_MAX_TODAY), 0.45016);
});

test('the day the clocks go back has 25 hours, both 02:00 ranked', async () => {
  const { gladys, app, clock } = await createWorld({
    at: '2026-10-25T00:30:00Z', // 02:30 CEST
    fill: synthetic,
  });
  const first = last(gladys, FEATURE.PRICE_RANK_NOW);
  clock.set('2026-10-25T01:30:00Z'); // 02:30 CET, the second 02:00
  await app.cycle();
  const second = last(gladys, FEATURE.PRICE_RANK_NOW);
  assert.ok(first >= 1 && first <= 25 && second >= 1 && second <= 25);
  assert.notEqual(first, second);
  assert.equal(app.market.snapshot(app.config).todaySlots.length, 25);
  // A Sunday: valle all day.
  assert.equal(last(gladys, FEATURE.TARIFF_PERIOD), 3);
});

test('the day the clocks go forward has 23 hours', async () => {
  const { app } = await createWorld({ at: '2026-03-29T10:00:00Z', fill: synthetic });
  const { todaySlots } = app.market.snapshot(app.config);
  assert.equal(todaySlots.length, 23);
  // 01:00 CET is followed by 03:00 CEST: no hole between the instants.
  todaySlots.slice(1).forEach((slot, index) => {
    assert.equal(slot.start.getTime(), todaySlots[index].end.getTime());
  });
});
