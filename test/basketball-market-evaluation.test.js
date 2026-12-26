import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateBasketballOverMarkets } from '../lib/basketball-market-evaluation.js';

const fixture = {
  fixture_id: 1,
  scheduled_at: '2025-01-01T20:00:00.000Z',
  target_home_full_game: 100,
  target_away_full_game: 90,
  target_home_first_half: 50,
  target_away_first_half: 44,
  target_home_second_half: 50,
  target_away_second_half: 46,
  target_home_q1: 25, target_away_q1: 20,
  target_home_q2: 25, target_away_q2: 24,
  target_home_q3: 24, target_away_q3: 23,
  target_home_q4: 26, target_away_q4: 23
};

function quote(overrides = {}) {
  return {
    fixture_id: 1, market_id: 1, period_scope: 'full_game',
    selection_scope: 'home', selection_key: 'over', line: 99.5,
    decimal_odds: 1.9, bookmaker_id: 1,
    captured_at: '2025-01-01T19:00:00.000Z',
    ...overrides
  };
}

test('settles home, away and combined overs across all seven periods', () => {
  const report = evaluateBasketballOverMarkets({ fixtures: [fixture], snapshots: [
    quote(),
    quote({ market_id: 2, selection_scope: 'away', line: 90.5 }),
    quote({ market_id: 3, selection_scope: 'combined', line: 189.5 }),
    quote({ market_id: 4, period_scope: 'second_half', selection_scope: 'home', line: 49.5 })
  ] });
  assert.equal(report.status, 'evaluated');
  assert.equal(report.markets['full_game:home'].wins, 1);
  assert.equal(report.markets['full_game:away'].losses, 1);
  assert.equal(report.markets['full_game:combined'].wins, 1);
  assert.equal(report.markets['second_half:home'].wins, 1);
  assert.equal(Object.keys(report.markets).length, 21);
});

test('uses latest pre-event quote and rejects post-tip snapshots', () => {
  const report = evaluateBasketballOverMarkets({ fixtures: [fixture], snapshots: [
    quote({ decimal_odds: 1.8 }),
    quote({ decimal_odds: 2.1, line: 101.5, captured_at: '2025-01-01T19:30:00.000Z' }),
    quote({ decimal_odds: 4.0, captured_at: '2025-01-01T20:01:00.000Z' })
  ] });
  assert.equal(report.quote_count, 1);
  assert.equal(report.markets['full_game:home'].average_decimal_odds, 2.1);\n  assert.equal(report.markets['full_game:home'].losses, 1);
  assert.equal(report.rejected_after_start, 1);
});

test('settles exact-line outcomes as pushes and reports no data honestly', () => {
  const pushed = evaluateBasketballOverMarkets({ fixtures: [fixture], snapshots: [quote({ line: 100 })] });
  assert.equal(pushed.markets['full_game:home'].pushes, 1);
  assert.equal(pushed.markets['full_game:home'].profit_units, 0);
  const empty = evaluateBasketballOverMarkets({ fixtures: [fixture], snapshots: [] });
  assert.equal(empty.status, 'insufficient_data');
  assert.equal(empty.quote_count, 0);
});
