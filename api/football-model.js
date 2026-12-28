import { neon } from '@neondatabase/serverless';
import { runFootballBacktest } from '../lib/football-models.js';

const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };

export default async function handler(req, res) {
  Object.entries(headers).forEach(([key, value]) => res.setHeader(key, value));
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });

  try {
    const sql = neon(connection);
    const rows = await sql`
      WITH finished AS (
        SELECT f.id, f.sport_id, f.competition_id, f.scheduled_at, f.home_team_id, f.away_team_id,
          f.home_score::numeric AS home_score, f.away_score::numeric AS away_score,
          c.name AS competition, c.season
        FROM public.fixtures f
        JOIN public.sports s ON s.id=f.sport_id
        JOIN public.competitions c ON c.id=f.competition_id
        WHERE s.code='football' AND f.status='finished'
          AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
      ),
      team_events AS (
        SELECT home_team_id AS team_id,scheduled_at,home_score AS goals_for,away_score AS goals_against FROM finished
        UNION ALL
        SELECT away_team_id AS team_id,scheduled_at,away_score AS goals_for,home_score AS goals_against FROM finished
      ),
      team_time AS (
        SELECT team_id,scheduled_at,count(*)::int AS games,
          sum(goals_for)::numeric AS goals_for,sum(goals_against)::numeric AS goals_against
        FROM team_events GROUP BY team_id,scheduled_at
      ),
      team_roll AS (
        SELECT team_id,scheduled_at,
          coalesce(sum(games) OVER w,0)::int AS prior_games,
          sum(goals_for) OVER w / nullif(sum(games) OVER w,0) AS avg_for,
          sum(goals_against) OVER w / nullif(sum(games) OVER w,0) AS avg_against
        FROM team_time
        WINDOW w AS (PARTITION BY team_id ORDER BY scheduled_at ROWS BETWEEN 5 PRECEDING AND 1 PRECEDING)
      ),
      competition_time AS (
        SELECT competition_id,scheduled_at,count(*)::int AS games,
          sum(home_score)::numeric AS home_goals,sum(away_score)::numeric AS away_goals
        FROM finished GROUP BY competition_id,scheduled_at
      ),
      competition_roll AS (
        SELECT competition_id,scheduled_at,
          coalesce(sum(games) OVER w,0)::int AS prior_games,
          sum(home_goals) OVER w / nullif(sum(games) OVER w,0) AS avg_home,
          sum(away_goals) OVER w / nullif(sum(games) OVER w,0) AS avg_away
        FROM competition_time
        WINDOW w AS (PARTITION BY competition_id ORDER BY scheduled_at ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
      )
      SELECT f.id AS fixture_id,f.scheduled_at,f.competition,f.season,
        f.home_score,f.away_score,
        coalesce(hr.prior_games,0)::int AS home_prior_games,
        coalesce(ar.prior_games,0)::int AS away_prior_games,
        coalesce(cr.prior_games,0)::int AS competition_prior_games,
        hr.avg_for AS home_prior_avg_for,hr.avg_against AS home_prior_avg_against,
        ar.avg_for AS away_prior_avg_for,ar.avg_against AS away_prior_avg_against,
        cr.avg_home AS competition_home_avg,cr.avg_away AS competition_away_avg
      FROM finished f
      LEFT JOIN team_roll hr ON hr.team_id=f.home_team_id AND hr.scheduled_at=f.scheduled_at
      LEFT JOIN team_roll ar ON ar.team_id=f.away_team_id AND ar.scheduled_at=f.scheduled_at
      LEFT JOIN competition_roll cr ON cr.competition_id=f.competition_id AND cr.scheduled_at=f.scheduled_at
      ORDER BY f.scheduled_at ASC,f.id ASC
    `;
    const evaluation = runFootballBacktest(rows);
    const sourceRows = await sql`
      SELECT f.provider,count(*)::int AS fixtures,
        count(*) FILTER(WHERE f.home_score IS NOT NULL AND f.away_score IS NOT NULL)::int AS scored_fixtures,
        min(f.scheduled_at) AS first_fixture,max(f.scheduled_at) AS latest_fixture
      FROM public.fixtures f JOIN public.sports s ON s.id=f.sport_id
      WHERE s.code='football' GROUP BY f.provider ORDER BY f.provider
    `;
    const competitionCount = new Set(rows.map(row => row.competition)).size;
    return res.status(200).json({
      ok: true, read_only: true, source: 'preview_database',
      summary: {
        finished_fixtures: rows.length,
        eligible_fixtures: evaluation.eligible_rows || 0,
        competitions: competitionCount,
        providers: sourceRows
      },
      evaluation,
      model: {
        name: 'Edge XI Football Poisson Baseline',
        version: '0.1.0-research',
        features: ['last five completed matches for each team','competition scoring rates before kickoff'],
        targets: ['1X2','Over 2.5 goals','Both teams to score'],
        temporal_rule: 'Only strictly earlier kickoff times contribute to team and competition features.',
        lifecycle: 'research',
        publish_allowed: false
      },
      constraints: {
        database_writes: 0,
        provider_requests: 0,
        odds_used: 0,
        roi_available: false,
        note: 'This is a research backtest, not a betting recommendation or published model.'
      }
    });
  } catch (error) {
    console.error('Edge XI football model evaluation failed', error);
    return res.status(500).json({ ok: false, error: 'Could not run football model evaluation' });
  }
}
