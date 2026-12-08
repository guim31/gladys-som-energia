// -----------------------------------------------------------------------------
// Read the real Som Energia indexed prices (yesterday to tomorrow) and the
// surplus compensation price, read-only, through the client the integration
// uses — to run from a machine that has the network:
//
//   node scripts/probe.mjs [tariff] [zone]
//
// No account, no key, nothing sensitive: public prices.
// -----------------------------------------------------------------------------

import { fetchCompensation, fetchPrices, TARIFFS, ZONES } from '../src/somenergia.js';
import { slotAt, slotsOfDay, summarize } from '../src/prices.js';
import { addDays, marketDay, marketTime, tariffPeriod, zoneTimezone } from '../src/time.js';

const tariff = process.argv[2] ?? '2.0TD';
const zone = process.argv[3] ?? 'peninsula';
if (!TARIFFS.includes(tariff) || !Object.hasOwn(ZONES, zone)) {
  console.log(`Usage: probe.mjs [${TARIFFS.join('|')}] [${Object.keys(ZONES).join('|')}]`);
  process.exit(2);
}
const timeZone = zoneTimezone(zone);
const today = marketDay(new Date(), timeZone);

try {
  const started = Date.now();
  const slots = await fetchPrices({ tariff, zone });
  console.log(`${tariff} ${zone}: ${slots.length} hourly prices in ${Date.now() - started} ms`);
  for (const [label, day] of [
    ['yesterday', addDays(today, -1)],
    ['today', today],
    ['tomorrow', addDays(today)],
  ]) {
    const daySlots = slotsOfDay(slots, day, timeZone);
    const summary = summarize(daySlots);
    console.log(
      `  ${label.padEnd(9)} ${day}: ${daySlots.length} hours` +
        (summary
          ? `, avg ${summary.average.toFixed(5)} €/kWh, min ${summary.min.price} at ` +
            `${marketTime(summary.min.start, timeZone)}, max ${summary.max.price} at ` +
            `${marketTime(summary.max.start, timeZone)}`
          : ''),
    );
  }
  const now = new Date();
  const current = slotAt(slots, now);
  console.log(
    `  now ${marketTime(now, timeZone)}: ${current ? `${current.price} €/kWh` : 'no price'}` +
      (tariff === '2.0TD' ? `, 2.0TD period ${tariffPeriod(now, zone)}` : ''),
  );
  const surplus = slotAt(await fetchCompensation({ zone }), now);
  console.log(
    `  surplus compensation now: ${surplus ? `${surplus.price} €/kWh` : 'not published'}`,
  );
} catch (err) {
  console.log(`FAILED (${err.kind ?? 'error'}) ${err.message}`);
  process.exit(1);
}
