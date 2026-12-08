// -----------------------------------------------------------------------------
// Integration configuration.
//
// Filled in by the user in Gladys, from the `config_schema` of
// `gladys-assistant-integration.json`. This module provides the defaults and
// normalizes the received object, so the rest of the code never deals with
// `undefined` or with unknown values.
// -----------------------------------------------------------------------------

import { TARIFFS, ZONES } from './somenergia.js';

/** The languages every text carries, in this order. */
export const LANGUAGES = ['en', 'fr', 'de', 'es'];

/** The refresh intervals offered, in minutes. */
export const REFRESH_INTERVALS = ['30', '60', '120', '180'];

// Defaults: they MUST stay consistent with the `default` values declared in the
// `config_schema` of the manifest (test/manifest.test.js checks it).
export const DEFAULT_CONFIG = {
  // Language of the feature names and of the texts the container writes
  // (a device integration is not told the user's language).
  language: 'fr',
  // The access tariff of the contract: each has its own indexed price.
  tariff: '2.0TD',
  // The electrical system: its own prices, and the clock of the hours
  // (Canarias are an hour behind).
  zone: 'peninsula',
  // Minutes between two readings of the API.
  refresh_interval: '60',
};

/**
 * Merge the user config with the defaults.
 * @param {Record<string, unknown>} [raw] config returned by the SDK
 */
export function normalizeConfig(raw = {}) {
  const interval = String(raw.refresh_interval ?? '');
  return {
    language: LANGUAGES.includes(raw.language) ? raw.language : DEFAULT_CONFIG.language,
    tariff: TARIFFS.includes(raw.tariff) ? raw.tariff : DEFAULT_CONFIG.tariff,
    zone: Object.hasOwn(ZONES, raw.zone) ? raw.zone : DEFAULT_CONFIG.zone,
    refresh_interval: REFRESH_INTERVALS.includes(interval)
      ? interval
      : DEFAULT_CONFIG.refresh_interval,
  };
}
