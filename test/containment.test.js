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
