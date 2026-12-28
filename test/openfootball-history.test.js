import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOpenFootballJson,
  parseOpenFootballTxt,
  parseOpenFootballSource
} from '../lib/openfootball-history.js';
import { buildOpenFootballRows, normalizeOpenFootballTeamName } from '../lib/openfootball-import.js';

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


test('builds stable import identities, preserves source metadata and rejects future results',()=>{
  const source={repo:'openfootball/champions-league',path:'2024-25/cl.txt',code:'cl',name:'UEFA Champions League',country:'Europe',season:'2024-25'};
  const rows=[
    {source_index:10,date:'2024-09-17',time:'18:45',home:'FC Bayern München (GER)',away:'Aston Villa FC (ENG)',home_score:3,away_score:0,ht_home_score:2,ht_away_score:0,round:'League Matchday 1',finished:true},
    {source_index:11,date:'2027-01-01',home:'Future FC',away:'Future United',home_score:1,away_score:0,finished:true},
    {source_index:12,date:'2024-09-18',home:'Scheduled FC',away:'Scheduled United',home_score:null,away_score:null,finished:false}
  ];
  const built=buildOpenFootballRows(source,rows,'2026-12-28');
  assert.equal(normalizeOpenFootballTeamName('FC Bayern München (GER)'),'FC Bayern München');
  assert.equal(built.fixtures.length,1);
  assert.equal(built.fixtures[0].home_id,'fc-bayern-munchen');
  assert.equal(built.fixtures[0].scheduled_at,'2024-09-17T12:00:00.000Z');
  assert.equal(built.fixtures[0].raw_data.ht_home_score,2);
  assert.equal(built.fixtures[0].raw_data.licence,'CC0-1.0');
  assert.equal(built.teams.length,2);
  assert.equal(built.skipped_rows,2);
});
