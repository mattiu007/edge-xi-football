// The same match can be stored twice by two sources with slightly different team names.
// This drops the extra copy at read time; nothing is deleted from the database.
const short = name => String(name || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 4);
const RANK = { 'api-football': 0, 'football-data': 1, 'football-data-hf': 2 };

export function dedupeMatches(rows) {
  const seen = new Map(), drop = new Set();
  for (const r of [...rows].sort((a, b) => (RANK[a.provider] ?? 9) - (RANK[b.provider] ?? 9))) {
    if (!r.home_name || !r.away_name) continue;
    const key = [r.country, short(r.home_name), short(r.away_name), Number(r.home_score), Number(r.away_score)].join('|');
    const day = Math.floor(new Date(r.scheduled_at).getTime() / 86400e3);
    const days = seen.get(key) || [];
    if (days.some(d => Math.abs(d - day) <= 1)) drop.add(r.fixture_id);
    else seen.set(key, [...days, day]);
  }
  return rows.filter(r => !drop.has(r.fixture_id));
}
