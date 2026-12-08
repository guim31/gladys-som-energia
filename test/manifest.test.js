// -----------------------------------------------------------------------------
// Consistency checks between `gladys-assistant-integration.json` and the code.
// The manifest is validated by the store indexer, but nothing there can know
// which handlers the code actually registers — these tests keep both in sync.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEFAULT_CONFIG, LANGUAGES } from '../src/config.js';
import { ACTION_HOURS, DEADLINES, SCENE_ACTION } from '../src/scenes.js';
import { CHEAP_HOURS, THRESHOLDS, TRIGGER, WINDOW_HOURS } from '../src/triggers.js';
import { TARIFFS, ZONES } from '../src/somenergia.js';
import { CALENDAR_KEY, TEMPLATE_KEY } from '../src/calendar.js';
import { REFRESH_INTERVALS } from '../src/config.js';
import { WIDGET } from '../src/widget.js';
import { createWorld } from './helpers/world.js';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const manifest = JSON.parse(await read('../gladys-assistant-integration.json'));
const pkg = JSON.parse(await read('../package.json'));

const keysOf = (list) => (list ?? []).map((entry) => entry.key);

// Minimum version of the manifest `gladys_version` range, e.g. [5, 1, 0].
function minGladysVersion() {
  const match = manifest.gladys_version.match(/>=\s*(\d+)\.(\d+)\.(\d+)/);
  assert.ok(match, 'gladys_version must declare a minimum version');
  return match.slice(1).map(Number);
}

function isAtLeast(version, required) {
  for (let i = 0; i < required.length; i += 1) {
    if (version[i] !== required[i]) {
      return version[i] > required[i];
    }
  }
  return true;
}

test('the identity of the integration', () => {
  assert.equal(manifest.type, 'device');
  assert.equal(manifest.name, 'Som Energia');
  assert.deepEqual(manifest.categories, ['energy']);
  // A public cloud API, nothing on the LAN.
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.equal(manifest.docker_image, `ghcr.io/guim31/gladys-som-energia:${manifest.version}`);
  assert.equal(
    manifest.cover_image,
    'https://raw.githubusercontent.com/guim31/gladys-som-energia/main/cover.png',
  );
});

test('categories and capability fields require the right Gladys', () => {
  // Older cores reject any unknown manifest field: categories need 4.86,
  // widgets and scene triggers 5.1. No widget button opens a form (5.2).
  assert.ok(isAtLeast(minGladysVersion(), [5, 1, 0]), manifest.gladys_version);
  assert.match(pkg.dependencies['@gladysassistant/integration-sdk'], /^\^0\.16\./);
});

test('the manifest version is the package version, and the image is tagged with it', () => {
  assert.equal(manifest.version, pkg.version, 'manifest version must match package.json');
  assert.ok(manifest.docker_image.endsWith(`:${manifest.version}`));
});

test('config_schema defaults are DEFAULT_CONFIG, and every config key is declared', () => {
  const fields = manifest.config_schema.filter((f) => f.type !== 'section');
  assert.deepEqual(keysOf(fields).sort(), Object.keys(DEFAULT_CONFIG).sort());
  for (const field of fields) {
    assert.equal(field.default, DEFAULT_CONFIG[field.key], `default of ${field.key}`);
    // A public API: nothing to keep secret.
    assert.notEqual(field.type, 'secret');
  }
  const language = fields.find((f) => f.key === 'language');
  assert.deepEqual(
    language.options.map((o) => o.value),
    LANGUAGES,
  );
  assert.equal(language.default, 'fr');
  const zone = fields.find((f) => f.key === 'zone');
  assert.deepEqual(zone.options.map((o) => o.value).sort(), Object.keys(ZONES).sort());
  const tariff = fields.find((f) => f.key === 'tariff');
  assert.deepEqual(
    tariff.options.map((o) => o.value),
    TARIFFS,
  );
  const interval = fields.find((f) => f.key === 'refresh_interval');
  assert.deepEqual(
    interval.options.map((o) => o.value),
    REFRESH_INTERVALS,
  );
});

test('section fields are purely presentational', () => {
  const sections = manifest.config_schema.filter((f) => f.type === 'section');
  assert.ok(sections.length > 0);
  for (const section of sections) {
    assert.equal(section.required, undefined);
    assert.equal(section.default, undefined);
    assert.equal(section.placeholder, undefined);
    for (const link of section.links ?? []) {
      assert.match(link.url, /^https:\/\//);
    }
  }
  // The brand notice the store asks for.
  assert.match(sections[0].description.en, /Not affiliated with Som Energia/);
});

test('the catalog description holds 10 to 100 characters per language', () => {
  for (const [lang, text] of Object.entries(manifest.description)) {
    assert.ok(text.length >= 10 && text.length <= 100, `description.${lang}: ${text.length}`);
  }
});

test('every manifest action has a handler that answers', async () => {
  const { gladys } = await createWorld();
  assert.deepEqual(keysOf(manifest.actions), ['refresh']);
  for (const key of keysOf(manifest.actions)) {
    const ack = await gladys.fake.action(key);
    assert.equal(ack.success, true, `action ${key}: ${ack.error}`);
  }
});

test('the declared widget is the one the code serves', async () => {
  assert.deepEqual(keysOf(manifest.widgets), Object.values(WIDGET));
  const { gladys } = await createWorld();
  const ack = await gladys.fake.widgetGet(WIDGET.PRICES);
  assert.equal(ack.success, true);
});

test('the scene triggers are the ones the code fires, with the same choices', () => {
  assert.deepEqual(keysOf(manifest.scene_triggers).sort(), Object.values(TRIGGER).sort());
  const options = (key, field) =>
    manifest.scene_triggers
      .find((t) => t.key === key)
      .fields.find((f) => f.key === field)
      .options.map((o) => o.value);
  assert.deepEqual(options(TRIGGER.CHEAPEST_WINDOW, 'hours'), WINDOW_HOURS.map(String));
  assert.deepEqual(options(TRIGGER.CHEAP_HOUR, 'hours'), CHEAP_HOURS.map(String));
  assert.deepEqual(options(TRIGGER.PRICE_BELOW, 'threshold'), THRESHOLDS);
  for (const trigger of manifest.scene_triggers) {
    for (const field of trigger.fields ?? []) {
      // One event goes out per matching value: a wildcard would run a scene
      // several times an hour.
      assert.equal(field.required, true, `${trigger.key}: ${field.key} must be required`);
      assert.equal(field.type, 'select');
    }
  }
});

test('the scene action is the one the code runs, its outputs the declared ones', async () => {
  assert.deepEqual(keysOf(manifest.scene_actions), Object.values(SCENE_ACTION));
  const [action] = manifest.scene_actions;
  const field = (key) => action.fields.find((f) => f.key === key);
  assert.deepEqual(
    field('hours').options.map((o) => o.value),
    ACTION_HOURS.map(String),
  );
  assert.deepEqual(
    field('before').options.map((o) => o.value),
    DEADLINES,
  );
  const { gladys } = await createWorld({ at: '2026-10-20T19:05:00Z' });
  const ack = await gladys.fake.sceneAction(SCENE_ACTION.CHEAPEST_WINDOW, {
    hours: field('hours').default,
    before: field('before').default,
  });
  assert.equal(ack.success, true);
  assert.deepEqual(Object.keys(ack.data.outputs).sort(), keysOf(action.outputs).sort());
  for (const output of action.outputs) {
    assert.equal(typeof ack.data.outputs[output.key], output.type, output.key);
  }
});

test('the event data carries exactly the declared variables and filters', async () => {
  // Midnight in Madrid on 7 December: the price drops under 0.30, the
  // cheapest 8-hour window begins; tomorrow's prices are known, announced
  // at startup.
  const { gladys } = await createWorld({ at: '2026-12-06T23:00:30Z' });
  const events = gladys.fake.sceneEvents;
  assert.deepEqual([...new Set(events.map((e) => e.key))].sort(), Object.values(TRIGGER).sort());
  for (const event of events) {
    const trigger = manifest.scene_triggers.find((t) => t.key === event.key);
    assert.ok(trigger, `undeclared trigger ${event.key}`);
    const declared = [...keysOf(trigger.fields ?? []), ...keysOf(trigger.variables)];
    assert.deepEqual(Object.keys(event.data).sort(), [...new Set(declared)].sort());
    for (const variable of trigger.variables) {
      assert.equal(typeof event.data[variable.key], variable.type, variable.key);
    }
  }
});

test('the documentation exists in the four languages', async () => {
  for (const lang of ['en', 'fr', 'de', 'es']) {
    const doc = await read(`../docs/${lang}.md`);
    assert.ok(doc.length >= 300, `docs/${lang}.md`);
    assert.match(doc, /Som Energia/);
  }
});

test('the catalog countries: Spain, which needs Gladys >= 5.3.0', () => {
  assert.deepEqual(manifest.countries, ['ES']);
  assert.ok(isAtLeast(minGladysVersion(), [5, 3, 0]), 'countries needs Gladys 5.3.0');
});

test('the energy calendar the code feeds is the one the template reads', async () => {
  const { calendars, templates } = manifest.energy_contracts;
  assert.deepEqual(calendars, [
    {
      key: CALENDAR_KEY,
      granularity: 'thirty_minutes',
      currency: 'EUR',
      timezone: 'Europe/Madrid',
    },
  ]);
  const [template] = templates;
  assert.equal(template.key, TEMPLATE_KEY);
  assert.equal(template.pricing_mode, 'rules');
  assert.deepEqual(template.calendars, [CALENDAR_KEY]);
  assert.deepEqual(template.tariff.calendars, [CALENDAR_KEY]);
  const energy = template.tariff.components.find((c) => c.key === 'energy');
  assert.equal(energy.rules[0].price_from_calendar, CALENDAR_KEY);
  // Every input placeholder is declared.
  const placeholders = JSON.stringify(template.tariff).match(/\{\{input:([a-z_]+)\}\}/g);
  assert.deepEqual(placeholders.map((p) => p.slice(8, -2)).sort(), keysOf(template.inputs).sort());
});
