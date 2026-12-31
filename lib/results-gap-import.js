// Fills the 2025-26 and 2026-27 English results gap from football-data.co.uk (free CSVs).
// No paid or quota-limited API calls. Matches already stored are never overwritten.
import { parseFootballResultsCsv } from './open-football-dataset.js';

export const LEAGUES = { E0: 'Premier League', E1: 'Championship', E2: 'League One', E3: 'League Two', EC: 'National League' };
export const SEASONS = { '2526': '2025', '2627': '2026' };

// Leagues that start with no history in the database: [country, league]
export const EUROPE = {
  SC0: ['Scotland', 'Premiership'], SC1: ['Scotland', 'Championship'], N1: ['Netherlands', 'Eredivisie'],
  P1: ['Portugal', 'Primeira Liga'], B1: ['Belgium', 'Pro League'], T1: ['Turkey', 'Super Lig'], G1: ['Greece', 'Super League'],
  D1: ['Germany', 'Bundesliga'], D2: ['Germany', '2. Bundesliga'], SP1: ['Spain', 'La Liga'], SP2: ['Spain', 'Segunda Division'],
  I1: ['Italy', 'Serie A'], I2: ['Italy', 'Serie B'], F1: ['France', 'Ligue 1'], F2: ['France', 'Ligue 2'],
  SWZ: ['Switzerland', 'Super League'], AUT: ['Austria', 'Bundesliga'], DNK: ['Denmark', 'Superliga']
};
// These three are published as one file holding every season
const ONE_FILE = ['SWZ', 'AUT', 'DNK'];
export const EUROPE_SEASONS = { '2223': '2022', '2324': '2023', '2425': '2024', ...SEASONS };

export const JOBS = [
  ...Object.keys(SEASONS).flatMap(season => Object.keys(LEAGUES).map(code => ({ season, code }))),
  ...Object.keys(EUROPE).flatMap(code => Object.keys(EUROPE_SEASONS).map(season => ({ season, code })))
];

// Different spellings of the same club
const SAME = [
  ['Aldershot', 'Aldershot Town'], ['Boston', 'Boston Utd', 'Boston United'], ['Braintree', 'Braintree Town'],
  ['Dag and Red', 'Dagenham & Redbridge'], ['Ebbsfleet', 'Ebbsfleet United'], ['Halifax', 'FC Halifax Town'],
  ['Fylde', 'AFC Fylde'], ['Solihull', 'Solihull Moors'], ['Yeovil', 'Yeovil Town'], ['Brackley', 'Brackley Town'],
  ['Truro', 'Truro City'], ['Peterboro', 'Peterborough'], ['Milton Keynes Dons', 'MK Dons'],
  ['Fleetwood', 'Fleetwood Town'], ['Crawley', 'Crawley Town'], ['Newport', 'Newport County'],
  ['Hornchurch', 'AFC Hornchurch'],
  ['Dorking', 'Dorking Wanderers'], ['Kidderminster', 'Kidderminster Harriers']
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
    r = { ...r, HomeTeam: r.HomeTeam ?? r.Home, AwayTeam: r.AwayTeam ?? r.Away, FTHG: r.FTHG ?? r.HG, FTAG: r.FTAG ?? r.AG };
    const d = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(r.Date || '');
    if (!d || !r.HomeTeam || !r.AwayTeam || !/^\d+$/.test(r.FTHG) || !/^\d+$/.test(r.FTAG)) return [];
    return [{ date: `${d[3]}-${d[2]}-${d[1]}`, home: r.HomeTeam, away: r.AwayTeam, hs: Number(r.FTHG), as: Number(r.FTAG), season: r.Season }];
  });
}

async function download(code, season) {
  const oneFile = ONE_FILE.includes(code);
  const url = oneFile ? `https://football-data.co.uk/new/${code}.csv` : `https://football-data.co.uk/mmz4281/${season}/${code}.csv`;
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Source returned HTTP ${response.status}`);
  const start = `20${season.slice(0, 2)}`;
  const rows = parseResults(await response.text())
    .filter(r => !oneFile || String(r.season).startsWith(`${start}/`));
  if (!rows.length) throw new Error('No finished matches found in the source file');
  return { url, rows };
}

const summary = (name, season, rows) => ({
  league: name, season, in_source: rows.length, ready: rows.length, unmatched_teams: [],
  first_date: rows.map(r => r.date).sort()[0], last_date: rows.map(r => r.date).sort().at(-1), written: 0
});

async function saveMatches(sql, matches) {
  const inserted = await sql`
    INSERT INTO public.fixtures (sport_id, competition_id, provider, provider_event_id, season,
      home_team_id, away_team_id, scheduled_at, status, home_score, away_score, neutral_site, raw_data)
    SELECT n.sport_id, n.competition_id, 'football-data', n.provider_event_id, n.season,
      n.home_team_id, n.away_team_id, n.scheduled_at, 'finished', n.home_score, n.away_score, false, n.raw_data
    FROM jsonb_populate_recordset(NULL::public.fixtures, ${JSON.stringify(matches)}::jsonb) n
    WHERE NOT EXISTS (
      SELECT 1 FROM public.fixtures f
      WHERE f.home_team_id = n.home_team_id AND f.away_team_id = n.away_team_id
        AND f.scheduled_at BETWEEN n.scheduled_at - interval '36 hours' AND n.scheduled_at + interval '36 hours')
    ON CONFLICT (sport_id, provider, provider_event_id) DO NOTHING
    RETURNING id`;
  return inserted.length;
}

async function fillEurope(sql, { code, season, write }) {
  const [country, name] = EUROPE[code];
  const year = EUROPE_SEASONS[season];
  if (!year) throw new Error('Unknown season');
  const { url, rows } = await download(code, season);
  const report = summary(`${country} ${name}`, year, rows);
  if (!write) return report;

  const [sport] = await sql`SELECT id FROM public.sports WHERE code = 'football' LIMIT 1`;
  const teamsNow = () => sql`
    SELECT t.id, t.name FROM public.teams t
    LEFT JOIN public.fixtures f ON t.id IN (f.home_team_id, f.away_team_id)
    LEFT JOIN public.competitions c ON c.id = f.competition_id
    WHERE t.sport_id = ${sport.id} AND (c.country = ${country} OR (t.provider = 'football-data' AND t.country = ${country}))
    GROUP BY t.id, t.name ORDER BY count(f.id) DESC, t.id`;
  let teams = await teamsNow();
  const missing = [...new Set(rows.flatMap(r => [r.home, r.away]))].filter(n => !matchTeam(n, teams));
  if (missing.length) {
    const created = missing.map(n => ({ provider_team_id: `${country}:${norm(n)}`, name: n }));
    await sql`
      INSERT INTO public.teams (sport_id, provider, provider_team_id, name, country)
      SELECT ${sport.id}, 'football-data', x.provider_team_id, x.name, ${country}
      FROM jsonb_to_recordset(${JSON.stringify(created)}::jsonb) AS x(provider_team_id text, name text)
      ON CONFLICT DO NOTHING`;
    teams = await teamsNow();
  }
  await sql`
    INSERT INTO public.competitions (sport_id, provider, provider_competition_id, name, country, season, is_active)
    VALUES (${sport.id}, 'football-data', ${code}, ${name}, ${country}, ${year}, true)
    ON CONFLICT (provider, provider_competition_id, season) DO NOTHING`;
  const [competition] = await sql`
    SELECT id FROM public.competitions
    WHERE provider = 'football-data' AND provider_competition_id = ${code} AND season = ${year}`;
  const matches = rows.flatMap(r => {
    const home = matchTeam(r.home, teams), away = matchTeam(r.away, teams);
    if (!home || !away) { report.unmatched_teams.push(`${r.home} v ${r.away}`); return []; }
    return [{
      provider_event_id: `${code}:${r.date}:${home.id}:${away.id}`, sport_id: sport.id, competition_id: competition.id,
      season: year, home_team_id: home.id, away_team_id: away.id, scheduled_at: `${r.date}T12:00:00Z`,
      home_score: r.hs, away_score: r.as,
      raw_data: { source: 'football-data.co.uk', source_url: url, kickoff_precision: 'date_only' }
    }];
  });
  report.ready = matches.length;
  report.written = await saveMatches(sql, matches);
  return report;
}

export async function fillResultsGap(sql, { code, season, write = false }) {
  if (EUROPE[code]) return fillEurope(sql, { code, season, write });
  if (!LEAGUES[code] || !SEASONS[season]) throw new Error('Unknown league or season');
  const { url, rows } = await download(code, season);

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
  report.written = await saveMatches(sql, full);
  return report;
}
