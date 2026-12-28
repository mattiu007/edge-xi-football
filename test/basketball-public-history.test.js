import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateNbaPlayByPlay, validateNbaSeasonHistory } from '../lib/basketball-public-history.js';

function row(period, order, home, away, extra = {}) {
  return {
    game_id: 123, season: 2025, game_date: '2025-01-01',
    game_date_time: '2025-01-02T00:30:00Z',
    period_number: period, order_index: order,
    home_score: home, away_score: away,
    home_team_id: 1, home_team_name: 'Home', home_team_abbrev: 'HOM',
    away_team_id: 2, away_team_name: 'Away', away_team_abbrev: 'AWY',
    score_source: 'rebuilt', season_type: 2, ...extra
  };
}

test('reconstructs regulation quarter points from cumulative period-end scores', () => {
  const fixtures = aggregateNbaPlayByPlay([
    row(1, 10, 25, 20), row(2, 20, 50, 42),
    row(3, 30, 75, 61), row(4, 40, 100, 90)
  ], 2025);
  assert.equal(fixtures.length, 1);
  assert.deepEqual(fixtures[0].quarters, [[25,20],[25,22],[25,19],[25,29]]);
  assert.equal(fixtures[0].home_score, 100);
  assert.equal(fixtures[0].away_score, 90);
  assert.equal(validateNbaSeasonHistory({season:2025,fixtures}).ok, true);
});

test('keeps overtime in full-game score but not in regulation quarter totals', () => {
  const fixtures = aggregateNbaPlayByPlay([
    row(1, 10, 20, 18), row(2, 20, 40, 38),
    row(3, 30, 60, 58), row(4, 40, 80, 78),
    row(5, 50, 92, 90)
  ], 2025);
  assert.equal(fixtures[0].home_score, 92);
  assert.equal(fixtures[0].away_score, 90);
  assert.deepEqual(fixtures[0].quarters, [[20,18],[20,20],[20,20],[20,20]]);
});

test('rejects ESPN-native score streams and missing regulation periods', () => {
  const espn = aggregateNbaPlayByPlay([
    row(1, 10, 25, 20, {score_source:'espn'}), row(2, 20, 50, 42, {score_source:'espn'}),
    row(3, 30, 75, 61, {score_source:'espn'}), row(4, 40, 100, 90, {score_source:'espn'})
  ], 2025);
  const incomplete = aggregateNbaPlayByPlay([
    row(1, 10, 25, 20), row(2, 20, 50, 42), row(4, 40, 100, 90)
  ], 2025);
  assert.equal(espn.length, 0);
  assert.equal(incomplete.length, 0);
});

test('uses the final ordered row within each period and rejects score regressions', () => {
  const fixtures = aggregateNbaPlayByPlay([
    row(1, 10, 25, 20), row(1, 11, 26, 20),
    row(2, 20, 50, 42), row(3, 30, 75, 61), row(4, 40, 100, 90)
  ], 2025);
  assert.equal(fixtures[0].quarters[0][0], 26);
  const bad = aggregateNbaPlayByPlay([
    row(1, 10, 25, 20), row(2, 20, 24, 42),
    row(3, 30, 75, 61), row(4, 40, 100, 90)
  ], 2025);
  assert.equal(bad.length, 0);
});

test('excludes preseason, All-Star and international NBA games', () => {
  for (const season_type of [1,3,9]) {
    const fixtures = aggregateNbaPlayByPlay([
      row(1,10,25,20,{season_type}), row(2,20,50,42,{season_type}),
      row(3,30,75,61,{season_type}), row(4,40,100,90,{season_type})
    ],2025);
    assert.equal(fixtures.length,0);
  }
  const regular = aggregateNbaPlayByPlay([
    row(1,10,25,20), row(2,20,50,42), row(3,30,75,61), row(4,40,100,90)
  ],2025);
  assert.equal(regular[0].season_type,2);
});

test('retains games split across Parquet row chunks before finalizing', () => {
  const accumulator = new Map();
  aggregateNbaPlayByPlay([
    row(1,10,25,20), row(2,20,50,42)
  ], 2025, accumulator, false);
  assert.equal(accumulator.size, 1);
  const fixtures = aggregateNbaPlayByPlay([
    row(3,30,75,61), row(4,40,100,90)
  ], 2025, accumulator, false);
  assert.equal(fixtures.size, 1);
  const finalized = aggregateNbaPlayByPlay([], 2025, accumulator, true);
  assert.equal(finalized.length, 1);
  assert.deepEqual(finalized[0].quarters, [[25,20],[25,22],[25,19],[25,29]]);
});
