# Independent basketball historical source audit

Audit date: 2026-12-29
Target: Edge XI basketball (NBA, NBL Australia, EuroLeague, EuroCup)
Target use: historical training, chronological validation/backtesting, public web predictions
Budget: free sources only
Write scope: documentation only; no provider calls and no database writes

## Decision rule

A repository's software licence does not automatically license the underlying sports data. A Hugging Face or GitHub dataset badge is not enough where the dataset is derived from a league, broadcaster, statistics provider or another proprietary source. Before importing data into Edge XI, record the upstream owner, permitted use, redistribution/storage rights, attribution requirements and any gambling/commercial restrictions.

## Findings

| Competition | Candidate | Historical coverage / fields | Rights assessment | Edge XI decision |
|---|---|---|---|---|
| NBA | FiveThirtyEight NBA Elo (fivethirtyeight/data, nba-elo) | Game results and scores from 1946; home/away location and Elo forecast. No quarter scores. | README says game information is from Basketball-Reference. No explicit dataset licence was found in the repository metadata. | Do not ingest until underlying-data reuse rights are established. Could support full-game-only research if cleared; cannot support quarter/half markets. |
| NBA | SportsDataverse hoopR-nba-data ESPN play-by-play releases | Seasons 2002–2027; cumulative scores by period; existing Edge XI parser reconstructs Q1–Q4 and retains overtime in final score. | SportsDataverse labels its release CC BY 4.0 but expressly does not grant upstream ESPN rights. | Parser exists; do not import until upstream rights are confirmed. |
| NBA | Hugging Face farazjawed/NBA_PLAY_BY_PLAY_DATA_2023 | 172k play-by-play rows; quarter field and event-level scores. Source identified as Sportradar API. | MIT dataset label does not establish permission from Sportradar or other upstream rights holders. | Do not ingest absent source permission. |
| NBA | Hugging Face NBA game logs | Player game logs from NBA-derived data; some current datasets explicitly state non-commercial/personal-portfolio use only. | Explicitly unsuitable for commercial Edge XI use; CC0 packaging label does not override upstream NBA terms. | Reject for product training. |
| NBL Australia | nblR / nblr_data | Results since 1979; team box scores and period scores from 2015–16 onward. | GPL-3 covers package code, not NBL data. | Existing parser/audit can be used for read-only coverage inspection; no import until NBL data rights are confirmed. |
| EuroLeague / EuroCup | 6.75 Analytics downloads | EuroLeague season game/team-game CSVs from 2007–08 onward; no established EuroCup coverage in this export. | Publisher says data is from the league's public API; no commercial data licence established. | Do not ingest absent rights. |
| EuroLeague / EuroCup | McNews11/euroleague-open-data | Repository reports broad historical API coverage, but its loaded snapshot and period arrays have quality limitations. | MIT applies to code only; repository expressly disclaims rights to match data and warns commercial use may require a league licence. | Do not ingest or train on this data absent permission. |
| EuroLeague / EuroCup | hoopR public API wrapper | Documents keyless endpoints for E (EuroLeague) and U (EuroCup), including season games and period box scores. | Public accessibility and wrapper licence do not grant rights to the underlying league statistics. | Use only for schema research and validation design, not data collection for Edge XI. |

## Verified public references

- FiveThirtyEight NBA Elo schema and provenance: https://github.com/fivethirtyeight/data/tree/master/nba-elo
- SportsDataverse NBA PBP release: https://github.com/sportsdataverse/hoopR-nba-data
- SportsDataverse hoopR source catalogue: https://hoopr.sportsdataverse.org/
- NBA PBP Hugging Face dataset (Sportradar source): https://huggingface.co/datasets/farazjawed/NBA_PLAY_BY_PLAY_DATA_2023
- NBL nblR package documentation: https://jaseziv.github.io/nblR/
- NBL nblR package manual: https://cran.r-universe.dev/nblR/doc/manual.html
- 6.75 Analytics downloads: https://675hoops.com/downloads/
- EuroLeague open-data rights disclaimer: https://github.com/McNews11/euroleague-open-data
- EuroLeague / EuroCup wrapper documentation: https://hoopr.sportsdataverse.org/articles/international-basketball-leagues.html

## Current conclusion

This audit did not identify a dataset with both (a) sufficient historical fields for the requested basketball markets and (b) a clearly documented licence permitting Edge XI's intended commercial prediction/recommendation use. This is a source-rights gap, not a lack of publicly downloadable files.

Do not label any candidate licensed, commercially cleared or imported based only on a package/repository licence. Do not activate a market whose historical observations are missing or incomplete.

## Next acquisition route

1. Seek explicit written permission from the relevant upstream data owners where the public source is technically usable but rights are unclear.
2. Continue searching for genuinely open datasets with explicit data-level commercial reuse terms, including national federation and government/open-data repositories.
3. If a candidate is cleared, implement a source-specific importer with immutable provenance, season-level expected-game reconciliation, duplicate/conflict checks, quarter-score reconciliation, and a read-only dry run before any Preview writes.
4. Keep NBA, NBL, EuroLeague and EuroCup coverage independently reported. Do not infer one competition's coverage from another.

## Existing free provider route: SportAPI

A material alternative was verified on 2026-12-29 and should be prioritised over the unofficial public mirrors above:

- SportAPI's published Free plan provides 1,000 requests/day and 7,000/month, with no card and no automatic paid conversion.
- Its FAQ explicitly permits using API data in commercial websites/apps, model training, analysis, and publishing/selling derived predictions. It prohibits republishing the raw feed or sharing the API key.
- SportAPI states it grants these permissions but is not a licensee of the leagues and gives no warranty regarding third-party rights. The provider's contractual permission is therefore useful, but it does not conclusively resolve every league-level right.
- Its basketball API covers NBA, NBL, EuroLeague and EuroCup. Its FAQ says NBA historical box scores and play-by-play extend back to 2022–23. The API returns per-game quarter periods and has season/team schedule endpoints.
- Edge XI already has a Preview-only SportAPI key configured and a season/team importer in `lib/basketball-season-import.js`. That importer is designed to read league/season metadata, fetch one schedule per team-season, reject 200-row capped responses, deduplicate game IDs, require final scores and Q1–Q4, and reconcile the distinct finished-game count against the provider's expected played count.
- The current importer plan is read-only and costs four requests (one league metadata request per competition). The importer itself is resumable and uses Preview writes only. It preserves a reserve of five daily and 100 monthly requests.

Official provider references:
- Basketball API and endpoints: https://sportapi.ai/basketball-api
- FAQ, free limits, commercial-use permission and model-training permission: https://sportapi.ai/faq
- Terms of use: https://sportapi.ai/terms

### Updated execution decision

Use the existing SportAPI Free account as the primary acquisition route for the four approved competitions, subject to its stated terms and the league-rights caveat. Do not purchase or upgrade any plan. First run the four-request read-only season/team plan and inspect each league's actual season coverage, expected played counts, team-job count, and rate-limit headers. Then import in small resumable batches into the isolated basketball Preview database, retaining the configured reserves. Do not reuse the broken date-based importer or its cursor. NBA public PBP and NBL CSV sources remain fallback/reconciliation candidates, not the default import path.
