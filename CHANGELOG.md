# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [1.0.0] - 2026-12-08

### Added

- The Som Energia device: the hourly price of the indexed tariff (current and next
  hour, average, lowest and highest price of the day, cheapest hour of the day and
  still to come, most expensive hour, rank of the current hour), the 2.0TD period
  (number and name), tomorrow's prices once published (average, lowest, highest,
  cheapest hour) and the surplus compensation price. From Som Energia's open data
  API, no account or key.
- Access tariffs 2.0TD, 3.0TD, 3.0TDVE, 6.1TD and 6.1TDVE; zones Península,
  Baleares and Canarias (hours in local time); refresh interval of 30 minutes to
  3 hours.
- The "Som Energia prices" dashboard widget: today and tomorrow in a chart, the
  current price, the 2.0TD period, the cheapest hours and the compensation price;
  the chart and the details can be hidden.
- Scene triggers: the cheapest hours of the day begin, one of the N cheapest hours
  begins, the price drops below a threshold, tomorrow's prices are published.
- Scene action: find the cheapest run of N hours before a deadline.
- A "Som Energia indexed tariff" energy contract template (Gladys 5.3), fed hour
  by hour by the integration.
- A "Refresh the prices now" button in the configuration.
- Feature names, texts and documentation in English, French, German and Spanish.

[Unreleased]: https://github.com/guim31/gladys-som-energia/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/guim31/gladys-som-energia/releases/tag/v1.0.0
