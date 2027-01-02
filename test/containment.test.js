import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { kickoff } from '../lib/daily-predictions.js';

test('UK kick-off converts to UTC in winter and summer', () => {
  assert.equal(kickoff('2026-12-30', '19:45'), Date.parse('2026-12-30T19:45:00Z'));
  assert.equal(kickoff('2026-08-15', '15:00'), Date.parse('2026-08-15T14:00:00Z'));
});

test('no odds wording or STRONG label is shown', () => {
  for (const file of ['../app.html', '../api/data-coverage.js', '../lib/daily-predictions.js']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /fairOdds|only worth it|Take only above|STRONG:|· STRONG|' STRONG'/);
  }
});

test('a result stored by two sources is counted once; a later rematch is kept', async () => {
  const { dedupeMatches } = await import('../lib/dedupe.js');
  const row = (id, provider, home, date) => ({ fixture_id: id, provider, country: 'England', home_name: home,
    away_name: 'Altrincham', home_score: 1, away_score: 0, scheduled_at: date });
  const out = dedupeMatches([row(1, 'football-data-hf', 'Aldershot', '2024-03-01T15:00:00Z'),
    row(2, 'api-football', 'Aldershot Town', '2024-03-01T00:00:00Z'), row(3, 'api-football', 'Aldershot Town', '2024-09-01T00:00:00Z')]);
  assert.deepEqual(out.map(r => r.fixture_id), [2, 3]);
});

test('the scheduled run refuses callers without the secret', async () => {
  const { default: handler } = await import('../api/data-coverage.js');
  delete process.env.CRON_SECRET;
  let code;
  const res = { setHeader() {}, status(c) { code = c; return this; }, json() {}, send() {} };
  await handler({ method: 'GET', query: { cron: '1' }, headers: {} }, res);
  assert.equal(code, 401);
  process.env.CRON_SECRET = 'x';
  await handler({ method: 'GET', query: { cron: '1' }, headers: { authorization: 'Bearer y' } }, res);
  assert.equal(code, 401);
});

test('merged club spellings still match the source files', async () => {
  const { matchTeam } = await import('../lib/results-gap-import.js');
  assert.equal(matchTeam('Kidderminster', [{ id: 1, name: 'Kidderminster Harriers' }]).id, 1);
  assert.equal(matchTeam('Dorking', [{ id: 2, name: 'Dorking Wanderers' }]).id, 2);
});

test('history joins each pick to its stored result and keeps unsettled picks', async () => {
  const { mergeHistory } = await import('../lib/settlement.js');
  const pick = (id, date) => ({ sport: 'nba', id, created_at: '2026-12-30T00:00:00Z', data: { start: `${date}T01:00Z`, home: 'A', away: 'B', pick: 'A', chance: 60 } });
  const out = mergeHistory([pick('1', '2026-12-29'), pick('2', '2026-12-31')], [{ sport: 'nba', pick_id: '1', won: true, score: '100-90' }]);
  assert.deepEqual(out.map(h => h.won), [null, true]);
});

test('NBL file rows separate played and scheduled games', async () => {
  const { parseCsv } = await import('../lib/nbl-csv.js');
  const head = 'match_id,match_status,home_team_id,away_team_id,home_score_string,away_score_string,match_time_utc,at_neutral_venue,home_team_name,away_team_name';
  const rows = parseCsv(`${head}\n1,COMPLETE,h,a,90,80,2026-12-27T06:00:00,0,"H, one",A\n2,SCHEDULED,h,a,NA,NA,2027-01-02T06:00:00,NA,H,A`);
  assert.equal(rows[0][0], '2026-12-27'); assert.equal(rows[0][7], 'H, one'); assert.equal(rows[1][0], '');
});

test('every market is compared with the final score', async () => {
  const { markets } = await import('../lib/settlement.js');
  const f = markets('football', { home: 'A', away: 'B', pick: 'A win', confidence: 55, over15: 80, over25: 42, btts: 60 }, '2-0');
  assert.deepEqual(f.map(m => [m.said, m.ok]), [['A win', true], ['Over 1.5', true], ['Under 2.5', true], ['Yes', false]]);
  const b = markets('nba', { home: 'W', away: 'R', pick: 'R', chance: 61, margin: '4.0', total: 224, homePoints: 110, awayPoints: 114 }, '106-105');
  assert.equal(b[0].ok, false); assert.equal(b[1].happened, 'Lost by 1'); assert.equal(b[2].happened, '211, off by 13');
});

test('history carries the usual league rate for goal markets only', async () => {
  const { mergeHistory } = await import('../lib/settlement.js');
  const [h] = mergeHistory([{ sport: 'football', id: 'x', created_at: '2027-01-01T00:00:00Z',
    data: { date: '2027-01-02', country: 'England', league: 'Premier League', home: 'A', away: 'B', pick: 'A win', confidence: 50, over15: 80, over25: 60, btts: 55 } }],
    [], { 'England Premier League': { over15: 78, over25: 55, btts: 52 } });
  assert.deepEqual(h.markets.map(m => m.usual), [undefined, 78, 55, 52]);
});
