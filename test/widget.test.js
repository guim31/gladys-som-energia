// -----------------------------------------------------------------------------
// The price widget: what the card shows, within the core's vocabulary and
// budget (validateWidgetContent is the SDK's copy of the core checks).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { WIDGET } from '../src/widget.js';
import { createWorld } from './helpers/world.js';

async function content(world, language = 'en') {
  const ack = await world.gladys.fake.widgetGet(WIDGET.PRICES, { language });
  assert.equal(ack.success, true, ack.error);
  return ack.data.content;
}

const byType = (c, type) => c.components.filter((component) => component.type === type);

test('today and tomorrow, the current price and the cheapest hours', async () => {
  const world = await createWorld();
  const c = await content(world);
  assert.deepEqual(validateWidgetContent(c), []);
  assert.equal(byType(c, 'text')[0].text, 'Som Energia indexed 2.0TD, energy term, taxes excluded');
  assert.deepEqual(
    byType(c, 'value').map((v) => [v.label, v.value, v.unit]),
    [
      ['Now', 0.38, '€/kWh'],
      ['Next hour', 0.357, '€/kWh'],
      ['Today average', 0.34, '€/kWh'],
    ],
  );
  const [chart] = byType(c, 'chart');
  assert.equal(chart.chart_type, 'stepline');
  assert.equal(chart.now_marker, true);
  assert.deepEqual(
    chart.series.map((s) => [s.name, s.points.length]),
    [
      ['Today', 24],
      ['Tomorrow', 24],
    ],
  );
  assert.deepEqual(
    chart.annotations.map((a) => a.label),
    ['Min 05:00', 'Max 18:00', 'Min 12:00', 'Max 18:00'],
  );
  const [status] = byType(c, 'status');
  assert.deepEqual(
    status.items.map((i) => [i.label, i.value]),
    [
      ['Period', 'Peak (punta, P1)'],
      ['Cheapest left today', '14:00 · 0.290 €/kWh'],
      ['Cheapest tomorrow', '12:00 · 0.254 €/kWh'],
      ['Tomorrow average', '0.294 €/kWh'],
      ['Surplus compensation', '0.217 €/kWh'],
    ],
  );
  // Until the next hour, when the current price changes.
  assert.equal(c.ttl_seconds, 1805);
});

test('in the four languages, numbers in the local format', async () => {
  const world = await createWorld();
  const fr = await content(world, 'fr');
  assert.equal(byType(fr, 'status')[0].items[1].value, '14:00 · 0,290 €/kWh');
  assert.equal(byType(fr, 'value')[0].label, 'Maintenant');
  const de = await content(world, 'de');
  assert.equal(
    byType(de, 'text')[0].text,
    'Som Energia indexiert 2.0TD, Energiepreis, ohne Steuern',
  );
  const es = await content(world, 'es');
  assert.equal(byType(es, 'chart')[0].series[1].name, 'Mañana');
  for (const c of [fr, de, es]) {
    assert.deepEqual(validateWidgetContent(c), []);
  }
});

test("3.0TD in the evening: no period, tomorrow's prices announced, not invented", async () => {
  const world = await createWorld({
    at: '2026-12-07T17:30:00Z', // 18:30
    until: '2026-12-07T23:00:00Z',
    config: { tariff: '3.0TD' },
  });
  const c = await content(world);
  assert.deepEqual(validateWidgetContent(c), []);
  assert.match(byType(c, 'text')[0].text, /indexed 3\.0TD/);
  assert.equal(byType(c, 'chart')[0].series.length, 1);
  assert.equal(byType(c, 'chart')[0].annotations.length, 2);
  assert.deepEqual(
    byType(c, 'status')[0].items.map((i) => [i.label, i.value]),
    [
      ['Cheapest left today', '23:00 · 0.328 €/kWh'],
      ['Tomorrow', 'In the afternoon'],
      ['Surplus compensation', '0.272 €/kWh'],
    ],
  );
});

test('the chart and the details can be hidden', async () => {
  const world = await createWorld();
  const ack = await world.gladys.fake.widgetGet(WIDGET.PRICES, {
    language: 'en',
    settings: { show_chart: false, show_details: false },
  });
  const c = ack.data.content;
  assert.deepEqual(validateWidgetContent(c), []);
  assert.deepEqual(
    c.components.map((component) => component.type),
    ['text', 'value', 'value', 'value'],
  );
});

test('without any price, one sentence', async () => {
  const empty = await createWorld({ connect: false });
  empty.api.answer = () => ({ status: 503, body: {} });
  await empty.gladys.connect();
  const c = await content(empty, 'es');
  assert.deepEqual(validateWidgetContent(c), []);
  assert.deepEqual(byType(c, 'text').length, 1);
  assert.match(byType(c, 'text')[0].text, /Todavía no hay ningún precio de Som Energia/);
});
