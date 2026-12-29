# Basketball historical data acquisition

Status date: 2026-12-28. Scope: NBA, NBL Australia, EuroLeague and EuroCup only.

This document separates source discovery from data actually present in Edge XI. A source being public or having a claimed historical count does not mean those rows have been acquired, licensed for this product, normalized, validated or imported.

## Current Edge XI Preview baseline

The Neon Preview database currently contains 19 basketball fixtures: 8 finished, 1 live and 10 scheduled. The 8 finished fixtures all have four quarter-score rows. Current league distribution is NBA 16 fixtures and NBL 3; EuroLeague and EuroCup have no fixtures. The 23 basketball markets are configured, but market configuration is not historical training coverage.

The previous 1,196-date importer marked COMPLETE despite only 19 distinct basketball fixtures. Its completion state is not evidence of historical coverage. Do not reuse that completion flag or resume that importer. The replacement team/season importer must be validated before any provider calls or writes.

## Source assessment

### NBA

- SportsDataverse `hoopR-nba-data` publishes ESPN play-by-play Parquet releases for seasons 2002–2027 (2027 is the current partial season). The release contains 25 season files; the 26 Parquet assets enumerated in the current release total about 609 MB. The play-by-play schema includes game ID, date/time, period number, cumulative home/away scores, team IDs, season type and `score_source`.
- Its data is marked CC BY 4.0 by SportsDataverse. Attribution is required. The license note expressly does not grant rights held by upstream sources.
- A Preview-only NBA importer is implemented in `lib/basketball-public-history.js`. It reads public Parquet in row chunks while retaining cross-chunk game state, derives Q1–Q4 from cumulative period-end scores, keeps overtime in the final score, and accepts only `rebuilt` or `patched` score sources. It includes regular season, playoffs, play-in and NBA Cup final season types, excluding preseason, All-Star and international games.
- The importer writes with provider `sportsdataverse`, keeps ESPN IDs separate from SportAPI IDs, stores four quarter rows and two half rows, and is idempotent. A Preview-only route and admin controls require the ingest token and exact phrase `START EDGE XI NBA PUBLIC HISTORY IMPORT`. No NBA public-history import has been run yet.

### NBL Australia

- The `nblR` source publishes `results_wide.csv` (about 2.0 MB) with 7,410 match rows since 1979. Its documented columns include match ID, season, completion status, home/away team IDs and names, final scores, neutral-site flag, overtime count and UTC match time.
- It also publishes `box_team.csv` (about 1.0 MB) with 2,146 team rows for 1,073 matches from 2015–16 onward. It includes `match_id`, `home_away`, final score, `p1_score`–`p4_score` and `ot_score`. The older results file can only support full-game results, not quarter totals.
- A read-only NBL CSV parser and Preview audit endpoint are implemented in `lib/basketball-nbl-public-source.js`. They join by match ID, validate full scores and quarter sums, and report full-game-only versus quarter-complete coverage. No NBL records are written while data reuse rights remain unverified.
- The package code is GPL-3. That does not by itself establish a licence for the underlying NBL match data. Confirm data reuse rights before copying the records into a commercial product.
- Pre-2015–16 results can support full-game results only if rights are confirmed; do not claim quarter-score coverage for those seasons.

### EuroLeague and EuroCup

- A current public EuroLeague dataset from 6.75 Analytics lists season-level games and team-game box scores from 2007–08 through 2026–27, with game and team-game row counts by season. It covers EuroLeague, not EuroCup, and is sourced from EuroLeague's public API. The publisher explicitly says the statistics remain EuroLeague Basketball property and are shared for non-commercial analysis only; the publisher's own forecast-log CC BY licence does not cover those statistics.
- EuroLeague's own terms restrict its statistics to legitimate news reporting or private, non-commercial use, prohibit use in connection with gambling activity and commercial products/services, and require prior written consent for a comprehensive, regularly updated statistics database. Edge XI's intended prediction/recommendation product cannot use this feed without written permission from the rights holder. Do not scrape, import, cache, train on, display or redistribute these statistics for Edge XI unless permission is obtained.
- The `hoopR` wrapper documents a public, keyless EuroLeague Competition Engine API for E (EuroLeague) and U (EuroCup). The wrapper explicitly says the API is unofficial and unsupported by EuroLeague Basketball. Public accessibility is not a data licence.
- The `McNews11/euroleague-open-data` repository is unofficial and says only E2024, E2025, U2024 and U2025 are loaded. Its advertised 52-season / 12,122-game coverage is an upstream/API inventory, not a completed local backfill. Its MIT code licence does not license match data.
- Its API notes report period-data inconsistencies for some games. Those arrays cannot be accepted blindly.
- Status: blocked for Edge XI pending written permission. Keep EuroLeague and EuroCup marked history-unavailable; do not substitute unofficial mirrors or use research datasets for production training.

- The `hoopR` wrapper documents a public, keyless EuroLeague Competition Engine API: season games are available from `/v2/competitions/{E|U}/seasons/{season_code}/games`; game box scores expose period/quarter scores through the live Boxscore endpoint. This provides a route to enumerate and validate both E (EuroLeague) and U (EuroCup) seasons. The wrapper explicitly says the API is unofficial and unsupported by EuroLeague Basketball.\n- The `McNews11/euroleague-open-data` repository is unofficial and says only E2024, E2025, U2024 and U2025 are loaded. Its advertised 52-season / 12,122-game coverage is a measured upstream/API inventory, not a completed local backfill.
- Its README says the full backfill has not started. Its disclaimer says the underlying match data belongs to EuroLeague Basketball and its data partners; the repository's MIT code licence does not license the match data. Commercial use may require a licence.
- Its API notes report quarter/period inconsistencies in about 40% of games for certain period arrays. Those arrays cannot be accepted blindly.
- Do not import this repository's match data into Edge XI or distribute it without documented rights. It can guide schema design and data-quality tests only.

## Acquisition and validation rules

1. Keep each sport and provider source isolated. All development writes remain Preview-only.
2. Preserve source, source record ID, source season, source update/version and original raw payload or an auditable raw-file reference.
3. Deduplicate on canonical competition + source game ID. Reject conflicting team identity, date, final score or period score rather than silently overwriting.
4. Validate each game: completed status, distinct home/away teams, plausible final scores, exactly four regulation quarter scores where available, and quarter sums reconcile to regulation score. Store overtime separately; full-game totals include overtime, while second-half regulation is Q3+Q4 only.
5. A season is complete only when the source's expected played-game count is reconciled against distinct completed fixtures and period-score completeness is reported separately. A schedule row count alone is not proof of finished results.
6. Build chronological train/validation/test partitions by game date. Never let a game's result or future games enter its own features.
7. Do not spend SportAPI quota until the broken historical importer has been traced and a dry-run demonstrates that each request creates new, correctly keyed historical fixtures rather than repeatedly updating the same current fixtures.
8. Do not start a Neon write/import until the Preview-only app authorization and the required explicit confirmation phrase are supplied through the secure app flow.

## Immediate implementation order

1. Deploy the NBA importer on the isolated Preview branch, run its read-only season plan, then import one season at a time from 2002–2027 with the exact Preview confirmation. Reconcile inserts and quarter coverage after each season.
2. Run the read-only NBL CSV audit in Preview to obtain exact row and quarter coverage. Confirm NBL data reuse rights before adding a write path; once cleared, import full-game results since 1979 and Q1–Q4 from 2015–16 onward.
3. Obtain an authorised EuroLeague/EuroCup historical feed or written data licence. Until then, leave those competitions explicitly marked as history-unavailable rather than silently treating four loaded seasons in an unofficial research repository as a complete source.
4. Only after source validation, stage resumable Preview batches and compare inserted vs updated counts after every batch.

## References

- SportsDataverse NBA ESPN play-by-play release and schema: https://github.com/sportsdataverse/hoopR-nba-data/blob/main/docs/datasets/pbp.md\n- SportsDataverse NBA dataset and CC BY 4.0 terms: https://github.com/sportsdataverse/hoopR-nba-data
- SportsDataverse NBA team box-score coverage and schema: https://github.com/sportsdataverse/hoopR-nba-stats-data/blob/main/docs/datasets/team_boxscores.md
- nblR historical match results and period-score fields: https://jaseziv.github.io/nblR/articles/using-nblR.html\n- nblR published CSV/RDS data release assets: https://github.com/JaseZiv/nblr_data/releases
- nblR package licence (GPL-3; package code licence is not a data licence): https://github.com/JaseZiv/nblR
- EuroLeague / EuroCup API wrapper and period box-score documentation: https://hoopr.sportsdataverse.org/articles/international-basketball-leagues.html\n- EuroLeague / EuroCup open-data coverage and data-rights disclaimer: https://github.com/McNews11/euroleague-open-data
- EuroLeague / EuroCup API notes and period-data quality caveats: https://github.com/McNews11/euroleague-open-data/blob/main/docs/api-notes.md
