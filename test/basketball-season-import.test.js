import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBasketballSeasonJobs,
  normalizeBasketballTeamSchedule,
  verifyBasketballSeasonCoverage
} from '../lib/basketball-season-import.js';

const leaguePayload = {
  leagueId: '1',
  name: 'NBA',
  country: 'USA',
  payload: { success: true, data: {
    id: 1, name: 'NBA', country: 'USA',
    seasons: [{ season: '2024-25', games: 100, played: 2, first_game: '2024-10-01T00:00:00Z', last_game: '2025-04-01T00:00:00Z' }],
    teams: [{ id: 10, name: 'Team A' }, { id: 20, name: 'Team B' }]
  } }
};
const game = (id, homeId, awayId) => ({
  id, league: { id: 1, name: 'NBA' }, season: '2024-25',
  start: '2024-10-01T00:00:00Z', status: 'FT',
  home: { id: homeId, name: 'Home', score: 100, periods: [25, 25, 25, 25] },
  away: { id: awayId, name: 'Away', score: 90, periods: [20, 20, 25, 25] }
});

test('builds stable team-season jobs from approved league metadata', () => {
  const plan = buildBasketballSeasonJobs([leaguePayload], { floorDate: '2022-01-01', throughDate: '2025-01-01' });
  assert.equal(plan.seasons.length, 1);
  assert.equal(plan.jobs.length, 2);
  assert.deepEqual(plan.jobs.map(job => job.team.id), ['10', '20']);
});

test('rejects mismatched league or season data before it can be imported', () => {
  const plan = buildBasketballSeasonJobs([leaguePayload]);
  assert.throws(() => normalizeBasketballTeamSchedule({ success: true, data: [ { ...game(1, 10, 20), season: '2023-24' } ] }, plan.jobs[0]), /outside the requested league\/season/);
});

test('deduplicates fixtures and requires exact season count plus complete Q1-Q4 scores', () => {
  const plan = buildBasketballSeasonJobs([leaguePayload]);
  const first = normalizeBasketballTeamSchedule({ success: true, count: 1, data: [game(1, 10, 20)] }, plan.jobs[0]);
  const second = normalizeBasketballTeamSchedule({ success: true, count: 1, data: [game(1, 10, 20)] }, plan.jobs[1]);
  const fixtures = [...new Map([...first.fixtures, ...second.fixtures].map(row => [row.event_id, row])).values()];
  assert.equal(verifyBasketballSeasonCoverage(plan.seasons[0], fixtures).complete, false);
  const season = { ...plan.seasons[0], expected_played: 1 };
  assert.equal(verifyBasketballSeasonCoverage(season, fixtures).complete, true);
  fixtures[0].complete_quarters = false;
  assert.equal(verifyBasketballSeasonCoverage(season, fixtures).reason, 'incomplete_quarter_scores');
});

test('refuses a potentially truncated 200-row team response', () => {
  const plan = buildBasketballSeasonJobs([leaguePayload]);
  const data = Array.from({ length: 200 }, (_, index) => game(index + 1, 10, 20));
  assert.throws(() => normalizeBasketballTeamSchedule({ success: true, count: 200, data }, plan.jobs[0]), /200-game API cap/);
});

test('imports only documented final statuses and excludes postponed or cancelled games', () => {
  const plan = buildBasketballSeasonJobs([leaguePayload]);
  const statuses = ['FT', 'AOT', 'POST', 'CANC', 'NS', 'Q1'];
  const response = normalizeBasketballTeamSchedule({
    success: true,
    count: statuses.length,
    data: statuses.map((status, index) => ({ ...game(index + 1, 10, 20), status }))
  }, plan.jobs[0]);

  assert.deepEqual(response.fixtures.map(fixture => fixture.status), ['FT', 'AOT']);
  assert.deepEqual(response.fixtures.map(fixture => fixture.event_id), ['1', '2']);
});
