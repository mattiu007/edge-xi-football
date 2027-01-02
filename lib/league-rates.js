// How often each market happens anyway, per league, over the last two years.
export async function leagueRates(sql) {
  const rows = await sql`
    SELECT c.country || ' ' || c.name AS league, count(*)::int AS n,
      round(100 * avg((f.home_score + f.away_score > 1)::int))::int AS over15,
      round(100 * avg((f.home_score + f.away_score > 2)::int))::int AS over25,
      round(100 * avg((f.home_score > 0 AND f.away_score > 0)::int))::int AS btts
    FROM public.fixtures f
    JOIN public.sports s ON s.id = f.sport_id AND s.code = 'football'
    JOIN public.competitions c ON c.id = f.competition_id
    WHERE f.status = 'finished' AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
      AND f.scheduled_at > now() - interval '730 days'
    GROUP BY 1`;
  // too few matches would make a misleading benchmark
  return Object.fromEntries(rows.filter(r => r.n >= 50).map(r => [r.league, { over15: r.over15, over25: r.over25, btts: r.btts }]));
}
