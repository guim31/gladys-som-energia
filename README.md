# Som Energia for Gladys Assistant

A [Gladys Assistant](https://gladysassistant.com) integration for the **indexed
tariff of the Som Energia cooperative** (tarifa indexada, Spain), hour by hour,
from Som Energia's open data API: the price of the current hour, the cheapest hours
of the day, the 2.0TD period (punta, llano, valle), tomorrow's prices once
published, the surplus compensation price, a chart of today and tomorrow, scene
triggers, a scene action and an energy contract template. No account, no API key.

Developed without a Som Energia contract: tested against the live API, not yet on
the Gladys of a member. Feedback welcome. Not affiliated with Som Energia.

## Features

- **One device, read-only**: current price, next hour price, average, lowest and
  highest price of the day, the cheapest hour (of the day, and still to come), the
  most expensive hour, rank of the current hour (1 = cheapest), 2.0TD period (as a
  number for scenes and by name, 2.0TD only), "tomorrow's prices published",
  tomorrow's average, lowest and highest price and cheapest hour, and the surplus
  compensation price. €/kWh, energy term, taxes excluded.
- **Tariffs and zones**: 2.0TD, 3.0TD, 3.0TDVE, 6.1TD, 6.1TDVE; Península, Baleares,
  Canarias (hours in local time). Refresh interval of 30 minutes to 3 hours.
- **Dashboard widget** "Som Energia prices": tiles for now, next hour and today's
  average, a step chart of today and tomorrow with the minimum and maximum marked,
  the 2.0TD period, the cheapest hours and the compensation price.
- **Scene triggers**: "Cheapest hours of the day begin" (the cheapest run of 1 to 8
  consecutive hours), "One of the cheapest hours begins" (each of the N cheapest
  hours), "The price drops below a threshold" (once per run of cheap hours, with its
  end), "Tomorrow's prices are published" (with tomorrow's summary).
- **Scene action** "Find the cheapest hours before a deadline": the cheapest run of N
  hours finished before a given time, returned to the scene (`starts_now`,
  `start_time`, `minutes_to_start`...).
- **Energy contract** (Gladys 5.3): a "Som Energia indexed tariff" template priced by
  the `som-energia-indexed` calendar the integration feeds.
- Feature names, widget and documentation in English, French, German and Spanish.

## Som Energia, PVPC and OMIE

- [PVPC](https://github.com/guim31/gladys-pvpc): the regulated tariff of the
  "comercializadoras de referencia", published by Red Eléctrica.
- [OMIE](https://github.com/gboulvin/gladys-omie): the wholesale day-ahead market
  price, before tolls, charges and the supplier's margin.
- **Som Energia** (this integration): what a Som Energia member with the indexed
  tariff pays for each hour, as the cooperative publishes it.

## Requirements

- Gladys Assistant **5.3.0** or later.
- Internet access from Gladys to `api.somenergia.coop`.

## Installation

In Gladys: **Integrations → Install from GitHub**, enter
`https://github.com/guim31/gladys-som-energia`. Choose your access tariff and zone,
then add the Som Energia device from the **Discovery** tab, and the "Som Energia
prices" widget on a dashboard.

The user documentation, in four languages, is in [`docs/`](docs/en.md).

## How it works

The container reads
`GET https://api.somenergia.coop/data/indexed_prices?tariff=2.0TD&geo_zone=PENINSULA`
and `.../compensation_indexed_prices?geo_zone=PENINSULA`. Each answer covers the
last 15 days and tomorrow, one value per hour in €/kWh, `null` for the hours not
published yet. It asks at the chosen interval (hourly by default), every 15 minutes
from 14:00 (Madrid) until tomorrow's prices are out, and backs off after a failure;
the last known prices stay in use meanwhile, and an hour the API stops sending
keeps its last price. A timer in the container refreshes the states every minute
(the core's `onPoll` is only a fallback, Gladys#3198), publishes only what changed
(plus a 6-hour heartbeat), fires the scene triggers when an hour begins and feeds
the energy calendar. A day is a calendar day of Europe/Madrid (Atlantic/Canary in
the Canary Islands), 23 or 25 hours when the clocks change.

## Limitations

- The energy term, taxes excluded (no power term, electricity tax, VAT/IGIC or meter
  rental).
- The time Som Energia publishes tomorrow's prices is not documented.
- On 8 December 2026 the Baleares and Canarias curves were empty for every tariff:
  the integration says so and shows them once published.
- 2.0TD periods only (the six periods of 3.0TD and 6.1TD are not computed).
- The triggers consider the current day only: a cheapest run never spans midnight
  (the scene action does).
- The energy contract costs were never compared with a real bill.
- Read-only: the integration controls nothing.

## Development

Node.js 22+, ESM, no build step. The only runtime dependency is
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js).

```bash
npm install
npm test              # node --test, against the SDK's fake Gladys and a fake Som Energia API
npm run lint
npm run format:check
npx github:GladysAssistant/integration-store .   # store validator
node scripts/probe.mjs [tariff] [zone]            # the real prices (network)
```

See [`CLAUDE.md`](CLAUDE.md) for the architecture and the project rules.

## Credits

- Prices: the open data API of [Som Energia](https://www.somenergia.coop). The test
  fixtures in `test/fixtures/somenergia/` are real answers of this API (8 December
  2026). Its time convention was read in Som Energia's own code
  (`Som-Energia/openerp_som_addons`, `som_indexada_webforms_helpers.py`, AGPL-3.0);
  no code is copied.
- There is no Home Assistant integration for this API; the design follows
  [gladys-pvpc](https://github.com/guim31/gladys-pvpc) (periods, triggers, widget)
  and [gladys-green-planet-energy](https://github.com/guim31/gladys-green-planet-energy)
  (energy contract).
- Cover: the Som Energia logo from Som Energia's repository
  [`Som-Energia/openerp_som_addons`](https://github.com/Som-Energia/openerp_som_addons/blob/main/som_assets/img/logo.svg)
  on the brand's lime green, a trademark of Som Energia SCCL.

## License

[Apache-2.0](LICENSE). Som Energia is a name of its owner; this project is not
affiliated with Som Energia SCCL.
