// Fills the 2025-26 and 2026-27 English results gap from football-data.co.uk (free CSVs).
// No paid or quota-limited API calls. Matches already stored are never overwritten.
import { parseFootballResultsCsv } from './open-football-dataset.js';

export const LEAGUES = { E0: 'Premier League', E1: 'Championship', E2: 'League One', E3: 'League Two', EC: 'National League' };
export const SEASONS = { '2526': '2025', '2627': '2026' };

// Different spellings of the same club
const SAME = [
  ['Aldershot', 'Aldershot Town'], ['Boston', 'Boston Utd', 'Boston United'], ['Braintree', 'Braintree Town'],
  ['Dag and Red', 'Dagenham & Redbridge'], ['Ebbsfleet', 'Ebbsfleet United'], ['Halifax', 'FC Halifax Town'],
  ['Fylde', 'AFC Fylde'], ['Solihull', 'Solihull Moors'], ['Yeovil', 'Yeovil Town'], ['Brackley', 'Brackley Town'],
  ['Truro', 'Truro City'], ['Peterboro', 'Peterborough'], ['Milton Keynes Dons', 'MK Dons'],
  ['Fleetwood', 'Fleetwood Town'], ['Crawley', 'Crawley Town'], ['Newport', 'Newport County'],
  ['Hornchurch', 'AFC Hornchurch']
];
const norm = name => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function matchTeam(name, teams) {
  const group = SAME.find(g => g.some(n => norm(n) === norm(name))) || [name];
  const wanted = new Set(group.map(norm));
  // teams arrive sorted by number of stored matches, so the main record wins
  return teams.find(t => wanted.has(norm(t.name))) || null;
}

export function parseResults(csv) {
  return parseFootballResultsCsv(csv).flatMap(r => {
    const d = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(r.Date || '');
    if (!d || !r.HomeTeam || !r.AwayTeam || !/^\d+$/.test(r.FTHG) || !/^\d+$/.test(r.FTAG)) return [];
    return [{ date: `${d[3]}-${d[2]}-${d[1]}`, home: r.HomeTeam, away: r.AwayTeam, hs: Number(r.FTHG), as: Number(r.FTAG) }];
  });
}

export async function fillResultsGap(sql, { code, season, write = false }) {
  if (!LEAGUES[code] || !SEASONS[season]) throw new Error('Unknown league or season');
  const url = `https://football-data.co.uk/mmz4281/${season}/${code}.csv`;
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Source returned HTTP ${response.status}`);
  const rows = parseResults(await response.text());
  if (!rows.length) throw new Error('No finished matches found in the source file');

  const teams = await sql`
    SELECT t.id, t.name FROM public.teams t
    JOIN public.fixtures f ON t.id IN (f.home_team_id, f.away_team_id)
    JOIN public.competitions c ON c.id = f.competition_id
    WHERE c.provider = 'api-football' AND c.country = 'England'
    GROUP BY t.id, t.name ORDER BY count(*) DESC, t.id`;
  const [league] = await sql`
    SELECT sport_id, provider_competition_id FROM public.competitions
    WHERE provider = 'api-football' AND country = 'England' AND name = ${LEAGUES[code]}
    ORDER BY season DESC LIMIT 1`;
  if (!league) throw new Error(`League not found in database: ${LEAGUES[code]}`);

  const unmatched = new Set();
  const matches = rows.flatMap(r => {
    const home = matchTeam(r.home, teams), away = matchTeam(r.away, teams);
    if (!home) unmatched.add(r.home);
    if (!away) unmatched.add(r.away);
    if (!home || !away) return [];
    return [{
      provider_event_id: `${code}:${r.date}:${home.id}:${away.id}`,
      home_team_id: home.id, away_team_id: away.id, scheduled_at: `${r.date}T12:00:00Z`,
      home_score: r.hs, away_score: r.as,
      raw_data: { source: 'football-data.co.uk', source_url: url, kickoff_precision: 'date_only' }
    }];
  });

  const report = {
    league: LEAGUES[code], season: SEASONS[season], in_source: rows.length,
    ready: matches.length, unmatched_teams: [...unmatched],
    first_date: rows.map(r => r.date).sort()[0], last_date: rows.map(r => r.date).sort().at(-1), written: 0
  };
  if (!write) return report;

  await sql`
    INSERT INTO public.competitions (sport_id, provider, provider_competition_id, name, country, season, is_active)
    VALUES (${league.sport_id}, 'api-football', ${league.provider_competition_id}, ${LEAGUES[code]}, 'England', ${SEASONS[season]}, true)
    ON CONFLICT (provider, provider_competition_id, season) DO NOTHING`;
  const [competition] = await sql`
    SELECT id FROM public.competitions WHERE provider = 'api-football'
    AND provider_competition_id = ${league.provider_competition_id} AND season = ${SEASONS[season]}`;
  const full = matches.map(m => ({
    ...m, sport_id: league.sport_id, competition_id: competition.id, season: SEASONS[season]
  }));
  const inserted = await sql`
    INSERT INTO public.fixtures (sport_id, competition_id, provider, provider_event_id, season,
      home_team_id, away_team_id, scheduled_at, status, home_score, away_score, neutral_site, raw_data)
    SELECT n.sport_id, n.competition_id, 'football-data', n.provider_event_id, n.season,
      n.home_team_id, n.away_team_id, n.scheduled_at, 'finished', n.home_score, n.away_score, false, n.raw_data
    FROM jsonb_populate_recordset(NULL::public.fixtures, ${JSON.stringify(full)}::jsonb) n
    WHERE NOT EXISTS (
      SELECT 1 FROM public.fixtures f
      WHERE f.home_team_id = n.home_team_id AND f.away_team_id = n.away_team_id
        AND f.scheduled_at BETWEEN n.scheduled_at - interval '36 hours' AND n.scheduled_at + interval '36 hours')
    ON CONFLICT (sport_id, provider, provider_event_id) DO NOTHING
    RETURNING id`;
  report.written = inserted.length;
  return report;
}
