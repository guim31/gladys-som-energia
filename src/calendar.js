// -----------------------------------------------------------------------------
// The energy calendar (manifest `energy_contracts`, Gladys 5.2+).
//
// The manifest declares a price calendar, `som-energia-indexed` (30 minutes,
// EUR, Europe/Madrid), and a contract template that reads it: the user
// creates a "Som Energia indexed" contract on their electricity meter in
// Gladys, and the core prices every half hour of consumption with the price
// published here. The integration only feeds the calendar; the core computes
// and shows the costs. The calendar carries the tariff and zone of the
// configuration: an hourly price is sent as its two half hours (the core has
// no hourly granularity).
//
// Every known price (yesterday to tomorrow) is sent once, then again when it
// changes; everything again after a reconnection (the core upserts: an
// unchanged entry changes nothing). The price is the energy term billed per
// kWh, taxes excluded, in €/kWh.
// -----------------------------------------------------------------------------

export const CALENDAR_KEY = 'som-energia-indexed';
export const TEMPLATE_KEY = 'som-energia-indexed';

const HALF_HOUR = 30 * 60 * 1000;
// The core accepts up to 2,000 entries per call; three days are 150 at most.
const MAX_ENTRIES = 2000;
// What the memory keeps (the core purges by itself).
const KEEP_MS = 4 * 24 * 60 * 60 * 1000;

/**
 * @param {object} gladys GladysIntegration instance
 */
export function createCalendarFeed(gladys) {
  /** start (ms) → price sent */
  let sent = new Map();

  return {
    /** Forget what was sent: everything goes again (after a reconnection). */
    reset() {
      sent = new Map();
    },

    /**
     * Send the slots the core does not have yet.
     * @param {Array<{ start: Date, price: number }>} slots hourly
     * @param {number} now ms
     * @returns {Promise<number>} entries sent
     * @throws when the core refuses them (they are sent again next time)
     */
    async publish(slots, now) {
      for (const start of sent.keys()) {
        if (start < now - KEEP_MS) {
          sent.delete(start);
        }
      }
      const halves = slots.flatMap((slot) => [
        { start: slot.start, price: slot.price },
        { start: new Date(slot.start.getTime() + HALF_HOUR), price: slot.price },
      ]);
      const fresh = halves.filter((slot) => sent.get(slot.start.getTime()) !== slot.price);
      for (let first = 0; first < fresh.length; first += MAX_ENTRIES) {
        const batch = fresh.slice(first, first + MAX_ENTRIES);
        await gladys.publishEnergyCalendar(
          CALENDAR_KEY,
          batch.map((slot) => ({
            starts_at: slot.start.toISOString(),
            price: slot.price,
            currency: 'EUR',
          })),
        );
        for (const slot of batch) {
          sent.set(slot.start.getTime(), slot.price);
        }
      }
      return fresh.length;
    },
  };
}
