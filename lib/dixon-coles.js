// Dixon-Coles style ratings: opponent-adjusted attack/defence, recent games weigh more,
// home advantage, and a correction for low scores. One fit per country.
import { buildFootballHistoryFeatures, forecastFootballMatch } from './football-models.js';
const DAY = 86400e3, time = r => new Date(r.scheduled_at).getTime();
const pois = (l, k) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
const tau = (h, a, lh, la, rho) => h === 0 && a === 0 ? 1 - lh * la * rho : h === 0 && a === 1 ? 1 + lh * rho
  : h === 1 && a === 0 ? 1 + la * rho : h === 1 && a === 1 ? 1 - rho : 1;

export function fit(rows, asOf, { halfLife = 365, prior = 3 } = {}) {
  const games = rows.filter(r => time(r) < asOf && asOf - time(r) < halfLife * 4 * DAY)
    .map(r => ({ h: r.home_team_id, a: r.away_team_id, hg: +r.home_score, ag: +r.away_score, w: 0.5 ** ((asOf - time(r)) / DAY / halfLife) }));
  if (games.length < 100) return null;
  const att = new Map(), def = new Map(), played = new Map();
  for (const g of games) for (const id of [g.h, g.a]) { att.set(id, 1); def.set(id, 1); played.set(id, (played.get(id) || 0) + 1); }
  let home = 1.4, away = 1.1;
  const update = (target, other, isAttack) => {
    const got = new Map(), exp = new Map();
    const add = (m, id, v) => m.set(id, (m.get(id) || 0) + v);
    for (const g of games) {
      const [scorerH, concederH] = isAttack ? [g.h, g.a] : [g.a, g.h];
      // home goals belong to the home attack and the away defence
      add(got, scorerH, g.w * g.hg); add(exp, scorerH, g.w * home * other.get(concederH));
      add(got, concederH, g.w * g.ag); add(exp, concederH, g.w * away * other.get(scorerH));
    }
    for (const id of target.keys()) target.set(id, ((got.get(id) || 0) + prior) / ((exp.get(id) || 0) + prior));
  };
  for (let n = 0; n < 15; n++) {
    update(att, def, true); update(def, att, false);
    let hg = 0, he = 0, ag = 0, ae = 0;
    for (const g of games) {
      hg += g.w * g.hg; he += g.w * att.get(g.h) * def.get(g.a);
      ag += g.w * g.ag; ae += g.w * att.get(g.a) * def.get(g.h);
    }
    home = hg / he; away = ag / ae;
  }
  const rates = (h, a) => [Math.min(4.5, home * att.get(h) * def.get(a)), Math.min(4.5, away * att.get(a) * def.get(h))];
  let rho = 0, best = -Infinity;
  for (let r = -0.15; r <= 0.051; r += 0.02) {
    let ll = 0;
    for (const g of games) if (g.hg < 2 && g.ag < 2) { const [lh, la] = rates(g.h, g.a); ll += g.w * Math.log(Math.max(1e-6, tau(g.hg, g.ag, lh, la, r))); }
    // include the normalising effect of rho only through the low-score cells
    if (ll > best) { best = ll; rho = r; }
  }
  return { rates, rho, played };
}

export function forecast(model, h, a) {
  if (!model || (model.played.get(h) || 0) < 6 || (model.played.get(a) || 0) < 6) return null;
  const [lh, la] = model.rates(h, a);
  const f = { home_win: 0, draw: 0, away_win: 0, over_1_5: 0, over_2_5: 0, btts_yes: 0 };
  let total = 0;
  for (let x = 0; x <= 10; x++) for (let y = 0; y <= 10; y++) {
    const p = pois(lh, x) * pois(la, y) * tau(x, y, lh, la, model.rho);
    total += p;
    f[x > y ? 'home_win' : x === y ? 'draw' : 'away_win'] += p;
    if (x + y > 1) f.over_1_5 += p;
    if (x + y > 2) f.over_2_5 += p;
    if (x && y) f.btts_yes += p;
  }
  for (const k in f) f[k] /= total;
  return f;
}

// Walk forward month by month: each forecast only sees matches played before that month
export function walk(rows, from, to, options) {
  const groups = new Map(), out = new Map();
  for (const r of rows) (groups.get(r.country) || groups.set(r.country, []).get(r.country)).push(r);
  for (const group of groups.values()) for (let start = from; start < to; start += 30 * DAY) {
    const month = group.filter(r => time(r) >= start && time(r) < Math.min(to, start + 30 * DAY));
    if (!month.length) continue;
    const model = fit(group, start, options);
    for (const r of month) { const f = forecast(model, r.home_team_id, r.away_team_id); if (f) out.set(r.fixture_id, f); }
  }
  return out;
}

function score(rows, forecasts) {
  let n = 0, hit = 0, brier = 0, o25 = 0, strong = 0, strongHit = 0;
  for (const r of rows) {
    const f = forecasts.get(r.fixture_id);
    if (!f) continue;
    const actual = +r.home_score > +r.away_score ? 0 : +r.home_score === +r.away_score ? 1 : 2;
    const p = [f.home_win, f.draw, f.away_win], top = Math.max(...p);
    n++; if (p.indexOf(top) === actual) hit++;
    p.forEach((v, i) => { brier += (v - (i === actual)) ** 2; });
    o25 += (f.over_2_5 - (+r.home_score + +r.away_score > 2)) ** 2;
    if (top >= 0.6) { strong++; if (p.indexOf(top) === actual) strongHit++; }
  }
  return { matches: n, accuracy: hit / n, brier: brier / n, over25_brier: o25 / n, strong_picks: strong, strong_accuracy: strongHit / strong };
}

export function compare(rows) {
  const end = Math.max(...rows.map(time)) + 1, testFrom = end - 365 * DAY, tuneFrom = testFrom - 365 * DAY;
  const inside = (a, b) => rows.filter(r => time(r) >= a && time(r) < b);
  // settings are chosen on the earlier year, then judged on the latest year
  const tried = [180, 365, 730].flatMap(halfLife => [3, 8].map(prior => ({ halfLife, prior })))
    .map(o => ({ ...o, brier: score(inside(tuneFrom, testFrom), walk(rows, tuneFrom, testFrom, o)).brier }))
    .sort((a, b) => a.brier - b.brier);
  const dc = walk(rows, testFrom, end, tried[0]);
  const old = new Map();
  for (const r of buildFootballHistoryFeatures(rows)) {
    if (!dc.has(r.fixture_id) || r.home_prior_games < 3 || r.away_prior_games < 3) continue;
    const f = forecastFootballMatch(r, { shrinkage: 12 });
    if (f) old.set(r.fixture_id, f);
  }
  const same = inside(testFrom, end).filter(r => dc.has(r.fixture_id) && old.has(r.fixture_id));
  return { settings: tried[0], current_model: score(same, old), new_model: score(same, dc) };
}
