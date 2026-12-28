import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOpenFootballJson,
  parseOpenFootballTxt,
  parseOpenFootballSource
} from '../lib/openfootball-history.js';

test('parses football.json full-time and half-time scores',()=>{
  const rows=parseOpenFootballJson(JSON.stringify({matches:[
    {date:'2024-08-10',time:'15:00',team1:'Home FC',team2:'Away FC',score:{ht:[1,0],ft:[2,1]}},
    {date:'2024-08-11',team1:'Next Home',team2:'Next Away',score:{ft:[0,0]}}
  ]}),{season:'2024-25'});
  assert.equal(rows.length,2);
  assert.equal(rows[0].home_score,2);
  assert.equal(rows[0].ht_home_score,1);
  assert.equal(rows[1].ht_home_score,null);
});

test('parses Football.TXT v-separated results and season rollover dates',()=>{
  const source={season:'2024-25',format:'footballtxt'};
  const rows=parseOpenFootballTxt(`= Scottish Premiership 2024/25
# Date       Sat Aug 3 2024 - Sun May 18 2025 (288d)
# Matches    2

▪ 1. Round
  Sat Aug 3 2024
    12:30  Heart of Midlothian     v Rangers FC               0-0 (0-0)
  Sat Feb 1
    15:00  Celtic FC               v Aberdeen FC              2-1 (1-0)
`,source);
  assert.equal(rows.length,2);
  assert.equal(rows[0].home,'Heart of Midlothian');
  assert.equal(rows[0].away_score,0);
  assert.equal(rows[1].date,'2025-02-01');
  assert.equal(rows[1].ht_home_score,1);
});

test('parses Football.TXT score-between-team format used by Swiss files',()=>{
  const rows=parseOpenFootballSource(`= Swiss Super League 2024/25
# Dates    Sat Jul 20 2024 - Sat May 24 2025 (308d)
# Matches  2

▪ Matchday 1
  Sat Jul 20 2024
    18:00  FC Lugano               2-1 (0-1)  Grasshopper Club Zürich
    20:30  FC Winterthur           1-0         FC St. Gallen
`,{season:'2024-25',format:'footballtxt'});
  assert.equal(rows.length,2);
  assert.equal(rows[0].home,'FC Lugano');
  assert.equal(rows[0].away,'Grasshopper Club Zürich');
  assert.equal(rows[0].ht_away_score,1);
  assert.equal(rows[1].home_score,1);
  assert.equal(rows[1].ht_home_score,null);
});
