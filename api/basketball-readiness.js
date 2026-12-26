import { neon } from '@neondatabase/serverless';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });

  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });

  try {
    const sql = neon(connection);
    const [summaryRows, coverageRows, marketRows] = await Promise.all([
      sql`
        WITH periods AS (
          SELECT fixture_id,
            count(*) FILTER (WHERE period_type='quarter' AND period_number BETWEEN 1 AND 4)::int AS quarter_rows,
            count(*) FILTER (WHERE period_type='quarter' AND period_number BETWEEN 1 AND 4 AND is_final)::int AS completed_quarters
          FROM public.fixture_period_scores
          GROUP BY fixture_id
        ),
        team_games AS (
          SELECT f.home_team_id AS team_id, f.scheduled_at
          FROM public.fixtures f
          JOIN public.sports s ON s.id=f.sport_id
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished'
            AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
          UNION ALL
          SELECT f.away_team_id, f.scheduled_at
          FROM public.fixtures f
          JOIN public.sports s ON s.id=f.sport_id
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished'
            AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
        ),
        team_time AS (
          SELECT team_id, scheduled_at, count(*)::int AS games_at_time
          FROM team_games GROUP BY team_id, scheduled_at
        ),
        prior AS (
          SELECT team_id, scheduled_at,
            coalesce(sum(games_at_time) OVER (
              PARTITION BY team_id ORDER BY scheduled_at
              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
            ),0)::int AS prior_games
          FROM team_time
        ),
        targets AS (
          SELECT f.id, f.competition_id, coalesce(f.season,c.season,'Unknown') AS season,
            f.scheduled_at, p.quarter_rows, p.completed_quarters,
            coalesce(h.prior_games,0) AS home_prior,
            coalesce(a.prior_games,0) AS away_prior
          FROM public.fixtures f
          JOIN public.sports s ON s.id=f.sport_id
          LEFT JOIN public.competitions c ON c.id=f.competition_id
          LEFT JOIN periods p ON p.fixture_id=f.id
          LEFT JOIN prior h ON h.team_id=f.home_team_id AND h.scheduled_at=f.scheduled_at
          LEFT JOIN prior a ON a.team_id=f.away_team_id AND a.scheduled_at=f.scheduled_at
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished'
            AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
        )
        SELECT count(*)::int AS finished_games,
          count(*) FILTER (WHERE quarter_rows=4 AND completed_quarters=4)::int AS complete_quarter_games,
          count(*) FILTER (WHERE home_prior>=3 AND away_prior>=3)::int AS feature_ready_games,
          count(*) FILTER (WHERE quarter_rows IS NULL OR completed_quarters<4)::int AS games_missing_quarter_data,
          count(*) FILTER (WHERE home_prior<3 OR away_prior<3)::int AS games_missing_team_history,
          count(DISTINCT competition_id)::int AS competitions_with_finished_games,
          max(scheduled_at) AS latest_finished
        FROM targets
      `,
      sql`
        WITH periods AS (
          SELECT fixture_id,
            count(*) FILTER (WHERE period_type='quarter' AND period_number BETWEEN 1 AND 4)::int AS quarter_rows,
            count(*) FILTER (WHERE period_type='quarter' AND period_number BETWEEN 1 AND 4 AND is_final)::int AS completed_quarters
          FROM public.fixture_period_scores GROUP BY fixture_id
        ),
        team_games AS (
          SELECT f.home_team_id AS team_id,f.scheduled_at
          FROM public.fixtures f JOIN public.sports s ON s.id=f.sport_id
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished' AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
          UNION ALL
          SELECT f.away_team_id,f.scheduled_at
          FROM public.fixtures f JOIN public.sports s ON s.id=f.sport_id
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished' AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
        ),
        team_time AS (
          SELECT team_id,scheduled_at,count(*)::int AS games_at_time FROM team_games GROUP BY team_id,scheduled_at
        ),
        prior AS (
          SELECT team_id,scheduled_at,coalesce(sum(games_at_time) OVER (
            PARTITION BY team_id ORDER BY scheduled_at ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ),0)::int AS prior_games FROM team_time
        ),
        targets AS (
          SELECT f.id,f.competition_id,coalesce(f.season,c.season,'Unknown') AS season,
            f.scheduled_at,p.quarter_rows,p.completed_quarters,
            coalesce(h.prior_games,0) AS home_prior,coalesce(a.prior_games,0) AS away_prior
          FROM public.fixtures f JOIN public.sports s ON s.id=f.sport_id
          LEFT JOIN public.competitions c ON c.id=f.competition_id
          LEFT JOIN periods p ON p.fixture_id=f.id
          LEFT JOIN prior h ON h.team_id=f.home_team_id AND h.scheduled_at=f.scheduled_at
          LEFT JOIN prior a ON a.team_id=f.away_team_id AND a.scheduled_at=f.scheduled_at
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished'
            AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
        )
        SELECT c.name AS competition,t.season,
          count(*)::int AS finished_games,
          count(*) FILTER (WHERE t.quarter_rows=4 AND t.completed_quarters=4)::int AS complete_quarter_games,
          count(*) FILTER (WHERE t.home_prior>=3 AND t.away_prior>=3)::int AS feature_ready_games,
          count(*) FILTER (WHERE t.quarter_rows IS NULL OR t.completed_quarters<4)::int AS games_missing_quarter_data,
          count(*) FILTER (WHERE t.home_prior<3 OR t.away_prior<3)::int AS games_missing_team_history,
          min(t.scheduled_at) AS first_finished,max(t.scheduled_at) AS latest_finished
        FROM targets t LEFT JOIN public.competitions c ON c.id=t.competition_id
        GROUP BY c.name,t.season ORDER BY t.season DESC,c.name
      `,
      sql`
        SELECT m.market_code,m.period_scope,m.selection_scope,
          count(*)::int AS active_markets,
          count(*) FILTER (WHERE m.line IS NOT NULL)::int AS markets_with_lines,
          count(DISTINCT o.id)::int AS odds_snapshots,
          count(DISTINCT o.id) FILTER (WHERE o.line IS NOT NULL)::int AS odds_with_lines
        FROM public.markets m
        JOIN public.sports s ON s.id=m.sport_id
        LEFT JOIN public.odds_snapshots o ON o.market_id=m.id
        WHERE s.code='basketball' AND m.is_active=true
        GROUP BY m.market_code,m.period_scope,m.selection_scope
        ORDER BY m.market_code,m.period_scope,m.selection_scope
      `
    ]);

    const summary = summaryRows[0] || {};
    const markets = marketRows.reduce((acc, row) => {
      acc.active_markets += Number(row.active_markets || 0);
      acc.markets_with_lines += Number(row.markets_with_lines || 0);
      acc.odds_snapshots += Number(row.odds_snapshots || 0);
      acc.odds_with_lines += Number(row.odds_with_lines || 0);
      return acc;
    }, { active_markets: 0, markets_with_lines: 0, odds_snapshots: 0, odds_with_lines: 0 });

    return res.status(200).json({
      ok: true,
      read_only: true,
      source: 'preview_database',
      summary: { ...summary, ...markets },
      coverage: coverageRows,
      markets: marketRows,
      rules: {
        minimum_prior_games_per_team: 3,
        quarter_score_requirement: 'Q1-Q4 all present and final',
        history_order: 'Only strictly earlier completed fixtures count; same-time fixtures are excluded.',
        provider_requests: 0,
        database_writes: 0
      }
    });
  } catch (error) {
    console.error('Edge XI basketball readiness query failed', error);
    return res.status(500).json({ ok: false, error: 'Could not load basketball readiness diagnostics' });
  }
}
