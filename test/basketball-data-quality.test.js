import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBasketballDataQualityReport } from '../lib/basketball-data-quality.js';

test('reports complete historical data coverage without approving publication', () => {
  const report = buildBasketballDataQualityReport({
    summary: {
      finished_games: 50, complete_quarter_games: 50, feature_ready_games: 50,
      games_missing_quarter_data: 0, games_missing_team_history: 0,
      active_markets: 22
    },
    markets: [{ market_code: 'points_over', active_markets: 21 }]
  });
  assert.equal(report.status, 'complete');
  assert.equal(report.gates.find(x => x.key === 'quarter_score_completeness').status, 'passed');
  assert.equal(report.gates.find(x => x.key === 'points_over_market_catalogue').status, 'available');
  assert.equal(report.model_publication_allowed, false);
  assert.equal(report.summary.feature_history_coverage_pct, 100);
});

test('keeps incomplete quarter history and missing team history visible as blockers', () => {
  const report = buildBasketballDataQualityReport({
    summary: {
      finished_games: 20, complete_quarter_games: 12, feature_ready_games: 5,
      games_missing_quarter_data: 8, games_missing_team_history: 15,
      active_markets: 6
    },
    markets: [{ market_code: 'points_over', active_markets: 6 }]
  });
  assert.equal(report.status, 'partial');
  assert.equal(report.gates.find(x => x.key === 'quarter_score_completeness').status, 'partial');
  assert.equal(report.gates.some(x => x.key === 'historical_points_over_odds'), false);
  assert.equal(report.model_publication_allowed, false);
});

test('handles an empty Preview database without inventing coverage', () => {
  const report = buildBasketballDataQualityReport();
  assert.equal(report.status, 'partial');
  assert.equal(report.summary.finished_games, 0);
  assert.equal(report.summary.quarter_score_coverage_pct, 0);
  assert.ok(report.gates.every(gate => gate.status === 'blocked'));
});

test('market catalogue coverage is independent of bookmaker odds', () => {
  const report = buildBasketballDataQualityReport({
    summary: { finished_games: 40, complete_quarter_games: 40, feature_ready_games: 38,
      active_markets: 23 },
    markets: [
      { market_code: 'moneyline', active_markets: 2 },
      { market_code: 'points_over', active_markets: 21 }
    ]
  });
  assert.equal(report.gates.find(x => x.key === 'points_over_market_catalogue').status, 'available');
  assert.equal(report.summary.points_over_selections, 21);
  assert.equal(report.gates.some(x => x.key === 'historical_points_over_odds'), false);
});
