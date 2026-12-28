import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeNblCsv, validateNblHistory } from '../lib/basketball-nbl-public-source.js';

test('joins NBL full-game results to period box scores by match id and home-away side', () => {
  const results = [
    'match_id,season,match_status,home_team_id,home_team_name,home_score_string,away_team_id,away_team_name,away_score_string,match_time_utc,at_neutral_venue,extra_periods_used',
    '1001,2021-2022,COMPLETE,10,"Sydney, Kings",90,20,Perth Wildcats,85,2022-01-01 09:00:00,0,0'
  ].join('\n');
  const boxes = [
    'match_id,home_away,name,score,full_score,p1_score,p2_score,p3_score,p4_score,ot_score',
    '1001,home,"Sydney, Kings",90,90,20,25,22,23,',
    '1001,away,Perth Wildcats,85,85,19,21,20,25,'
  ].join('\n');
  const result = normalizeNblCsv(results,boxes);
  assert.equal(result.fixtures.length,1);
  assert.deepEqual(result.fixtures[0].quarters,[[20,19],[25,21],[22,20],[23,25]]);
  assert.equal(result.fixtures[0].home_score,90);
  assert.equal(validateNblHistory(result).ok,true);
});

test('retains full-game-only historic results when quarter box scores do not exist', () => {
  const results = [
    'match_id,season,match_status,home_team_id,home_team_name,home_score_string,away_team_id,away_team_name,away_score_string,match_time_utc,at_neutral_venue,extra_periods_used',
    '2001,1980,COMPLETE,10,Home,80,20,Away,75,1980-01-01 09:00:00,0,0'
  ].join('\n');
  const result = normalizeNblCsv(results,'match_id,home_away,full_score,p1_score,p2_score,p3_score,p4_score\n');
  assert.equal(result.fixtures.length,1);
  assert.equal(result.fixtures[0].quarters,null);
  assert.equal(validateNblHistory(result).full_game_only,1);
});
