import { neon } from '@neondatabase/serverless';
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query?.limit || '50', 10) || 50));
  try {
    const sql = neon(connection);
    const rows = await sql`
      SELECT p.id, p.selection_key, p.line, p.probability, p.decimal_odds,
        p.implied_probability, p.estimated_edge, p.classification, p.status,
        p.generated_at, p.published_at, m.market_code, m.name AS market_name,
        f.scheduled_at, f.status AS fixture_status,
        h.name AS home_team, a.name AS away_team, c.name AS competition,
        mv.model_name, mv.version AS model_version
      FROM public.predictions p
      JOIN public.fixtures f ON f.id=p.fixture_id
      LEFT JOIN public.teams h ON h.id=f.home_team_id
      LEFT JOIN public.teams a ON a.id=f.away_team_id
      LEFT JOIN public.competitions c ON c.id=f.competition_id
      LEFT JOIN public.markets m ON m.id=p.market_id
      LEFT JOIN public.model_versions mv ON mv.id=p.model_version_id
      WHERE p.published_at IS NOT NULL
      ORDER BY p.published_at DESC LIMIT ${limit}`;
    return res.status(200).json({ ok: true, read_only: true, predictions: rows });
  } catch (error) {
    console.error('Edge XI predictions query failed', error);
    return res.status(500).json({ ok: false, error: 'Could not load published predictions' });
  }
}
