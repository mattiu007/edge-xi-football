import { neon } from '@neondatabase/serverless';
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query?.limit || '30', 10) || 30));
  const offset = Math.max(0, Number.parseInt(req.query?.offset || '0', 10) || 0);
  const status = typeof req.query?.status === 'string' ? req.query.status.slice(0, 24) : '';
  const sport = typeof req.query?.sport === 'string' ? req.query.sport.slice(0, 16) : '';
  try {
    const sql = neon(connection);
    const rows = await sql`
      SELECT f.id, f.scheduled_at, f.status, f.home_score, f.away_score,
        h.name AS home_team, a.name AS away_team, c.name AS competition, c.country,
        s.code AS sport, f.provider
      FROM public.fixtures f
      LEFT JOIN public.teams h ON h.id=f.home_team_id
      LEFT JOIN public.teams a ON a.id=f.away_team_id
      LEFT JOIN public.competitions c ON c.id=f.competition_id
      LEFT JOIN public.sports s ON s.id=f.sport_id
      WHERE (${status} = '' OR f.status = ${status})
        AND (${sport} = '' OR s.code = ${sport})
      ORDER BY f.scheduled_at DESC LIMIT ${limit} OFFSET ${offset}`;
    return res.status(200).json({ ok: true, read_only: true, fixtures: rows, limit, offset });
  } catch (error) {
    console.error('Edge XI fixtures query failed', error);
    return res.status(500).json({ ok: false, error: 'Could not load fixtures' });
  }
}
