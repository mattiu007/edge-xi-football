// Rows from the nblR results file as [date, homeId, awayId, homePoints, awayPoints, neutral, startIso, homeName, awayName].
// Unplayed games have an empty date in position 0 and keep their start time in position 6.
export function parseCsv(text) {
  const lines = [], cell = /("(?:[^"]|"")*"|[^,]*)(,|$)/g;
  const split = line => [...line.matchAll(cell)].map(m => m[1].replace(/^"|"$/g, '').replaceAll('""', '"'));
  const [head, ...body] = text.trim().split(/\r?\n/);
  const names = split(head);
  for (const line of body) {
    const v = split(line), r = Object.fromEntries(names.map((n, i) => [n, v[i]]));
    const start = r.match_time_utc && r.match_time_utc !== 'NA' ? `${r.match_time_utc.replace(' ', 'T').replace(/Z$/, '')}Z` : null;
    if (!start || !r.home_team_id || !r.away_team_id) continue;
    const hp = Number(r.home_score_string), ap = Number(r.away_score_string);
    const played = r.match_status === 'COMPLETE' && hp > 0 && ap > 0;
    lines.push([played ? start.slice(0, 10) : '', r.home_team_id, r.away_team_id, played ? hp : null, played ? ap : null,
      r.at_neutral_venue === '1' ? 1 : 0, start, r.home_team_name, r.away_team_name, r.match_id, r.match_status]);
  }
  return lines;
}
