import { neon } from '@neondatabase/serverless';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });
  const connection = process.env.EDGE_XI_BASKETBALL_POSTGRES_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });
  try {
    const sql = neon(connection);
    const rawId = typeof req.query?.fixture_id === 'string' ? req.query.fixture_id : '';
    if (rawId) {
      if (!/^\d{1,18}$/.test(rawId)) return res.status(400).json({ ok: false, error: 'A valid fixture_id is required' });
      const fixtureRows = await sql`
        SELECT f.id, f.scheduled_at, f.status, f.home_score, f.away_score, f.provider,
          f.season, f.venue, f.neutral_site, h.id AS home_team_id, h.name AS home_team,
          a.id AS away_team_id, a.name AS away_team, c.name AS competition, c.country,
          s.code AS sport
        FROM public.fixtures f
        JOIN public.teams h ON h.id=f.home_team_id
        JOIN public.teams a ON a.id=f.away_team_id
        LEFT JOIN public.competitions c ON c.id=f.competition_id
        JOIN public.sports s ON s.id=f.sport_id
        WHERE f.id=${rawId}::bigint LIMIT 1
      `;
      if (!fixtureRows.length) return res.status(404).json({ ok: false, error: 'Fixture not found' });
      const fixture=fixtureRows[0];
      const [formRows,periods]=await Promise.all([
        sql`
          WITH selected AS (
            SELECT home_team_id,away_team_id,sport_id,scheduled_at FROM public.fixtures WHERE id=${rawId}::bigint
          ), history AS (
            SELECT f.id,f.scheduled_at,f.home_team_id AS team_id,
              h.name AS opponent,CASE WHEN f.home_team_id=s.home_team_id THEN 'home' ELSE 'away' END AS side,
              CASE WHEN f.home_team_id=s.home_team_id THEN f.home_score ELSE f.away_score END AS points_for,
              CASE WHEN f.home_team_id=s.home_team_id THEN f.away_score ELSE f.home_score END AS points_against,
              CASE WHEN (f.home_team_id=s.home_team_id AND f.home_score>f.away_score) OR (f.away_team_id=s.home_team_id AND f.away_score>f.home_score) THEN 'W'
                   WHEN f.home_score=f.away_score THEN 'D' ELSE 'L' END AS result
            FROM public.fixtures f CROSS JOIN selected s
            JOIN public.teams h ON h.id=CASE WHEN f.home_team_id=s.home_team_id THEN f.away_team_id ELSE f.home_team_id END
            WHERE f.sport_id=s.sport_id AND f.provider IN ('sportapi','sportsdataverse') AND f.status='finished'
              AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
              AND (f.home_team_id=s.home_team_id OR f.away_team_id=s.home_team_id)
              AND s.scheduled_at IS NOT NULL AND f.scheduled_at<s.scheduled_at
            UNION ALL
            SELECT f.id,f.scheduled_at,f.away_team_id AS team_id,
              h.name AS opponent,CASE WHEN f.home_team_id=s.away_team_id THEN 'home' ELSE 'away' END AS side,
              CASE WHEN f.home_team_id=s.away_team_id THEN f.home_score ELSE f.away_score END AS points_for,
              CASE WHEN f.home_team_id=s.away_team_id THEN f.away_score ELSE f.home_score END AS points_against,
              CASE WHEN (f.home_team_id=s.away_team_id AND f.home_score>f.away_score) OR (f.away_team_id=s.away_team_id AND f.away_score>f.home_score) THEN 'W'
                   WHEN f.home_score=f.away_score THEN 'D' ELSE 'L' END AS result
            FROM public.fixtures f CROSS JOIN selected s
            JOIN public.teams h ON h.id=CASE WHEN f.home_team_id=s.away_team_id THEN f.away_team_id ELSE f.home_team_id END
            WHERE f.sport_id=s.sport_id AND f.provider IN ('sportapi','sportsdataverse') AND f.status='finished'
              AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
              AND (f.home_team_id=s.away_team_id OR f.away_team_id=s.away_team_id)
              AND s.scheduled_at IS NOT NULL AND f.scheduled_at<s.scheduled_at
          ), ranked AS (
            SELECT *,row_number() OVER (PARTITION BY team_id ORDER BY scheduled_at DESC,id DESC) AS rn FROM history
          )
          SELECT id,scheduled_at,team_id,opponent,side,points_for,points_against,result
          FROM ranked WHERE rn<=5 ORDER BY team_id,scheduled_at DESC
        `,
        sql`SELECT period_type,period_number,home_score,away_score,is_final
            FROM public.fixture_period_scores WHERE fixture_id=${rawId}::bigint
            ORDER BY CASE period_type WHEN 'quarter' THEN 1 WHEN 'half' THEN 2 ELSE 3 END,period_number`
      ]);
      return res.status(200).json({
        ok:true,read_only:true,provider:fixture.provider,fixture,
        form:{home:formRows.filter(r=>String(r.team_id)===String(fixture.home_team_id)),away:formRows.filter(r=>String(r.team_id)===String(fixture.away_team_id))},
        periods,evidence:{form_window:'Up to five strictly earlier completed fixtures per team',provider_filter:['sportapi','sportsdataverse'],provider_requests:0,database_writes:0}
      });
    }
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query?.limit || '30', 10) || 30));
    const offset = Math.max(0, Number.parseInt(req.query?.offset || '0', 10) || 0);
    const status = typeof req.query?.status === 'string' ? req.query.status.slice(0, 24) : '';
    const sport = typeof req.query?.sport === 'string' ? req.query.sport.slice(0, 16) : '';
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
    console.error('Edge XI fixtures / analysis query failed', error);
    return res.status(500).json({ ok: false, error: 'Could not load fixture data' });
  }
}
