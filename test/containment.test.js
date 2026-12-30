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
