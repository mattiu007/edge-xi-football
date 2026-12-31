// NBA picks: stored history plus ESPN's free public scoreboard (unofficial, no key).
import { readFileSync } from 'node:fs';
import { saveSettlements } from './settlement.js';
import { fit, predictGame } from './nba-model.js';

const history = JSON.parse(readFileSync(new URL('./nba-history.json', import.meta.url)));
const day = (iso, zone) => new Date(iso).toLocaleDateString('en-CA', { timeZone: zone });
const lagos = iso => new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function parseEvents(json) {
  return (json.events || []).flatMap(e => {
    const c = e.competitions?.[0], home = c?.competitors?.find(x => x.homeAway === 'home'), away = c?.competitors?.find(x => x.homeAway === 'away');
    const h = Number(home?.team?.id), a = Number(away?.team?.id);
    if (![2, 3, 5].includes(e.season?.type) || !(h >= 1 && h <= 30 && a >= 1 && a <= 30)) return [];
    return [{ id: e.id, start: e.date, date: day(e.date, 'America/New_York'), h, a, home: home.team.displayName, away: away.team.displayName,
      hp: Number(home.score), ap: Number(away.score), neutral: c.neutralSite ? 1 : 0,
      done: e.status?.type?.completed === true, upcoming: e.status?.type?.state === 'pre' }];
  });
}

export function dayList(from, to, max = 45) {
  const days = [];
  for (let t = Date.parse(from); t <= Date.parse(to) && days.length < max; t += 86400e3)
    days.push(new Date(t).toISOString().slice(0, 10).replaceAll('-', ''));
  return days;
}

// One request per day: the feed rejected the date-range form with HTTP 400
async function scoreboard(from, to) {
  const all = await Promise.all(dayList(from, to).map(async d => {
    const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${d}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(9000) });
    if (!r.ok) throw new Error(`NBA feed returned HTTP ${r.status} for ${d}`);
    return parseEvents(await r.json());
  }));
  return [...new Map(all.flat().map(e => [e.id, e])).values()];
}

export async function nbaPredictions(sql, now = new Date()) {
  await sql`CREATE TABLE IF NOT EXISTS public.nba_games (id text PRIMARY KEY, game_date date NOT NULL, data jsonb NOT NULL)`;
  await sql`CREATE TABLE IF NOT EXISTS public.nba_picks (id text PRIMARY KEY, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
  const bundledTo = history.at(-1)[0];
  const [latest] = await sql`SELECT max(game_date)::text AS d FROM public.nba_games`;
  // start a couple of days back so late finishes are not missed
  const from = new Date(Date.parse(latest?.d || bundledTo) - 2 * 86400e3).toISOString().slice(0, 10);
  const events = await scoreboard(from, new Date(now.getTime() + 36 * 3600e3).toISOString().slice(0, 10));
  const finished = events.filter(e => e.done);
  await sql`INSERT INTO public.nba_games (id, game_date, data)
    SELECT x->>'id', (x->>'date')::date, x FROM jsonb_array_elements(${JSON.stringify(finished)}::jsonb) x
    ON CONFLICT (id) DO NOTHING`;
  const stored = (await sql`SELECT data FROM public.nba_games`).map(r => r.data);

  const key = r => `${r[0]}:${r[1]}:${r[2]}`;
  const rows = [...new Map([...history, ...stored.map(g => [g.date, g.h, g.a, g.hp, g.ap, g.neutral])].map(r => [key(r), r])).values()]
    .sort((x, y) => x[0].localeCompare(y[0]));
  const upcoming = events.filter(e => e.upcoming && Date.parse(e.start) > now && Date.parse(e.start) < now.getTime() + 36 * 3600e3);
  // back-to-backs must also count games that are scheduled but not yet played
  const schedule = [...rows, ...events.filter(e => e.upcoming).map(e => [e.date, e.h, e.a])];
  const made = upcoming.flatMap(g => {
    const model = fit(rows, g.date, { halfLife: 60, prior: 3 });
    const f = predictGame(model, schedule, { date: g.date, home: g.h, away: g.a, neutral: g.neutral }, { tired: 2.5, sdMargin: 14.5 });
    if (!f) return [];
    const win = Math.max(f.homeWin, 1 - f.homeWin), side = f.homeWin >= 0.5 ? 'home' : 'away';
    return [{ v: 2, id: g.id, start: g.start, time: lagos(g.start), home: g.home, away: g.away, side, pick: g[side],
      chance: Math.round(win * 100), margin: Math.abs(f.margin).toFixed(1), total: Math.round(f.total),
      homePoints: Math.round(f.homePoints), awayPoints: Math.round(f.awayPoints),
      tired: [f.homeTired && g.home, f.awayTired && g.away].filter(Boolean) }];
  });
  // one-time refresh of unplayed picks saved before the back-to-back fix
  await sql`INSERT INTO public.nba_picks (id, data) SELECT x->>'id', x FROM jsonb_array_elements(${JSON.stringify(made)}::jsonb) x
    ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data WHERE public.nba_picks.data->>'v' IS NULL`;
  const saved = (await sql`SELECT data FROM public.nba_picks`).map(r => r.data);
  const results = new Map(stored.map(g => [g.id, g]));
  const record = { won: 0, lost: 0, strong_won: 0, strong_lost: 0 };
  const settled = [];
  for (const p of saved) {
    const g = results.get(p.id);
    if (!g) continue;
    const ok = (g.hp > g.ap) === (p.side === 'home');
    settled.push({ id: p.id, won: ok, score: `${g.hp}-${g.ap}` });
    record[ok ? 'won' : 'lost']++;
    if (p.chance >= 70) record[ok ? 'strong_won' : 'strong_lost']++;
  }
  await saveSettlements(sql, 'nba', settled);
  const open = new Set(upcoming.map(g => g.id));
  return { picks: saved.filter(p => open.has(p.id)).sort((a, b) => b.chance - a.chance), record };
}
