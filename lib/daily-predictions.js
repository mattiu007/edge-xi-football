// Daily picks from the stored results. Uses football-data.co.uk's free fixture lists: no API quota.
import { parseFootballResultsCsv } from './open-football-dataset.js';
import { saveSettlements } from './settlement.js';
import { leagueRates } from './league-rates.js';
import { dedupeMatches } from './dedupe.js';
import { fit, forecast as rate } from './dixon-coles.js';
import { LEAGUES, EUROPE, matchTeam, fillResultsGap } from './results-gap-import.js';

const FILES = ['https://football-data.co.uk/fixtures.csv', 'https://football-data.co.uk/new_league_fixtures.csv'];

export function lagosDates(now = new Date(), days = 3) {
  return Array.from({ length: days }, (_, i) => new Date(now.getTime() + 3600e3 + i * 86400e3).toISOString().slice(0, 10));
}

// Fixture lists give UK time; a match can only be predicted before it starts
export function kickoff(date, time) {
  const guess = Date.parse(`${date}T${time || '00:00'}:00Z`);
  const uk = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).format(guess));
  return guess - ((uk - new Date(guess).getUTCHours() + 24) % 24) * 3600e3;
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
  const picks = [], skipped = [], models = new Map();
  for (const m of upcoming) {
    const local = history.filter(h => h.country === m.country);
    const counts = new Map();
    for (const h of local) for (const [id, name] of [[h.home_team_id, h.home_name], [h.away_team_id, h.away_name]]) {
      const t = counts.get(id) || { id, name, n: 0 };
      t.n++; counts.set(id, t);
    }
    const teams = [...counts.values()].sort((a, b) => b.n - a.n);
    const home = matchTeam(m.home, teams), away = matchTeam(m.away, teams);
    const key = `${m.country}|${m.date}`;
    if (!models.has(key)) models.set(key, fit(local, Date.parse(`${m.date}T00:00:00Z`), { halfLife: 365, prior: 3 }));
    const forecast = home && away ? rate(models.get(key), home.id, away.id) : null;
    if (!forecast) { skipped.push(`${m.home} v ${m.away}`); continue; }
    const pct = v => Math.round(v * 100);
    const result = [[`${m.home} win`, forecast.home_win, 'H'], ['Draw', forecast.draw, 'D'], [`${m.away} win`, forecast.away_win, 'A']]
      .sort((a, b) => b[1] - a[1])[0];
    picks.push({ ...m, model: 'dc1', home_id: home.id, away_id: away.id, pick: result[0], confidence: pct(result[1]),
      over15: pct(forecast.over_1_5), over25: pct(forecast.over_2_5), btts: pct(forecast.btts_yes) });
  }
  return { picks, skipped };
}

export function won(market, hs, as) {
  return { H: hs > as, D: hs === as, A: as > hs, O15: hs + as > 1, O25: hs + as > 2, U25: hs + as < 3, BTTS: hs > 0 && as > 0 }[market];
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
  // a match with no listed time is treated as starting at midnight, so it is never saved late
  const upcoming = files.flatMap(f => f.value || []).filter(m => kickoff(m.date, m.time) > Date.now());
  let skipped = [];
  const codes = { ...Object.fromEntries(Object.entries(LEAGUES).map(([c, n]) => [`England|${n}`, c])),
    ...Object.fromEntries(Object.entries(EUROPE).map(([c, v]) => [v.join('|'), c])) };
  const playing = new Set(upcoming.map(m => codes[`${m.country}|${m.league}`]));
  // also fetch results for leagues that still have saved picks waiting, even with no new fixtures
  const waiting = await sql`SELECT DISTINCT data->>'country' AS country, data->>'league' AS league
    FROM public.daily_picks WHERE match_date >= now()::date - 14 AND match_date <= now()::date`;
  for (const w of waiting) playing.add(codes[`${w.country}|${w.league}`]);
  playing.delete(undefined);
  for (const code of playing) {
    try { await fillResultsGap(sql, { code, season: '2627', write: true }); }
    catch (error) { problems.push(`${code} results not updated: ${error.message}`); }
  }
  if (upcoming.length) {
    const history = await sql`
      SELECT f.id AS fixture_id, f.scheduled_at, c.provider || ':' || c.provider_competition_id AS competition_key,
        c.name AS competition, c.country, f.provider, f.home_team_id, f.away_team_id, h.name AS home_name, a.name AS away_name,
        f.home_score::int AS home_score, f.away_score::int AS away_score
      FROM public.fixtures f
      JOIN public.sports s ON s.id = f.sport_id AND s.code = 'football'
      JOIN public.competitions c ON c.id = f.competition_id
      JOIN public.teams h ON h.id = f.home_team_id
      JOIN public.teams a ON a.id = f.away_team_id
      WHERE f.status = 'finished' AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
      ORDER BY f.scheduled_at, f.id`;
    const made = predict(upcoming, dedupeMatches(history));
    skipped = made.skipped;
    // The first saved prediction for a match is never overwritten, so the record stays honest
    await sql`INSERT INTO public.daily_picks (match_date, home, away, data)
      SELECT (x->>'date')::date, x->>'home', x->>'away', x
      FROM jsonb_array_elements(${JSON.stringify(made.picks)}::jsonb) x
      ON CONFLICT (match_date, home, away) DO UPDATE SET data = EXCLUDED.data
      WHERE daily_picks.data->>'model' IS NULL AND daily_picks.match_date >= ${dates[0]}::date`;
  }
  const saved = await sql`SELECT data FROM public.daily_picks WHERE match_date = ANY(${dates}::date[])`;
  const picks = saved.map(r => r.data).sort((a, b) => a.date.localeCompare(b.date) || b.confidence - a.confidence);
  const done = await sql`
    SELECT p.data, f.home_score::int AS hs, f.away_score::int AS as_ FROM public.daily_picks p
    JOIN public.fixtures f ON f.home_team_id::text = p.data->>'home_id' AND f.away_team_id::text = p.data->>'away_id'
      AND f.status = 'finished' AND abs(f.scheduled_at::date - p.match_date) <= 1`;
  const record = { result_won: 0, result_lost: 0, best_won: 0, best_lost: 0 };
  const settled = [];
  for (const { data, hs, as_ } of done) {
    const side = data.pick === 'Draw' ? 'D' : data.pick === `${data.home} win` ? 'H' : 'A';
    record[won(side, hs, as_) ? 'result_won' : 'result_lost']++;
    settled.push({ id: `${data.date}|${data.home}|${data.away}`, won: won(side, hs, as_), score: `${hs}-${as_}` });
    if (data.best) record[won(data.best.market, hs, as_) ? 'best_won' : 'best_lost']++;
  }
  await saveSettlements(sql, 'football', settled);
  const rates = await leagueRates(sql);
  // older saved picks carry a STRONG/odds field that is no longer shown
  return { dates, picks: picks.map(({ best, ...m }) => ({ ...m, usual: rates[`${m.country} ${m.league}`] })), skipped, problems, record };
}
