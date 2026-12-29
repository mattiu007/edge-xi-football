export const NBL_RESULTS_CSV = 'https://github.com/JaseZiv/nblr_data/releases/download/match_results/results_wide.csv';
export const NBL_TEAM_BOX_CSV = 'https://github.com/JaseZiv/nblr_data/releases/download/box_team/box_team.csv';
export const NBL_SOURCE = 'https://github.com/JaseZiv/nblr_data';
export const NBL_DATA_RIGHTS = 'unverified';

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n') { row.push(field.replace(/\r$/, '')); if (row.some(value => value !== '')) rows.push(row); row = []; field = ''; }
    else field += char;
  }
  if (field !== '' || row.length) { row.push(field.replace(/\r$/, '')); if (row.some(value => value !== '')) rows.push(row); }
  if (!rows.length) return [];
  const headers = rows.shift().map(value => value.trim());
  return rows.map(values => Object.fromEntries(headers.map((header,index)=>[header,values[index] ?? ''])));
}

const num = value => value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : null;
const dateTime = value => {
  const text = String(value || '').trim();
  if (!text) return null;
  const normalized = text.includes('T') ? text : text.replace(' ', 'T') + 'Z';
  return Number.isFinite(Date.parse(normalized)) ? new Date(normalized).toISOString() : null;
};

export function normalizeNblCsv(resultsText, boxText) {
  const results = parseCsv(resultsText);
  const boxes = parseCsv(boxText);
  const boxesByMatch = new Map();
  for (const box of boxes) {
    const key = String(box.match_id || '');
    if (!key) continue;
    const list = boxesByMatch.get(key) || [];
    list.push(box);
    boxesByMatch.set(key,list);
  }
  const fixtures = [];
  const seen = new Set();
  for (const row of results) {
    const matchId = String(row.match_id || '');
    if (!matchId || seen.has(matchId) || String(row.match_status || '').toUpperCase() !== 'COMPLETE') continue;
    const homeScore = num(row.home_score_string);
    const awayScore = num(row.away_score_string);
    const scheduledAt = dateTime(row.match_time_utc);
    if (homeScore === null || awayScore === null || !scheduledAt ||
        !row.home_team_id || !row.away_team_id || !row.home_team_name || !row.away_team_name) continue;
    seen.add(matchId);
    const matchBoxes = boxesByMatch.get(matchId) || [];
    const homeBox = matchBoxes.find(box => String(box.home_away).toLowerCase() === 'home');
    const awayBox = matchBoxes.find(box => String(box.home_away).toLowerCase() === 'away');
    let quarters = null;
    if (homeBox && awayBox) {
      const homePeriods = [1,2,3,4].map(period => num(homeBox['p'+period+'_score']));
      const awayPeriods = [1,2,3,4].map(period => num(awayBox['p'+period+'_score']));
      const homeBoxFinal = num(homeBox.full_score) ?? num(homeBox.score);
      const awayBoxFinal = num(awayBox.full_score) ?? num(awayBox.score);
      const complete = homePeriods.every(value => value !== null) && awayPeriods.every(value => value !== null);
      const identityMatches = homeBoxFinal === homeScore && awayBoxFinal === awayScore;
      const homeRegulation = homePeriods.reduce((sum,value)=>sum+(value ?? 0),0);
      const awayRegulation = awayPeriods.reduce((sum,value)=>sum+(value ?? 0),0);
      const overtimePeriods = num(row.extra_periods_used);
      const sumsFit = overtimePeriods === 0
        ? homeRegulation === homeScore && awayRegulation === awayScore
        : overtimePeriods !== null && overtimePeriods > 0 &&
          homeRegulation <= homeScore && awayRegulation <= awayScore;
      if (complete && identityMatches && sumsFit) quarters = homePeriods.map((value,index)=>[value,awayPeriods[index]]);
    }
    fixtures.push({
      event_id:'nblr:'+matchId, source_game_id:matchId, season:String(row.season || ''),
      scheduled_at:scheduledAt,
      home_id:'nblr:'+String(row.home_team_id), away_id:'nblr:'+String(row.away_team_id),
      home_name:String(row.home_team_name), away_name:String(row.away_team_name),
      home_score:homeScore, away_score:awayScore, quarters,
      overtime_periods:num(row.extra_periods_used),
      neutral_site:String(row.at_neutral_venue || '0') === '1'
    });
  }
  return {
    source:'nblR published CSV data', source_url:NBL_SOURCE,
    data_rights:NBL_DATA_RIGHTS, result_rows:results.length,
    team_box_rows:boxes.length, fixtures
  };
}

export async function readNblHistory() {
  const [resultsResponse,boxResponse] = await Promise.all([
    fetch(NBL_RESULTS_CSV,{headers:{Accept:'text/csv'},signal:AbortSignal.timeout(30000)}),
    fetch(NBL_TEAM_BOX_CSV,{headers:{Accept:'text/csv'},signal:AbortSignal.timeout(30000)})
  ]);
  if (!resultsResponse.ok || !boxResponse.ok) throw new Error('NBL historical CSV source could not be read.');
  const [resultsText,boxText] = await Promise.all([resultsResponse.text(),boxResponse.text()]);
  return normalizeNblCsv(resultsText,boxText);
}

export function validateNblHistory(result) {
  const fixtures = result?.fixtures || [];
  const ids = new Set(), errors = [];
  for (const fixture of fixtures) {
    if (ids.has(fixture.event_id)) errors.push('duplicate_match_id:'+fixture.event_id);
    ids.add(fixture.event_id);
    if (fixture.quarters) {
      const homeRegulation = fixture.quarters.reduce((sum,pair)=>sum+pair[0],0);
      const awayRegulation = fixture.quarters.reduce((sum,pair)=>sum+pair[1],0);
      if (homeRegulation > fixture.home_score || awayRegulation > fixture.away_score) errors.push('quarter_sum_exceeds_final:'+fixture.event_id);
    }
  }
  return {
    ok:errors.length===0 && fixtures.length>0,
    fixtures:fixtures.length,
    full_game_only:fixtures.filter(f=>!f.quarters).length,
    complete_quarter_fixtures:fixtures.filter(f=>f.quarters?.length===4).length,
    first_date:fixtures.map(f=>f.scheduled_at).sort()[0]||null,
    last_date:fixtures.map(f=>f.scheduled_at).sort().at(-1)||null,
    data_rights:NBL_DATA_RIGHTS,
    errors
  };
}
