import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBasketballDataQualityReport } from '../lib/basketball-data-quality.js';

test('reports complete historical data coverage without approving publication', () => {
  const report = buildBasketballDataQualityReport({
    summary: {
      finished_games: 50, complete_quarter_games: 50, feature_ready_games: 50,
      games_missing_quarter_data: 0, games_missing_team_history: 0,
      active_markets: 22, markets_with_lines: 21, odds_snapshots: 300, odds_with_lines: 280
    },
    markets: [{ market_code: 'points_over', active_markets: 21, markets_with_lines: 21, odds_snapshots: 300, odds_with_lines: 280 }]
  });
  assert.equal(report.status, 'complete');
  assert.equal(report.gates.find(x => x.key === 'quarter_score_completeness').status, 'passed');
  assert.equal(report.gates.find(x => x.key === 'points_over_market_catalogue').status, 'available');
  assert.equal(report.model_publication_allowed, false);
  assert.equal(report.summary.feature_history_coverage_pct, 100);
});

test('keeps incomplete quarter history and missing odds visible as separate blockers', () => {
  const report = buildBasketballDataQualityReport({
    summary: {
      finished_games: 20, complete_quarter_games: 12, feature_ready_games: 5,
      games_missing_quarter_data: 8, games_missing_team_history: 15,
      active_markets: 6, markets_with_lines: 2, odds_snapshots: 0, odds_with_lines: 0
    },
    markets: [{ market_code: 'points_over', active_markets: 6, markets_with_lines: 2 }]
  });
  assert.equal(report.status, 'partial');
  assert.equal(report.gates.find(x => x.key === 'quarter_score_completeness').status, 'partial');
  assert.equal(report.gates.find(x => x.key === 'historical_points_over_odds').status, 'blocked');
  assert.equal(report.model_publication_allowed, false);
});

test('handles an empty Preview database without inventing coverage', () => {
  const report = buildBasketballDataQualityReport();
  assert.equal(report.status, 'partial');
  assert.equal(report.summary.finished_games, 0);
  assert.equal(report.summary.quarter_score_coverage_pct, 0);
  assert.ok(report.gates.every(gate => gate.status === 'blocked'));
});

test('does not mistake moneyline odds for points-over odds coverage', () => {
  const report = buildBasketballDataQualityReport({
    summary: { finished_games: 40, complete_quarter_games: 40, feature_ready_games: 38,
      active_markets: 23, markets_with_lines: 23, odds_snapshots: 500, odds_with_lines: 500 },
    markets: [
      { market_code: 'moneyline', active_markets: 2, markets_with_lines: 2, odds_snapshots: 500, odds_with_lines: 500 },
      { market_code: 'points_over', active_markets: 21, markets_with_lines: 21, odds_snapshots: 0, odds_with_lines: 0 }
    ]
  });
  assert.equal(report.gates.find(x => x.key === 'historical_points_over_odds').status, 'blocked');
  assert.equal(report.summary.points_over_odds_snapshots, 0);
});
