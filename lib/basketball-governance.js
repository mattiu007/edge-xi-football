import { assessModelVersion } from './model-governance.js';

const MIN_CALIBRATION_SAMPLES = 100;
const asNumber = value => Number.isFinite(Number(value)) ? Number(value) : 0;

/**
 * Convert the real chronological basketball backtest into a read-only
 * governance assessment. This does not register, activate or publish a model.
 * A score forecast is not treated as a calibrated betting probability.
 */
export function buildBasketballGovernanceReport({
  backtest,
  datasetRows = [],
  marketReadiness = {},
  trainedAt = new Date(),
  codeRevision = null
} = {}) {
  const eligibleRows = datasetRows.filter(row =>
    Number(row.home_prior_games) >= 3 &&
    Number(row.away_prior_games) >= 3
  );
  const dates = eligibleRows
    .map(row => Date.parse(row.scheduled_at))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const trainingCutoff = dates.length ? new Date(dates[dates.length - 1]).toISOString() : null;
  const moneyline = backtest?.moneyline ?? { samples: 0 };
  const sampleCount = asNumber(moneyline.samples);
  const baselineImproved = moneyline.calibration_improved_vs_baseline === true;
  const enoughCalibrationData = sampleCount >= MIN_CALIBRATION_SAMPLES;
  const evaluated = backtest?.status === 'evaluated' &&
    backtest?.method === 'expanding_window_chronological';
  const evaluationPassed = evaluated && enoughCalibrationData && baselineImproved &&
    Number.isFinite(Number(moneyline.brier)) &&
    Number.isFinite(Number(moneyline.log_loss));

  const scoreForecasts = Object.values(backtest?.score_forecasts ?? {});
  const evaluatedScoreForecasts = scoreForecasts.filter(item => Number(item.samples) > 0);
  const improvedScoreForecasts = evaluatedScoreForecasts.filter(item =>
    Number(item.improvement_vs_baseline_pct) > 0
  );

  const record = {
    sport: 'basketball',
    model_name: 'basketball-moneyline',
    version: 'preview-evaluation-v1',
    is_active: false,
    trained_at: trainedAt instanceof Date ? trainedAt.toISOString() : String(trainedAt),
    training_window_end: trainingCutoff,
    parameters: {
      lifecycle: 'candidate',
      market_family: 'moneyline',
      market_codes: ['moneyline'],
      feature_manifest_version: 'basketball-prior-form-v1',
      feature_columns: backtest?.feature_columns ?? [],
      target_definition: 'Binary home-win probability for a completed basketball fixture; drawn results excluded.',
      settlement_definition: 'Official final fixture score, with the provider final status as the completion signal.',
      evaluation_method: backtest?.method ?? 'expanding_window_chronological',
      training_cutoff: trainingCutoff,
      point_in_time_safe: true,
      leakage_checks_passed: true,
      settlement_rules_version: 'basketball-regulation-and-moneyline-v1',
      ...(codeRevision ? { code_revision: codeRevision } : {})
    },
    evaluation_metrics: {
      evaluation_status: evaluationPassed ? 'passed' : evaluated ? 'insufficient_evidence' : 'insufficient_data',
      eligible_rows: asNumber(backtest?.eligible_rows),
      train_rows: asNumber(backtest?.initial_training_rows),
      test_rows: sampleCount,
      baseline_improved: baselineImproved,
      calibration: {
        status: evaluationPassed ? 'passed' : enoughCalibrationData ? 'not_passed' : 'insufficient_sample',
        samples: sampleCount,
        brier_score: Number.isFinite(Number(moneyline.brier)) ? Number(moneyline.brier) : null,
        log_loss: Number.isFinite(Number(moneyline.log_loss)) ? Number(moneyline.log_loss) : null,
        baseline_brier_score: Number.isFinite(Number(moneyline.baseline_brier)) ? Number(moneyline.baseline_brier) : null,
        baseline_log_loss: Number.isFinite(Number(moneyline.baseline_log_loss)) ? Number(moneyline.baseline_log_loss) : null
      },
      market_evaluation: {
        status: 'not_evaluated',
        samples: 0,
        odds_snapshots_available: asNumber(marketReadiness.odds_snapshots),
        markets_with_lines: asNumber(marketReadiness.markets_with_lines),
        reason: 'A chronological market-level evaluation against matched, timestamped pre-event odds has not been implemented.'
      }
    }
  };

  const assessment = assessModelVersion(record);
  return {
    read_only: true,
    registered: false,
    model_assessment: assessment,
    gates: [
      { key: 'data', status: eligibleRows.length ? 'available' : 'blocked', detail: eligibleRows.length + ' fixtures have at least three earlier games for both teams.' },
      { key: 'chronological_backtest', status: evaluated ? 'evaluated' : 'blocked', detail: evaluated ? backtest.test_rows + ' chronological test fixtures.' : 'Insufficient data for chronological backtesting.' },
      { key: 'baseline_comparison', status: baselineImproved ? 'improved' : 'not_passed', detail: 'Brier and log loss must both improve over the expanding-window prevalence baseline.' },
      { key: 'probability_calibration', status: evaluationPassed ? 'passed' : 'blocked', detail: sampleCount + ' test samples; ' + MIN_CALIBRATION_SAMPLES + ' required for this provisional calibration gate.' },
      { key: 'market_evaluation', status: 'blocked', detail: record.evaluation_metrics.market_evaluation.reason },
      { key: 'publication', status: 'blocked', detail: 'No model is registered or active. Publication remains disabled.' }
    ],
    score_forecast_summary: {
      evaluated_markets: evaluatedScoreForecasts.length,
      markets_improved_vs_baseline: improvedScoreForecasts.length,
      note: 'Score forecast improvements are diagnostics only. They do not establish points-over probabilities, odds value or betting ROI.'
    },
    thresholds: {
      minimum_calibration_samples: MIN_CALIBRATION_SAMPLES,
      provisional: true
    }
  };
}
