const RAW = 'https://raw.githubusercontent.com/';
const MONTHS = {Jan:1,Feb:2,Mar:3,Apr:4,May:5,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12};

export const OPENFOOTBALL_SOURCES = [
  ...['2022-23','2023-24','2024-25','2025-26'].flatMap(season => [
    {repo:'openfootball/football.json',path:`${season}/de.1.json`,format:'json',code:'de.1',name:'German Bundesliga',country:'Germany',sportapi_league_id:'2',season},
    {repo:'openfootball/football.json',path:`${season}/es.1.json`,format:'json',code:'es.1',name:'Spanish La Liga',country:'Spain',sportapi_league_id:'1',season},
    {repo:'openfootball/football.json',path:`${season}/nl.1.json`,format:'json',code:'nl.1',name:'Dutch Eredivisie',country:'Netherlands',sportapi_league_id:'8',season},
    {repo:'openfootball/football.json',path:`${season}/pt.1.json`,format:'json',code:'pt.1',name:'Portuguese Primeira Liga',country:'Portugal',sportapi_league_id:'13',season}
  ]),
  ...['2024-25','2025-26'].map(season => ({
    repo:'openfootball/football.json',path:`${season}/be.1.json`,format:'json',code:'be.1',name:'Belgian Pro League',country:'Belgium',sportapi_league_id:'5',season
  })),
  {repo:'openfootball/football.json',path:'2024-25/sco.1.json',format:'json',code:'sco.1',name:'Scottish Premiership',country:'Scotland',sportapi_league_id:'88',season:'2024-25'},
  ...['2023-24','2025-26'].map(season => ({
    repo:'openfootball/europe',path:`scotland/${season}_sco1.txt`,format:'footballtxt',code:'sco1',
    name:'Scottish Premiership',country:'Scotland',sportapi_league_id:'88',season
  })),
  ...['2023-24','2024-25','2026-27'].map(season => ({
    repo:'openfootball/europe',path:`switzerland/${season}_ch1.txt`,format:'footballtxt',code:'ch1',
    name:'Swiss Super League',country:'Switzerland',sportapi_league_id:'15',season
  })),
  ...['2022-23','2023-24','2024-25','2025-26'].map(season => ({
    repo:'openfootball/champions-league',path:`${season}/cl.txt`,format:'footballtxt',code:'cl',
    name:'UEFA Champions League',country:'Europe',sportapi_league_id:'18',season
  }))
];

function parseScore(value) {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const a = Number(value[0]), b = Number(value[1]);
  return Number.isInteger(a) && a >= 0 && Number.isInteger(b) && b >= 0 ? [a,b] : null;
}

export function parseOpenFootballJson(content, source) {
  const document = JSON.parse(content);
  const matches = Array.isArray(document.matches) ? document.matches : [];
  return matches.map((match,index) => {
    const ft = parseScore(match.score?.ft);
    const ht = parseScore(match.score?.ht);
    return {
      source_index:index, date:String(match.date || ''), time:String(match.time || ''),
      home:String(match.team1 || '').trim(), away:String(match.team2 || '').trim(),
      home_score:ft?.[0] ?? null, away_score:ft?.[1] ?? null,
      ht_home_score:ht?.[0] ?? null, ht_away_score:ht?.[1] ?? null,
      round:String(match.round || ''), finished:Boolean(ft)
    };
  }).filter(row => row.date && row.home && row.away);
}

function seasonYearForMonth(season, month) {
  const start = Number(String(season).slice(0,4));
  return month >= 7 ? start : start + 1;
}

function parseDateLine(line, season) {
  const match = line.match(/^\s*(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+([A-Z][a-z]{2})\s+(\d{1,2})(?:\s+(\d{4}))?\s*$/);
  if (!match) return null;
  const month = MONTHS[match[1]];
  if (!month) return null;
  const year = Number(match[3] || seasonYearForMonth(season, month));
  return `${year}-${String(month).padStart(2,'0')}-${String(Number(match[2])).padStart(2,'0')}`;
}

export function parseOpenFootballTxt(content, source) {
  const lines = String(content).split(/\r?\n/);
  const header = content.match(/^# Dates?\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{4})\s+-/m);
  let currentDate = header ? `${header[3]}-${String(MONTHS[header[1]]).padStart(2,'0')}-${String(Number(header[2])).padStart(2,'0')}` : null;
  let round = '';
  const rows = [];
  for (let i=0;i<lines.length;i++) {
    const line = lines[i];
    const date = parseDateLine(line, source.season);
    if (date) { currentDate = date; continue; }
    const roundMatch = line.match(/^\s*[▪*]\s*(.+?)\s*$/);
    if (roundMatch) { round = roundMatch[1].trim(); continue; }
    if (!currentDate) continue;
    const vMatch = line.match(/^\s*(?:(\d{1,2}:\d{2})\s+)?(.+?)\s+v\s+(.+?)\s+(\d+)\s*-\s*(\d+)(?:\s+\((\d+)\s*-\s*(\d+)\))?\s*$/);
    const scoreMiddle = line.match(/^\s*(?:(\d{1,2}:\d{2})\s+)?(.+?)\s+(\d+)\s*-\s*(\d+)(?:\s+\((\d+)\s*-\s*(\d+)\))?\s+(.+?)\s*$/);
    const match = vMatch ? {
      time:vMatch[1]||'',home:vMatch[2],away:vMatch[3],hs:vMatch[4],as:vMatch[5],hth:vMatch[6],hta:vMatch[7]
    } : scoreMiddle ? {
      time:scoreMiddle[1]||'',home:scoreMiddle[2],away:scoreMiddle[7],hs:scoreMiddle[3],as:scoreMiddle[4],hth:scoreMiddle[5],hta:scoreMiddle[6]
    } : null;
    if (!match) continue;
    const home = match.home.trim(), away = match.away.trim();
    if (!home || !away || home.length > 100 || away.length > 100) continue;
    rows.push({
      source_index:i,date:currentDate,time:match.time,home,away,
      home_score:Number(match.hs),away_score:Number(match.as),
      ht_home_score:match.hth==null?null:Number(match.hth),
      ht_away_score:match.hta==null?null:Number(match.hta),
      round,finished:true
    });
  }
  return rows;
}

export function parseOpenFootballSource(content, source) {
  return source.format === 'json'
    ? parseOpenFootballJson(content,source)
    : parseOpenFootballTxt(content,source);
}

async function mapLimit(items,limit,fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({length:Math.min(limit,items.length)},async()=>{
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      out[index] = await fn(items[index],index);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function auditOpenFootballHistory({sources=OPENFOOTBALL_SOURCES,concurrency=6}={}) {
  const results = await mapLimit(sources,concurrency,async source=>{
    const url = RAW + source.repo + '/master/' + source.path;
    try {
      const response = await fetch(url,{headers:{Accept:'text/plain, application/json'},signal:AbortSignal.timeout(20000)});
      if (!response.ok) return {...source,state:'source_http_'+response.status,rows:0,finished:0,provider_requests:0};
      const content = await response.text();
      const rows = parseOpenFootballSource(content,source);
      const finished = rows.filter(row=>row.finished);
      const expected = source.format === 'json'
        ? (JSON.parse(content).matches || []).length
        : Number(content.match(/^# Matches\s+(\d+)/m)?.[1] || 0);
      return {
        ...source,state:rows.length?'read':'empty_or_unparsed',rows:rows.length,finished:finished.length,
        missing_scores:source.format==='json'?rows.length-finished.length:null,
        unaccounted_matches:expected?Math.max(expected-rows.length,0):null,
        half_time_scores:finished.filter(row=>row.ht_home_score!==null&&row.ht_away_score!==null).length,
        expected_matches:expected||null,
        first_date:rows.map(row=>row.date).sort()[0]||null,
        last_date:rows.map(row=>row.date).sort().at(-1)||null,
        sample:rows.slice(0,2).map(row=>({date:row.date,home:row.home,away:row.away,home_score:row.home_score,away_score:row.away_score}))
      };
    } catch (error) {
      return {...source,state:'fetch_or_parse_error',rows:0,finished:0,error:String(error.message||error).slice(0,240)};
    }
  });
  const ready = results.filter(row=>row.finished>0);
  const totals = ready.reduce((sum,row)=>{
    sum.files++;sum.matches+=row.rows;sum.finished+=row.finished;sum.half_time_scores+=row.half_time_scores||0;return sum;
  },{files:0,matches:0,finished:0,half_time_scores:0});
  return {
    ok:true,read_only:true,database_writes:0,sportapi_requests:0,source:'OpenFootball',
    licence:'CC0-1.0',licence_note:'Public-domain data. No attribution restriction; source provenance is retained in imported row metadata.',
    source_url:'https://github.com/openfootball',
    coverage:{manifest_files:sources.length,files_with_data:ready.length,...totals},
    sources:results
  };
}
