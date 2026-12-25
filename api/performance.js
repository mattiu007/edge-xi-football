import { neon } from '@neondatabase/serverless';
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });
  try {
    const sql = neon(connection);
    const [summary, byMarket, recent] = await Promise.all([
      sql`SELECT count(*)::int AS settled, count(*) FILTER (WHERE outcome='win')::int AS wins,
          count(*) FILTER (WHERE outcome='loss')::int AS losses,
          COALESCE(sum(profit_units),0)::numeric(12,2) AS profit_units
          FROM public.prediction_results`,
      sql`SELECT m.market_code, m.name, count(*)::int AS settled,
          count(*) FILTER (WHERE pr.outcome='win')::int AS wins,
          COALESCE(sum(pr.profit_units),0)::numeric(12,2) AS profit_units
          FROM public.prediction_results pr JOIN public.predictions p ON p.id=pr.prediction_id
          LEFT JOIN public.markets m ON m.id=p.market_id GROUP BY m.market_code,m.name ORDER BY settled DESC`,
      sql`SELECT pr.outcome, pr.actual_value, pr.profit_units, pr.settled_at,
          p.probability, p.decimal_odds, m.name AS market,
          h.name AS home_team, a.name AS away_team
          FROM public.prediction_results pr JOIN public.predictions p ON p.id=pr.prediction_id
          JOIN public.fixtures f ON f.id=p.fixture_id
          LEFT JOIN public.teams h ON h.id=f.home_team_id
          LEFT JOIN public.teams a ON a.id=f.away_team_id
          LEFT JOIN public.markets m ON m.id=p.market_id
          ORDER BY pr.settled_at DESC LIMIT 20`
    ]);
    return res.status(200).json({ ok: true, read_only: true, summary: summary[0], by_market: byMarket, recent_results: recent });
  } catch (error) {
    console.error('Edge XI performance query failed', error);
    return res.status(500).json({ ok: false, error: 'Could not load performance history' });
  }
}
