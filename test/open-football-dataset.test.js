import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFootballResultsCsv } from '../lib/open-football-dataset.js';

test('CSV parser handles BOM, CRLF, quoted commas and score fields', () => {
  const csv = '\uFEFFmatch_date,home_team,away_team,ft_result,ht_result\r\n2024-01-01,"Team, One",Team Two,2 : 1,1 : 0\r\n';
  const rows = parseFootballResultsCsv(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].match_date, '2024-01-01');
  assert.equal(rows[0].home_team, 'Team, One');
  assert.equal(rows[0].ft_result, '2 : 1');
  assert.match(rows[0].ft_result, /^\d+\s*:\s*\d+$/);
});

test('CSV parser preserves embedded newlines in quoted fields', () => {
  const rows = parseFootballResultsCsv('name,notes\nTeam,"line one\nline two"\n');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].notes, 'line one\nline two');
});
