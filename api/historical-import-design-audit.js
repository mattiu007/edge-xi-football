import { neon } from '@neondatabase/serverless';

const APPROVED_LEAGUE_IDS = ['24','28','30','53','54','55','56','58','62','64','65','86','106','68107','68108','43642'];
const TARGET_LEAGUE_NAMES = ['Premier League','Coupe de France','Coppa Italia','Championship','League One','League Two','National League','FA Cup','National League Cup','Indian Super League','Liga MX','Irish Cup','Welsh Cup','Liga de Expansión MX','USL Championship','FIFA Intercontinental Cup'];
const APPROVED_LEAGUES = [
  {id:'24',name:'Premier League',country:'England'},
  {id:'28',name:'Coupe de France',country:'France'},
  {id:'30',name:'Coppa Italia',country:'Italy'},
  {id:'53',name:'Championship',country:'England'},
  {id:'54',name:'League One',country:'England'},
  {id:'55',name:'League Two',country:'England'},
  {id:'56',name:'National League',country:'England'},
  {id:'58',name:'FA Cup',country:'England'},
  {id:'62',name:'National League Cup',country:'England'},
  {id:'64',name:'Indian Super League',country:'India'},
  {id:'65',name:'Liga MX',country:'Mexico'},
  {id:'86',name:'Irish Cup',country:'Northern Ireland'},
  {id:'106',name:'Welsh Cup',country:'Wales'},
  {id:'68107',name:'Liga de Expansión MX',country:'Mexico'},
  {id:'68108',name:'USL Championship',country:'USA'},
  {id:'43642',name:'FIFA Intercontinental Cup',country:'World'}
];
const HISTORICAL_EXCLUDED_LEAGUE_IDS = ['86'];
const TABLES = ['sports','competitions','teams','fixtures','fixture_period_scores','ingestion_runs','provider_sync_state'];
const normId = value => String(value ?? '');
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
function findSeasonWindow(value, season) {
  const matches = [];
  const target = String(season);
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (!Array.isArray(node)) {
      const year = node.year ?? node.season;
      const start = node.start;
      const end = node.end;
      if (String(year ?? '') === target &&
          typeof start === 'string' && datePattern.test(start) &&
          typeof end === 'string' && datePattern.test(end) && start <= end) {
        matches.push({start, end});
      }
      for (const child of Object.values(node)) walk(child);
    } else {
      for (const child of node) walk(child);
    }
  }
  walk(value);
  const unique = [...new Map(matches.map(x => [x.start + '|' + x.end, x])).values()];
  return unique.length === 1 ? unique[0] : null;
}
function utcDay(s) { return new Date(s + 'T00:00:00Z'); }
function dayCount(a,b) { return Math.floor((utcDay(b)-utcDay(a))/86400000)+1; }


export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'POST') return res.status(405).json({ok:false,error:'POST required'});
  let body=req.body||{};
  if(typeof body==='string'){try{body=JSON.parse(body)}catch{body={}}}
  if(!process.env.EDGE_XI_INGEST_TOKEN || body.token!==process.env.EDGE_XI_INGEST_TOKEN)
    return res.status(401).json({ok:false,error:'Unauthorized. Check the Preview ingest token.'});
  const connection=process.env.POSTGRES_URL||process.env.DATABASE_URL||process.env.NEON_DATABASE_URL;
  if(!connection) return res.status(503).json({ok:false,error:'Database connection is not configured.'});
  try {
    const sql=neon(connection);
    if(body.mode==='plan') {
      const rows=await sql`
            SELECT id,provider_competition_id,name,country,season,raw_data
            FROM public.competitions
            WHERE sport_id=(SELECT id FROM public.sports WHERE code='football' LIMIT 1)
              AND provider='api-football' AND (
                (name='Premier League' AND country='England') OR
                (name='Coupe de France' AND country='France') OR
                (name='Coppa Italia' AND country='Italy') OR
                (name='Championship' AND country='England') OR
                (name='League One' AND country='England') OR
                (name='League Two' AND country='England') OR
                (name='National League' AND country='England') OR
                (name='FA Cup' AND country='England') OR
                (name='National League Cup' AND country='England') OR
                (name='Indian Super League' AND country='India') OR
                (name='Liga MX' AND country='Mexico') OR
                (name='Irish Cup' AND country='Northern Ireland') OR
                (name='Welsh Cup' AND country='Wales') OR
                (name='Liga de Expansión MX' AND country='Mexico') OR
                (name='USL Championship' AND country='USA') OR
                (name='FIFA Intercontinental Cup' AND country='World')
              )
            ORDER BY country,name,season
          `;
          const seasonRows=rows.map(r=>{
            let raw=r.raw_data;
            if(typeof raw==='string'){try{raw=JSON.parse(raw)}catch{raw={}}}
            const window=findSeasonWindow(raw,r.season);
            return {
              api_football_competition_row_id:String(r.id),
              api_football_competition_id:String(r.provider_competition_id),
              name:r.name,country:r.country,season:String(r.season),
              candidate_start:window?.start||null,
              candidate_end:window?.end||null
            };
          });
          const approvedLeagueCoverage=APPROVED_LEAGUES.map(league=>{
            const matches=seasonRows.filter(r=>r.name===league.name&&r.country===league.country);
            const intentionallyExcluded=HISTORICAL_EXCLUDED_LEAGUE_IDS.includes(league.id);
            return {
              sportapi_league_id:league.id,name:league.name,country:league.country,
              api_football_season_rows:matches.length,
              seasons:matches.map(r=>r.season).sort(),
              state:matches.length?'historical_window_found':intentionallyExcluded?'excluded_from_historical_import':'no_historical_window',
              future_fixture_collection:!matches.length&&intentionallyExcluded?'eligible':'unchanged'
            };
          });
          const leaguesMissingHistoricalCoverage=approvedLeagueCoverage.filter(x=>x.api_football_season_rows===0&&!HISTORICAL_EXCLUDED_LEAGUE_IDS.includes(x.sportapi_league_id));
          const leaguesExcludedFromHistoricalImport=approvedLeagueCoverage.filter(x=>HISTORICAL_EXCLUDED_LEAGUE_IDS.includes(x.sportapi_league_id));
          const usable=seasonRows.filter(r=>r.candidate_start&&r.candidate_end);
          const needsReview=seasonRows.filter(r=>!r.candidate_start||!r.candidate_end);
          const uniqueDays=new Set();
          for(const r of usable){
            const start=utcDay(r.candidate_start),end=utcDay(r.candidate_end);
            for(let t=start.getTime();t<=end.getTime();t+=86400000) uniqueDays.add(new Date(t).toISOString().slice(0,10));
          }
          const dayList=[...uniqueDays].sort();
          const ranges=[];
          for(const day of dayList){
            const last=ranges[ranges.length-1];
            if(last && dayCount(last.end,day)===2) last.end=day;
            else ranges.push({start:day,end:day});
          }
          return res.status(200).json({
            ok:true,read_only:true,database_writes:0,provider_requests:0,
            approved_sportapi_leagues:APPROVED_LEAGUES.length,
            approved_league_historical_coverage:approvedLeagueCoverage,
            leagues_missing_historical_coverage:leaguesMissingHistoricalCoverage,
            leagues_excluded_from_historical_import:leaguesExcludedFromHistoricalImport,
            historical_import_ready:leaguesMissingHistoricalCoverage.length===0 && needsReview.length===0,
            api_football_season_rows:seasonRows.length,
            rows_with_date_windows:usable.length,
            rows_needing_date_review:needsReview.length,
            estimated_unique_date_requests:dayList.length,
            date_ranges:ranges,
            rows_needing_review:needsReview.map(({name,country,season,api_football_competition_id,date_metadata})=>({name,country,season,api_football_competition_id,date_metadata})),
            season_windows:usable.map(({name,country,season,api_football_competition_id,candidate_start,candidate_end})=>({name,country,season,api_football_competition_id,start:candidate_start,end:candidate_end,calendar_days:dayCount(candidate_start,candidate_end)})),
            safety_note:'Read-only season-window planning. No SportAPI requests and no database writes. No import has been started.'
          });
    }
    if(body.mode==='mapping') {
      const [sports,candidates,providerRows,syncState]=await Promise.all([
        sql`SELECT id,code,name FROM public.sports ORDER BY code`,
        sql`SELECT id,sport_id,provider,provider_competition_id,name,country,season,is_active
            FROM public.competitions
            WHERE provider='api-football' AND (
              (name='Premier League' AND country='England') OR
              (name='Coupe de France' AND country='France') OR
              (name='Coppa Italia' AND country='Italy') OR
              (name='Championship' AND country='England') OR
              (name='League One' AND country='England') OR
              (name='League Two' AND country='England') OR
              (name='National League' AND country='England') OR
              (name='FA Cup' AND country='England') OR
              (name='National League Cup' AND country='England') OR
              (name='Indian Super League' AND country='India') OR
              (name='Liga MX' AND country='Mexico') OR
              (name='Irish Cup' AND country='Northern Ireland') OR
              (name='Welsh Cup' AND country='Wales') OR
              (name='Liga de Expansión MX' AND country='Mexico') OR
              (name='USL Championship' AND country='USA') OR
              (name='FIFA Intercontinental Cup' AND country='World')
            )
            ORDER BY country,name,season`,
        sql`SELECT 'competitions' AS entity,provider,count(*)::int AS rows FROM public.competitions GROUP BY provider
            UNION ALL SELECT 'teams',provider,count(*)::int FROM public.teams GROUP BY provider
            UNION ALL SELECT 'fixtures',provider,count(*)::int FROM public.fixtures GROUP BY provider
            ORDER BY entity,provider`,
        sql`SELECT s.code AS sport,p.provider,p.resource,p.cursor_value,p.status,
                   p.last_success_at,p.last_attempt_at,p.metadata
            FROM public.provider_sync_state p LEFT JOIN public.sports s ON s.id=p.sport_id
            ORDER BY s.code,p.provider,p.resource`
      ]);
      return res.status(200).json({
        ok:true,read_only:true,database_writes:0,provider_requests:0,
        target_sportapi_leagues:[
          {id:'24',name:'Premier League',country:'England'},
          {id:'28',name:'Coupe de France',country:'France'},
          {id:'30',name:'Coppa Italia',country:'Italy'},
          {id:'53',name:'Championship',country:'England'},
          {id:'54',name:'League One',country:'England'},
          {id:'55',name:'League Two',country:'England'},
          {id:'56',name:'National League',country:'England'},
          {id:'58',name:'FA Cup',country:'England'},
          {id:'62',name:'National League Cup',country:'England'},
          {id:'64',name:'Indian Super League',country:'India'},
          {id:'65',name:'Liga MX',country:'Mexico'},
          {id:'86',name:'Irish Cup',country:'Northern Ireland'},
          {id:'106',name:'Welsh Cup',country:'Wales'},
          {id:'68107',name:'Liga de Expansión MX',country:'Mexico'},
          {id:'68108',name:'USL Championship',country:'USA'},
          {id:'43642',name:'FIFA Intercontinental Cup',country:'World'}
        ],
        sports,api_football_competition_candidates:candidates,
        existing_provider_rows:providerRows,provider_sync_state:syncState,
        safety_note:'Read-only mapping preflight. No SportAPI requests and no database writes.'
      });
    }
    if(body.mode==='unique') {
      const UNIQUE_TABLES=['competitions','teams','fixtures','provider_sync_state'];
      const [uniqueConstraints,uniqueIndexes,primaryKeys]=await Promise.all([
        sql`SELECT c.relname AS table_name, con.conname AS constraint_name,
                   pg_get_constraintdef(con.oid) AS definition
            FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
            JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relname = ANY(${UNIQUE_TABLES})
              AND con.contype='u'
            ORDER BY c.relname,con.conname`,
        sql`SELECT tablename,indexname,indexdef FROM pg_indexes
            WHERE schemaname='public' AND tablename = ANY(${UNIQUE_TABLES})
              AND indexdef ILIKE 'CREATE UNIQUE INDEX%'
            ORDER BY tablename,indexname`,
        sql`SELECT c.relname AS table_name, con.conname AS constraint_name,
                   pg_get_constraintdef(con.oid) AS definition
            FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
            JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relname = ANY(${UNIQUE_TABLES})
              AND con.contype='p'
            ORDER BY c.relname,con.conname`
      ]);
      const fixtureUnique=uniqueIndexes.some(x=>x.tablename==='fixtures' && /\((?:sport_id,\s*)?provider,\s*provider_event_id\)/i.test(x.indexdef)) ||
        uniqueConstraints.some(x=>x.table_name==='fixtures' && /\((?:sport_id,\s*)?provider,\s*provider_event_id\)/i.test(x.definition));
      return res.status(200).json({ok:true,read_only:true,database_writes:0,provider_requests:0,
        unique_constraints:uniqueConstraints,unique_indexes:uniqueIndexes,primary_keys:primaryKeys,
        fixture_provider_event_unique:fixtureUnique,
        safety_note:'Database metadata inspection only. No provider requests and no database writes.'});
    }
    const key=process.env.SPORTAPI_KEY;
    if(!key) return res.status(503).json({ok:false,error:'SportAPI key is not configured.'});
    const [columns,constraints,indexes,providerCounts,syncState,providerResponse]=await Promise.all([
      sql`SELECT table_name,column_name,data_type,udt_name,is_nullable,column_default
          FROM information_schema.columns
          WHERE table_schema='public' AND table_name = ANY(${TABLES})
          ORDER BY table_name,ordinal_position`,
      sql`SELECT c.relname AS table_name, con.conname AS constraint_name,
                 con.contype AS constraint_type, pg_get_constraintdef(con.oid) AS definition
          FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
          JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND c.relname = ANY(${TABLES})
          ORDER BY c.relname,con.contype,con.conname`,
      sql`SELECT tablename,indexname,indexdef FROM pg_indexes
          WHERE schemaname='public' AND tablename = ANY(${TABLES})
          ORDER BY tablename,indexname`,
      sql`SELECT 'competitions' AS entity,provider,count(*)::int AS rows
          FROM public.competitions GROUP BY provider
          UNION ALL SELECT 'teams',provider,count(*)::int FROM public.teams GROUP BY provider
          UNION ALL SELECT 'fixtures',provider,count(*)::int FROM public.fixtures GROUP BY provider
          ORDER BY entity,provider`,
      sql`SELECT s.code AS sport,p.provider,p.resource,p.cursor_value,p.status,
                 p.last_success_at,p.last_attempt_at,p.metadata
          FROM public.provider_sync_state p LEFT JOIN public.sports s ON s.id=p.sport_id
          ORDER BY s.code,p.provider,p.resource`,
      fetch('https://sportapi.ai/api/leagues',{headers:{'X-Api-Key':key,Accept:'application/json'},signal:AbortSignal.timeout(20000)})
    ]);
    const raw=await providerResponse.text();
    let payload;try{payload=JSON.parse(raw)}catch{return res.status(502).json({ok:false,error:'SportAPI returned non-JSON response.',http_status:providerResponse.status})}
    if(!providerResponse.ok||payload.success===false||!Array.isArray(payload.data))
      return res.status(502).json({ok:false,error:'SportAPI catalogue request failed.',http_status:providerResponse.status});
    const leagues=payload.data.flatMap(group=>(Array.isArray(group.leagues)?group.leagues:[]).map(l=>({
      id:normId(l.id),name:l.name||'',country:l.country||group.country||'',
      geo:l.geo||group.geo||null,domestic:l.domestic??null,
      has_fixtures:l.has_fixtures??null,has_standings:l.has_standings??null,
      fixtures_count:Number(l.fixtures_count||0),teams_count:Number(l.teams_count||0)
    })));
    const approved=APPROVED_LEAGUE_IDS.map(id=>{
      const matches=leagues.filter(l=>l.id===id);
      return {provider_league_id:id,state:matches.length===1?'found':matches.length===0?'missing':'duplicate_catalogue_id',league:matches[0]||null,match_count:matches.length};
    });
    return res.status(200).json({
      ok:true,read_only:true,database_writes:0,provider_requests:1,
      approved_provider_league_ids:APPROVED_LEAGUE_IDS.length,
      provider_catalogue_count:leagues.length,
      provider_rate_limits:{
        daily_limit:providerResponse.headers.get('x-ratelimit-limit'),
        daily_remaining:providerResponse.headers.get('x-ratelimit-remaining'),
        monthly_limit:providerResponse.headers.get('x-ratelimit-month-limit'),
        monthly_remaining:providerResponse.headers.get('x-ratelimit-month-remaining')
      },
      provider_validation:approved,
      schema:{columns,constraints,indexes},
      existing_provider_rows:providerCounts,
      provider_sync_state:syncState,
      safety_note:'Read-only audit only. One SportAPI catalogue request. No fixture, team, competition, sync-state, or schema writes.'
    });
  } catch(error) {
    console.error('Edge XI historical import design audit failed',error);
    return res.status(500).json({ok:false,error:'Could not complete the read-only import design audit.'});
  }
}
