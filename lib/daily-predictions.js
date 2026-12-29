// Daily picks from the stored results. Uses football-data.co.uk's free fixture lists: no API quota.
import { parseFootballResultsCsv } from './open-football-dataset.js';
import { buildFootballHistoryFeatures, forecastFootballMatch } from './football-models.js';
import { LEAGUES, EUROPE, matchTeam } from './results-gap-import.js';

const FILES = ['https://football-data.co.uk/fixtures.csv', 'https://football-data.co.uk/new_league_fixtures.csv'];

export function lagosDates(now = new Date(), days = 3) {
  return Array.from({ length: days }, (_, i) => new Date(now.getTime() + 3600e3 + i * 86400e3).toISOString().slice(0, 10));
}

export function parseFixtures(csv, dates) {
  return parseFootballResultsCsv(csv).flatMap(r => {
    const d = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(r.Date || '');
    const date = d && `${d[3]}-${d[2]}-${d[1]}`;
    const code = r.Div || Object.keys(EUROPE).find(c => EUROPE[c][0] === r.Country && ['SWZ', 'AUT', 'DNK'].includes(c));
    const home = r.HomeTeam || r.Home, away = r.AwayTeam || r.Away;
    if (!dates.includes(date) || !home || !away || !(LEAGUES[code] || EUROPE[code])) return [];
    const [country, league] = LEAGUES[code] ? ['England', LEAGUES[code]] : EUROPE[code];
    return [{ date, time: r.Time || '', country, league, home, away }];
  });
}

export function predict(upcoming, history) {
  const picks = [], skipped = [];
  for (const m of upcoming) {
    const local = history.filter(h => h.country === m.country);
    const counts = new Map();
    for (const h of local) for (const [id, name] of [[h.home_team_id, h.home_name], [h.away_team_id, h.away_name]]) {
      const t = counts.get(id) || { id, name, n: 0 };
      t.n++; counts.set(id, t);
    }
    const teams = [...counts.values()].sort((a, b) => b.n - a.n);
    const home = matchTeam(m.home, teams), away = matchTeam(m.away, teams);
    const key = local.filter(h => h.competition === m.league).at(-1)?.competition_key;
    let forecast = null;
    if (home && away && key) {
      const relevant = history.filter(h => h.competition_key === key ||
        [h.home_team_id, h.away_team_id].some(id => id === home.id || id === away.id))
        .filter(h => new Date(h.scheduled_at) < new Date(`${m.date}T00:00:00Z`));
      const row = buildFootballHistoryFeatures([...relevant, {
        fixture_id: Number.MAX_SAFE_INTEGER, scheduled_at: `${m.date}T23:59:59Z`, competition_key: key,
        home_team_id: home.id, away_team_id: away.id, home_score: 0, away_score: 0
      }]).at(-1);
      if (row.home_prior_games >= 3 && row.away_prior_games >= 3) forecast = forecastFootballMatch(row);
    }
    if (!forecast) { skipped.push(`${m.home} v ${m.away}`); continue; }
    const pct = v => Math.round(v * 100);
    const result = [[`${m.home} win`, forecast.home_win], ['Draw', forecast.draw], [`${m.away} win`, forecast.away_win]]
      .sort((a, b) => b[1] - a[1])[0];
    picks.push({ ...m, pick: result[0], confidence: pct(result[1]), over15: pct(forecast.over_1_5),
      over25: pct(forecast.over_2_5), btts: pct(forecast.btts_yes) });
  }
  return { picks, skipped };
}

export async function dailyPredictions(sql) {
  const dates = lagosDates();
  await sql`CREATE TABLE IF NOT EXISTS public.daily_picks (
    match_date date NOT NULL, home text NOT NULL, away text NOT NULL, data jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (match_date, home, away))`;
  const files = await Promise.allSettled(FILES.map(async url => {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Fixture list returned HTTP ${r.status}`);
    return parseFixtures(await r.text(), dates);
  }));
  const problems = files.filter(f => f.status === 'rejected').map(f => f.reason.message);
  const upcoming = files.flatMap(f => f.value || []);
  let skipped = [];
  if (upcoming.length) {
    const history = await sql`
      SELECT f.id AS fixture_id, f.scheduled_at, c.provider || ':' || c.provider_competition_id AS competition_key,
        c.name AS competition, c.country, f.home_team_id, f.away_team_id, h.name AS home_name, a.name AS away_name,
        f.home_score::int AS home_score, f.away_score::int AS away_score
      FROM public.fixtures f
      JOIN public.sports s ON s.id = f.sport_id AND s.code = 'football'
      JOIN public.competitions c ON c.id = f.competition_id
      JOIN public.teams h ON h.id = f.home_team_id
      JOIN public.teams a ON a.id = f.away_team_id
      WHERE f.status = 'finished' AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
      ORDER BY f.scheduled_at, f.id`;
    const made = predict(upcoming, history);
    skipped = made.skipped;
    // The first saved prediction for a match is never overwritten, so the record stays honest
    await sql`INSERT INTO public.daily_picks (match_date, home, away, data)
      SELECT (x->>'date')::date, x->>'home', x->>'away', x
      FROM jsonb_array_elements(${JSON.stringify(made.picks)}::jsonb) x
      ON CONFLICT DO NOTHING`;
  }
  const saved = await sql`SELECT data FROM public.daily_picks WHERE match_date = ANY(${dates}::date[])`;
  const picks = saved.map(r => r.data).sort((a, b) => a.date.localeCompare(b.date) || b.confidence - a.confidence);
  return { dates, picks, skipped, problems };
}
