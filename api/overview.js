import { neon } from '@neondatabase/serverless';

const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
export default async function handler(req, res) {
  Object.entries(headers).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });
  try {
    const sql = neon(connection);
    const [statsRows, fixtureRows, predictionRows, syncRows] = await Promise.all([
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
      sql`SELECT market_code, name, period_scope, selection_scope, is_active FROM public.markets ORDER BY sport_id, market_code`,
      sql`SELECT provider, resource, status, last_success_at, last_attempt_at FROM public.provider_sync_state ORDER BY last_attempt_at DESC LIMIT 8`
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
    return res.status(200).json({ ok: true, read_only: true, stats: statsRows[0], fixture_status: fixtureRows, markets: predictionRows, sync: syncRows, recent_fixtures: recent });
  } catch (error) {
    console.error('Edge XI overview query failed', error);
    return res.status(500).json({ ok: false, error: 'Database query failed' });
  }
}
