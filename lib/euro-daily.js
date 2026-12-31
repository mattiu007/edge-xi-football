// EuroLeague and EuroCup picks from Euroleague Basketball's public data service (no key).
import { parseCsv } from './nbl-csv.js';
import { NBL_RESULTS_CSV } from './basketball-nbl-public-source.js';
import { saveSettlements } from './settlement.js';
import { fit, predictGame, backtest } from './nba-model.js';

const NAMES = { E: 'EuroLeague', U: 'EuroCup' };
const lagos = iso => new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function parseGames(json, comp, season) {
  return (Array.isArray(json) ? json : json.data || []).flatMap(g => {
    const h = g.local?.club, a = g.road?.club, when = g.utcDate || g.date;
    const home = h?.code || h?.tvCode, away = a?.code || a?.tvCode;
    if (!home || !away || !when) return [];
    const hp = Number(g.local.score) || 0, ap = Number(g.road.score) || 0;
    return [{ id: `${comp}${season}-${g.gameCode}`, start: when, date: String(when).slice(0, 10), h: home, a: away,
      home: h.name, away: a.name, hp, ap, neutral: g.isNeutralVenue ? 1 : 0, done: g.played === true && hp > 0 && ap > 0, played: g.played === true }];
  });
}

async function season(comp, year) {
  const url = `https://api-live.euroleague.net/v2/competitions/${comp}/seasons/${comp}${year}/games`;
  const r = await fetch(url, { signal: AbortSignal.timeout(9000), headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`${NAMES[comp]} ${year} returned HTTP ${r.status}`);
  return parseGames(await r.json(), comp, year);
}

async function nbl() {
  const r = await fetch(NBL_RESULTS_CSV, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`NBL file returned HTTP ${r.status}`);
  return parseCsv(await r.text()).map(([, h, a, hp, ap, neutral, start, home, away, id, status]) => ({ id: `N-${id}`, start, date: start.slice(0, 10),
    h, a, home, away, hp, ap, neutral, done: status === 'COMPLETE' && hp > 0 && ap > 0, played: status !== 'SCHEDULED' }));
}

export async function euroPredictions(sql, now = new Date()) {
  await sql`CREATE TABLE IF NOT EXISTS public.euro_picks (id text PRIMARY KEY, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`;
  const current = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  const made = [], problems = [], tests = [], results = new Map(), open = new Set();
  await Promise.all([...Object.keys(NAMES), 'N'].map(async comp => {
    const name = NAMES[comp] || 'NBL';
    const loaded = await Promise.allSettled(comp === 'N' ? [nbl()] : [3, 2, 1, 0].map(back => season(comp, current - back)));
    problems.push(...loaded.filter(x => x.status === 'rejected').map(x => x.reason.message));
    const games = loaded.flatMap(x => x.value || []);
    const done = games.filter(g => g.done);
    for (const g of done) results.set(g.id, g);
    const rows = done.map(g => [g.date, g.h, g.a, g.hp, g.ap, g.neutral]).sort((x, y) => x[0].localeCompare(y[0]));
    const options = comp === 'N' ? { halfLife: 60, prior: 8, tired: 1.5 } : { halfLife: 90, prior: 3, tired: 1.5 };
    // test each competition on last season and this one before trusting it
    const test = backtest(rows, `${current - 1}-09-01`, now.toISOString().slice(0, 10), options);
    if (test.n) tests.push({ league: name, games: test.n, accuracy: Math.round(test.accuracy * 100),
      home: Math.round(test.homeAlwaysWins * 100), strong: test.strong, strongAccuracy: test.strong ? Math.round(test.strongAccuracy * 100) : 0 });
    const next = games.filter(g => !g.played && Date.parse(g.start) > now && Date.parse(g.start) < now.getTime() + 96 * 3600e3);
    const schedule = [...rows, ...next.map(g => [g.date, g.h, g.a])];
    for (const g of next) {
      const f = predictGame(fit(rows, g.date, options), schedule, { date: g.date, home: g.h, away: g.a, neutral: g.neutral },
        { ...options, sdMargin: test.marginSd || 12 });
      if (!f) continue;
      const side = f.homeWin >= 0.5 ? 'home' : 'away';
      open.add(g.id);
      made.push({ id: g.id, league: name, start: g.start, time: lagos(g.start), home: g.home, away: g.away, side, pick: g[side],
        chance: Math.round(Math.max(f.homeWin, 1 - f.homeWin) * 100), margin: Math.abs(f.margin).toFixed(1), total: Math.round(f.total),
        homePoints: Math.round(f.homePoints), awayPoints: Math.round(f.awayPoints),
        tired: [f.homeTired && g.home, f.awayTired && g.away].filter(Boolean) });
    }
  }));
  await sql`INSERT INTO public.euro_picks (id, data) SELECT x->>'id', x FROM jsonb_array_elements(${JSON.stringify(made)}::jsonb) x
    ON CONFLICT (id) DO NOTHING`;
  const saved = (await sql`SELECT data FROM public.euro_picks`).map(r => r.data);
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
  await saveSettlements(sql, 'europe', settled);
  return { picks: saved.filter(p => open.has(p.id)).sort((a, b) => b.chance - a.chance), record, tests, problems };
}
