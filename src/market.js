// -----------------------------------------------------------------------------
// The prices the integration knows, and when to ask Som Energia again.
//
// One request per refresh for the indexed prices (the API always answers the
// last 15 days and tomorrow), one for the surplus compensation price. The
// refresh policy keeps the load on this free public API as low as the use
// allows:
//   - every `refresh_interval` minutes (60 by default);
//   - every 15 minutes from 14:00 to 23:00 (Madrid) while today is known
//     and tomorrow's prices are missing: Som Energia publishes them in the afternoon, once the day-ahead
//     market is settled, and the scenes and the widget want them soon after;
//   - after a failure, again after 5, 10, 20, 40 then 60 minutes.
//
// The answers are merged hour by hour: an hour the API stops sending (a null
// at the end of the day, a zone briefly empty) keeps its last known price,
// an hour it sends again takes the new one. The prices of the last
// successful refresh stay in use while a refresh fails: prices are known a
// day ahead, an hour without the API changes nothing for the current price.
// -----------------------------------------------------------------------------

import { fetchCompensation, fetchPrices } from './somenergia.js';
import { rankOf, slotAfter, slotAt, slotsOfDay, summarize } from './prices.js';
import { addDays, marketDay, MARKET_TIMEZONE, tariffPeriod, zoneTimezone } from './time.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
export const TOMORROW_RETRY_MS = 15 * MINUTE;
/** Minutes after midnight (Madrid) from which tomorrow's prices are awaited. */
export const TOMORROW_FROM_MINUTE = 14 * 60;
/** ...and until 23:00, when the API is asked at the usual interval again. */
export const TOMORROW_UNTIL_MINUTE = 23 * 60;
const FAILURE_BACKOFF_MS = [5, 10, 20, 40, 60].map((minutes) => minutes * MINUTE);
// What the memory keeps: yesterday's last hour still matters at midnight.
const KEEP_MS = 2 * DAY;

const madridMinutes = (date) => {
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', {
    timeZone: MARKET_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(date)
    .split(':')
    .map(Number);
  return hour * 60 + minute;
};

/** The series a configuration reads: another tariff or zone is another one. */
const seriesKey = ({ tariff, zone }) => `${tariff}|${zone}`;

/**
 * Whether a fresh answer brings an hour not known yet, or another price.
 * @param {Array} known
 * @param {Array} fresh
 */
function bringsNews(known, fresh) {
  const prices = new Map(known.map((slot) => [slot.start.getTime(), slot.price]));
  return fresh.some((slot) => prices.get(slot.start.getTime()) !== slot.price);
}

/**
 * Merge a fresh answer into the known slots, hour by hour.
 * @param {Array} known
 * @param {Array} fresh
 * @param {number} at ms, to forget the old hours
 */
function merge(known, fresh, at) {
  const byStart = new Map(known.map((slot) => [slot.start.getTime(), slot]));
  for (const slot of fresh) {
    byStart.set(slot.start.getTime(), slot);
  }
  return [...byStart.values()]
    .filter((slot) => slot.end.getTime() > at - KEEP_MS)
    .sort((a, b) => a.start - b.start);
}

/**
 * @param {object} [options]
 * @param {typeof fetch} [options.fetch]
 * @param {() => number} [options.now]
 */
export function createMarket({ fetch = globalThis.fetch, now = () => Date.now() } = {}) {
  let slots = [];
  let compensation = [];
  let lastSuccessAt = null;
  let lastAttemptAt = null;
  let failures = 0;
  let compensationFailing = false;
  // The series of the prices in memory.
  let fetchedKey = null;
  let compensationZone = null;

  /** Whether a refresh is due at `at`, and why (for the debug log). */
  function dueReason(at, config) {
    // A failure backs off whatever the series, the new one included.
    if (lastAttemptAt !== null && failures > 0) {
      const wait = FAILURE_BACKOFF_MS[Math.min(failures, FAILURE_BACKOFF_MS.length) - 1];
      return at - lastAttemptAt >= wait ? 'retry after a failure' : null;
    }
    // Another series: read at once (an empty snapshot until then).
    if (lastSuccessAt !== null && seriesKey(config) !== fetchedKey) {
      return 'tariff or zone changed';
    }
    if (lastSuccessAt === null) {
      return 'first refresh';
    }
    if (at - lastSuccessAt >= Number(config.refresh_interval) * MINUTE) {
      return 'periodic refresh';
    }
    const timeZone = zoneTimezone(config.zone);
    const today = marketDay(new Date(at), timeZone);
    // Only when today is known (an empty zone is not waited for), and not
    // after 23:00.
    const minutes = madridMinutes(new Date(at));
    if (
      slotsOfDay(slots, today, timeZone).length > 0 &&
      slotsOfDay(slots, addDays(today), timeZone).length === 0 &&
      minutes >= TOMORROW_FROM_MINUTE &&
      minutes < TOMORROW_UNTIL_MINUTE &&
      at - lastAttemptAt >= TOMORROW_RETRY_MS
    ) {
      return "waiting for tomorrow's prices";
    }
    return null;
  }

  return {
    get lastSuccessAt() {
      return lastSuccessAt;
    },
    get failing() {
      return failures > 0;
    },
    /** Whether the last compensation request failed (its prices are kept). */
    get compensationFailing() {
      return compensationFailing;
    },
    /** Every known price of the configured series (the energy calendar). */
    get prices() {
      return slots;
    },

    /**
     * @param {{ tariff: string, zone: string, refresh_interval: string }} config
     * @returns {string | null} why a refresh is due now, or null
     */
    dueReason(config) {
      return dueReason(now(), config);
    },

    /**
     * Read the indexed prices, then the compensation price (best effort: its
     * failure keeps the last known ones and fails nothing else).
     * @param {{ tariff: string, zone: string }} config
     * @throws {import('./somenergia.js').SomEnergiaError} data kept as it was
     */
    async refresh(config) {
      const at = now();
      lastAttemptAt = at;
      const key = seriesKey(config);
      let fresh;
      try {
        fresh = await fetchPrices({ tariff: config.tariff, zone: config.zone, fetch });
      } catch (err) {
        failures += 1;
        throw err;
      }
      const known = key === fetchedKey ? slots : [];
      const merged = merge(known, fresh, at);
      // Only the hours still kept count: the old ones dropped are no news.
      const changed = key !== fetchedKey || bringsNews(known, merged);
      slots = merged;
      fetchedKey = key;
      lastSuccessAt = at;
      failures = 0;

      let compensationChanged = false;
      try {
        const surplus = await fetchCompensation({ zone: config.zone, fetch });
        const known = config.zone === compensationZone ? compensation : [];
        const next = merge(known, surplus, at);
        compensationChanged = config.zone !== compensationZone || bringsNews(known, next);
        compensation = next;
        compensationZone = config.zone;
        compensationFailing = false;
      } catch {
        compensationFailing = true;
        if (config.zone !== compensationZone) {
          compensation = [];
          compensationZone = null;
        }
      }
      return { changed, compensationChanged };
    },

    /**
     * Everything the device, the widget, the triggers and the scene action
     * read, at `at`.
     * @param {ReturnType<import('./config.js').normalizeConfig>} config
     * @param {Date} [at]
     */
    snapshot(config, at = new Date(now())) {
      const known = seriesKey(config) === fetchedKey ? slots : [];
      const surplus = config.zone === compensationZone ? compensation : [];
      const timeZone = zoneTimezone(config.zone);
      const today = marketDay(at, timeZone);
      const todaySlots = slotsOfDay(known, today, timeZone);
      const tomorrowSlots = slotsOfDay(known, addDays(today), timeZone);
      const current = slotAt(known, at);
      const currentToday = current && todaySlots.includes(current) ? current : null;
      return {
        at,
        today,
        zone: config.zone,
        tariff: config.tariff,
        slots: known,
        current,
        next: current ? slotAfter(known, current) : null,
        rank: currentToday ? rankOf(todaySlots, currentToday) : null,
        // The 2.0TD periods only: the six periods of 3.0TD and 6.1TD are not computed.
        period: config.tariff === '2.0TD' ? tariffPeriod(at, config.zone) : null,
        compensation: slotAt(surplus, at),
        todaySlots,
        todaySummary: summarize(todaySlots),
        // The cheapest hour of today not over yet, the current one included.
        remainingSummary: summarize(todaySlots.filter((slot) => slot.end > at)),
        tomorrowSlots,
        tomorrowSummary: summarize(tomorrowSlots),
      };
    },
  };
}
