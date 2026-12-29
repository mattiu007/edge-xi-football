import { neon } from '@neondatabase/serverless';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });

  const connection = process.env.EDGE_XI_BASKETBALL_POSTGRES_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });

  try {
    const sql = neon(connection);
    const [coverage, statuses] = await Promise.all([
      sql`
        SELECT s.code AS sport, c.provider, c.season,
          count(DISTINCT c.id)::int AS competitions,
          count(DISTINCT c.id) FILTER (WHERE f.id IS NOT NULL)::int AS competitions_with_fixtures,
          count(f.id)::int AS fixtures,
          count(DISTINCT f.home_team_id)::int + count(DISTINCT f.away_team_id)::int AS team_appearances,
          min(f.scheduled_at) AS earliest_fixture,
          max(f.scheduled_at) AS latest_fixture
        FROM public.competitions c
        LEFT JOIN public.sports s ON s.id = c.sport_id
        LEFT JOIN public.fixtures f ON f.competition_id = c.id
        GROUP BY s.code, c.provider, c.season
        ORDER BY s.code, c.provider, c.season
      `,
      sql`
        SELECT s.code AS sport, f.provider, f.status, count(*)::int AS fixtures
        FROM public.fixtures f
        LEFT JOIN public.sports s ON s.id = f.sport_id
        GROUP BY s.code, f.provider, f.status
        ORDER BY s.code, f.provider, f.status
      `
    ]);

    const totals = coverage.reduce((a, r) => {
      a.competitions += Number(r.competitions || 0);
      a.competitions_with_fixtures += Number(r.competitions_with_fixtures || 0);
      a.fixtures += Number(r.fixtures || 0);
      return a;
    }, { competitions: 0, competitions_with_fixtures: 0, fixtures: 0 });

    return res.status(200).json({ ok: true, read_only: true, totals, coverage, statuses });
  } catch (error) {
    console.error('Edge XI data coverage query failed', error);
    return res.status(500).json({ ok: false, error: 'Could not load data coverage' });
  }
}
