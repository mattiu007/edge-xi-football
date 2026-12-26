const PERIODS = ['full_game', 'first_half', 'second_half', 'q1', 'q2', 'q3', 'q4'];
const SELECTIONS = ['home', 'away', 'combined'];

function scoreFor(row, period, selection) {
  const suffix = period === 'full_game' ? 'full_game' : period;
  const homeKey = `target_home_${suffix}`;
  const awayKey = `target_away_${suffix}`;
  const home = row[homeKey], away = row[awayKey];
  if (selection === 'home') return home == null ? null : Number(home);
  if (selection === 'away') return away == null ? null : Number(away);
  return home == null || away == null ? null : Number(home) + Number(away);
}

function isOverSelection(value) {
  const key = String(value ?? '').trim().toLowerCase();
  return key === 'over' || key === 'points_over' || key === 'total_over';
}

/**
 * Read-only settlement of historical points-over quotes.
 * Uses the latest pre-event quote per fixture/market/line/bookmaker and
 * treats an exact line match as a push. It does not infer probabilities.
 */
export function evaluateBasketballOverMarkets({ fixtures = [], snapshots = [] } = {}) {
  const fixtureById = new Map(fixtures.map(row => [String(row.fixture_id), row]));
  const marketKeys = new Set();
  for (const period of PERIODS) for (const selection of SELECTIONS) {
    marketKeys.add(`${period}:${selection}`);
  }

  const latest = new Map();
  let rejectedAfterStart = 0;
  let rejectedInvalid = 0;
  for (const quote of snapshots) {
    const fixture = fixtureById.get(String(quote.fixture_id));
    const period = String(quote.period_scope ?? '');
    const selection = String(quote.selection_scope ?? '');
    if (!fixture || !PERIODS.includes(period) || !SELECTIONS.includes(selection) ||
        !isOverSelection(quote.selection_key)) {
      rejectedInvalid++;
      continue;
    }
    const kickoff = Date.parse(fixture.scheduled_at);
    const captured = Date.parse(quote.captured_at);
    if (!Number.isFinite(kickoff) || !Number.isFinite(captured) || captured >= kickoff) {
      rejectedAfterStart++;
      continue;
    }
    const line = Number(quote.line);
    const odds = Number(quote.decimal_odds);
    const actual = scoreFor(fixture, period, selection);
    if (!Number.isFinite(line) || !Number.isFinite(odds) || odds <= 1 ||
        actual == null || !Number.isFinite(actual)) {
      rejectedInvalid++;
      continue;
    }
    const bookmaker = quote.bookmaker_id == null ? 'unknown' : String(quote.bookmaker_id);
    const key = [quote.fixture_id, quote.market_id, line, bookmaker].join(':');
    const previous = latest.get(key);
    if (!previous || captured > previous.capturedMs) {
      latest.set(key, {
        key: `${period}:${selection}`,
        actual,
        line,
        odds,
        capturedMs: captured
      });
    }
  }

  const results = {};
  for (const period of PERIODS) {
    for (const selection of SELECTIONS) {
      const key = `${period}:${selection}`;
      const quotes = [...latest.values()].filter(item => item.key === key);
      let wins = 0, losses = 0, pushes = 0, profitUnits = 0;
      let oddsTotal = 0;
      for (const quote of quotes) {
        oddsTotal += quote.odds;
        if (quote.actual > quote.line) {
          wins++;
          profitUnits += quote.odds - 1;
        } else if (quote.actual < quote.line) {
          losses++;
          profitUnits -= 1;
        } else {
          pushes++;
        }
      }
      const settled = wins + losses;
      results[key] = {
        period,
        selection,
        status: quotes.length ? 'evaluated' : 'no_quotes',
        quotes: quotes.length,
        wins,
        losses,
        pushes,
        win_rate: settled ? Number((wins / settled).toFixed(4)) : null,
        average_decimal_odds: quotes.length ? Number((oddsTotal / quotes.length).toFixed(3)) : null,
        profit_units: Number(profitUnits.toFixed(3)),
        roi_pct: quotes.length ? Number((profitUnits / quotes.length * 100).toFixed(2)) : null
      };
    }
  }

  const totalQuotes = [...latest.values()].length;
  return {
    read_only: true,
    status: totalQuotes ? 'evaluated' : 'insufficient_data',
    method: 'latest_pre_event_quote_per_fixture_market_line_bookmaker',
    quote_count: totalQuotes,
    rejected_after_start: rejectedAfterStart,
    rejected_invalid_or_unmatched: rejectedInvalid,
    markets: results,
    note: 'Over-only historical settlement. Exact line matches are pushes. ROI is flat one-unit staking on each recorded over quote; it is not a probability calibration or a guarantee of executable prices.'
  };
}

export const BASKETBALL_OVER_MARKET_KEYS = PERIODS.flatMap(period =>
  SELECTIONS.map(selection => `${period}:${selection}`)
);
