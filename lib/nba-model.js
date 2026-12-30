// NBA ratings: opponent-adjusted attack and defence in points, recent games weigh more,
// home advantage and a penalty for playing on consecutive days.
const DAY = 86400e3;
// rows: [date, homeId, awayId, homePoints, awayPoints, neutral]
export function fit(rows, date, { halfLife = 60, prior = 5 } = {}) {
  const now = Date.parse(date);
  const games = rows.filter(r => r[0] < date && now - Date.parse(r[0]) < 500 * DAY)
    .map(r => ({ h: r[1], a: r[2], hp: r[3], ap: r[4], n: r[5], w: 0.5 ** ((now - Date.parse(r[0])) / DAY / halfLife) }));
  if (games.length < 200) return null;
  const sum = games.reduce((s, g) => s + g.w, 0);
  const mu = games.reduce((s, g) => s + g.w * (g.hp + g.ap) / 2, 0) / sum;
  const hfa = games.reduce((s, g) => s + g.w * (g.n ? 0 : g.hp - g.ap), 0) / sum;
  const att = {}, def = {};
  for (const g of games) for (const id of [g.h, g.a]) { att[id] = 0; def[id] = 0; }
  for (let i = 0; i < 20; i++) for (const [target, other, attack] of [[att, def, true], [def, att, false]]) {
    const acc = {}, wt = {};
    for (const g of games) {
      const edge = g.n ? 0 : hfa / 2;
      for (const [scorer, conceder, pts, e] of [[g.h, g.a, g.hp, edge], [g.a, g.h, g.ap, -edge]]) {
        const id = attack ? scorer : conceder;
        acc[id] = (acc[id] || 0) + g.w * (pts - mu - e - other[attack ? conceder : scorer]);
        wt[id] = (wt[id] || 0) + g.w;
      }
    }
    for (const id in target) target[id] = (acc[id] || 0) / ((wt[id] || 0) + prior);
  }
  return { mu, hfa, att, def };
}

const phi = z => { const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const p = 0.3989423 * Math.exp(-z * z / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p; };

export function playedYesterday(rows, id, date) {
  const y = new Date(Date.parse(date) - DAY).toISOString().slice(0, 10);
  return rows.some(r => r[0] === y && (r[1] === id || r[2] === id));
}

export function predictGame(model, rows, { date, home, away, neutral = 0 }, { tired = 1.5, sdMargin = 13.5 } = {}) {
  if (!model || !(home in model.att) || !(away in model.att)) return null;
  const edge = neutral ? 0 : model.hfa / 2;
  const hb = playedYesterday(rows, home, date), ab = playedYesterday(rows, away, date);
  const hp = model.mu + edge + model.att[home] + model.def[away] - (hb ? tired : 0);
  const ap = model.mu - edge + model.att[away] + model.def[home] - (ab ? tired : 0);
  return { homePoints: hp, awayPoints: ap, margin: hp - ap, total: hp + ap, homeWin: phi((hp - ap) / sdMargin), homeTired: hb, awayTired: ab };
}

export function backtest(rows, from, to, options) {
  let n = 0, hit = 0, brier = 0, me = 0, te = 0, me2 = 0, strong = 0, strongHit = 0, home = 0, week = null, model = null;
  for (const r of rows) {
    if (r[0] < from || r[0] >= to) continue;
    const w = Math.floor(Date.parse(r[0]) / DAY / 7);
    if (w !== week) { week = w; model = fit(rows, r[0], options); }
    const f = predictGame(model, rows, { date: r[0], home: r[1], away: r[2], neutral: r[5] }, options);
    if (!f) continue;
    const margin = r[3] - r[4], won = margin > 0, p = Math.max(f.homeWin, 1 - f.homeWin), ok = (f.homeWin >= 0.5) === won;
    n++; hit += ok; home += won; brier += (f.homeWin - won) ** 2;
    me += Math.abs(f.margin - margin); me2 += (f.margin - margin) ** 2; te += Math.abs(f.total - r[3] - r[4]);
    if (p >= 0.7) { strong++; strongHit += ok; }
  }
  return { n, accuracy: hit / n, homeAlwaysWins: home / n, brier: brier / n, marginError: me / n, marginSd: Math.sqrt(me2 / n), totalError: te / n, strong, strongAccuracy: strongHit / strong };
}
