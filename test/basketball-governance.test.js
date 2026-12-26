import test from 'node:test';
import assert from 'node:assert/strict';
import { runBasketballBacktest } from '../lib/basketball-models.js';
import { buildBasketballGovernanceReport } from '../lib/basketball-governance.js';

function sampleRows(count = 45) {
  return Array.from({ length: count }, (_, index) => {
    const home = 92 + (index % 11);
    const away = 88 + ((index * 3) % 13);
    return {
      scheduled_at: new Date(Date.UTC(2025, 0, index + 1)).toISOString(),
      home_prior_games: 5,
      away_prior_games: 5,
      home_prior_avg_for: 95 + (index % 7),
      home_prior_avg_against: 91 + (index % 5),
      home_prior_win_rate: 0.4 + (index % 5) * 0.1,
      away_prior_avg_for: 93 + (index % 6),
      away_prior_avg_against: 94 + (index % 4),
      away_prior_win_rate: 0.3 + (index % 6) * 0.1,
      target_home_full_game: home,
      target_away_full_game: away,
      target_combined_full_game: home + away,
      target_moneyline: home > away ? 'home' : 'away',
      target_home_first_half: 47,
      target_away_first_half: 44,
      target_home_second_half: home - 47,
      target_away_second_half: away - 44,
      target_home_q1: 23,
      target_away_q1: 22,
      target_home_q2: 24,
      target_away_q2: 22,
      target_home_q3: 23,
      target_away_q3: 22,
      target_home_q4: home - 70,
      target_away_q4: away - 66
    };
  });
}

test('basketball backtest reports probability metrics against a prevalence baseline', () => {
  const rows = sampleRows();
  const report = runBasketballBacktest(rows, { minimumTrain: 30, batchSize: 5 });
  assert.equal(report.method, 'expanding_window_chronological');
  assert.ok(report.moneyline.samples > 0);
  assert.ok(Number.isFinite(report.moneyline.log_loss));
  assert.ok(Number.isFinite(report.moneyline.baseline_log_loss));
  assert.ok(Number.isFinite(report.moneyline.baseline_brier));
  assert.equal(typeof report.moneyline.calibration_improved_vs_baseline, 'boolean');
});

test('governance report consumes backtest evidence but blocks unproven approval', () => {
  const rows = sampleRows();
  const backtest = runBasketballBacktest(rows, { minimumTrain: 30, batchSize: 5 });
  const report = buildBasketballGovernanceReport({
    backtest,
    datasetRows: rows,
    marketReadiness: { odds_snapshots: 0, markets_with_lines: 0 }
  });
  assert.equal(report.read_only, true);
  assert.equal(report.registered, false);
  assert.equal(report.model_assessment.publish_allowed, false);
  assert.equal(report.gates.find(gate => gate.key === 'market_evaluation').status, 'blocked');
  assert.match(report.score_forecast_summary.note, /do not establish points-over probabilities/);
});

test('insufficient data remains blocked and does not manufacture evidence', () => {
  const report = buildBasketballGovernanceReport({
    backtest: { status: 'insufficient_data', eligible_rows: 3, test_rows: 0, moneyline: { samples: 0 } },
    datasetRows: sampleRows(3)
  });
  assert.equal(report.model_assessment.publish_allowed, false);
  assert.equal(report.gates.find(gate => gate.key === 'chronological_backtest').status, 'blocked');
  assert.equal(report.gates.find(gate => gate.key === 'market_evaluation').status, 'blocked');
});
