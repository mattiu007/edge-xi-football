# Edge XI Prediction Engine Architecture

Status: architecture baseline  
Environment: Preview development only  
Scope: football and basketball prediction pipelines  
Publication: disabled until model and market validation gates pass

## 1. Core design

Edge XI uses two independent sport pipelines behind one shared model lifecycle:

- Football pipeline: football-specific features, targets, model versions, calibration and evaluation.
- Basketball pipeline: basketball-specific features, targets, model versions, calibration and evaluation.
- Shared governance: data eligibility, chronological evaluation, model registry, publication gates, audit metadata and performance monitoring.

The pipelines must not share sport-specific features, training rows, target definitions, model weights or calibration parameters. Shared code is limited to generic utilities and governance contracts.

## 2. Runtime flow

1. Fixture intake: identify the sport, competition, teams, scheduled start and provider identity.
2. Data validation: require a valid upcoming fixture, resolved team identities, usable historical results and valid pre-match market data where a market prediction requires odds.
3. Feature construction: build a point-in-time feature snapshot using only information available before the fixture's scheduled start.
4. Eligibility gate: reject rows with missing, stale, inconsistent or insufficient inputs. Record a machine-readable reason.
5. Inference: load the active model version for that sport and market family; produce raw probabilities or score estimates.
6. Calibration: apply only the calibration artifact belonging to that model version and market family.
7. Market evaluation: compare calibrated probability with a valid bookmaker price/line snapshot captured before the event. Do not infer a betting edge from a score forecast alone.
8. Publication gate: publish only if every required data, model, calibration, odds and freshness check passes.
9. Settlement and monitoring: settle against verified final results, retain immutable prediction inputs and outputs, and monitor performance by sport, competition, market and model version.

No prediction is published merely because inference returned a number.

## 3. Shared model contract

Every model version must declare:

- Sport: football or basketball.
- Model name and immutable version.
- Market family and supported market codes.
- Feature-manifest version and ordered feature names.
- Target definition and settlement definition.
- Training-data time range and row count.
- Training cutoff and evaluation method.
- Evaluation sample size and baseline comparison.
- Calibration method, calibration sample size and calibration metrics, when probabilities are emitted.
- Minimum input requirements and explicit unsupported conditions.
- Created timestamp, code revision and lifecycle status.

A model version is immutable after registration. A changed feature set, target, training process or calibration artifact creates a new version. Never silently replace the meaning of an existing version.

## 4. Time and leakage controls

- Training, validation and test partitions are chronological, never random.
- Each fixture's features use only completed matches strictly earlier than its scheduled start.
- Fixtures sharing the same scheduled timestamp must not use one another as prior history.
- Odds must have a timestamp earlier than kickoff/tipoff. Closing odds cannot be used if they were not available at prediction time.
- Team form, standings, injuries, lineups and other contextual features must be timestamped and point-in-time safe before inclusion.
- Preprocessing parameters, feature selection and calibration are fitted on training/validation data only, never on the final test set.
- Duplicate fixtures, corrected results and postponed/rescheduled fixtures require deterministic identity and timestamp handling.

## 5. Sport-specific model boundaries

### Football

The football pipeline owns its own feature builder, target definitions, training, calibration and evaluation. Its initial supported markets remain:

- Home team over 0.5 goals.
- Away team over 0.5 goals.
- Total match goals over 1.5.
- Both teams to score: Yes.

The existing football market scope does not imply that a model is trained or ready. Each market must independently pass data and evaluation gates.

### Basketball

The basketball pipeline owns its own feature builder, target definitions, training, calibration and evaluation.

Supported targets and markets:

- Full-game moneyline: home win or away win.
- Home, away and combined points-over markets for first half, second half, Q1, Q2, Q3, Q4 and full game.
- Second-half regulation points are Q3 + Q4.
- Overtime is excluded from regulation second-half totals and included in full-game totals.
- Moneyline evaluation remains separate from points forecasting.

The current basketball training and chronological backtest code is a research baseline, not an approved production model. Its current feature set uses prior team scoring averages and win rates. The backtest's minimum training size is a provisional engineering setting, not proof of statistical sufficiency.

## 6. Evaluation and promotion gates

A model cannot be promoted because it has a high accuracy figure on a small sample. Evaluation must report sample size, time period, competition coverage and uncertainty alongside metrics.

Required checks:

1. Data integrity: sufficient eligible rows, valid targets, correct team identities, complete required periods and no duplicate leakage.
2. Chronological holdout: untouched later-period test data, with expanding-window or rolling-origin evaluation where appropriate.
3. Baseline comparison: compare against a simple sport/market-appropriate baseline. A model that does not reliably improve on its baseline is not promoted.
4. Probability quality: for probability outputs, report Brier score and log loss, plus calibration/reliability analysis. Accuracy alone is insufficient.
5. Forecast quality: for score estimates, report MAE/RMSE against a clear baseline. Score MAE is not a betting hit rate.
6. Market evaluation: evaluate only with historical odds/lines that were genuinely available before the event. Report yield/ROI with sample size and uncertainty; include pushes, voids and bookmaker margin treatment.
7. Stability: inspect performance by time period, competition and market. Investigate material deterioration or concentration in one competition.
8. Reproducibility: preserve model version, feature manifest, training cutoff, evaluation report and code revision.

Promotion is blocked when any required check is missing, data is insufficient, the model fails its baseline, calibration is unreliable, or odds/settlement definitions are incomplete.

No universal accuracy, ROI or confidence threshold is hard-coded in this architecture. Thresholds must be chosen and justified per market after sufficient historical evaluation, not tuned to make a model pass.

## 7. Publication and safety rules

- Research, training, backtesting and inference are separate from publication.
- A model may be trained and evaluated without creating a published prediction.
- Publishing requires an explicitly active model version and a passing publication gate.
- Each published prediction stores its fixture, market, selection, line, probability, odds snapshot, model version, generation timestamp and relevant input/data snapshot reference.
- Never overwrite a published prediction to hide a previous output. Corrections are auditable events or new records.
- If required odds are absent or stale, do not publish a value-edge recommendation. A score forecast may be displayed separately only if its model is approved and clearly labelled as a forecast, not a bet.
- No bookmaker account access, bet placement or automatic betting.
- All user-facing predictions, reports and alerts remain on the Edge XI website. No Telegram integration.

## 8. Current implementation position

- lib/basketball-models.js contains a basketball training baseline and expanding-window chronological backtest.
- api/overview.js exposes read-only basketball dataset, evaluation and readiness diagnostics.
- api/predictions.js reads already-published predictions; it does not generate or publish them.
- The current repository branch has no dedicated football model module.
- No live model publication is authorised by this architecture document.
- Historical basketball data import remains a separate Preview-only workflow. This document does not call SportAPI or write to Neon.

## 9. Implementation sequence

1. Preserve this shared contract and keep sport pipelines separate.
2. Complete and validate historical data ingestion for each sport.
3. Audit feature and target construction against the contract, including point-in-time correctness.
4. Build the football research pipeline using the agreed football markets.
5. Strengthen basketball features and evaluation only after the historical dataset is complete.
6. Add versioned model registration and reproducible evaluation artifacts.
7. Add calibration and market-level evaluation using timestamped odds.
8. Implement a gated prediction-generation workflow.
9. Add a separate, explicitly controlled publication workflow.
10. Monitor settled outcomes and require re-evaluation before model-version promotion.

## 10. Environment boundary

All implementation and validation must target the Preview branch and Preview database. Production deployment, Production database writes, provider quota use and publication remain outside this architecture task and require their own explicit authorisation.
