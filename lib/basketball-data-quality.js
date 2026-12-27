const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;
const percentage = (part, total) => total > 0 ? Number((part / total * 100).toFixed(1)) : 0;

function coverageStatus(available, total) {
  if (total <= 0 || available <= 0) return 'blocked';
  return available >= total ? 'passed' : 'partial';
}

/**
 * Summarise durable basketball data-quality evidence for model governance.
 * This report is descriptive only: it never marks a model trained, approved,
 * publishable, or profitable.
 */
export function buildBasketballDataQualityReport({ summary = {}, coverage = [], markets = [] } = {}) {
  const finished = number(summary.finished_games);
  const completeQuarters = number(summary.complete_quarter_games);
  const featureReady = number(summary.feature_ready_games);
  const missingQuarters = number(summary.games_missing_quarter_data);
  const missingHistory = number(summary.games_missing_team_history);
  const activeMarkets = number(summary.active_markets);
  const configuredMarkets = number(summary.markets_with_lines);
  const oddsSnapshots = number(summary.odds_snapshots);
  const oddsWithLines = number(summary.odds_with_lines);
  const pointsOverOddsSnapshots = markets.filter(row => row.market_code === 'points_over').reduce((total, row) => total + number(row.odds_snapshots), 0);
  const pointsOverOddsWithLines = markets.filter(row => row.market_code === 'points_over').reduce((total, row) => total + number(row.odds_with_lines), 0);
  const pointsOverSelections = markets
    .filter(row => row.market_code === 'points_over')
    .reduce((total, row) => total + number(row.active_markets), 0);
  const pointsOverSelectionsWithLines = markets
    .filter(row => row.market_code === 'points_over')
    .reduce((total, row) => total + number(row.markets_with_lines), 0);

  const gates = [
    {
      key: 'completed_fixture_history',
      status: finished > 0 ? 'available' : 'blocked',
      count: finished,
      detail: finished + ' completed fixtures have final full-game scores.'
    },
    {
      key: 'quarter_score_completeness',
      status: coverageStatus(completeQuarters, finished),
      count: completeQuarters,
      total: finished,
      coverage_pct: percentage(completeQuarters, finished),
      detail: completeQuarters + ' of ' + finished + ' completed fixtures have final Q1-Q4 scores.'
    },
    {
      key: 'prior_team_history',
      status: coverageStatus(featureReady, finished),
      count: featureReady,
      total: finished,
      coverage_pct: percentage(featureReady, finished),
      detail: featureReady + ' fixtures have at least three strictly earlier completed games for both teams; ' + missingHistory + ' do not.'
    },
    {
      key: 'points_over_market_catalogue',
      status: pointsOverSelections >= 21 ? 'available' : pointsOverSelections > 0 ? 'partial' : 'blocked',
      count: pointsOverSelections,
      expected: 21,
      detail: pointsOverSelections + ' of 21 expected points-over selections are configured.'
    },
    {
      key: 'historical_points_over_odds',
      status: pointsOverOddsWithLines > 0 ? 'available' : 'blocked',
      count: pointsOverOddsWithLines,
      total_snapshots: pointsOverOddsSnapshots,
      markets_with_lines: pointsOverSelectionsWithLines,
      detail: pointsOverOddsWithLines + ' points-over odds snapshots contain a usable line. Odds history is required for market-level evaluation.'
    }
  ];

  return {
    read_only: true,
    model_publication_allowed: false,
    status: gates.every(gate => gate.status === 'available' || gate.status === 'passed') ? 'complete' : 'partial',
    summary: {
      finished_games: finished,
      complete_quarter_games: completeQuarters,
      quarter_score_coverage_pct: percentage(completeQuarters, finished),
      feature_ready_games: featureReady,
      feature_history_coverage_pct: percentage(featureReady, finished),
      games_missing_quarter_data: missingQuarters,
      games_missing_team_history: missingHistory,
      active_markets: activeMarkets,
      markets_with_lines: configuredMarkets,
      odds_snapshots: oddsSnapshots,
      odds_snapshots_with_lines: oddsWithLines,
      points_over_odds_snapshots: pointsOverOddsSnapshots,
      points_over_odds_snapshots_with_lines: pointsOverOddsWithLines
    },
    gates,
    competition_seasons: coverage.map(row => ({
      competition: row.competition || 'Unknown',
      season: row.season || 'Unknown',
      finished_games: number(row.finished_games),
      complete_quarter_games: number(row.complete_quarter_games),
      feature_ready_games: number(row.feature_ready_games),
      games_missing_quarter_data: number(row.games_missing_quarter_data),
      games_missing_team_history: number(row.games_missing_team_history),
      quarter_score_coverage_pct: percentage(number(row.complete_quarter_games), number(row.finished_games)),
      feature_history_coverage_pct: percentage(number(row.feature_ready_games), number(row.finished_games))
    })),
    notes: [
      'Data coverage is not evidence of model accuracy or calibration.',
      'Model training and chronological evaluation remain separate gates.',
      'No model is registered, activated, or published by this report.'
    ]
  };
}
