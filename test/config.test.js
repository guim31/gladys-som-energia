import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/config.js';

test('defaults, and unknown values fall back to them', () => {
  assert.deepEqual(normalizeConfig(), DEFAULT_CONFIG);
  assert.deepEqual(
    normalizeConfig({ language: 'xx', tariff: '9.9TD', zone: 'toString', refresh_interval: 5 }),
    DEFAULT_CONFIG,
  );
  assert.deepEqual(
    normalizeConfig({ language: 'es', tariff: '6.1TDVE', zone: 'canarias', refresh_interval: 120 }),
    { language: 'es', tariff: '6.1TDVE', zone: 'canarias', refresh_interval: '120' },
  );
});
