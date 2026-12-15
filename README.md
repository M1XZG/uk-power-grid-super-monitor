# UK Power Grid Super Monitor

A self-hostable dashboard for Great Britain's electricity and gas. Download the HTML and open it. No build step, account, API key, CDN or web server is needed for the electricity dashboard.

National Gas, the Sheffield Solar PV Live estimate and the UK renewable project register need the included local helper because their providers do not permit direct cross-origin browser requests. The helper uses Python's standard library, with no packages to install.

Live electricity, forecasts and gas cover **Great Britain**. The project register covers **all four UK nations**, including Northern Ireland, whose live grid data is not part of GB's market. Gas coverage is National Gas's GB National Transmission System (NTS).

## Open it

On Windows, Linux or macOS, download this repository's ZIP, extract it, then double-click **index.html** or open it from your browser. Keep the file anywhere you like. A current Chrome, Edge, Firefox or Safari is recommended.

The HTML contains all its own styles and scripts. It contacts public data providers directly, so an internet connection is needed for fresh data. Where browser storage works, the last successful responses survive a reload. Old observations retain their timestamps and are labelled as cached. File-origin storage is browser-dependent; export a snapshot for a portable offline copy.

There are no demo numbers in the dashboard. Unavailable data stays unavailable, rather than becoming zero.

## Open all feeds with the local helper

Install Python 3.10 or later if it is not already available. On Windows, double-click **start-windows.cmd**, or run this from the extracted folder:

```powershell
py -3 serve.py
```

On Linux or macOS, open a terminal in the extracted folder and run:

```sh
python3 serve.py
```

Open <http://127.0.0.1:8765/>. Leave the terminal running and stop it with Ctrl+C when finished. This is a local helper, not a hosted service. It does not open a browser window for you.

To use another port:

```sh
python3 serve.py --port 8766
```

Open the address printed by the helper. It serves only the generated dashboard and named public feed routes, not the contents of your disk. It binds to loopback, rejects foreign Host/Origin headers, follows no upstream redirects and limits upstream requests and response sizes. Successful responses are cached for two minutes, or up to 24 hours for the quarterly project register. It cannot forward arbitrary URLs. Do not expose it directly to the internet or change its binding to make it a public proxy.

An ordinary static web host can also serve **index.html**. That mode has the same provider restrictions as opening the file. The loopback helper is detected only on localhost/127.0.0.1.

## What's included

The electricity overview shows net metered generation, National Demand, signed cross-border flows, frequency, operational carbon intensity and the wholesale market index. Fuel categories keep CCGT and OCGT separate. All ten current interconnectors are listed, including Greenlink and Viking Link. Negative interconnector values mean exports from GB; negative pumped storage means charging.

Separate panels show embedded wind and solar estimates, next-day demand, national carbon forecasts and regional carbon intensity. A historical view covers the past day, week, month or year. Day/week views use published records; month/year views aggregate available records into daily mean power. Charts have companion data tables where useful and preserve gaps rather than filling them.

Grid outlook brings together indicative GB cash-out prices and net imbalance, the first 48 half-hourly embedded wind and solar forecast intervals, and NESO's latest published reserve requirements. A separate table groups quarterly renewable and battery project records by UK nation, technology and planning stage.

Gas panels show NTS supply, demand and linepack, the latest few flow observations, terminal supply, individual entry points, demand by category and gas interconnector demand. Storage injections/withdrawals appear in the relevant source categories. Flow units are **million cubic metres per day (mcm/d)**; linepack uses **million cubic metres (mcm)**.

Each feed has its own status, retrieval time and source/observation label. Automatic refresh runs every five minutes while the tab is visible, with at most four requests in flight. Failed providers do not erase working feeds. You can export the current responses as JSON and import them later. Importing pauses live refresh and clearly labels the dashboard as a snapshot.

The interface supports narrow screens, keyboard-scrollable chart data tables, light/dark/system appearance and reduced-motion preferences. Charts and generation bars fade in briefly when data loads; they stay static when reduced motion is enabled. There are no analytics, cookies, external fonts or third-party runtime scripts.

## Screenshots

Captured on 15 December 2026 with the local helper. The figures show what the feeds reported at the time.

![Dark-mode overview with GB electricity indicators, a generation mix bar chart and cross-border flows](docs/screenshots/overview.png)

![Light-mode Grid outlook with imbalance price and wind and solar forecast charts, plus reserve and renewable project tables](docs/screenshots/grid-outlook.png)

## Sources and availability

These are official public upstreams, not scraped copies of the reference dashboards. Availability and browser CORS policies can change.

| Data | Provider and endpoint | Open HTML | Helper |
| --- | --- | --- | --- |
| Metered fuels and ten electricity interconnectors | [Elexon Insights](https://bmrs.elexon.co.uk/api-documentation/introduction), `/datasets/FUELINST` | Yes | Yes |
| Frequency | Elexon, `/system/frequency` | Yes | Yes |
| Demand outturn | Elexon, `/demand/outturn/stream` | Yes | Yes |
| Demand forecast | Elexon, `/forecast/demand/day-ahead/latest` | Yes | Yes |
| Wholesale market index | Elexon, `/balancing/pricing/market-index` | Yes | Yes |
| Indicative cash-out prices and net imbalance | [Elexon system prices](https://bmrs.elexon.co.uk/system-prices), `/balancing/settlement/system-prices/{settlementDate}` | Yes | Yes |
| National/regional carbon and forecast | [Carbon Intensity API](https://carbonintensity.org.uk/) | Yes | Yes |
| History and embedded estimates | [NESO historical generation mix](https://www.neso.energy/data-portal/historic-generation-mix), resource `f93d1835-75bc-43e5-84ad-12472b180a98` | Yes | Yes |
| Embedded wind and solar forecast | [NESO Embedded Wind and Solar Forecasts](https://www.neso.energy/data-portal/embedded-wind-and-solar-forecasts) | Yes | Yes |
| GB daily reserve outlook | [NESO Daily Operational Planning Margin Requirement](https://www.neso.energy/data-portal/daily-opmr) | Yes | Yes |
| UK wind, solar and battery project pipeline | [DESNZ Renewable Energy Planning Database](https://www.gov.uk/government/publications/renewable-energy-planning-database-quarterly-extract), latest quarterly CSV summarised by the helper | No | Yes |
| Alternative embedded solar estimate | [Sheffield Solar PV Live](https://www.solar.sheffield.ac.uk/pvlive/), `/pvlive/api/v4/gsp/0` | No | Yes |
| Gas flows and linepack | [National Gas Transmission Data Portal](https://data.nationalgas.com/), `/api/latest-gas-flows` | No | Yes |

Elexon uses `https://data.elexon.co.uk/bmrs/api/v1/`; NESO uses `https://api.neso.energy/api/3/action/datastore_search_sql`. The source contains the full, bounded queries. The National Gas route is a public portal endpoint, **not a versioned API contract**. Its shape can change without notice; a changed response fails visibly rather than being interpreted as zero. Its existence does not grant an unrestricted data redistribution licence.

Opening the HTML enables 13 of the 16 feed adapters. The helper enables all 16. For live Northern Ireland figures, see the [Smart Grid Dashboard](https://www.smartgriddashboard.com/ni/). [DESNZ Energy Trends electricity statistics](https://www.gov.uk/government/statistics/electricity-section-5-energy-trends) and [NESO constraint costs and volumes](https://www.neso.energy/data-portal/constraint-breakdown) provide further detail outside the dashboard.

## Definitions and duplicate handling

We do not combine the five reference sites' readings or count them as independent measurements. Most of them share the upstreams above.

Elexon observations are keyed by time and fuel, or time and market provider. The most recently published revision wins. A fuel/link total is withheld if a known category is missing or null; the available subset remains visible. An unfamiliar provider code is retained and labelled, not discarded or silently mapped to a familiar fuel.

Live imports stay separate from domestic generation. Embedded wind and solar estimates stay separate from the transmission-metered mix. NESO's historical totals already include embedded generation; we do not add it again. PV Live is displayed as an alternative estimate, never as additional solar production.

NESO's historical dataset applies data cleansing and seasonal reconstruction, and clips net-negative values to zero. Its imports and storage series therefore differ from the signed live Elexon series. Source totals are preserved rather than recomputed from rounded or asynchronously published categories. Daily means use available records, so incomplete first/last days or missing intervals are not equivalent to full-day energy totals.

National Demand and Transmission System Demand have different definitions. National Demand excludes station load, pumped-storage demand and interconnector exports. It is not whole-system consumption including embedded generation. The app does not force a balance from demand and generation records with different timestamps.

Batteries remain inside Elexon's **Other** category. We do not add derived battery dispatch on top, publish an invented state of charge, or describe dispatch instructions as settled metered output. Pumped storage is separate and signed. Transmission solar can also sit inside Other.

The wholesale panel prefers APX where traded volume exists, otherwise a traded N2EX observation. It never adds or averages the indices. Valid negative and zero prices are retained, but a zero-volume placeholder is not treated as a trade. Wholesale £/MWh is not a household tariff.

Indicative [imbalance prices](https://www.elexon.co.uk/bsc/settlement/imbalance-pricing/) are separate from that market index. The latest revision wins for each settlement interval. The panel shows one price when buy and sell match across the day and two series when they differ. If today's UK settlement date has no published rows yet, it shows yesterday's dated data. Net imbalance is measured in MWh per half-hour, with positive values for a short system and negative values for a long system.

The embedded wind and solar forecast is separate from the generation already measured or estimated. The daily reserve outlook uses one publication at a time. Its peak demand forecast, required reserve above demand and national surplus are separate published figures, not a live safety assessment.

The quarterly register shows recorded power capacity by stage for onshore wind, offshore wind, solar PV and batteries. It generally covers projects above 150 kW (the threshold was 1 MW until 2021). Each reference ID is counted once using its latest dated record; conflicting records with the same revision date are excluded. Rows without a capacity still count as records, and are flagged so partial GW totals are not mistaken for complete ones. Battery power capacity is not storage energy in GWh. The helper exports aggregate figures only, with no names or site locations.

National carbon distinguishes estimated actual from forecast, including when actual is not yet published. Regional figures are forecasts and include overlapping aggregate regions; do not sum them. These operational estimates are not lifecycle emissions or contractual supplier disclosures.

Electricity observation timestamps are interpreted as UTC and displayed in Europe/London, including BST changes. National Gas's response supplies a portal publication clock without a timezone offset. We reproduce it unchanged rather than guess through a clock change. Its quality flags are also reproduced unchanged. Gas terminal and entry-point tables overlap and must not be added together. Linepack is gas in transmission pipes, not total stored gas or days of supply.

This first version does not include plant-level maps, supplier tariffs, gas forward prices, annual gas-storage inventories, balancing notices, or every historical series published by every provider. Those require additional sources and definitions. This is an informational dashboard, not an operational control system or a trading tool.

## Data rights

The code is MIT-licensed. That licence does **not** relicense provider data, brands, documentation or exported snapshots.

Contains BMRS data © Elexon Limited copyright and database right. See [Elexon's API documentation](https://bmrs.elexon.co.uk/api-documentation/introduction) for its current data terms.

**Supported by National Energy SO Open Data.** The selected generation, embedded forecast and reserve outlook datasets declare the [NESO Open Data Licence](https://www.neso.energy/data-portal/neso-open-licence). Carbon data has [separate terms](https://github.com/carbon-intensity/terms/).

Contains public sector information from the [DESNZ Renewable Energy Planning Database](https://www.gov.uk/government/publications/renewable-energy-planning-database-quarterly-extract), licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). Data is summarised by nation, technology and planning stage.

PV Live data is by [Sheffield Solar](https://www.solar.sheffield.ac.uk/pvlive/), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The dashboard converts MW to GW for display and does not change the underlying estimates.

National Gas data remains subject to [National Gas's terms](https://www.nationalgas.com/our-policies/terms-and-conditions) and any applicable portal-specific conditions. Review these before redistributing snapshots or operating a public service. This repository does not bundle downloaded provider datasets. No provider endorses this project.

## Development

Users do not need Node.js. For development, use Node.js 22+ and Python 3.10+. Edit **src/index.html**, **src/style.css**, **src/core.js** and **src/app.js**, then regenerate the committed standalone HTML:

```sh
python3 build.py
npm ci
npm test
npm run check
```

The builder has no dependencies. The checks cover revision handling, missing values, signed flows, historical timestamps, gas column selection, helper routing and reproducibility.

Browser tests use Playwright as a development-only dependency. They open a real file URL with deterministic synthetic fixtures, test cached-provider failure, replay an old snapshot, check narrow-screen overflow and confirm that imported strings cannot become HTML. Fixtures never appear in the production dashboard.

```sh
npx playwright install chromium
npm run test:browser
```

Alternatively, point `CHROME_PATH` at an installed Chrome executable. To opt into the additional live-provider file-mode smoke check on Linux/macOS:

```sh
CHROME_PATH=/usr/bin/google-chrome GRID_LIVE=1 npm run test:browser
python3 serve.py --check-feeds
```

Live checks are deliberately separate from CI; public outages should not make deterministic tests fail. GitHub Actions runs the unit tests, loopback helper tests and standalone Chromium browser test on Ubuntu and macOS. It also checks that the generated HTML matches the sources.

## Inspiration

The useful breadth of [Gridwatch Templar](https://www.gridwatch.templar.co.uk/), [Energy Dashboard](https://www.energydashboard.co.uk/live), [Kate Morley's National Grid: Live](https://grid.iamkate.com/), [EnergyMix](https://energymix.uk/) and [Gridwatch.co.uk](https://gridwatch.co.uk/) prompted this project. Their code, visual assets and processed datasets have not been copied. No subscription API or private website endpoint is required from those services.
