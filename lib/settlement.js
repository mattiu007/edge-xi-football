// Stored outcomes and one shared history for every saved research pick.
export async function saveSettlements(sql, sport, rows) {
  await sql`CREATE TABLE IF NOT EXISTS public.pick_results (sport text NOT NULL, pick_id text NOT NULL, won boolean NOT NULL,
    score text NOT NULL, settled_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (sport, pick_id))`;
  // the first settlement is kept, so a record cannot silently change later
  await sql`INSERT INTO public.pick_results (sport, pick_id, won, score)
    SELECT ${sport}, x->>'id', (x->>'won')::boolean, x->>'score' FROM jsonb_array_elements(${JSON.stringify(rows)}::jsonb) x
    ON CONFLICT DO NOTHING`;
}

export async function pickHistory(sql) {
  const queries = [
    () => sql`SELECT 'football' AS sport, p.match_date::text || '|' || p.home || '|' || p.away AS id, p.data, p.created_at FROM public.daily_picks p ORDER BY p.created_at DESC LIMIT 100`,
    () => sql`SELECT 'nba' AS sport, id, data, created_at FROM public.nba_picks ORDER BY created_at DESC LIMIT 100`,
    () => sql`SELECT 'europe' AS sport, id, data, created_at FROM public.euro_picks ORDER BY created_at DESC LIMIT 100`
  ];
  // a table that does not exist yet just means nothing has been saved for that sport
  const missing = error => { if (error?.code === '42P01') return []; throw error; };
  const picks = (await Promise.all(queries.map(q => q().catch(missing)))).flat();
  const results = await sql`SELECT sport, pick_id, won, score FROM public.pick_results`.catch(missing);
  return mergeHistory(picks, results);
}

export function mergeHistory(picks, results) {
  const byId = new Map(results.map(r => [`${r.sport}|${r.pick_id}`, r]));
  return picks.map(({ sport, id, data, created_at }) => {
    const r = byId.get(`${sport}|${id}`);
    return { sport, league: sport === 'football' ? `${data.country} ${data.league}` : data.league || 'NBA',
      date: data.date || String(data.start).slice(0, 10), home: data.home, away: data.away, pick: data.pick,
      chance: data.chance ?? data.confidence, saved: new Date(created_at).toISOString(), won: r ? r.won : null, score: r ? r.score : null };
  }).sort((a, b) => b.date.localeCompare(a.date));
}
