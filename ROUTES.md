# Route log

The site keeps the step files of the two newest builds and nothing older, so what the forecast said for a given day can't be rebuilt later. The route log keeps it for a fixed list of 171 routes, 154 busy ones and 17 that a turbulence ranking names: every forecast build, every route, what the Jetcalm app would have shown for a flight leaving at the start of that build's window.

It started on 2026-11-30 (first departure logged: 2026-12-01 00:00 UTC). Days before that are not in it and can't be added. The 17 ranking routes were added a few hours later, so the first file has 154 rows and every later one 171.

## What is logged

The [`routes`](.github/workflows/routes.yml) workflow runs every hour at :37. It reads the published manifest and writes one file per departure time and build:

```
routes/log/<departure day, UTC>/dep<HHMM>_gen<build>.csv.gz
routes/log/2026-12-01/dep0000_gen20261130T232507Z.csv.gz
```

A file is written once and never changed. A run with nothing new writes nothing and takes a few seconds.

The feed is rebuilt twice per cycle: when the GFS run arrives (about 4.5 hours after 00, 06, 12 and 18 UTC) and again when the WAFS run does (about an hour later). The first rebuild changes only the steps beyond 48 hours, so its rows for the departure already logged would be the same. The job does not write those again: a build is skipped for a departure when a file is already there that was made from the same step files, code, thresholds and route list (`steps`, `rules`, `thresholds` and `list` in the header). Since 2026-12-01. The two 00:00 files of that day are from before the rule and show why: the rows of the 154 routes they share are identical.

The first line is `# ` and a JSON object about the build. The rest is CSV with one row per route.

```
gzip -dc routes/log/2026-12-01/dep0000_gen20261130T232507Z.csv.gz | head -3
# {"v":1,"dep":"2026-12-01T00:00:00Z","generated":"2026-11-30T23:25:07Z","wafs_run":"2026113018","gfs_run":"2026113018","thresholds":{"light":15,"moderate":22,"strong":34,"severe":45},"first_valid":"2026-12-01T00:00:00Z","routes":154,"with_data":154,"rules":"forecast.js 43b3fa3c52ac","logged":"2026-11-30T23:44:46Z"}
route,from,dep,min,headline,calm,light,moderate,strong,severe,nodata,worst_level,worst_start,worst_end,worst_peak,peak,reach,outlook,storm
ADB-IST,ADB,2026-12-01T00:00:00Z,55,1,773,227,0,0,0,0,1,0,8,15,16,17,0,0
```

| Header field | |
|---|---|
| `v` | Format of this file, `1` |
| `dep` | The departure time of every row (UTC) |
| `generated`, `wafs_run`, `gfs_run` | The build, as in the manifest. `generated` is the build's id |
| `thresholds` | The manifest's level thresholds at that time |
| `first_valid` | The build's first step |
| `routes`, `with_data` | Rows in the file, and rows that have a headline |
| `rules` | The forecast code used: `forecast.js` and the start of its SHA-256 |
| `list` | The route list used: the start of a SHA-256 over its routes and their airports' positions (from the third file on) |
| `steps` | The step files the rows were read from (from the third file on) |
| `logged` | When the file was written |
| `problems` | Copied from the manifest when a source had failed |

| Column | |
|---|---|
| `route` | The two airports in alphabetical order, as in [`routes/routes.json`](routes/routes.json) |
| `from` | The airport this flight left from (see "Direction") |
| `dep` | Departure, UTC |
| `min` | Flight time in minutes: distance ÷ 830 km/h + 30 minutes, rounded to 5, the app's estimate when no arrival time is given |
| `headline` | 0 calm, 1 light, 2 moderate, 3 strong, 4 severe: the highest level held for at least 10 minutes at or above. Empty when the flight has no data at all |
| `calm` `light` `moderate` `strong` `severe` | Share of the flight time expected at each level, in thousandths |
| `nodata` | Share of the flight time with no data, in thousandths |
| `worst_level` `worst_start` `worst_end` `worst_peak` | The worst stretch: the longest stretch at the highest level present. Level, minutes after take-off, and the highest EDR × 100 in it. Empty when the whole flight is calm |
| `peak` | The highest expected EDR × 100 on the flight |
| `reach` | The highest "could reach" EDR × 100 on the flight |
| `outlook` | Share of the samples that came from early-outlook steps, in thousandths |
| `storm` | 1 if thunderstorm cloud is forecast next to the cruise part of the route |

An empty `headline`, `peak` or `reach` means no data. It never means calm. No data stays no data: beyond 75° north or south, a cell of 255, or a moment with no step within 3 hours all go into `nodata`. If a step file can't be downloaded, nothing is written for that departure and the next run tries again, so a failed download is never stored as missing data.

## The rules are the app's

Nothing here defines a level, a headline or a share. [`routes/forecast.js`](routes/forecast.js) is the file the free [web forecast](https://juicypasta.github.io/jetcalm/turbulence-forecast/) runs, copied unchanged: a line-by-line port of the app's forecast code.

- Route: great circle, a point every 50 km (at least 12), both ends included.
- Phases: climb is the first 20 minutes or 15% of the flight, descent the last 25 minutes or 15%.
- Climb and descent read `low_max`. Cruise reads `cruise_mid` for the expected value and the 3×3 maximum of `cruise_max` for "could reach".
- Two steps at most 6 hours apart are blended. Otherwise the nearer step, if it is within 3 hours. Otherwise no data.
- Levels come from the manifest's thresholds.
- Headline: the highest level the flight spends at least 10 minutes at or above.

`routes/test/parity.test.mjs` runs in CI on every push and checks this against the app's own fixture, the published run of 2026-11-22 18Z:

- `forecast.js` is the web port byte for byte (SHA-256 pinned).
- Five whole flights give, sample by sample, the values the app's Dart code gives (681 samples, plus headline, shares and worst stretch).
- The app's golden test, JFK to LHR leaving 2026-11-23 23:30 UTC and landing 06:25: headline light, 69.4% calm and 30.6% light, worst stretch from minute 372 to 413, 112 samples, the same 13 segments. The log row for that flight reads `headline 1, calm 694, light 306`.

If the app's rules change, copy the new port over `routes/forecast.js` and update the hash in the test. The `rules` field in every file says which version wrote it.

## Departure times: four a day

Departures are at 00, 06, 12 and 18 UTC. The feed is rebuilt four times a day, about half an hour before those times (the build for the 18Z run came out at 23:25 UTC on 2026-11-30, with its first step at 00:00). Each build is logged for the first of those departure times that its steps cover, so every row normally comes from the newest forecast someone could have opened just before leaving. More departure times per build would mostly repeat the same build and double the size.

If a build is late or never comes, the build that is still the newest is logged for the next departure time once that time has passed, and again six hours later, until a new build replaces it. So a pipeline failure leaves an older forecast in the log, not a hole. A departure can then have two files, one per build. The table uses the newest build.

These are not the real schedules of the routes. A row is a typical flight leaving at that hour, not a flight that exists.

### Direction

A route is a pair of airports and stands for both directions. Departures at 00 and 12 UTC are flown from the first airport to the second, 06 and 18 UTC the other way, so each direction is sampled twice a day. `from` says which.

The path is the same both ways. What differs is when the flight is where, and which end gets the climb. Measured on the build of 2026-11-30 23:25 UTC, 154 routes and 4 departure times flown both ways: the headline was the same in 526 of 616 pairs (85%), one level apart in 88 (14%) and two levels apart in 2. That is too much to log one direction and call it the route, and not enough to double the log.

## The route list

[`routes/routes.json`](routes/routes.json), built on 2026-11-30 by [`routes/build_routes.py`](routes/build_routes.py). 171 routes between 124 airports in 42 countries: 88 under 1,500 km, 33 from 1,500 to 4,000 km, 50 over 4,000 km. Every route says which list it came from, with its rank and figure there. 12 routes are on more than one list.

154 of them are busy routes, from five traffic lists:

| Source | Measure | Taken | Routes |
|---|---|---|---|
| [OAG, Busiest Flight Routes in the World 2025](https://www.oag.com/busiest-routes-world-2025) | Scheduled seats, both directions, 2025 | The 10 busiest routes, the 10 busiest international routes and 7 more that OAG names, with the figures as tabulated on Wikipedia ([List of busiest passenger flight routes](https://en.wikipedia.org/w/index.php?title=List_of_busiest_passenger_flight_routes&oldid=1386771542), revision of 2026-11-20) | 27 |
| [Eurostat](https://ec.europa.eu/eurostat/web/transport/database), air passenger transport between main airports | Passengers carried, 2024 | The first 40 routes of the same Wikipedia revision's Europe table | 40 |
| [UK Civil Aviation Authority, Annual airport data 2025](https://www.caa.co.uk/data-and-analysis/uk-aviation-market/airports/uk-airport-data/uk-airport-data-2025/annual-2025/), Table 12.1 | Passengers between a UK and a foreign airport, 2025 | The first 30 | 30 |
| [US Department of Transportation, Consumer Airfare Report, Table 1a](https://data.transportation.gov/d/tfrh-tu9e) | Passengers per day, October to December 2025, the quarter with Thanksgiving and Christmas | The first 35 airport pairs | 35 |
| [US Department of Transportation, U.S. International Air Passenger Statistics](https://data.transportation.gov/d/xgub-n9bw) (T-100 International) | Passengers between a US and a foreign airport, 2025 | The first 35 airport pairs at least 4,000 km apart | 35 |

The other 17 are not busy routes. They are the routes a table like this is expected to have, taken from a ranking of measured turbulence, and marked as their own list so the table can show them or leave them out (`--without turbli-2025`):

| Source | Measure | Taken | Routes |
|---|---|---|---|
| [Turbli, The Most Turbulent Flight Routes of 2025](https://turbli.com/historical-data/most-turbulent-flight-routes-of-2025/), read on 2026-11-30 | Average turbulence along recorded flight tracks in 2025, from Turbli's forecast archive, about 10,000 routes between the 550 largest airports | The 10 routes of the world list and the first two of each continent list (North America, South America, Europe, Asia, Oceania, Africa) | 17 |

That is Mendoza to Santiago and three more routes over the Andes, five around Xining, Lanzhou, Yinchuan and Lhasa, Denver to Jackson Hole and to Albuquerque, Nice to Geneva and to Marseille, Christchurch to Wellington, Brisbane to Sydney, and Durban to Johannesburg and to Cape Town. None of them was on a traffic list. Three routes that were already on one are also in Turbli's continent lists (Melbourne to Sydney, Bergen to Oslo, Denver to Las Vegas).

Only airports in the app's airport table (OurAirports, 2026-11-22) are used; none of the routes above had to be dropped for that.

The list is fixed. Adding a route later is fine (its log starts that day). Removing one breaks the sample counts, so don't.

## The table

```sh
python -m jetcalm_data.routes_table --from 2026-12-15 --to 2027-01-05
python -m jetcalm_data.routes_table --from 2026-12-15 --to 2027-01-05 --format csv --out holidays.csv
python -m jetcalm_data.routes_table --from 2026-12-15 --to 2027-01-05 --without turbli-2025   # busy routes only
```

It reads only `routes/log/` and `routes/routes.json`. One line per route, ranked by mean headline level:

| Column | |
|---|---|
| `samples` | Departures with data for at least 80% of the flight time |
| `missing` | Departures logged with less than that. They count for nothing else |
| `days` | UTC days with at least one sample |
| `mean_level` | Mean headline, 0 calm to 4 severe |
| `peak_level` | The highest headline |
| `days_moderate` | Days with at least one headline of moderate or above |
| `moderate_time_pct` | Mean share of the flight time (the part with data) expected at moderate or above |
| `peak_edr` | The highest expected EDR on any sample |
| `lists` | The lists the route is on. `--without` leaves out the routes that are on no other list |

Days are UTC days of the departure. A departure logged from two builds counts once, from the newer one. Routes with no sample are listed last without a rank.

## Checking the job without waiting for a build

```sh
node routes/log.mjs --dry                 # here
gh workflow run routes -f dry=true        # on GitHub Actions
```

A dry run computes the current build's departure times again, logged or not, prints every row and writes nothing. Use it after changing the route list or the code.

## Limits

- It is a forecast, not what flights measured. A route at the top of the table had the bumpiest forecasts, nothing more. The forecast's record against pilot reports is in [docs/verification.md](docs/verification.md).
- Great circle, not the routes airlines file. Real flights detour for winds, weather and airspace, and pilots plan around the worst areas.
- One cruise altitude for the expected value (FL340), with the larger of FL300, FL340 and FL390 as "could reach".
- Four fixed departure times a day, not real schedules. The estimated flight time has no wind in it.
- No coverage beyond 75° north or south. Routes that go over the Arctic (Seoul to New York) lose part of every flight to `nodata`.
- The list is busy routes from five public lists plus 17 routes from one turbulence ranking, not every route. Long-haul routes that touch neither the US nor the UK are in it only where OAG or Eurostat name them. A table with the ranking routes in it mixes two kinds of route: say so, or leave them out.
- Turbli's ranking is its own measure (a year of its forecast along recorded tracks). This log is another one (our forecast along great circles, four departures a day). The two will not agree route by route.
- Rows are from the forecast published at the time, about half an hour before departure, or older if a build was late.

## Cost

Measured on the first run (2026-11-30): the job step takes about a second, the whole workflow run 13 seconds. One file was 3.4 KB with 154 routes and is about 3.8 KB with 171. The feed is built about eight times a day, but only the four builds with a new WAFS run are written (see above), so about 15 KB a day, under 0.5 MB a month.

## Files

| Path | |
|---|---|
| `routes/routes.json`, `routes/build_routes.py` | The route list and how it was made |
| `routes/forecast.js` | The forecast: the web port of the app's code, unchanged |
| `routes/lib.mjs`, `routes/log.mjs` | Departure times, the row, the file; the job |
| `routes/test/` | The parity tests and the app's fixture run (`node --test routes/test/*.test.mjs`) |
| `routes/log/` | The log |
| `jetcalm_data/routes_table.py`, `tests/test_routes_table.py` | The table |
