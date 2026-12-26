import { neon } from '@neondatabase/serverless';

const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
export default async function handler(req, res) {
  Object.entries(headers).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });
  try {
    const sql = neon(connection);
    const [statsRows, fixtureRows, predictionRows, syncRows, sportRows, basketballSummaryRows, basketballPeriodRows, basketballCompetitionRows, basketballTeamRows, basketballMarketStatsRows] = await Promise.all([
      sql`SELECT
        (SELECT count(*)::int FROM public.sports) AS sports,
        (SELECT count(*)::int FROM public.competitions) AS competitions,
        (SELECT count(*)::int FROM public.teams) AS teams,
        (SELECT count(*)::int FROM public.fixtures) AS fixtures,
        (SELECT count(*)::int FROM public.predictions WHERE published_at IS NOT NULL) AS published_predictions,
        (SELECT count(*)::int FROM public.odds_snapshots) AS odds_snapshots,
        (SELECT count(*)::int FROM public.model_versions) AS model_versions,
        (SELECT count(*)::int FROM public.prediction_results) AS settled_predictions`,
      sql`SELECT status, count(*)::int AS count FROM public.fixtures GROUP BY status ORDER BY status`,
      sql`SELECT m.id, m.market_code, m.name, m.period_scope, m.selection_scope, m.is_active, s.code AS sport FROM public.markets m JOIN public.sports s ON s.id = m.sport_id ORDER BY s.code, m.period_scope, m.selection_scope, m.name`,
      sql`SELECT provider, resource, status, last_success_at, last_attempt_at FROM public.provider_sync_state ORDER BY last_attempt_at DESC LIMIT 8`,
      sql`SELECT code AS sport,
        (SELECT count(*)::int FROM public.competitions c WHERE c.sport_id=s.id) AS competitions,
        (SELECT count(*)::int FROM public.teams t WHERE t.sport_id=s.id) AS teams,
        (SELECT count(*)::int FROM public.fixtures f WHERE f.sport_id=s.id) AS fixtures,
        (SELECT count(*)::int FROM public.predictions p JOIN public.fixtures f ON f.id=p.fixture_id WHERE f.sport_id=s.id AND p.published_at IS NOT NULL) AS published_predictions
        FROM public.sports s ORDER BY code`,
      sql`SELECT count(*)::int AS period_scores, count(*) FILTER (WHERE p.is_final)::int AS completed_period_scores, count(DISTINCT p.fixture_id)::int AS fixtures_with_period_scores, count(*) FILTER (WHERE p.period_type='quarter')::int AS quarter_scores, count(*) FILTER (WHERE p.period_type='half')::int AS half_scores FROM public.fixture_period_scores p JOIN public.fixtures f ON f.id=p.fixture_id WHERE f.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1) AND f.provider='sportapi'`,
      sql`WITH period_rows AS (
        SELECT f.id AS fixture_id,p.period_type,p.period_number,p.home_score,p.away_score,p.is_final
        FROM public.fixture_period_scores p JOIN public.fixtures f ON f.id=p.fixture_id
        WHERE f.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1) AND f.provider='sportapi'
      ), second_half AS (
        SELECT fixture_id,'half'::text AS period_type,2::smallint AS period_number,
          sum(home_score) AS home_score,sum(away_score) AS away_score,
          bool_and(is_final) AS is_final
        FROM period_rows WHERE period_type='quarter' AND period_number IN (3,4)
        GROUP BY fixture_id HAVING count(*)=2
      ), all_periods AS (
        SELECT period_type,period_number,home_score,away_score,is_final FROM period_rows
        UNION ALL SELECT period_type,period_number,home_score,away_score,is_final FROM second_half
      )
      SELECT period_type,period_number,count(*)::int AS score_rows,count(*) FILTER (WHERE is_final)::int AS completed_rows,
        round(avg(home_score+away_score)::numeric,1) AS avg_combined_points,
        round(avg(home_score)::numeric,1) AS avg_home_points,
        round(avg(away_score)::numeric,1) AS avg_away_points
      FROM all_periods GROUP BY period_type,period_number
      ORDER BY CASE period_type WHEN 'half' THEN 0 ELSE 1 END,period_number`,

      sql`SELECT c.name AS competition,c.country,c.season,count(DISTINCT f.id)::int AS fixtures,count(DISTINCT f.id) FILTER (WHERE f.status='finished')::int AS finished_fixtures,count(DISTINCT p.fixture_id)::int AS fixtures_with_period_scores,count(p.id)::int AS period_scores FROM public.competitions c JOIN public.sports s ON s.id=c.sport_id LEFT JOIN public.fixtures f ON f.competition_id=c.id LEFT JOIN public.fixture_period_scores p ON p.fixture_id=f.id WHERE s.code='basketball' AND c.provider='sportapi' GROUP BY c.name,c.country,c.season ORDER BY c.season DESC,c.name`,
      sql`WITH scored AS (SELECT f.id AS fixture_id,h.name AS team_name,p.period_type,p.home_score AS points_for,p.away_score AS points_against,p.is_final FROM public.fixture_period_scores p JOIN public.fixtures f ON f.id=p.fixture_id JOIN public.teams h ON h.id=f.home_team_id WHERE f.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1) AND f.provider='sportapi' UNION ALL SELECT f.id,a.name,p.period_type,p.away_score,p.home_score,p.is_final FROM public.fixture_period_scores p JOIN public.fixtures f ON f.id=p.fixture_id JOIN public.teams a ON a.id=f.away_team_id WHERE f.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1) AND f.provider='sportapi') SELECT team_name,count(DISTINCT fixture_id)::int AS games,count(*)::int AS completed_quarters,round(avg(points_for)::numeric,1) AS avg_points_for,round(avg(points_against)::numeric,1) AS avg_points_against,round(avg(points_for+points_against)::numeric,1) AS avg_total_points FROM scored WHERE period_type='quarter' AND is_final=true GROUP BY team_name HAVING count(*)>=4 ORDER BY avg_points_for DESC,completed_quarters DESC LIMIT 10`
      ,sql`SELECT m.id AS market_id,m.market_code,m.period_scope,m.selection_scope,
        count(DISTINCT p.id)::int AS predictions,
        count(DISTINCT pr.id)::int AS settled,
        count(DISTINCT p.id) FILTER (WHERE pr.outcome='win')::int AS wins,
        count(DISTINCT p.id) FILTER (WHERE pr.outcome='loss')::int AS losses,
        count(DISTINCT p.id) FILTER (WHERE pr.outcome='push')::int AS pushes,
        count(DISTINCT p.id) FILTER (WHERE pr.outcome='void')::int AS voids,
        round(coalesce(sum(pr.profit_units),0)::numeric,2) AS profit_units
      FROM public.markets m JOIN public.sports s ON s.id=m.sport_id
      LEFT JOIN public.predictions p ON p.market_id=m.id
      LEFT JOIN public.prediction_results pr ON pr.prediction_id=p.id
      WHERE s.code='basketball' AND m.is_active=true
      GROUP BY m.id,m.market_code,m.period_scope,m.selection_scope
      ORDER BY m.market_code,m.period_scope,m.selection_scope`
    ]);
    const recent = await sql`
      SELECT f.id, f.scheduled_at, f.status, f.home_score, f.away_score,
             h.name AS home_team, a.name AS away_team, c.name AS competition,
             c.country, f.provider, s.code AS sport
      FROM public.fixtures f
      LEFT JOIN public.teams h ON h.id = f.home_team_id
      LEFT JOIN public.teams a ON a.id = f.away_team_id
      LEFT JOIN public.competitions c ON c.id = f.competition_id
      LEFT JOIN public.sports s ON s.id = f.sport_id
      ORDER BY f.scheduled_at DESC LIMIT 12`;
    return res.status(200).json({ ok: true, read_only: true, stats: statsRows[0], fixture_status: fixtureRows, markets: predictionRows, sync: syncRows, sport_stats: sportRows, recent_fixtures: recent, basketball_analytics: { summary: basketballSummaryRows[0], periods: basketballPeriodRows, competitions: basketballCompetitionRows, teams: basketballTeamRows, market_stats: basketballMarketStatsRows } });
  } catch (error) {
    console.error('Edge XI overview query failed', error);
    return res.status(500).json({ ok: false, error: 'Database query failed' });
  }
}
