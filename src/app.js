// -----------------------------------------------------------------------------
// The integration: registers every SDK handler on a GladysIntegration (or the
// SDK's fake Gladys in the tests) and runs the refresh cycle, so index.js stays
// a few lines and the tests drive the very same wiring.
//
// One cycle, every minute on the container's own timer (the core's onPoll is
// only a fallback, Gladys#3198):
//   1. ask Som Energia again when the refresh policy says so (src/market.js),
//      and feed the energy calendar with what is new;
//   2. publish the states of the device, if the user added it — only the
//      values that changed, plus a heartbeat (the SDK deduplicates);
//   3. when an hour begins, fire the scene triggers it matches; once a day,
//      say tomorrow's prices are out.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { normalizeConfig } from './config.js';
import { buildDevice, buildStates, deviceIds } from './device.js';
import { MESSAGES, TEXT } from './i18n.js';
import { createCalendarFeed } from './calendar.js';
import { createIssueLog } from './issues.js';
import { createMarket } from './market.js';
import { createSceneLedger } from './ledger.js';
import { SCENE_ACTION, findCheapestWindow } from './scenes.js';
import { addDays, marketHour, zoneTimezone } from './time.js';
import { eventsForSlot, tomorrowEvent } from './triggers.js';
import { buildPricesContent, formatPrice, WIDGET } from './widget.js';

const logger = createLogger({ name: 'som-energia' });

/**
 * A failed user action: Gladys shows in green what a handler returns and in
 * red what it raises, with the multi-language message.
 */
export class ActionFailure extends Error {
  /** @param {Record<string, string>} text */
  constructor(text) {
    super(text.en);
    this.message = text;
  }
}

const MINUTE = 60 * 1000;
// A value that does not change (the day's average, "tomorrow published") is
// sent again every 6 hours: without a recent value, Gladys shows "no recent value".
export const HEARTBEAT_MS = 6 * 60 * MINUTE;
// The core's onPoll runs a cycle only when the timer missed one.
const POLL_FALLBACK_MS = 90 * 1000;
// An hour that began longer ago than this when its prices became known (the
// container started late, Som Energia was down) fires no trigger: a scene
// waiting for "the cheapest hour begins" must not run at 03:45.
// A calendar batch the core refused is sent again this much later.
const CALENDAR_RETRY_MS = 15 * MINUTE;
export const LATE_EVENT_MS = 10 * MINUTE;
// tomorrow_prices_published goes out until 22:59 (zone clock) only.
export const ANNOUNCE_UNTIL_HOUR = 23;

/**
 * @param {object} gladys GladysIntegration instance
 * @param {object} [options] test seams
 * @param {typeof fetch} [options.fetch]
 * @param {() => number} [options.now]
 * @param {boolean} [options.timers] run the minute timer
 * @param {string} [options.dataDir] where the scene ledger is kept
 */
export function createApp(gladys, options = {}) {
  const now = options.now ?? (() => Date.now());
  const market = createMarket({ fetch: options.fetch, now });
  const ledger = createSceneLedger(options.dataDir ?? '/data');
  const issues = createIssueLog(logger);
  const calendar = createCalendarFeed(gladys);
  const timers = options.timers ?? true;

  let config = normalizeConfig();
  let timer = null;
  let stopped = false;
  let running = null;
  let lastCycleAt = null;
  let lastStatus = null;
  let announced = false;
  // Set once the configuration and the scene ledger are loaded.
  let initialized = false;
  let initializing = Promise.resolve();

  const deviceCreated = () =>
    (gladys.devices ?? []).some((device) => device.external_id === deviceIds(gladys).device);

  async function setStatus(connected, message) {
    const key = JSON.stringify([connected, message ?? null]);
    if (key === lastStatus) {
      return;
    }
    try {
      await gladys.setConnectionStatus(connected, message);
      lastStatus = key;
    } catch (err) {
      // Sent again on the next cycle.
      logger.debug(`Connection status not sent (${err.message})`);
    }
  }

  /** Nudge the open dashboards; dropped silently while disconnected. */
  function refreshWidget() {
    try {
      gladys.requestWidgetRefresh(WIDGET.PRICES);
    } catch (err) {
      logger.debug(`Widget refresh not sent (${err.message})`);
    }
  }

  /**
   * @param {string} reason
   * @param {{ rethrow?: boolean }} [options]
   */
  async function refresh(reason, { rethrow = false } = {}) {
    logger.debug(`Reading the prices (${reason})`);
    try {
      const { changed, compensationChanged } = await market.refresh(config);
      if (market.compensationFailing) {
        issues.fail('compensation', 'Som Energia compensation prices unreadable, last ones kept');
      } else {
        issues.ok('compensation', 'Som Energia compensation prices readable again');
      }
      const snapshot = market.snapshot(config);
      const summary =
        `${snapshot.todaySlots.length} hours today, ` +
        `${snapshot.tomorrowSlots.length} hours tomorrow`;
      if (!announced) {
        logger.info(`Som Energia reachable: ${summary}`);
        announced = true;
      } else {
        logger.debug(`Prices read: ${summary}${changed ? ', new prices' : ''}`);
      }
      issues.ok('api', `Som Energia answers again: ${summary}`);
      if (snapshot.todaySlots.length === 0) {
        issues.fail(
          'today',
          `Som Energia publishes no ${config.tariff} price for today in ${config.zone}`,
        );
        await setStatus(false, TEXT.noPriceToday);
      } else {
        issues.ok('today', 'Som Energia publishes the prices of today again');
        await setStatus(true);
      }
      if (changed || compensationChanged) {
        refreshWidget();
      }
    } catch (err) {
      issues.fail('api', `Som Energia refresh failed (${err.message}), last known prices kept`);
      await setStatus(false, TEXT.unreachable);
      if (rethrow) {
        throw err;
      }
    }
  }

  // A refused batch (the core not ready, a 400) waits 15 minutes before it
  // is sent again, rather than every minute.
  let calendarRetryAt = 0;
  async function feedCalendar() {
    if (now() < calendarRetryAt || market.prices.length === 0) {
      return;
    }
    try {
      const count = await calendar.publish(market.prices, now());
      if (count > 0) {
        logger.debug(`${count} price(s) sent to the energy calendar`);
      }
      issues.ok('calendar', 'Energy calendar accepted by Gladys again');
    } catch (err) {
      calendarRetryAt = now() + CALENDAR_RETRY_MS;
      issues.fail('calendar', `Feeding the energy calendar failed (${err.message})`);
    }
  }

  async function publishStates(snapshot) {
    if (!deviceCreated()) {
      return;
    }
    try {
      const { count } = await gladys.publishChangedStates(buildStates(gladys, snapshot, config), {
        heartbeat: HEARTBEAT_MS,
      });
      if (count > 0) {
        logger.debug(`${count} state(s) published`);
      }
      issues.ok('states', 'States accepted by Gladys again');
    } catch (err) {
      issues.fail('states', `Publishing the states failed (${err.message})`);
    }
  }

  async function fireSceneEvents(snapshot) {
    const slot = snapshot.current;
    if (!slot || !snapshot.todaySlots.includes(slot) || ledger.done(slot.start)) {
      return;
    }
    if (now() - slot.start.getTime() > LATE_EVENT_MS) {
      logger.debug(`Hour ${slot.start.toISOString()} began too long ago: no scene event`);
      await ledger.markDone(slot.start);
      return;
    }
    const events = eventsForSlot(snapshot.todaySlots, slot, {
      slots: snapshot.slots,
      timeZone: zoneTimezone(snapshot.zone),
    });
    for (const event of events) {
      const id = `${event.key}:${event.data.threshold ?? event.data.hours}`;
      if (ledger.sent(slot.start, id)) {
        continue;
      }
      try {
        await gladys.publishSceneEvent(event.key, event.data);
        ledger.markSent(slot.start, id);
        logger.debug(`Scene event ${id} (${event.data.start_time})`);
        issues.ok('scene', 'Scene events accepted by Gladys again');
      } catch (err) {
        // Tried again on the next cycle, within LATE_EVENT_MS.
        issues.fail('scene', `Firing the scene event ${event.key} failed (${err.message})`);
        return;
      }
    }
    await ledger.markDone(slot.start);
  }

  async function announceTomorrow(snapshot) {
    const day = addDays(snapshot.today);
    if (snapshot.tomorrowSlots.length === 0 || ledger.announced(day)) {
      return;
    }
    // An evening notification: prices first seen later (installed at 23:50,
    // /data lost) are recorded silently.
    if (marketHour(snapshot.at, zoneTimezone(snapshot.zone)) >= ANNOUNCE_UNTIL_HOUR) {
      await ledger.markAnnounced(day);
      return;
    }
    const event = tomorrowEvent(snapshot.tomorrowSlots, zoneTimezone(snapshot.zone));
    try {
      await gladys.publishSceneEvent(event.key, event.data);
      await ledger.markAnnounced(day);
      logger.debug(`Scene event ${event.key} (${day})`);
      issues.ok('scene', 'Scene events accepted by Gladys again');
    } catch (err) {
      // Tried again on the next cycle.
      issues.fail('scene', `Firing the scene event ${event.key} failed (${err.message})`);
    }
  }

  async function runCycle({ forceRefresh = false } = {}) {
    lastCycleAt = now();
    const reason = forceRefresh ? 'asked by the user' : market.dueReason(config);
    if (reason) {
      await refresh(reason, { rethrow: forceRefresh });
    }
    if (gladys.connected === false) {
      logger.debug('Gladys unreachable: nothing published');
      return;
    }
    // Nothing is sent when nothing is new.
    await feedCalendar();
    const snapshot = market.snapshot(config);
    await publishStates(snapshot);
    await fireSceneEvents(snapshot);
    await announceTomorrow(snapshot);
  }

  /**
   * One cycle; a second caller waits for the one in progress. A forced
   * refresh (the user's action) waits for it, then runs its own.
   */
  async function cycle(cycleOptions = {}) {
    while (running && cycleOptions.forceRefresh) {
      await running.catch(() => {});
    }
    if (running) {
      return running;
    }
    running = runCycle(cycleOptions);
    try {
      return await running;
    } finally {
      running = null;
    }
  }

  // The timer ticks 2 s after every minute, so an hour that begins is seen
  // within seconds.
  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!timers || stopped) {
      return;
    }
    const delay = MINUTE - (now() % MINUTE) + 2000;
    timer = setTimeout(async () => {
      timer = null;
      try {
        await cycle();
      } catch (err) {
        logger.error(`Refresh cycle failed (${err.message})`);
      } finally {
        schedule();
      }
    }, delay);
  }

  async function publishDevice() {
    await gladys.publishDiscoveredDevices([buildDevice(gladys, config)]);
  }

  // --- Handlers ---------------------------------------------------------------

  gladys.onScanRequest(async () => {
    logger.debug('onScanRequest -> publishing the device');
    await publishDevice();
  });

  // The fallback: the core polls the device (when it does, Gladys#3198).
  gladys.onPoll(async () => {
    // Not before the configuration and the scene ledger are loaded: a cycle
    // with the default zone and an empty ledger would fire events again.
    if (!initialized) {
      logger.debug('onPoll skipped: not initialized yet');
      return;
    }
    if (lastCycleAt !== null && now() - lastCycleAt < POLL_FALLBACK_MS) {
      logger.debug('onPoll skipped: the timer is running');
      return;
    }
    await cycle();
  });

  // The device was just added: the SDK forgot what it had published (Gladys
  // drops the states of a feature that did not exist yet), send it all now.
  const onDeviceChange = async () => {
    await publishStates(market.snapshot(config));
    refreshWidget();
  };
  gladys.onDeviceCreated(onDeviceChange);
  gladys.onDeviceUpdated(onDeviceChange);

  gladys.onAction('refresh', async () => {
    logger.info('Action refresh <- reading the prices now');
    try {
      await cycle({ forceRefresh: true });
    } catch (err) {
      // Raised: Gladys shows it in red.
      throw new ActionFailure(MESSAGES.refreshFailed(err.message));
    }
    const snapshot = market.snapshot(config);
    if (snapshot.todaySlots.length === 0) {
      throw new ActionFailure(TEXT.noPriceToday);
    }
    return MESSAGES.refreshed({
      today: snapshot.todaySlots.length,
      tomorrow: snapshot.tomorrowSlots.length,
      price: snapshot.current ? formatPrice(snapshot.current.price, config.language) : null,
    });
  });

  gladys.onSceneAction(SCENE_ACTION.CHEAPEST_WINDOW, async (fields) => {
    await initializing;
    // Nothing known yet (the container just started, Som Energia was down): one try.
    if (market.lastSuccessAt === null) {
      await cycle();
    }
    const result = findCheapestWindow(market.snapshot(config), fields);
    logger.info(
      `Scene action ${SCENE_ACTION.CHEAPEST_WINDOW} (${fields?.hours} h before ${fields?.before}) -> ` +
        (result.found ? `${result.start_time}-${result.end_time}` : 'no window'),
    );
    return result;
  });

  gladys.onWidgetGet(WIDGET.PRICES, async ({ language, settings }) =>
    buildPricesContent({ snapshot: market.snapshot(config), language, settings }),
  );

  gladys.onConfigUpdated(async (newConfig) => {
    logger.info('Configuration updated');
    config = normalizeConfig(newConfig);
    // Another tariff or zone: every value may change, send them all again
    // (the energy calendar too: its prices are the new series').
    gladys.forgetPublishedStates();
    calendar.reset();
    calendarRetryAt = 0;
    await publishDevice();
    await cycle();
    refreshWidget();
  });

  gladys.on('connected', async () => {
    let done;
    if (!initialized) {
      initializing = new Promise((resolve) => {
        done = resolve;
      });
    }
    try {
      // Whatever was shown before the connection dropped, say it again.
      lastStatus = null;
      await ledger.load();
      // The core may have lost what was sent before (a restore, a reinstall).
      calendar.reset();
      calendarRetryAt = 0;
      config = normalizeConfig(await gladys.getConfig());
      initialized = true;
      done?.();
      await publishDevice();
      stopped = false;
      schedule();
      await cycle();
      // The nudges sent while the socket was down were dropped.
      refreshWidget();
    } catch (err) {
      logger.error(`Post-connection initialization failed (${err.message})`);
      await gladys.setConnectionStatus(false, TEXT.initFailed).catch(() => {});
    } finally {
      done?.();
    }
  });

  return {
    market,
    cycle,
    get config() {
      return config;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      timer = null;
    },
  };
}
