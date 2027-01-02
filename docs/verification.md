# Forecast verification against pilot reports

Does the forecast match what pilots actually felt? `python -m jetcalm_data.verify` (workflow [`verify`](../.github/workflows/verify.yml), every 6 hours) checks the published feed against pilot reports and keeps the results in [`verification/`](../verification/):

- `verification/latest.json`: the scores for the last 7 days, the last 30 days, all time and each day.
- `verification/matches/YYYY-MM-DD.jsonl`: every matched report (UTC day of the report) with the forecast values it was scored against, so any score can be recomputed later, for example with other thresholds.

## Method

1. **Reports.** PIREPs and AIREPs from the NOAA/NWS Aviation Weather Center Data API (`https://aviationweather.gov/api/data/pirep`, public domain), the last 14 hours on each run: every report with a turbulence group worldwide, plus every report over North America so that "smooth" reports are included. Requests go one at a time, 1.5 s apart, in windows small enough to stay under the API's 400-result cap (about 25 requests a run).
2. **Kept:** reports with a turbulence intensity and a flight level from FL130 to FL450. The worst intensity in the report counts. Reported intensity → category: NEG/SMOOTH → none; SMTH-LGT, LGT → light; LGT-MOD → light-moderate; MOD → moderate; MOD-SEV, SEV, SEV-EXTM, EXTM → severe.
3. **Matched to what the app would have shown:** the published step whose `valid` time is nearest the report (within 90 minutes; WAFS steps before outlook steps; then the shortest lead, i.e. the newest run), at the nearest 0.5° cell. At FL285 and above (cruise) "expected" is `cruise_mid` at that cell and "could reach" is the 3×3 maximum of `cruise_max`; from FL130 to FL284 both read `low_max` (the app's climb and descent). Values are turned into levels with the manifest's thresholds ([thresholds.md](thresholds.md)).
4. **Scores** (all on the *expected* level unless said otherwise):
   - **Forecast agreed:** calm ↔ none; light ↔ light or light-moderate; moderate ↔ light-moderate or moderate; strong ↔ moderate or severe (0.34–0.44 is severe on NCAR's scale and moderate on ICAO's); severe ↔ severe.
   - **Within expected–could-reach:** the report agrees with some level between the expected and the could-reach level, which is the range the app shows.
   - **Moderate+ hit rate:** of the reports of moderate or worse, the share where the forecast was moderate or more (also with could reach).
   - **Smooth reports: forecast calm:** of the "smooth" reports, the share where the forecast was calm.
   - Confusion tables (forecast level × reported category) for expected and could reach are in `latest.json`.

## Limits (read before quoting a number)

- **Pilots mostly report bumps.** Smooth reports are rare, so false alarms can't be measured well; a high hit rate alone would be easy to get by forecasting turbulence everywhere. Look at the moderate+ hit rate and the smooth-report rate together.
- **Mostly the United States.** About 95 % of matched reports are over North America; AIREPs elsewhere rarely carry a turbulence group.
- **A report is a point; the forecast is a 55 km cell and a 3-hour step.** Exact agreement is a strict test. The could-reach view allows one cell of position error.
- **The forecast can't say "light below 0.15":** the WAFS images draw nothing under 0.15 EDR, so ICAO's light band 0.10–0.15 shows as calm.
- **Different aircraft feel the same air differently.** A light report from a heavy jet and from a small turboprop mean different EDR values (thresholds.md, AWC table).
- **History:** the site keeps only the two newest builds, about 12 hours of past steps, so reports can only be matched while their step is still published. The workflow runs every 6 hours to see them all and stores each match the first time it is made.

## Results by day

Rewritten on every run from `verification/matches/` (the newest 60 days).

<!-- daily-table:start -->
| Day (UTC) | Reports matched | Forecast agreed | Within expected–could-reach | Moderate+ reports: forecast moderate+ (expected / could reach) | Smooth reports: forecast calm |
|---|---|---|---|---|---|
| 2026-11-23 | 112 | 48% | 64% | 55% / 73% of 22 | 58% of 31 |
| 2026-11-24 | 1905 | 54% | 70% | 48% / 76% of 649 | 43% of 298 |
| 2026-11-25 | 2694 | 53% | 68% | 55% / 84% of 966 | 27% of 353 |
| 2026-11-26 | 2249 | 55% | 71% | 52% / 81% of 847 | 38% of 315 |
| 2026-11-27 | 1818 | 50% | 69% | 46% / 75% of 608 | 36% of 282 |
| 2026-11-28 | 2227 | 50% | 67% | 48% / 78% of 751 | 27% of 365 |
| 2026-11-29 | 1772 | 47% | 67% | 31% / 66% of 474 | 35% of 400 |
| 2026-11-30 | 1713 | 52% | 69% | 50% / 80% of 630 | 46% of 281 |
| 2026-12-01 | 1617 | 50% | 72% | 45% / 74% of 536 | 58% of 298 |
| 2026-12-02 | 1747 | 46% | 68% | 29% / 63% of 497 | 45% of 302 |
| 2026-12-03 | 1513 | 49% | 68% | 38% / 63% of 398 | 53% of 303 |
| 2026-12-04 | 1836 | 48% | 66% | 34% / 65% of 532 | 52% of 363 |
| 2026-12-05 | 1726 | 50% | 69% | 21% / 53% of 456 | 55% of 335 |
| 2026-12-06 | 2335 | 51% | 67% | 38% / 67% of 665 | 44% of 449 |
| 2026-12-07 | 1519 | 47% | 65% | 30% / 57% of 406 | 53% of 352 |
| 2026-12-08 | 1078 | 44% | 65% | 30% / 62% of 319 | 71% of 262 |
| 2026-12-09 | 2078 | 51% | 66% | 58% / 80% of 683 | 42% of 388 |
| 2026-12-10 | 1862 | 52% | 69% | 50% / 75% of 586 | 52% of 412 |
| 2026-12-11 | 1340 | 50% | 66% | 50% / 76% of 445 | 56% of 285 |
| 2026-12-12 | 1061 | 48% | 65% | 33% / 63% of 245 | 62% of 335 |
| 2026-12-13 | 1665 | 48% | 69% | 34% / 69% of 585 | 48% of 296 |
| 2026-12-14 | 2855 | 51% | 68% | 59% / 87% of 1056 | 34% of 422 |
| 2026-12-15 | 3150 | 55% | 66% | 75% / 89% of 1384 | 43% of 377 |
| 2026-12-16 | 2074 | 54% | 68% | 65% / 83% of 767 | 39% of 349 |
| 2026-12-17 | 1671 | 50% | 65% | 48% / 72% of 466 | 38% of 409 |
| 2026-12-18 | 2017 | 51% | 69% | 50% / 76% of 648 | 47% of 326 |
| 2026-12-19 | 2410 | 52% | 70% | 53% / 78% of 893 | 37% of 339 |
| 2026-12-20 | 2047 | 51% | 68% | 60% / 81% of 760 | 36% of 320 |
| 2026-12-21 | 2052 | 49% | 64% | 56% / 79% of 658 | 43% of 413 |
| 2026-12-22 | 1339 | 51% | 67% | 42% / 65% of 375 | 63% of 385 |
| 2026-12-23 | 2652 | 55% | 68% | 59% / 85% of 916 | 38% of 449 |
| 2026-12-24 | 2621 | 53% | 67% | 65% / 88% of 1048 | 38% of 446 |
| 2026-12-25 | 1759 | 53% | 68% | 63% / 85% of 764 | 42% of 241 |
| 2026-12-26 | 1385 | 51% | 69% | 52% / 78% of 532 | 47% of 199 |
| 2026-12-27 | 2183 | 51% | 69% | 49% / 76% of 840 | 38% of 325 |
| 2026-12-28 | 2131 | 52% | 72% | 48% / 76% of 788 | 49% of 384 |
| 2026-12-29 | 1609 | 46% | 71% | 29% / 63% of 473 | 48% of 267 |
| 2026-12-30 | 1734 | 50% | 72% | 42% / 76% of 668 | 48% of 242 |
| 2026-12-31 | 1243 | 47% | 71% | 44% / 74% of 485 | 51% of 187 |
| 2027-01-01 | 1413 | 53% | 76% | 55% / 85% of 538 | 53% of 243 |
| 2027-01-02 | 316 | 54% | 68% | 56% / 75% of 129 | 58% of 38 |
| **last 30 days** | 56387 | 51% | 68% | 51% / 77% of 19410 | 47% of 10104 |
<!-- daily-table:end -->

## Log

### 2026-11-24: first run

455 reports matched (reports from 2026-11-23 22:30 to 2026-11-24 10:15 UTC; 433 over North America; 372 at cruise, 83 in climb/descent levels; all against WAFS steps, median lead 6 h). No severe reports in the sample.

- Forecast agreed with the report: **50 %** (225 of 455); within the expected–could-reach range: **67 %**.
- Moderate+ reports (153): forecast moderate or more **47 %** on expected, **72 %** on could reach.
- Any turbulence reported (370): forecast light or more **72 %**.
- Smooth reports (85): forecast calm **49 %**, calm or light **86 %**.
- Share of moderate reports by forecast value: calm 21 % (30 of 146); 0.15–0.19 25 % (30 of 120); **0.20–0.21 43 % (21 of 49)**; 0.22–0.25 51 % (38 of 74); 0.26–0.33 52 % (29 of 56); 0.34–0.44 50 % (5 of 10). The step at 0.20 supports moving the moderate threshold from 0.22 to 0.20 (thresholds.md), pending more data.

Expected level (rows) × reported category (columns):

| Forecast \ reported | none | light | light-moderate | moderate | severe |
|---|---|---|---|---|---|
| calm | 42 | 59 | 15 | 30 | 0 |
| light | 31 | 59 | 28 | 51 | 0 |
| moderate | 11 | 28 | 24 | 67 | 0 |
| strong | 1 | 2 | 2 | 5 | 0 |
| severe | 0 | 0 | 0 | 0 | 0 |
