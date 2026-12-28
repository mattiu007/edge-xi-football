import test from 'node:test';
import assert from 'node:assert/strict';
import {
  poissonDistribution,
  footballScoreProbabilities,
  forecastFootballMatch,
  runFootballBacktest,
  buildFootballHistoryFeatures
} from '../lib/football-models.js';

test('Poisson distribution is normalized and non-negative', () => {
  const probabilities = poissonDistribution(1.7);
  assert.ok(probabilities.every(value => value >= 0 && value <= 1));
  assert.ok(Math.abs(probabilities.reduce((sum, value) => sum + value, 0) - 1) < 1e-10);
});

test('score probabilities are bounded and coherent', () => {
  const result = footballScoreProbabilities(1.5, 1.1);
  assert.ok(Math.abs(result.home_win + result.draw + result.away_win - 1) < 1e-10);
  for (const key of ['over_1_5','over_2_5','over_3_5','home_over_0_5','home_over_1_5','home_over_2_5','away_over_0_5','away_over_1_5','away_over_2_5','btts_yes']) assert.ok(result[key] >= 0 && result[key] <= 1);
});

test('forecast uses prior team and competition rates', () => {
  const result = forecastFootballMatch({
    home_prior_games: 5, away_prior_games: 5,
    home_prior_avg_for: 1.8, home_prior_avg_against: 0.9,
    away_prior_avg_for: 1.2, away_prior_avg_against: 1.6,
    competition_home_avg: 1.5, competition_away_avg: 1.1
  });
  assert.ok(result);
  assert.ok(result.expected_home_goals > result.expected_away_goals);
  assert.ok(result.home_win + result.draw + result.away_win > 0.999999);
});

test('forecast rejects missing prior averages instead of treating null as zero', () => {
  const result = forecastFootballMatch({
    home_prior_games: 5, away_prior_games: 5,
    home_prior_avg_for: null, home_prior_avg_against: 0.9,
    away_prior_avg_for: 1.2, away_prior_avg_against: 1.6,
    competition_home_avg: 1.5, competition_away_avg: 1.1
  });
  assert.equal(result, null);
});

test('competition scoring baselines carry across season-specific rows using prior results only', () => {
  const rows = [
    {fixture_id:1,scheduled_at:'2024-05-01T12:00:00.000Z',competition_id:100,competition_key:'api-football:39',home_team_id:1,away_team_id:2,home_score:2,away_score:1},
    {fixture_id:2,scheduled_at:'2025-08-01T12:00:00.000Z',competition_id:200,competition_key:'api-football:39',home_team_id:3,away_team_id:4,home_score:1,away_score:0}
  ];
  const featured = buildFootballHistoryFeatures(rows);
  assert.equal(featured[1].competition_prior_games, 1);
  assert.equal(featured[1].competition_home_avg, 2);
  assert.equal(featured[1].competition_away_avg, 1);
});

test('backtest is chronological and does not publish', () => {
  const rows = Array.from({ length: 180 }, (_, index) => ({
    scheduled_at: new Date(Date.UTC(2022, 0, 1 + index)).toISOString(),
    competition: 'Test League',
    home_prior_games: 5, away_prior_games: 5, competition_prior_games: 50,
    home_prior_avg_for: 1.7, home_prior_avg_against: 0.9,
    away_prior_avg_for: 1.0, away_prior_avg_against: 1.5,
    competition_home_avg: 1.5, competition_away_avg: 1.1,
    home_score: index % 3 === 0 ? 2 : 1,
    away_score: index % 3 === 1 ? 2 : 0
  }));
  const result = runFootballBacktest(rows);
  assert.equal(result.status, 'evaluated');
  assert.equal(result.train_rows, 144);
  assert.equal(result.test_rows, 36);
  assert.ok(result.validation_rows > 0);
  assert.ok([0,2,4,6,8,12,20,40,80].includes(result.selected_shrinkage));
  assert.equal(result.governance.publish_allowed, false);
  assert.equal(result.markets.probability_only, true);
  assert.equal(Object.hasOwn(result.markets, 'odds_snapshots'), false);
  assert.equal(result.metrics.calibration.home_win.samples, result.test_rows);
  assert.ok(result.metrics.calibration.home_win.expected_calibration_error >= 0);
  assert.equal(result.metrics.calibration.home_win.bins.reduce((sum, bin) => sum + bin.samples, 0), result.test_rows);
});

test('backtest blocks small samples', () => {
  const result = runFootballBacktest([]);
  assert.equal(result.status, 'insufficient_data');
  assert.equal(result.governance, undefined);
});


test('team and total goal-over probabilities are ordered and bounded', () => {
  const result = footballScoreProbabilities(1.6, 1.1);
  assert.ok(result.over_1_5 >= result.over_2_5);
  assert.ok(result.over_2_5 >= result.over_3_5);
  assert.ok(result.home_over_0_5 >= result.home_over_1_5);
  assert.ok(result.home_over_1_5 >= result.home_over_2_5);
  assert.ok(result.away_over_0_5 >= result.away_over_1_5);
  assert.ok(result.away_over_1_5 >= result.away_over_2_5);
  for (const key of ['over_1_5','over_2_5','over_3_5','home_over_0_5','home_over_1_5','home_over_2_5','away_over_0_5','away_over_1_5','away_over_2_5']) {
    assert.ok(result[key] >= 0 && result[key] <= 1, key);
  }
});

test('football history features use the last five earlier matches and exclude simultaneous kickoffs', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({
    fixture_id: i + 1,
    scheduled_at: new Date(Date.UTC(2025, 0, i < 2 ? 1 : i + 1)).toISOString(),
    competition_id: 1,
    home_team_id: 10,
    away_team_id: 99 + i,
    home_score: i + 1,
    away_score: 0
  }));
  const featured = buildFootballHistoryFeatures(rows);
  assert.equal(featured[0].home_prior_games, 0);
  assert.equal(featured[1].home_prior_games, 0, 'same-time match must not leak');
  const last = featured.at(-1);
  assert.equal(last.home_prior_games, 5);
  assert.equal(last.home_prior_avg_for, 4);
  assert.equal(last.competition_prior_games, 6);
});
