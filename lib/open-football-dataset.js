const BASE = 'https://raw.githubusercontent.com/ddevetak/football-results-dataset/main/';
const TARGETS = [
  {name:'Premier League',country:'England',code:'premier',file:'leagues/england-premier-league.csv'},
  {name:'Championship',country:'England',code:'cha',file:'leagues/england-championship.csv'},
  {name:'League One',country:'England',code:'eng1',file:'leagues/england-league-one.csv'},
  {name:'League Two',country:'England',code:'eng2',file:'leagues/england-league-two.csv'},
  {name:'National League',country:'England',code:'national',file:'leagues/england-national-league.csv'},
  {name:'Indian Super League',country:'India',code:'india1',file:'leagues/india-isl.csv'}
];

export function parseFootballResultsCsv(text) {
  const rows=[]; let row=[], field='', quoted=false;
  for(let i=0;i<text.length;i++) {
    const c=text[i], next=text[i+1];
    if(quoted) {
      if(c==='"' && next==='"'){field+='"';i++;}
      else if(c==='"') quoted=false;
      else field+=c;
    } else if(c==='"') quoted=true;
    else if(c===','){row.push(field);field='';}
    else if(c==='\n'){row.push(field);rows.push(row);row=[];field='';}
    else if(c!=='\r') field+=c;
  }
  if(field.length||row.length){row.push(field);rows.push(row);}
  if(!rows.length) return [];
  const headers=rows.shift().map((h,i)=>i===0?h.replace(/^\uFEFF/,'').trim():h.trim());
  return rows.filter(r=>r.some(v=>v!=='' )).map(r=>Object.fromEntries(headers.map((h,i)=>[h,r[i]??''])));
}

export async function auditOpenFootballDataset() {
  const manifestResponse=await fetch(BASE+'leagues.csv',{headers:{Accept:'text/csv'},signal:AbortSignal.timeout(15000)});
  if(!manifestResponse.ok) throw new Error('Open dataset manifest unavailable: HTTP '+manifestResponse.status);
  const manifest=parseFootballResultsCsv(await manifestResponse.text());
  const sourceRows=[];
  for(const target of TARGETS) {
    const listed=manifest.find(row=>row.league===target.code && row.country===target.country);
    if(!listed) {
      sourceRows.push({...target,listed:false,manifest_matches:0,actual_rows:0,valid_scores:0,missing_half_time:0,seasons:[],state:'not_in_source_manifest'});
      continue;
    }
    const response=await fetch(BASE+target.file,{headers:{Accept:'text/csv'},signal:AbortSignal.timeout(15000)});
    if(!response.ok) {
      sourceRows.push({...target,listed:true,manifest_matches:Number(listed.matches||0),actual_rows:null,valid_scores:null,missing_half_time:null,seasons:(listed.seasons||'').split(' ').filter(Boolean),state:'file_unavailable_http_'+response.status});
      continue;
    }
    const rows=parseFootballResultsCsv(await response.text());
    const valid=rows.filter(row=>/^\d+\s*:\s*\d+$/.test(row.ft_result||''));
    const missingHalf=rows.filter(row=>!/^\d+\s*:\s*\d+$/.test(row.ht_result||'')).length;
    const seasons=[...new Set(rows.map(row=>row.season).filter(Boolean))].sort();
    sourceRows.push({
      ...target,listed:true,manifest_matches:Number(listed.matches||0),actual_rows:rows.length,
      valid_scores:valid.length,missing_half_time:missingHalf,seasons,
      first_date:rows.map(row=>row.match_date).filter(Boolean).sort()[0]||null,
      last_date:rows.map(row=>row.match_date).filter(Boolean).sort().at(-1)||null,
      state:valid.length===rows.length?'ready':'partial_score_gaps'
    });
  }
  const available=sourceRows.filter(row=>row.state==='ready');
  const gaps=sourceRows.filter(row=>row.state!=='ready');
  return {
    ok:true,read_only:true,database_writes:0,provider_requests:0,
    source:'football-results-dataset',source_url:'https://github.com/ddevetak/football-results-dataset',
    licence:'CC BY 4.0',source_description:'Public CSV dataset of completed football matches, half-time/full-time scores, UTC kick-off and goal minutes.',
    source_coverage:{target_leagues:TARGETS.length,ready_leagues:available.length,review_or_missing:gaps.length,
      rows:available.reduce((sum,row)=>sum+(row.actual_rows||0),0),
      valid_full_time_scores:available.reduce((sum,row)=>sum+(row.valid_scores||0),0)},
    leagues:sourceRows,
    limitations:[
      'This supplemental source covers only six configured competitions and does not define Edge XI product coverage.',
      'Available seasons are 2023-2024, 2024-2025 and 2025-2026; it does not fill 2022-2023.',
      'It does not provide xG, shots, lineups or player-level statistics.',
      'It does provide half-time and full-time scores, enabling full-match and half-time result features.',
      'Cup competitions, Liga MX, Liga de Expansión MX and USL Championship are not covered by this source.'
    ],
    next_step:'Use this source for the verified overlapping league seasons, then use additional open datasets for remaining competitions and older seasons. Reserve SportAPI for unmatched gaps and ongoing/current fixtures.',
    attribution:'Dataset by Damir Devetak / football-charts.com. CC BY 4.0 attribution must be retained in imported row metadata and product documentation.'
  };
}
