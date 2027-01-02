// Stored outcomes and one shared history for every saved research pick.
import { leagueRates } from './league-rates.js';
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
    () => sql`SELECT 'football' AS sport, p.match_date::text || '|' || p.home || '|' || p.away AS id, p.data, p.created_at FROM public.daily_picks p ORDER BY p.created_at DESC LIMIT 1000`,
    () => sql`SELECT 'nba' AS sport, id, data, created_at FROM public.nba_picks ORDER BY created_at DESC LIMIT 1000`,
    () => sql`SELECT 'europe' AS sport, id, data, created_at FROM public.euro_picks ORDER BY created_at DESC LIMIT 1000`
  ];
  // a table that does not exist yet just means nothing has been saved for that sport
  const missing = error => { if (error?.code === '42P01') return []; throw error; };
  const picks = (await Promise.all(queries.map(q => q().catch(missing)))).flat();
  const results = await sql`SELECT sport, pick_id, won, score FROM public.pick_results`.catch(missing);
  return mergeHistory(picks, results, await leagueRates(sql));
}

const lagosDay = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
const row = (market, said, chance, happened, ok) => ({ market, said, chance, happened, ok });

// Each market the model gave, beside what happened. ok is null when there is nothing to win or lose yet.
export function markets(sport, d, score) {
  const [hs, as] = score ? score.split('-').map(Number) : [null, null], done = score != null;
  if (sport === 'football') {
    const side = d.pick === 'Draw' ? 'D' : d.pick === `${d.home} win` ? 'H' : 'A';
    const actual = !done ? null : hs > as ? 'H' : hs === as ? 'D' : 'A';
    const name = { H: `${d.home} won`, D: 'Draw', A: `${d.away} won` };
    // the model leans whichever way is above 50%
    const lean = (market, yes, no, pct, hit) => pct == null ? [] : [row(market, pct >= 50 ? yes : no, pct >= 50 ? pct : 100 - pct,
      done ? (hit ? yes : no) : null, done ? (pct >= 50) === hit : null)];
    return [row('Result', d.pick, d.confidence, done ? name[actual] : null, done ? side === actual : null),
      ...lean('Over 1.5', 'Over 1.5', 'Under 1.5', d.over15, hs + as > 1),
      ...lean('Over 2.5', 'Over 2.5', 'Under 2.5', d.over25, hs + as > 2),
      ...lean('Both score', 'Yes', 'No', d.btts, hs > 0 && as > 0)];
  }
  const won = !done ? null : hs > as ? d.home : d.away;
  const out = [row('Winner', d.pick, d.chance, done ? `${won} won` : null, done ? won === d.pick : null)];
  const off = (market, expected, actual) => expected == null ? [] : [row(market, `Expected ${expected}`, null,
    done ? `${actual}, off by ${Math.round(Math.abs(actual - expected))}` : null, null)];
  const lead = d.pick === d.home ? hs - as : as - hs;
  if (d.margin != null) out.push(row('Margin', `${d.pick} by ${d.margin}`, null, done ? (lead > 0 ? `Won by ${lead}` : `Lost by ${-lead}`) : null, null));
  return [...out, ...off('Total points', d.total, hs + as), ...off(`${d.home} points`, d.homePoints, hs), ...off(`${d.away} points`, d.awayPoints, as)];
}

export function mergeHistory(picks, results, rates = {}) {
  const byId = new Map(results.map(r => [`${r.sport}|${r.pick_id}`, r]));
  return picks.map(({ sport, id, data, created_at }) => {
    const r = byId.get(`${sport}|${id}`);
    const league = sport === 'football' ? `${data.country} ${data.league}` : data.league || 'NBA';
    return { sport, group: sport === 'europe' ? league : sport === 'nba' ? 'NBA' : 'Football', league,
      date: sport === 'football' ? data.date : lagosDay(data.start), home: data.home, away: data.away, pick: data.pick,
      chance: data.chance ?? data.confidence, saved: new Date(created_at).toISOString(), won: r ? r.won : null,
      score: r ? r.score : null, markets: markets(sport, data, r ? r.score : null).map(m => {
        const key = { 'Over 1.5': 'over15', 'Over 2.5': 'over25', 'Both score': 'btts' }[m.market];
        return key && rates[league] ? { ...m, usual: rates[league][key] } : m;
      }) };
  }).sort((a, b) => b.date.localeCompare(a.date));
}
