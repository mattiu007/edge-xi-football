import { neon } from '@neondatabase/serverless';
import { auditOpenFootballDataset } from '../lib/open-football-dataset.js';
import { inspectHfParquetSource, openHfParquet, readHfParquetRows } from '../lib/huggingface-football-source.js';
import { buildBasketballSeasonJobs, normalizeBasketballTeamSchedule, verifyBasketballSeasonCoverage } from '../lib/basketball-season-import.js';
import { importOpenFootballSource, OPENFOOTBALL_IMPORT_CONFIRM, OPENFOOTBALL_IMPORT_RESOURCE, OPENFOOTBALL_IMPORT_SOURCES } from '../lib/openfootball-import.js';
import { readNbaSeasonHistory, saveNbaSeasonHistory, validateNbaSeasonHistory } from '../lib/basketball-public-history.js';
import { readNblHistory, validateNblHistory } from '../lib/basketball-nbl-public-source.js';

export const config = { maxDuration: 60 };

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
  {id:'86',name:'Irish Cup',country:'Northern Ireland',api_football_competition_id:'249',historical_import:'excluded',reason:'Known API-Football competition ID; intentionally excluded from this historical import scope.'},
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



const P='sportapi',R='historical_fixtures',PLAN='football-approved-15-leagues-2022-2024-v1',CONFIRM='START EDGE XI HISTORICAL IMPORT';
const EX=new Set(['86']),DAILY_CAP=700,MONTH_CAP=5000,DAILY_RESERVE=200,MONTH_RESERVE=1000,BATCH=5;
const L=[
['24','Premier League','England'],['28','Coupe de France','France'],['30','Coppa Italia','Italy'],
['53','Championship','England'],['54','League One','England'],['55','League Two','England'],
['56','National League','England'],['58','FA Cup','England'],['62','National League Cup','England'],
['64','Indian Super League','India'],['65','Liga MX','Mexico'],['86','Irish Cup','Northern Ireland'],
['106','Welsh Cup','Wales'],['68107','Liga de Expansión MX','Mexico'],['68108','USL Championship','USA'],
['43642','FIFA Intercontinental Cup','World']];
const today=()=>new Date().toISOString().slice(0,10),month=()=>today().slice(0,7),num=x=>x==null||x===''||!Number.isFinite(Number(x))?null:Number(x),id=x=>String(x??'');
function windowOf(raw,s){
 if(typeof raw==='string'){try{raw=JSON.parse(raw)}catch{raw={}}}
 const a=[],walk=n=>{if(!n||typeof n!=='object')return;if(Array.isArray(n)){n.forEach(walk);return}
 const y=n.year??n.season;if(String(y??'')===String(s)&&/^\d{4}-\d\d-\d\d$/.test(n.start||'')&&/^\d{4}-\d\d-\d\d$/.test(n.end||'')&&n.start<=n.end)a.push([n.start,n.end]);Object.values(n).forEach(walk)};
 walk(raw);const u=[...new Map(a.map(x=>[x.join('|'),x])).values()];return u.length===1?u[0]:null;
}
async function plan(sql){
 const rows=await sql`SELECT name,country,season,raw_data FROM public.competitions
 WHERE sport_id=(SELECT id FROM public.sports WHERE code='football' LIMIT 1) AND provider='api-football'
 AND (name,country) IN (('Premier League','England'),('Coupe de France','France'),('Coppa Italia','Italy'),
 ('Championship','England'),('League One','England'),('League Two','England'),('National League','England'),
 ('FA Cup','England'),('National League Cup','England'),('Indian Super League','India'),('Liga MX','Mexico'),
 ('Irish Cup','Northern Ireland'),('Welsh Cup','Wales'),('Liga de Expansión MX','Mexico'),
 ('USL Championship','USA'),('FIFA Intercontinental Cup','World'))`;
 const w=rows.map(r=>{const x=windowOf(r.raw_data,r.season);return {...r,season:String(r.season),start:x?.[0],end:x?.[1]}});
 const missing=L.filter(([i,n,c])=>!EX.has(i)&&!w.some(x=>x.name===n&&x.country===c));
 const bad=w.filter(x=>!x.start||!x.end),usable=w.filter(x=>x.start&&x.end&&!EX.has(L.find(l=>l[1]===x.name&&l[2]===x.country)?.[0]));
 const days=new Set();for(const x of usable)for(let t=Date.parse(x.start+'T00:00Z');t<=Date.parse(x.end+'T00:00Z');t+=86400000)days.add(new Date(t).toISOString().slice(0,10));
 return {ready:!missing.length&&!bad.length&&usable.length>0,missing:missing.map(x=>({id:x[0],name:x[1],country:x[2]})),bad:bad.length,windows:usable,days:[...days].sort()};
}
const name=x=>typeof x==='string'?x.trim():String(x?.name||x?.short_name||'').trim();
async function saveDate(sql,sport,date,fs,p){
 const v=[];
 for(const f of fs){const lid=id(f.league_id??f.league?.id),l=L.find(x=>x[0]===lid);if(!l||EX.has(lid)||f.id==null)continue;
 const s=p.windows.find(x=>x.name===l[1]&&x.country===l[2]&&date>=x.start&&date<=x.end);if(!s)continue;
 const hi=id(f.home_id??f.home_team?.id),ai=id(f.away_id??f.away_team?.id),hn=name(f.home_team),an=name(f.away_team);if(!hi||!ai||!hn||!an)continue;
 const k=f.kickoff_utc||f.datetime||f.date||date;v.push({f,l,s:s.season,hi,ai,hn,an,scheduled_at:String(k).length===10?String(k)+'T00:00:00Z':String(k)});
 }
 if(!v.length)return {seen:0,inserted:0,updated:0};
 const cs=[...new Map(v.map(x=>[x.l[0]+'|'+x.s,{league_id:x.l[0],name:x.l[1],country:x.l[2],season:x.s,raw_data:{source:'sportapi'}}])).values()];
 const tm=new Map();for(const x of v)for(const [tid,t,nm] of [[x.hi,x.f.home_team,x.hn],[x.ai,x.f.away_team,x.an]])tm.set(tid,{team_id:tid,name:nm,country:x.l[2],abbreviation:t?.abbreviation||null,logo_url:t?.logo||null,raw_data:t||{name:nm}});
 const fx=v.map(x=>({event_id:id(x.f.id),league_id:x.l[0],season:x.s,home_id:x.hi,away_id:x.ai,scheduled_at:x.scheduled_at,status:String(x.f.status||(x.f.home_score!=null&&x.f.away_score!=null?'finished':'scheduled')),
 hs:num(x.f.home_score),away_score:num(x.f.away_score),venue:typeof x.f.venue==='string'?x.f.venue:x.f.venue?.name||null,
 neutral:typeof x.f.neutral_site==='boolean'?x.f.neutral_site:null,raw_data:x.f}));
 const out=await sql`
 WITH ci AS(SELECT * FROM jsonb_to_recordset(${JSON.stringify(cs)}::jsonb) AS x(league_id text,name text,country text,season text,raw_data jsonb)),
 cu AS(INSERT INTO public.competitions(sport_id,provider,provider_competition_id,name,country,season,is_active,raw_data)
 SELECT ${sport},'sportapi',league_id,name,country,season,true,raw_data FROM ci
 ON CONFLICT(provider,provider_competition_id,season) DO UPDATE SET name=EXCLUDED.name,country=EXCLUDED.country,is_active=true,raw_data=EXCLUDED.raw_data,updated_at=now()
 RETURNING id,provider_competition_id,season),
 ti AS(SELECT * FROM jsonb_to_recordset(${JSON.stringify([...tm.values()])}::jsonb) AS x(team_id text,name text,country text,abbreviation text,logo_url text,raw_data jsonb)),
 tu AS(INSERT INTO public.teams(sport_id,provider,provider_team_id,name,country,abbreviation,logo_url,raw_data)
 SELECT ${sport},'sportapi',team_id,name,country,abbreviation,logo_url,raw_data FROM ti
 ON CONFLICT(sport_id,provider,provider_team_id) DO UPDATE SET name=EXCLUDED.name,country=EXCLUDED.country,abbreviation=EXCLUDED.abbreviation,logo_url=EXCLUDED.logo_url,raw_data=EXCLUDED.raw_data,updated_at=now()
 RETURNING id,provider_team_id),
 fi AS(SELECT * FROM jsonb_to_recordset(${JSON.stringify(fx)}::jsonb) AS x(event_id text,league_id text,season text,home_id text,away_id text,scheduled_at text,status text,hs integer,away_score integer,venue text,neutral boolean,raw_data jsonb)),
 fu AS(INSERT INTO public.fixtures(sport_id,competition_id,provider,provider_event_id,season,home_team_id,away_team_id,scheduled_at,status,home_score,away_score,venue,neutral_site,raw_data)
 SELECT ${sport},c.id,'sportapi',f.event_id,f.season,h.id,a.id,f.scheduled_at::timestamptz,f.status,f.hs,f.away_score,f.venue,f.neutral,f.raw_data
 FROM fi f JOIN cu c ON c.provider_competition_id=f.league_id AND c.season=f.season
 JOIN tu h ON h.provider_team_id=f.home_id JOIN tu a ON a.provider_team_id=f.away_id
 ON CONFLICT(sport_id,provider,provider_event_id) DO UPDATE SET competition_id=EXCLUDED.competition_id,season=EXCLUDED.season,
 home_team_id=EXCLUDED.home_team_id,away_team_id=EXCLUDED.away_team_id,scheduled_at=EXCLUDED.scheduled_at,status=EXCLUDED.status,
 home_score=EXCLUDED.home_score,away_score=EXCLUDED.away_score,venue=EXCLUDED.venue,neutral_site=EXCLUDED.neutral_site,raw_data=EXCLUDED.raw_data,updated_at=now()
 RETURNING (xmax=0) inserted)
 SELECT count(*)::int total,count(*) FILTER(WHERE inserted)::int inserted,count(*) FILTER(WHERE NOT inserted)::int updated FROM fu`;
 return {seen:v.length,inserted:Number(out[0]?.inserted||0),updated:Number(out[0]?.updated||0)};
}
async function historicalImportHandler(req,res){
 res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');
 if(req.method!=='POST')return res.status(405).json({ok:false,error:'POST required'});
 let b=req.body||{};if(typeof b==='string'){try{b=JSON.parse(b)}catch{b={}}}
 if(!process.env.EDGE_XI_INGEST_TOKEN||b.token!==process.env.EDGE_XI_INGEST_TOKEN)return res.status(401).json({ok:false,error:'Unauthorized'});
 const db=process.env.EDGE_XI_BASKETBALL_POSTGRES_URL || process.env.POSTGRES_URL||process.env.DATABASE_URL||process.env.NEON_DATABASE_URL;if(!db)return res.status(503).json({ok:false,error:'Database unavailable'});
 const sql=neon(db);let sport=null,locked=false,run=null,requests=0;
 try{
 const p=await plan(sql);
 if(b.mode==='plan')return res.status(200).json({ok:true,read_only:true,database_writes:0,provider_requests:0,ready:p.ready,missing:p.missing,rows_needing_review:p.bad,season_windows:p.windows.length,unique_dates:p.days.length,first:p.days[0],last:p.days.at(-1),batch_size:BATCH,daily_cap:DAILY_CAP,monthly_cap:MONTH_CAP,daily_reserve:DAILY_RESERVE,monthly_reserve:MONTH_RESERVE});
 if(b.mode==='status'){
 const [s,c,r]=await Promise.all([
 sql`SELECT cursor_value,status,last_success_at,last_attempt_at,metadata FROM public.provider_sync_state WHERE sport_id=(SELECT id FROM public.sports WHERE code='football' LIMIT 1) AND provider=${P} AND resource=${R}`,
 sql`SELECT count(*)::int n FROM public.fixtures WHERE provider=${P} AND sport_id=(SELECT id FROM public.sports WHERE code='football' LIMIT 1)`,
 sql`SELECT status,records_seen,records_inserted,records_updated,window_start,window_end,started_at,finished_at,error_message FROM public.ingestion_runs WHERE provider=${P} AND entity_type='fixtures' AND sport_id=(SELECT id FROM public.sports WHERE code='football' LIMIT 1) ORDER BY started_at DESC LIMIT 5`]);
 return res.status(200).json({ok:true,read_only:true,database_writes:0,provider_requests:0,ready:p.ready,total_dates:p.days.length,state:s[0]||null,fixtures:c[0]?.n||0,recent_runs:r});
 }
 if(b.mode==='run')return res.status(410).json({ok:false,error:'The legacy SportAPI football date importer is retired. Its 59 recorded batches consumed 292 requests but returned zero fixtures. Use bulk historical datasets; no provider request or database write was made.',read_only:true,provider_requests:0,database_writes:0});
 if(b.mode!=='run'||b.confirm!==CONFIRM)return res.status(400).json({ok:false,error:'Run requires the exact explicit confirmation phrase.'});
 if(!p.ready)return res.status(409).json({ok:false,error:'Historical plan is not ready.'});
 const key=process.env.SPORTAPI_KEY;if(!key)return res.status(503).json({ok:false,error:'SportAPI key unavailable'});
 const sr=await sql`SELECT id FROM public.sports WHERE code='football' LIMIT 1`;if(!sr.length)return res.status(409).json({ok:false,error:'Football sport missing'});sport=sr[0].id;
 const leaseId=Date.now()+'-'+Math.random().toString(36).slice(2);
 const lock=await sql`INSERT INTO public.provider_sync_state(sport_id,provider,resource,cursor_value,status,metadata,last_attempt_at)
 VALUES(${sport},${P},${R},NULL,'running',jsonb_build_object('lease_id',CAST(${leaseId} AS text),'lease_until',(now()+interval '5 minutes')::text,'plan_id',CAST(${PLAN} AS text)),now())
 ON CONFLICT(sport_id,provider,resource) DO UPDATE SET status='running',last_attempt_at=now(),
 metadata=COALESCE(public.provider_sync_state.metadata,'{}'::jsonb)||jsonb_build_object('lease_id',CAST(${leaseId} AS text),'lease_until',(now()+interval '5 minutes')::text)
 WHERE public.provider_sync_state.metadata->>'lease_until' IS NULL OR (public.provider_sync_state.metadata->>'lease_until')::timestamptz<now()
 RETURNING cursor_value,metadata`;
 if(!lock.length)return res.status(409).json({ok:false,error:'Another import batch is running'});locked=true;
 const meta=lock[0].metadata||{};if(meta.plan_id&&meta.plan_id!==PLAN)throw Error('Saved cursor uses a different plan version; manual review required');
 let cur=lock[0].cursor_value;if(cur==='COMPLETE'){await sql`UPDATE public.provider_sync_state SET status='success',metadata=metadata-'lease_id'-'lease_until' WHERE sport_id=${sport} AND provider=${P} AND resource=${R}`;locked=false;return res.status(200).json({ok:true,complete:true});}
 let i=cur?p.days.indexOf(cur):0;if(i<0)throw Error('Saved cursor is not in the current plan');
 const end=Math.min(p.days.length,i+BATCH),start=i;
 const rr=await sql`INSERT INTO public.ingestion_runs(sport_id,provider,entity_type,window_start,window_end,status,records_seen,records_inserted,records_updated,started_at)
 VALUES(${sport},${P},'fixtures',CAST(${p.days[start]} AS timestamptz),CAST(${p.days[end-1]} AS timestamptz),'running',0,0,0,now()) RETURNING id`;run=rr[0].id;
 let dayN=meta.day===today()?Number(meta.day_requests||0):0,monthN=meta.month===month()?Number(meta.month_requests||0):0;
 let remD=meta.rate_day===today()?num(meta.daily_remaining):null,remM=meta.rate_month===month()?num(meta.monthly_remaining):null;
 let seen=0,ins=0,upd=0,status='partial',reason='batch_complete';
 for(;i<end;i++){
 if(dayN>=DAILY_CAP||remD!==null&&remD<=DAILY_RESERVE){status='paused_budget';reason='daily_budget';break;}
 if(monthN>=MONTH_CAP||remM!==null&&remM<=MONTH_RESERVE){status='paused_budget';reason='monthly_budget';break;}
 const d=p.days[i];requests++;dayN++;monthN++;
 await sql`UPDATE public.provider_sync_state SET metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('day',CAST(${today()} AS text),'month',CAST(${month()} AS text),'day_requests',CAST(${dayN} AS integer),'month_requests',CAST(${monthN} AS integer)) WHERE sport_id=${sport} AND provider=${P} AND resource=${R}`;
 const resp=await fetch('https://sportapi.ai/api/fixtures/date/'+d,{headers:{'X-Api-Key':key,Accept:'application/json'},signal:AbortSignal.timeout(8000)});
 remD=num(resp.headers.get('x-ratelimit-remaining'));remM=num(resp.headers.get('x-ratelimit-month-remaining'));
 await sql`UPDATE public.provider_sync_state SET metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('rate_day',CAST(${today()} AS text),'rate_month',CAST(${month()} AS text),'daily_remaining',CAST(${remD} AS double precision),'monthly_remaining',CAST(${remM} AS double precision)) WHERE sport_id=${sport} AND provider=${P} AND resource=${R}`;
 if(!resp.ok){status=resp.status===429?'paused_budget':'paused_error';reason='provider_http_'+resp.status;break;}
 const data=await resp.json(),arr=Array.isArray(data?.data)?data.data:Array.isArray(data?.data?.fixtures)?data.data.fixtures:Array.isArray(data?.fixtures)?data.fixtures:null;
 if(data?.success===false||!arr){status='paused_error';reason='invalid_provider_payload';break;}
 const n=await saveDate(sql,sport,d,arr,p);seen+=n.seen;ins+=n.inserted;upd+=n.updated;
 const next=i+1<p.days.length?p.days[i+1]:'COMPLETE';
 await sql`UPDATE public.provider_sync_state SET cursor_value=${next},status='running',last_success_at=now(),metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('plan_id',CAST(${PLAN} AS text),'last_date',CAST(${d} AS text),'next_date',CAST(${next} AS text)) WHERE sport_id=${sport} AND provider=${P} AND resource=${R}`;
 await sql`UPDATE public.ingestion_runs SET records_seen=records_seen+${n.seen},records_inserted=records_inserted+${n.inserted},records_updated=records_updated+${n.updated} WHERE id=${run}`;
 if(remD===null||remM===null){status='paused_budget';reason='rate_headers_missing';i++;break;}
 if(remD<=DAILY_RESERVE||remM<=MONTH_RESERVE){status='paused_budget';reason='provider_reserve_reached';i++;break;}
 if(next==='COMPLETE'){status='success';reason='complete';i++;break;}
 }
 const st=await sql`SELECT cursor_value,metadata FROM public.provider_sync_state WHERE sport_id=${sport} AND provider=${P} AND resource=${R}`;
 const complete=st[0]?.cursor_value==='COMPLETE';if(complete){status='success';reason='complete';}
 await sql`UPDATE public.ingestion_runs SET status=${status},finished_at=now(),error_message=${reason==='complete'||reason==='batch_complete'?null:reason} WHERE id=${run}`;
 await sql`UPDATE public.provider_sync_state SET status=${complete?'success':status},metadata=COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until' WHERE sport_id=${sport} AND provider=${P} AND resource=${R}`;
 locked=false;
 return res.status(200).json({ok:true,complete,status,reason,requests,seen,inserted:ins,updated:upd,next_date:complete?null:st[0]?.cursor_value,daily_remaining:st[0]?.metadata?.daily_remaining??null,monthly_remaining:st[0]?.metadata?.monthly_remaining??null});
 }catch(e){
 if(run)try{await sql`UPDATE public.ingestion_runs SET status='failed',finished_at=now(),error_message=${String(e.message||e).slice(0,800)} WHERE id=${run}`}catch{}
 if(locked&&sport!==null)try{await sql`UPDATE public.provider_sync_state SET status='failed',metadata=(COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until')||jsonb_build_object('last_error',${String(e.message||e).slice(0,800)}::text) WHERE sport_id=${sport} AND provider=${P} AND resource=${R}`}catch{}
 console.error('Edge XI historical import error',e);return res.status(500).json({ok:false,error:String(e.message||'Import failed').slice(0,800),requests});
 }
}


async function basketballSyncHandler(sql, body, res) {
  const allowed = new Map([
    ['1',{name:'NBA',country:'USA'}],
    ['6',{name:'NBL',country:'Australia'}],
    ['13',{name:'EuroLeague',country:'Europe'}],
    ['14',{name:'EuroCup',country:'Europe'}]
  ]);
  const sportRows = await sql`SELECT id FROM public.sports WHERE code='basketball' LIMIT 1`;
  if (!sportRows.length) return res.status(409).json({ok:false,error:'Basketball sport is not configured.'});
  const sportId = sportRows[0].id;
  if (body.mode === 'basketball-status') {
    const [counts, sync, runs] = await Promise.all([
      sql`SELECT
        (SELECT count(*)::int FROM public.competitions WHERE sport_id=${sportId} AND provider='sportapi') AS competitions,
        (SELECT count(*)::int FROM public.teams WHERE sport_id=${sportId} AND provider='sportapi') AS teams,
        (SELECT count(*)::int FROM public.fixtures WHERE sport_id=${sportId} AND provider='sportapi') AS fixtures,
        (SELECT count(*)::int FROM public.fixture_period_scores p JOIN public.fixtures f ON f.id=p.fixture_id WHERE f.sport_id=${sportId} AND f.provider='sportapi') AS period_scores`,
      sql`SELECT resource,cursor_value,status,last_success_at,last_attempt_at,metadata FROM public.provider_sync_state WHERE sport_id=${sportId} AND provider='sportapi' AND resource='basketball_fixtures_by_date'`,
      sql`SELECT status,records_seen,records_inserted,records_updated,window_start,window_end,started_at,finished_at,error_message FROM public.ingestion_runs WHERE sport_id=${sportId} AND provider='sportapi' AND entity_type='basketball_fixtures' ORDER BY started_at DESC LIMIT 5`
    ]);
    return res.status(200).json({ok:true,read_only:true,database_writes:0,provider_requests:0,scope:[...allowed.keys()],counts:counts[0],sync_state:sync[0]||null,recent_runs:runs});
  }
  const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : new Date().toISOString().slice(0,10);
  if (body.mode === 'basketball-run' && body.confirm !== 'START EDGE XI BASKETBALL SYNC')
    return res.status(400).json({ok:false,error:'Basketball sync requires the exact explicit confirmation phrase.'});
  const key = process.env.SPORTAPI_KEY;
  if (!key) return res.status(503).json({ok:false,error:'SportAPI key is not configured.'});
  const response = await fetch('https://sportapi.ai/api/basketball/games/date/'+date,{headers:{'X-Api-Key':key,Accept:'application/json'},signal:AbortSignal.timeout(15000)});
  const raw = await response.text();
  let payload;
  try { payload = JSON.parse(raw); } catch { return res.status(502).json({ok:false,error:'SportAPI returned non-JSON basketball data.',provider_requests:1}); }
  if (!response.ok || payload.success === false || !Array.isArray(payload.data))
    return res.status(502).json({ok:false,error:'Basketball games request failed.',http_status:response.status,provider_error:payload.error||null,provider_requests:1});
  const games = payload.data.filter(g => allowed.has(String(g.league?.id ?? g.league_id ?? '')));
  // A historical import must never accept current-day fixtures returned for an older requested date.
  // SportAPI documents this endpoint as date-scoped (UTC by default), so reject cross-date rows before writes.
  const mismatchedDateGames = games.filter(g => String(g.start || '').slice(0,10) !== date);
  if (mismatchedDateGames.length || (payload.date && String(payload.date).slice(0,10) !== date)) {
    return res.status(502).json({ok:false,error:'SportAPI date integrity check failed; no database writes were made.',requested_date:date,response_date:payload.date||null,mismatched_games:mismatchedDateGames.length,sample:mismatchedDateGames.slice(0,3).map(g=>({id:g.id,start:g.start,league:g.league?.name||g.league_id||null})),provider_requests:1});
  }
  const preview = {
    date,provider:'SportAPI.ai',provider_requests:1,eligible_games:games.length,
    leagues:[...new Set(games.map(g=>String(g.league?.id ?? g.league_id)))].map(id=>({id,...allowed.get(id)})),
    games_with_period_scores:games.filter(g=>Array.isArray(g.home?.periods)&&g.home.periods.length>0&&Array.isArray(g.away?.periods)&&g.away.periods.length>0).length,
    sample_games:games.slice(0,8).map(g=>({id:g.id,league:allowed.get(String(g.league?.id ?? g.league_id))?.name||g.league?.name||null,start:g.start||null,status:g.status||null,home:g.home?.name||null,away:g.away?.name||null,home_periods:g.home?.periods||[],away_periods:g.away?.periods||[]})),
    rate_limits:{daily_remaining:response.headers.get('x-ratelimit-remaining'),monthly_remaining:response.headers.get('x-ratelimit-month-remaining')}
  };
  if (body.mode === 'basketball-plan')
    return res.status(200).json({ok:true,read_only:true,database_writes:0,...preview,scope_note:'Only NBA, NBL Australia, EuroLeague and EuroCup are in the initial professional-league scope. G League, summer tournaments, Olympics, NCAA and women’s leagues are not ingested.'});
  if (body.mode !== 'basketball-run') return res.status(400).json({ok:false,error:'Unknown basketball sync mode.'});
  const competitions = [...new Map(games.map(g=>{
    const id=String(g.league?.id ?? g.league_id),meta=allowed.get(id);
    return [id+'|'+String(g.season||''),{league_id:id,name:meta.name,country:meta.country,season:String(g.season||''),raw_data:g.league||{id}}];
  })).values()].filter(x=>x.season);
  const teamsMap = new Map();
  for (const g of games) {
    const leagueId=String(g.league?.id ?? g.league_id),meta=allowed.get(leagueId);
    for (const side of ['home','away']) {
      const t=g[side];
      if (t?.id!=null && t?.name) teamsMap.set(String(t.id),{team_id:String(t.id),name:String(t.name),country:meta.country,abbreviation:t.abbreviation||t.short_name||null,logo_url:t.logo||null,raw_data:t});
    }
  }
  const fixtures = games.filter(g=>g.id!=null&&g.home?.id!=null&&g.away?.id!=null&&g.home?.name&&g.away?.name&&g.start).map(g=>{
    const leagueId=String(g.league?.id ?? g.league_id),meta=allowed.get(leagueId);
    return {event_id:String(g.id),league_id:leagueId,season:String(g.season||''),home_id:String(g.home.id),away_id:String(g.away.id),scheduled_at:String(g.start),status:['FT','AOT','POST'].includes(String(g.status||'NS').toUpperCase())?'finished':String(g.status||'NS').toUpperCase()==='NS'?'scheduled':String(g.status||'NS').toUpperCase()==='CANC'?'cancelled':'live',home_score:g.home.score!=null&&g.home.score!==''&&Number.isFinite(Number(g.home.score))?Number(g.home.score):null,away_score:g.away.score!=null&&g.away.score!==''&&Number.isFinite(Number(g.away.score))?Number(g.away.score):null,raw_data:g};
  }).filter(g=>g.season);
  const scores=[];
  const finalStatuses=new Set(['FT','AOT','POST']);
  for (const g of fixtures) {
    const source=games.find(x=>String(x.id)===g.event_id);
    const hp=Array.isArray(source?.home?.periods)?source.home.periods:[];
    const ap=Array.isArray(source?.away?.periods)?source.away.periods:[];
    const status=String(source?.status||g.status).toUpperCase();
    const current=status.match(/^Q([1-4])$/)?Number(status[1]):0;
    for (let i=0;i<Math.min(4,Math.max(hp.length,ap.length));i++) {
      const h=hp[i],a=ap[i];
      if (h==null || a==null || !Number.isFinite(Number(h)) || !Number.isFinite(Number(a))) continue;
      scores.push({event_id:g.event_id,period_type:'quarter',period_number:i+1,home_score:Number(h),away_score:Number(a),is_final:finalStatuses.has(status)||(current>i+1)||status==='OT'||(status==='HT'&&i<2)});
    }
    if (hp.length>=2&&ap.length>=2&&hp[0]!=null&&hp[1]!=null&&ap[0]!=null&&ap[1]!=null) {
      scores.push({event_id:g.event_id,period_type:'half',period_number:1,home_score:Number(hp[0])+Number(hp[1]),away_score:Number(ap[0])+Number(ap[1]),is_final:finalStatuses.has(status)||['Q3','Q4','OT','HT'].includes(status)});
    }
  }
  const runRows = await sql`INSERT INTO public.ingestion_runs(sport_id,provider,entity_type,window_start,window_end,status,records_seen,records_inserted,records_updated,started_at) VALUES(${sportId},'sportapi','basketball_fixtures',${date},${date},'running',0,0,0,now()) RETURNING id`;
  const runId=runRows[0].id;
  try {
    const result=await sql`
      WITH ci AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(competitions)}::jsonb) AS x(league_id text,name text,country text,season text,raw_data jsonb)),
      cu AS (INSERT INTO public.competitions(sport_id,provider,provider_competition_id,name,country,season,is_active,raw_data)
        SELECT ${sportId},'sportapi',league_id,name,country,season,true,raw_data FROM ci
        ON CONFLICT(provider,provider_competition_id,season) DO UPDATE SET name=EXCLUDED.name,country=EXCLUDED.country,is_active=true,raw_data=EXCLUDED.raw_data,updated_at=now()
        RETURNING id,provider_competition_id,season),
      ti AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify([...teamsMap.values()])}::jsonb) AS x(team_id text,name text,country text,abbreviation text,logo_url text,raw_data jsonb)),
      tu AS (INSERT INTO public.teams(sport_id,provider,provider_team_id,name,country,abbreviation,logo_url,raw_data)
        SELECT ${sportId},'sportapi',team_id,name,country,abbreviation,logo_url,raw_data FROM ti
        ON CONFLICT(sport_id,provider,provider_team_id) DO UPDATE SET name=EXCLUDED.name,country=EXCLUDED.country,abbreviation=EXCLUDED.abbreviation,logo_url=EXCLUDED.logo_url,raw_data=EXCLUDED.raw_data,updated_at=now()
        RETURNING id,provider_team_id),
      fi AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(fixtures)}::jsonb) AS x(event_id text,league_id text,season text,home_id text,away_id text,scheduled_at text,status text,home_score numeric,away_score numeric,raw_data jsonb)),
      fu AS (INSERT INTO public.fixtures(sport_id,competition_id,provider,provider_event_id,season,home_team_id,away_team_id,scheduled_at,status,home_score,away_score,raw_data)
        SELECT ${sportId},c.id,'sportapi',f.event_id,f.season,h.id,a.id,f.scheduled_at::timestamptz,f.status,f.home_score,f.away_score,f.raw_data
        FROM fi f JOIN cu c ON c.provider_competition_id=f.league_id AND c.season=f.season JOIN tu h ON h.provider_team_id=f.home_id JOIN tu a ON a.provider_team_id=f.away_id
        ON CONFLICT(sport_id,provider,provider_event_id) DO UPDATE SET competition_id=EXCLUDED.competition_id,season=EXCLUDED.season,home_team_id=EXCLUDED.home_team_id,away_team_id=EXCLUDED.away_team_id,scheduled_at=EXCLUDED.scheduled_at,status=EXCLUDED.status,home_score=EXCLUDED.home_score,away_score=EXCLUDED.away_score,raw_data=EXCLUDED.raw_data,updated_at=now()
        RETURNING id,provider_event_id,(xmax=0) AS inserted),
      si AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(scores)}::jsonb) AS x(event_id text,period_type text,period_number smallint,home_score numeric,away_score numeric,is_final boolean)),
      su AS (INSERT INTO public.fixture_period_scores(fixture_id,period_type,period_number,home_score,away_score,is_final,raw_data)
        SELECT fu.id,si.period_type,si.period_number,si.home_score,si.away_score,si.is_final,to_jsonb(si) FROM si JOIN fu ON fu.provider_event_id=si.event_id
        ON CONFLICT(fixture_id,period_type,period_number) DO UPDATE SET home_score=EXCLUDED.home_score,away_score=EXCLUDED.away_score,is_final=EXCLUDED.is_final,raw_data=EXCLUDED.raw_data
        RETURNING id)
      SELECT (SELECT count(*)::int FROM fu) AS fixtures_upserted,(SELECT count(*) FILTER(WHERE inserted)::int FROM fu) AS fixtures_inserted,(SELECT count(*) FILTER(WHERE NOT inserted)::int FROM fu) AS fixtures_updated,(SELECT count(*)::int FROM su) AS period_scores_upserted`;
    await sql`UPDATE public.ingestion_runs SET status='success',records_seen=${fixtures.length},records_inserted=${Number(result[0]?.fixtures_inserted||0)},records_updated=${Number(result[0]?.fixtures_updated||0)},finished_at=now() WHERE id=${runId}`;
    await sql`INSERT INTO public.provider_sync_state(sport_id,provider,resource,cursor_value,status,last_success_at,last_attempt_at,metadata)
      VALUES(${sportId},'sportapi','basketball_fixtures_by_date',${date},'success',now(),now(),jsonb_build_object('last_provider_requests',1,'fixtures_upserted',${Number(result[0]?.fixtures_upserted||0)}::int,'period_scores_upserted',${Number(result[0]?.period_scores_upserted||0)}::int,'daily_remaining',CAST(${response.headers.get('x-ratelimit-remaining')} AS text),'monthly_remaining',CAST(${response.headers.get('x-ratelimit-month-remaining')} AS text)))
      ON CONFLICT(sport_id,provider,resource) DO UPDATE SET cursor_value=EXCLUDED.cursor_value,status='success',last_success_at=now(),last_attempt_at=now(),metadata=COALESCE(public.provider_sync_state.metadata,'{}'::jsonb)||EXCLUDED.metadata`;
    return res.status(200).json({ok:true,read_only:false,database_writes:true,date,scope:[...allowed.keys()],provider_requests:1,eligible_games:games.length,fixtures_validated:fixtures.length,fixtures_upserted:Number(result[0]?.fixtures_upserted||0),fixtures_inserted:Number(result[0]?.fixtures_inserted||0),fixtures_updated:Number(result[0]?.fixtures_updated||0),period_scores_upserted:Number(result[0]?.period_scores_upserted||0),rate_limits:preview.rate_limits,ingestion_run_id:runId});
  } catch(error) {
    await sql`UPDATE public.ingestion_runs SET status='failed',finished_at=now(),error_message=${String(error.message||error).slice(0,800)} WHERE id=${runId}`;
    throw error;
  }
}


async function basketballHistoryHandler(sql, body, res) {
  const allowed = [
    {id:'1',name:'NBA'}, {id:'6',name:'NBL Australia'},
    {id:'13',name:'EuroLeague'}, {id:'14',name:'EuroCup'}
  ];
  const sportRows = await sql`SELECT id FROM public.sports WHERE code='basketball' LIMIT 1`;
  if (!sportRows.length) return res.status(409).json({ok:false,error:'Basketball sport is not configured.'});
  const sportId = sportRows[0].id;
  const resource = 'basketball_historical_fixtures';
  const confirmation = 'START EDGE XI BASKETBALL HISTORICAL IMPORT';
  const batchSize = 1, dailyCap = 700, monthlyCap = 5000, dailyReserve = 200, monthlyReserve = 1000;
  if (body.mode === 'basketball-history-run') return res.status(410).json({ok:false,error:'The date-based basketball importer is retired. Use the season/team importer instead. No provider request or database write was made.',provider_requests:0,database_writes:0});
  const today = new Date().toISOString().slice(0,10);
  const month = today.slice(0,7);
  const floorDate = '2022-01-01';
  const dayList = (seasons) => {
    const set = new Set();
    const windows = [];
    for (const item of seasons) {
      const first = String(item.first_game || '').slice(0,10);
      const last = String(item.last_game || '').slice(0,10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(first) || !/^\d{4}-\d{2}-\d{2}$/.test(last) || first > last) continue;
      const start = first < floorDate ? floorDate : first;
      const end = last >= today ? new Date(Date.now()-86400000).toISOString().slice(0,10) : last;
      if (start > end) continue;
      windows.push({league_id:String(item.league_id),league:item.league,season:item.season,start,end});
      for (let t=Date.parse(start+'T00:00:00Z'); t<=Date.parse(end+'T00:00:00Z'); t+=86400000) set.add(new Date(t).toISOString().slice(0,10));
    }
    return {dates:[...set].sort(),windows};
  };
  async function buildPlan() {
    const key=process.env.SPORTAPI_KEY;
    if (!key) throw new Error('SportAPI key is not configured.');
    const seasons=[];
    const limits=[];
    for (const league of allowed) {
      const response=await fetch('https://sportapi.ai/api/basketball/leagues/'+league.id,{headers:{'X-Api-Key':key,Accept:'application/json'},signal:AbortSignal.timeout(15000)});
      const raw=await response.text(); let payload;
      try { payload=JSON.parse(raw); } catch { throw new Error('SportAPI returned non-JSON league history for '+league.name); }
      if (!response.ok || payload.success===false || !payload.data) throw new Error('Could not read historical seasons for '+league.name+' (HTTP '+response.status+').');
      limits.push({league:league.name,daily_remaining:response.headers.get('x-ratelimit-remaining'),monthly_remaining:response.headers.get('x-ratelimit-month-remaining')});
      const entries=Array.isArray(payload.data.seasons)?payload.data.seasons:[];
      for (const season of entries) seasons.push({...season,league_id:league.id,league:league.name});
    }
    const result=dayList(seasons);
    const missing=allowed.filter(l=>!result.windows.some(w=>w.league_id===l.id));
    return {dates:result.dates,windows:result.windows,missing,limits,provider_requests:allowed.length};
  }
  if (body.mode === 'basketball-history-probe') {
    const key=process.env.SPORTAPI_KEY;
    if (!key) return res.status(503).json({ok:false,error:'SportAPI key is not configured.'});
    // The date endpoint has now been verified with NBA historical fixtures.
    // Check the league-games endpoint with NO season filter: docs say this defaults to all seasons.
    const checks=allowed.map(league=>({...league,label:league.name.toLowerCase().replace(/[^a-z0-9]+/g,'_')}));
    const results=[];
    for (const league of checks) {
      const url='https://sportapi.ai/api/basketball/leagues/'+league.id+'/games?status=finished&limit=200';
      const response=await fetch(url,{headers:{'X-Api-Key':key,Accept:'application/json'},signal:AbortSignal.timeout(45000)});
      const raw=await response.text(); let payload;
      try { payload=JSON.parse(raw); } catch { results.push({league:league.name,league_id:league.id,http_status:response.status,state:'invalid_json'}); continue; }
      const games=Array.isArray(payload.data)?payload.data:[];
      const bySeason={};
      for (const game of games) {
        const season=String(game.season||'unknown');
        if (!bySeason[season]) bySeason[season]={games:0,first_game:null,last_game:null};
        const row=bySeason[season]; row.games++;
        const date=String(game.start||'').slice(0,10);
        if (date && (!row.first_game || date<row.first_game)) row.first_game=date;
        if (date && (!row.last_game || date>row.last_game)) row.last_game=date;
      }
      const sorted=[...games].sort((a,b)=>String(a.start||'').localeCompare(String(b.start||'')));
      const catalogueSeasons=Array.isArray(payload.league?.seasons)?payload.league.seasons.map(s=>({season:s.season,games:s.games,played:s.played,first_game:s.first_game,last_game:s.last_game})):null;
      results.push({
        league:league.name,league_id:league.id,http_status:response.status,
        state:!response.ok?'http_error':payload.success===false?'provider_error':'checked',
        provider_count:payload.count??null,returned_games:games.length,
        season_count:Object.keys(bySeason).length,season_counts:bySeason,
        catalogue_seasons:catalogueSeasons,
        oldest_returned_game:sorted[0]?{id:sorted[0].id,season:sorted[0].season,start:sorted[0].start,home:sorted[0].home?.name||null,away:sorted[0].away?.name||null}:null,
        newest_returned_game:sorted.at(-1)?{id:sorted.at(-1).id,season:sorted.at(-1).season,start:sorted.at(-1).start,home:sorted.at(-1).home?.name||null,away:sorted.at(-1).away?.name||null}:null
      });
    }
    return res.status(200).json({
      ok:true,read_only:true,database_writes:0,provider_requests:checks.length,
      method:'GET /api/basketball/leagues/{league}/games?status=finished&limit=200 (season omitted)',
      purpose:'Inspect the provider’s default all-seasons result window and compare historical coverage across NBA, NBL Australia, EuroLeague and EuroCup.',
      results,
      note:'No season parameter is sent. The provider documents this endpoint as all seasons by default. A 200-game cap may still truncate older records; compare oldest returned dates with catalogue season metadata. No database writes or imports.'
    });
  }
  if (body.mode === 'basketball-history-status') {
    const [state,counts,runs,integrityRows]=await Promise.all([
      sql`SELECT cursor_value,status,last_success_at,last_attempt_at,metadata FROM public.provider_sync_state WHERE sport_id=${sportId} AND provider='sportapi' AND resource=${resource}`,
      sql`SELECT count(*)::int AS fixtures,(SELECT count(*)::int FROM public.fixture_period_scores p JOIN public.fixtures f ON f.id=p.fixture_id WHERE f.sport_id=${sportId} AND f.provider='sportapi') AS period_scores FROM public.fixtures WHERE sport_id=${sportId} AND provider='sportapi'`,
      sql`SELECT status,records_seen,records_inserted,records_updated,window_start,window_end,started_at,finished_at,error_message FROM public.ingestion_runs WHERE sport_id=${sportId} AND provider='sportapi' AND entity_type='basketball_fixtures' ORDER BY started_at DESC LIMIT 5`,
      sql`SELECT count(*)::int AS successful_run_rows,count(DISTINCT window_start::date)::int AS distinct_requested_dates,min(window_start)::date AS first_logged_date,max(window_start)::date AS last_logged_date,COALESCE(sum(records_seen),0)::int AS records_seen,COALESCE(sum(records_inserted),0)::int AS records_inserted,COALESCE(sum(records_updated),0)::int AS records_updated FROM public.ingestion_runs WHERE sport_id=${sportId} AND provider='sportapi' AND entity_type='basketball_fixtures' AND status='success'`
    ]);
    const s=state[0]||null, dates=s?.metadata?.dates, integrity=integrityRows[0]||{};
    integrity.planned_dates=Array.isArray(dates)?dates.length:null;
    integrity.cursor_says_complete=s?.cursor_value==='COMPLETE';
    integrity.date_coverage_verified=Array.isArray(dates)?integrity.distinct_requested_dates===dates.length:false;
    integrity.warning=integrity.cursor_says_complete&&!integrity.date_coverage_verified?'Cursor reached COMPLETE without one successful ingestion log for every planned date. Historical import must be treated as incomplete.':null;
    return res.status(200).json({ok:true,read_only:true,database_writes:0,provider_requests:0,scope:allowed,counts:counts[0],integrity,progress:s?{status:s.status,next_date:s.cursor_value,dates_total:Array.isArray(dates)?dates.length:null,dates_completed:Array.isArray(dates)?(s.cursor_value==='COMPLETE'?dates.length:Math.max(0,dates.indexOf(s.cursor_value))):null,last_success_at:s.last_success_at,metadata:{plan_id:s.metadata?.plan_id,season_windows:s.metadata?.season_windows?.length||0,day_requests:s.metadata?.day_requests||0,month_requests:s.metadata?.month_requests||0,last_error:s.metadata?.last_error||null,last_batch_reason:s.metadata?.last_batch_reason||null,lease_until:s.metadata?.lease_until||null,last_date:s.metadata?.last_date||null}}:null,recent_runs:runs});
  }
  if (body.mode === 'basketball-history-plan') {
    try {
      const p=await buildPlan();
      return res.status(200).json({ok:true,read_only:true,database_writes:0,provider_requests:p.provider_requests,scope:allowed,window_start:floorDate,window_end:new Date(Date.now()-86400000).toISOString().slice(0,10),season_windows:p.windows,missing_leagues:p.missing,unique_dates:p.dates.length,first_date:p.dates[0]||null,last_date:p.dates.at(-1)||null,batch_size:batchSize,daily_cap:dailyCap,monthly_cap:monthlyCap,daily_reserve:dailyReserve,monthly_reserve:monthlyReserve,rate_limits:p.limits,note:'Read-only season discovery. The import has not started.'});
    } catch(e) { return res.status(502).json({ok:false,error:e.message,read_only:true,database_writes:0}); }
  }
  if (body.mode !== 'basketball-history-run' || body.confirm !== confirmation)
    return res.status(400).json({ok:false,error:'Historical basketball import requires the exact explicit confirmation phrase.'});
  const lockId=Date.now()+'-'+Math.random().toString(36).slice(2);
  const lock=await sql`INSERT INTO public.provider_sync_state(sport_id,provider,resource,cursor_value,status,metadata,last_attempt_at)
    VALUES(${sportId},'sportapi',${resource},NULL,'running',jsonb_build_object('lease_id',${lockId}::text,'lease_until',(now()+interval '5 minutes')::text),now())
    ON CONFLICT(sport_id,provider,resource) DO UPDATE SET status='running',last_attempt_at=now(),metadata=COALESCE(public.provider_sync_state.metadata,'{}'::jsonb)||jsonb_build_object('lease_id',${lockId}::text,'lease_until',(now()+interval '5 minutes')::text)
    WHERE public.provider_sync_state.metadata->>'lease_until' IS NULL OR (public.provider_sync_state.metadata->>'lease_until')::timestamptz<now()
    RETURNING cursor_value,metadata`;
  if (!lock.length) return res.status(409).json({ok:false,error:'Another basketball historical batch is running.'});
  let runLocked=true;
  try {
    let meta=lock[0].metadata||{};
    if (meta.plan_id && meta.plan_id!=='basketball-four-league-2022-v1') throw new Error('Saved basketball cursor uses a different plan version; manual review required.');
    let dates=Array.isArray(meta.dates)?meta.dates:null;
    if (!dates) {
      const p=await buildPlan();
      if (p.missing.length) throw new Error('Historical season windows are missing for: '+p.missing.map(x=>x.name).join(', '));
      if (!p.dates.length) throw new Error('No historical basketball dates were returned.');
      dates=p.dates;
      meta={...meta,dates,season_windows:p.windows,plan_id:'basketball-four-league-2022-v1',plan_created_at:new Date().toISOString(),day_requests:p.provider_requests,month_requests:p.provider_requests,day:today,month,rate_day:today,rate_month:month,daily_remaining:p.limits.at(-1)?.daily_remaining==null?null:Number(p.limits.at(-1).daily_remaining),monthly_remaining:p.limits.at(-1)?.monthly_remaining==null?null:Number(p.limits.at(-1).monthly_remaining)};
      await sql`UPDATE public.provider_sync_state SET metadata=${JSON.stringify(meta)}::jsonb WHERE sport_id=${sportId} AND provider='sportapi' AND resource=${resource}`;
    }
    let index=lock[0].cursor_value?dates.indexOf(lock[0].cursor_value):0;
    if (lock[0].cursor_value==='COMPLETE') index=dates.length;
    if (index<0) throw new Error('Saved basketball historical cursor is not in the stored date plan.');
    let dayN=meta.day===today?Number(meta.day_requests||0):0;
    let monthN=meta.month===month?Number(meta.month_requests||0):0;
    let remD=meta.rate_day===today?Number(meta.daily_remaining):null;
    let remM=meta.rate_month===month?Number(meta.monthly_remaining):null;
    let requests=0,seen=0,inserted=0,updated=0,periodScores=0,status='partial',reason='batch_complete';
    const startIndex=index;
    for (;index<Math.min(dates.length,startIndex+batchSize);index++) {
      if (dayN>=dailyCap || (remD!==null&&remD<=dailyReserve)) {status='paused_budget';reason='daily_budget';break;}
      if (monthN>=monthlyCap || (remM!==null&&remM<=monthlyReserve)) {status='paused_budget';reason='monthly_budget';break;}
      const date=dates[index];
      const nextDay=dayN+1,nextMonth=monthN+1;
      await sql`UPDATE public.provider_sync_state SET metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('day',${today}::text,'month',${month}::text,'day_requests',${nextDay}::int,'month_requests',${nextMonth}::int) WHERE sport_id=${sportId} AND provider='sportapi' AND resource=${resource}`;
      const fakeRes={statusCode:200,data:null,status(code){this.statusCode=code;return this;},json(data){this.data=data;return this;},setHeader(){}};
      await basketballSyncHandler(sql,{mode:'basketball-run',date,confirm:'START EDGE XI BASKETBALL SYNC'},fakeRes);
      const out=fakeRes.data||{};
      if (fakeRes.statusCode!==200 || !out.ok) {status='paused_error';reason=out.error||'basketball_date_sync_failed';break;}
      if (out.date!==date) {status='paused_error';reason='provider_date_mismatch';break;}
      requests++;dayN=nextDay;monthN=nextMonth;seen+=Number(out.fixtures_validated||0);inserted+=Number(out.fixtures_inserted||0);updated+=Number(out.fixtures_updated||0);periodScores+=Number(out.period_scores_upserted||0);
      remD=out.rate_limits?.daily_remaining==null?null:Number(out.rate_limits.daily_remaining);
      remM=out.rate_limits?.monthly_remaining==null?null:Number(out.rate_limits.monthly_remaining);
      const next=index+1<dates.length?dates[index+1]:'COMPLETE';
      await sql`UPDATE public.provider_sync_state SET cursor_value=${next},status='running',last_success_at=now(),metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('plan_id','basketball-four-league-2022-v1','last_date',${date}::text,'day',${today}::text,'month',${month}::text,'day_requests',${dayN}::int,'month_requests',${monthN}::int,'rate_day',${today}::text,'rate_month',${month}::text,'daily_remaining',${remD}::numeric,'monthly_remaining',${remM}::numeric) WHERE sport_id=${sportId} AND provider='sportapi' AND resource=${resource}`;
      if (remD===null||remM===null) {status='paused_budget';reason='rate_headers_missing';index++;break;}
      if (remD<=dailyReserve||remM<=monthlyReserve) {status='paused_budget';reason='provider_reserve_reached';index++;break;}
      if (next==='COMPLETE') {status='success';reason='complete';index++;break;}
    }
    const complete=index>=dates.length;
    if (complete) {status='success';reason='complete';}
    const next=complete?'COMPLETE':dates[index]||'COMPLETE';
    await sql`UPDATE public.provider_sync_state SET cursor_value=${next},status=${status},last_attempt_at=now(),metadata=(COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until')||jsonb_build_object('last_batch_reason',${reason}::text) WHERE sport_id=${sportId} AND provider='sportapi' AND resource=${resource}`;
    runLocked=false;
    return res.status(200).json({ok:true,read_only:false,database_writes:true,status,complete,reason,scope:allowed.map(x=>x.id),dates_total:dates.length,dates_completed:Math.min(index,dates.length),next_date:complete?null:dates[index],requests,fixtures_validated:seen,fixtures_inserted:inserted,fixtures_updated:updated,period_scores_upserted:periodScores,daily_remaining:remD,monthly_remaining:remM,batch_size:batchSize});
  } catch(e) {
    if (runLocked) {
      try { await sql`UPDATE public.provider_sync_state SET status='failed',last_attempt_at=now(),metadata=(COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until')||jsonb_build_object('last_error',${String(e.message||e).slice(0,800)}::text) WHERE sport_id=${sportId} AND provider='sportapi' AND resource=${resource}`; } catch {}
    }
    console.error('Edge XI basketball historical import failed',e);
    return res.status(500).json({ok:false,error:String(e.message||'Basketball historical import failed').slice(0,800)});
  }
}


const LEAGUES = [
  { id: '1', name: 'NBA', country: 'USA' },
  { id: '6', name: 'NBL Australia', country: 'Australia' },
  { id: '13', name: 'EuroLeague', country: 'Europe' },
  { id: '14', name: 'EuroCup', country: 'Europe' }
];
const PROVIDER = 'sportapi';
const BASKETBALL_SEASON_RESOURCE = 'basketball_historical_team_seasons_v1';
const BASKETBALL_SEASON_PLAN_ID = 'basketball-team-season-2022-v1';
const BASKETBALL_SEASON_CONFIRM = 'START EDGE XI BASKETBALL SEASON IMPORT';
const BASKETBALL_DAILY_RESERVE = 5;
const BASKETBALL_MONTHLY_RESERVE = 100;

const isoDay = value => String(value || '').slice(0, 10);

async function readLeaguePlan(key) {
  const details = [];
  const limits = [];
  for (const league of LEAGUES) {
    const response = await fetch('https://sportapi.ai/api/basketball/leagues/' + league.id, {
      headers: { 'X-Api-Key': key, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
    const raw = await response.text();
    let payload;
    try { payload = JSON.parse(raw); }
    catch { throw new Error('SportAPI returned non-JSON league metadata for ' + league.name + '.'); }
    if (!response.ok || payload.success === false || !payload.data) {
      throw new Error('Could not read league metadata for ' + league.name + ' (HTTP ' + response.status + ').');
    }
    if (String(payload.data.id) !== league.id) {
      throw new Error('SportAPI league identity mismatch for ' + league.name + '.');
    }
    details.push({ ...league, payload });
    limits.push({
      league: league.name,
      daily_remaining: num(response.headers.get('x-ratelimit-remaining')),
      monthly_remaining: num(response.headers.get('x-ratelimit-month-remaining'))
    });
  }
  const plan = buildBasketballSeasonJobs(details, { floorDate: '2022-01-01' });
  return { ...plan, limits };
}

function buildFixtureWrites(fixtures) {
  const competitions = [...new Map(fixtures.map(fixture => [
    fixture.league_id + '|' + fixture.season,
    {
      league_id: fixture.league_id,
      name: fixture.league_name,
      country: fixture.country,
      season: fixture.season,
      raw_data: { source: 'sportapi_basketball_team_season_import' }
    }
  ])).values()];

  const teams = new Map();
  const scoreRows = [];
  for (const fixture of fixtures) {
    for (const [teamId, teamName, side, periods] of [
      [fixture.home_id, fixture.home_name, 'home', fixture.home_periods],
      [fixture.away_id, fixture.away_name, 'away', fixture.away_periods]
    ]) {
      const source = fixture.raw_data?.[side] || {};
      teams.set(teamId, {
        team_id: teamId,
        name: teamName,
        country: fixture.country,
        abbreviation: source.abbreviation || null,
        logo_url: source.logo_url || source.logo || null,
        raw_data: source
      });
    }
    for (let i = 0; i < 4; i++) {
      const home = fixture.home_periods[i], away = fixture.away_periods[i];
      if (home == null || away == null) continue;
      scoreRows.push({
        event_id: fixture.event_id,
        period_type: 'quarter',
        period_number: i + 1,
        home_score: home,
        away_score: away,
        is_final: true
      });
    }
    if (fixture.home_periods.slice(0, 2).every(value => value != null) &&
        fixture.away_periods.slice(0, 2).every(value => value != null)) {
      scoreRows.push({
        event_id: fixture.event_id, period_type: 'half', period_number: 1,
        home_score: fixture.home_periods[0] + fixture.home_periods[1],
        away_score: fixture.away_periods[0] + fixture.away_periods[1], is_final: true
      });
    }
    if (fixture.home_periods.slice(2, 4).every(value => value != null) &&
        fixture.away_periods.slice(2, 4).every(value => value != null)) {
      scoreRows.push({
        event_id: fixture.event_id, period_type: 'half', period_number: 2,
        home_score: fixture.home_periods[2] + fixture.home_periods[3],
        away_score: fixture.away_periods[2] + fixture.away_periods[3], is_final: true
      });
    }
  }
  const fixtureRows = fixtures.map(fixture => ({
    event_id: fixture.event_id,
    league_id: fixture.league_id,
    season: fixture.season,
    home_id: fixture.home_id,
    away_id: fixture.away_id,
    scheduled_at: fixture.scheduled_at,
    status: 'finished',
    home_score: fixture.home_score,
    away_score: fixture.away_score,
    venue: fixture.venue,
    neutral: fixture.neutral_site,
    raw_data: fixture.raw_data
  }));
  return { competitions, teams: [...teams.values()], fixtures: fixtureRows, scores: scoreRows };
}

async function saveTeamFixtures(sql, sportId, fixtures) {
  if (!fixtures.length) return { seen: 0, inserted: 0, updated: 0, period_scores: 0 };
  const rows = buildFixtureWrites(fixtures);
  const result = await sql`
    WITH ci AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows.competitions)}::jsonb)
      AS x(league_id text,name text,country text,season text,raw_data jsonb)
    ),
    cu AS (
      INSERT INTO public.competitions(sport_id,provider,provider_competition_id,name,country,season,is_active,raw_data)
      SELECT ${sportId},'sportapi',league_id,name,country,season,true,raw_data FROM ci
      ON CONFLICT(provider,provider_competition_id,season) DO UPDATE SET
        name=EXCLUDED.name,country=EXCLUDED.country,is_active=true,raw_data=EXCLUDED.raw_data,updated_at=now()
      RETURNING id,provider_competition_id,season
    ),
    ti AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows.teams)}::jsonb)
      AS x(team_id text,name text,country text,abbreviation text,logo_url text,raw_data jsonb)
    ),
    tu AS (
      INSERT INTO public.teams(sport_id,provider,provider_team_id,name,country,abbreviation,logo_url,raw_data)
      SELECT ${sportId},'sportapi',team_id,name,country,abbreviation,logo_url,raw_data FROM ti
      ON CONFLICT(sport_id,provider,provider_team_id) DO UPDATE SET
        name=EXCLUDED.name,country=EXCLUDED.country,abbreviation=EXCLUDED.abbreviation,
        logo_url=EXCLUDED.logo_url,raw_data=EXCLUDED.raw_data,updated_at=now()
      RETURNING id,provider_team_id
    ),
    fi AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows.fixtures)}::jsonb)
      AS x(event_id text,league_id text,season text,home_id text,away_id text,
           scheduled_at text,status text,home_score numeric,away_score numeric,
           venue text,neutral boolean,raw_data jsonb)
    ),
    fu AS (
      INSERT INTO public.fixtures(sport_id,competition_id,provider,provider_event_id,season,
        home_team_id,away_team_id,scheduled_at,status,home_score,away_score,venue,neutral_site,raw_data)
      SELECT ${sportId},c.id,'sportapi',f.event_id,f.season,h.id,a.id,f.scheduled_at::timestamptz,
        f.status,f.home_score,f.away_score,f.venue,f.neutral,f.raw_data
      FROM fi f
      JOIN cu c ON c.provider_competition_id=f.league_id AND c.season=f.season
      JOIN tu h ON h.provider_team_id=f.home_id
      JOIN tu a ON a.provider_team_id=f.away_id
      ON CONFLICT(sport_id,provider,provider_event_id) DO UPDATE SET
        competition_id=EXCLUDED.competition_id,season=EXCLUDED.season,
        home_team_id=EXCLUDED.home_team_id,away_team_id=EXCLUDED.away_team_id,
        scheduled_at=EXCLUDED.scheduled_at,status=EXCLUDED.status,
        home_score=EXCLUDED.home_score,away_score=EXCLUDED.away_score,
        venue=EXCLUDED.venue,neutral_site=EXCLUDED.neutral_site,
        raw_data=EXCLUDED.raw_data,updated_at=now()
      RETURNING id,provider_event_id,(xmax=0) inserted
    ),
    si AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows.scores)}::jsonb)
      AS x(event_id text,period_type text,period_number smallint,
           home_score numeric,away_score numeric,is_final boolean)
    ),
    su AS (
      INSERT INTO public.fixture_period_scores(fixture_id,period_type,period_number,home_score,away_score,is_final,raw_data)
      SELECT fu.id,si.period_type,si.period_number,si.home_score,si.away_score,si.is_final,to_jsonb(si)
      FROM si JOIN fu ON fu.provider_event_id=si.event_id
      ON CONFLICT(fixture_id,period_type,period_number) DO UPDATE SET
        home_score=EXCLUDED.home_score,away_score=EXCLUDED.away_score,
        is_final=EXCLUDED.is_final,raw_data=EXCLUDED.raw_data
      RETURNING id
    )
    SELECT
      (SELECT count(*)::int FROM fu) AS fixtures_upserted,
      (SELECT count(*) FILTER(WHERE inserted)::int FROM fu) AS fixtures_inserted,
      (SELECT count(*) FILTER(WHERE NOT inserted)::int FROM fu) AS fixtures_updated,
      (SELECT count(*)::int FROM su) AS period_scores_upserted
  `;
  return {
    seen: fixtures.length,
    inserted: Number(result[0]?.fixtures_inserted || 0),
    updated: Number(result[0]?.fixtures_updated || 0),
    period_scores: Number(result[0]?.period_scores_upserted || 0)
  };
}

async function checkSeasonInDatabase(sql, sportId, season, providerFixtureIds) {
  const rows = await sql`
    SELECT
      (SELECT count(*)::int FROM public.fixtures all_fixtures
       WHERE all_fixtures.sport_id=${sportId} AND all_fixtures.provider='sportapi'
         AND all_fixtures.status='finished'
         AND all_fixtures.competition_id IN (
           SELECT id FROM public.competitions
           WHERE sport_id=${sportId} AND provider='sportapi'
             AND provider_competition_id=${season.league_id} AND season=${season.season}
         )) AS season_finished_fixtures,
      count(*) FILTER (WHERE f.status='finished')::int AS provider_fixtures_in_database,
      count(*) FILTER (WHERE f.status='finished' AND q.quarter_count=4)::int AS complete_quarter_fixtures
    FROM public.fixtures f
    LEFT JOIN (
      SELECT fixture_id,count(DISTINCT period_number) FILTER (
        WHERE period_type='quarter' AND is_final=true AND period_number BETWEEN 1 AND 4
      )::int AS quarter_count
      FROM public.fixture_period_scores
      GROUP BY fixture_id
    ) q ON q.fixture_id=f.id
    WHERE f.sport_id=${sportId} AND f.provider='sportapi'
      AND f.provider_event_id=ANY(${providerFixtureIds}::text[])
      AND f.competition_id IN (
        SELECT id FROM public.competitions
        WHERE sport_id=${sportId} AND provider='sportapi'
          AND provider_competition_id=${season.league_id} AND season=${season.season}
      )
  `;
  const seasonFinished = Number(rows[0]?.season_finished_fixtures || 0);
  const providerFixtures = Number(rows[0]?.provider_fixtures_in_database || 0);
  const completeQuarters = Number(rows[0]?.complete_quarter_fixtures || 0);
  const providerCountMatches = providerFixtureIds.length === Number(season.expected_played);
  const report = verifyBasketballSeasonCoverage({
    expected_played: season.expected_played
  }, Array.from({ length: seasonFinished }, (_, index) => ({
    event_id: String(index),
    complete_quarters: index < completeQuarters
  })));
  return {
    ...report,
    provider_fixture_ids: providerFixtureIds.length,
    provider_fixtures_in_database: providerFixtures,
    provider_fixture_count_matches: providerCountMatches,
    complete: report.complete && providerCountMatches &&
      providerFixtures === providerFixtureIds.length && seasonFinished === providerFixtureIds.length,
    reason: !providerCountMatches ? 'provider_fixture_count_mismatch' :
      providerFixtures !== providerFixtureIds.length ? 'provider_fixtures_not_all_persisted' :
      seasonFinished !== providerFixtureIds.length ? 'database_contains_unmatched_season_fixtures' : report.reason
  };
}

async function basketballSeasonImportHandler(sql, sportId, body, res) {
    if (body.mode === 'status') {
    const [state, counts] = await Promise.all([
      sql`SELECT cursor_value,status,last_success_at,last_attempt_at,metadata
          FROM public.provider_sync_state
          WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${BASKETBALL_SEASON_RESOURCE}`,
      sql`SELECT count(*)::int AS fixtures,
          (SELECT count(*)::int FROM public.fixture_period_scores p
           JOIN public.fixtures f ON f.id=p.fixture_id
           WHERE f.sport_id=${sportId} AND f.provider=${PROVIDER}) AS period_scores
          FROM public.fixtures WHERE sport_id=${sportId} AND provider=${PROVIDER}`
    ]);
    const saved = state[0] || null;
    const meta = saved?.metadata || {};
    return res.status(200).json({
      ok: true, read_only: true, database_writes: 0, provider_requests: 0,
      resource: BASKETBALL_SEASON_RESOURCE, counts: counts[0], sync_state: saved ? {
        cursor_value: saved.cursor_value, status: saved.status,
        last_success_at: saved.last_success_at, last_attempt_at: saved.last_attempt_at,
        plan_id: meta.plan_id || null, jobs_total: meta.jobs?.length || 0,
        jobs_completed: Number(meta.next_job_index || 0),
        season_checks: meta.season_checks || [],
        last_error: meta.last_error || null,
        daily_remaining: meta.daily_remaining ?? null,
        monthly_remaining: meta.monthly_remaining ?? null
      } : null
    });
  }

  if (body.mode === 'plan') {
    const key = process.env.SPORTAPI_KEY;
    if (!key) return res.status(503).json({ ok: false, error: 'SportAPI key is not configured.' });
    try {
      const plan = await readLeaguePlan(key);
      const seasons = plan.seasons.map(season => ({
        league_id: season.league_id, league_name: season.league_name,
        season: season.season, first_game: season.first_game, last_game: season.last_game,
        expected_played: season.expected_played, scheduled_games: season.scheduled_games,
        team_count: season.team_count
      }));
      return res.status(200).json({
        ok: true, read_only: true, database_writes: 0, provider_requests: LEAGUES.length,
        plan_id: BASKETBALL_SEASON_PLAN_ID, scope: LEAGUES, seasons,
        team_season_jobs: plan.jobs.length,
        expected_finished_fixtures: seasons.reduce((sum, season) => sum + season.expected_played, 0),
        rate_limits: plan.limits,
        note: 'Season/team discovery only. No database writes or imports. Each team schedule is capped at 200 rows; capped responses will be rejected.'
      });
    } catch (error) {
      return res.status(502).json({ ok: false, read_only: true, database_writes: 0, error: String(error.message || error) });
    }
  }

  if (body.mode !== 'run' || body.confirm !== BASKETBALL_SEASON_CONFIRM) {
    return res.status(400).json({
      ok: false,
      error: 'Run requires the exact confirmation phrase: ' + BASKETBALL_SEASON_CONFIRM
    });
  }

  const key = process.env.SPORTAPI_KEY;
  if (!key) return res.status(503).json({ ok: false, error: 'SportAPI key is not configured.' });

  const leaseId = Date.now() + '-' + Math.random().toString(36).slice(2);
  const lock = await sql`
    INSERT INTO public.provider_sync_state(sport_id,provider,resource,cursor_value,status,metadata,last_attempt_at)
    VALUES(${sportId},${PROVIDER},${BASKETBALL_SEASON_RESOURCE},'0','running',
      jsonb_build_object('lease_id',${leaseId}::text,'lease_until',(now()+interval '5 minutes')::text),now())
    ON CONFLICT(sport_id,provider,resource) DO UPDATE SET
      status='running',last_attempt_at=now(),
      metadata=COALESCE(public.provider_sync_state.metadata,'{}'::jsonb)||
        jsonb_build_object('lease_id',${leaseId}::text,'lease_until',(now()+interval '5 minutes')::text)
    WHERE public.provider_sync_state.metadata->>'lease_until' IS NULL
       OR (public.provider_sync_state.metadata->>'lease_until')::timestamptz<now()
    RETURNING cursor_value,metadata
  `;
  if (!lock.length) return res.status(409).json({ ok: false, error: 'Another basketball season-import batch is running.' });

  let providerRequests = 0;
  try {
    let meta = lock[0].metadata || {};
    if (meta.plan_id && meta.plan_id !== BASKETBALL_SEASON_PLAN_ID) throw new Error('Saved season import uses a different plan version; manual review is required.');
    if (!Array.isArray(meta.jobs) || !Array.isArray(meta.seasons)) {
      const plan = await readLeaguePlan(key);
      providerRequests += LEAGUES.length;
      meta = {
        ...meta, plan_id: BASKETBALL_SEASON_PLAN_ID, jobs: plan.jobs, seasons: plan.seasons,
        next_job_index: 0, season_checks: [],
        daily_remaining: plan.limits.at(-1)?.daily_remaining ?? null,
        monthly_remaining: plan.limits.at(-1)?.monthly_remaining ?? null,
        plan_created_at: new Date().toISOString()
      };
      await sql`UPDATE public.provider_sync_state SET metadata=${JSON.stringify(meta)}::jsonb
        WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${BASKETBALL_SEASON_RESOURCE}`;
    }

    let index = Number(meta.next_job_index || 0);
    if (!Number.isInteger(index) || index < 0 || index > meta.jobs.length) {
      throw new Error('Saved team/season cursor is invalid.');
    }
    if (index >= meta.jobs.length) {
      const allPassed = meta.seasons.every(season =>
        meta.season_checks.some(check => check.key === season.key && check.complete)
      );
      await sql`UPDATE public.provider_sync_state SET cursor_value='COMPLETE',
        status=${allPassed ? 'success' : 'blocked_coverage'},
        metadata=(COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until')
          ||jsonb_build_object('all_seasons_verified',${allPassed})
        WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${BASKETBALL_SEASON_RESOURCE}`;
      return res.status(200).json({
        ok: true, read_only: false, database_writes: true, complete: allPassed,
        status: allPassed ? 'success' : 'blocked_coverage',
        jobs_total: meta.jobs.length, jobs_completed: index, season_checks: meta.season_checks,
        reason: allPassed ? 'all_seasons_verified' : 'one_or_more_seasons_failed_coverage'
      });
    }

    const remainingDaily = num(meta.daily_remaining);
    const remainingMonthly = num(meta.monthly_remaining);
    if (remainingDaily !== null && remainingDaily <= BASKETBALL_DAILY_RESERVE ||
        remainingMonthly !== null && remainingMonthly <= BASKETBALL_MONTHLY_RESERVE) {
      await sql`UPDATE public.provider_sync_state SET status='paused_budget',
        metadata=(COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until')
        WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${BASKETBALL_SEASON_RESOURCE}`;
      return res.status(200).json({
        ok: true, read_only: false, database_writes: true, complete: false,
        status: 'paused_budget', reason: 'provider_reserve_reached',
        jobs_completed: index, jobs_total: meta.jobs.length,
        daily_remaining: remainingDaily, monthly_remaining: remainingMonthly
      });
    }

    const job = meta.jobs[index];
    const url = 'https://sportapi.ai/api/basketball/teams/' + encodeURIComponent(job.team.id) +
      '/games?season=' + encodeURIComponent(job.season) +
      '&league=' + encodeURIComponent(job.league_id) + '&limit=200';
    const response = await fetch(url, {
      headers: { 'X-Api-Key': key, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000)
    });
    providerRequests++;
    const raw = await response.text();
    let payload;
    try { payload = JSON.parse(raw); }
    catch { throw new Error('SportAPI returned non-JSON team schedule data.'); }
    if (!response.ok || payload.success === false) {
      throw new Error('Team schedule request failed (HTTP ' + response.status + ').');
    }
    const dailyRemaining = num(response.headers.get('x-ratelimit-remaining'));
    const monthlyRemaining = num(response.headers.get('x-ratelimit-month-remaining'));
    if (dailyRemaining === null || monthlyRemaining === null) {
      throw new Error('Rate-limit headers were missing; no fixture data was written.');
    }

    const normalized = normalizeBasketballTeamSchedule(payload, job);
    const saved = await saveTeamFixtures(sql, sportId, normalized.fixtures);
    const seasonKey = job.league_id + '|' + job.season;
    const seasonFixtureIds = { ...(meta.season_fixture_ids || {}) };
    seasonFixtureIds[seasonKey] = [...new Set([...(seasonFixtureIds[seasonKey] || []), ...normalized.fixtures.map(fixture => fixture.event_id)])];
    const runRows = await sql`
      INSERT INTO public.ingestion_runs(sport_id,provider,entity_type,window_start,window_end,status,
        records_seen,records_inserted,records_updated,started_at,finished_at)
      VALUES(${sportId},${PROVIDER},'basketball_season_team',
        ${isoDay(meta.seasons.find(season => season.key === job.league_id+'|'+job.season)?.first_game)},
        ${isoDay(meta.seasons.find(season => season.key === job.league_id+'|'+job.season)?.last_game)},
        'success',${saved.seen},${saved.inserted},${saved.updated},now(),now())
      RETURNING id
    `;
    
    const nextIndex = index + 1;
    const season = meta.seasons.find(item => item.key === job.league_id + '|' + job.season);
    let seasonChecks = Array.isArray(meta.season_checks) ? meta.season_checks : [];
    const lastTeamForSeason = nextIndex >= meta.jobs.length ||
      meta.jobs[nextIndex].league_id + '|' + meta.jobs[nextIndex].season !== season.key;
    if (lastTeamForSeason) {
      const check = await checkSeasonInDatabase(sql, sportId, season, seasonFixtureIds[seasonKey] || []);
      seasonChecks = [...seasonChecks.filter(item => item.key !== season.key), {
        key: season.key, league_id: season.league_id, league_name: season.league_name,
        season: season.season, ...check
      }];
    }

    const next = {
      ...meta, next_job_index: nextIndex, season_checks: seasonChecks, season_fixture_ids: seasonFixtureIds,
      daily_remaining: dailyRemaining, monthly_remaining: monthlyRemaining,
      last_team_id: job.team.id, last_team_name: job.team.name,
      last_season: job.season, last_provider_request_at: new Date().toISOString()
    };
    const complete = nextIndex >= meta.jobs.length;
    const allPassed = complete && next.seasons.every(item =>
      seasonChecks.some(check => check.key === item.key && check.complete)
    );
    const status = complete ? (allPassed ? 'success' : 'blocked_coverage') : 'partial';
    await sql`
      UPDATE public.provider_sync_state SET cursor_value=${complete ? 'COMPLETE' : String(nextIndex)},
        status=${status},last_success_at=now(),
        metadata=${JSON.stringify(next)}::jsonb-'lease_id'-'lease_until'
        WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${BASKETBALL_SEASON_RESOURCE}
    `;
    return res.status(200).json({
      ok: true, read_only: false, database_writes: true, complete: allPassed,
      status, reason: lastTeamForSeason ? (seasonChecks.at(-1)?.reason || 'season_checked') : 'team_schedule_saved',
      provider_requests: providerRequests, team: { id: job.team.id, name: job.team.name },
      league: job.league_name, season: job.season,
      response_rows: normalized.response_rows, finished_fixtures_in_response: normalized.finished_rows,
      fixtures_seen: saved.seen, fixtures_inserted: saved.inserted, fixtures_updated: saved.updated,
      period_scores_upserted: saved.period_scores,
      jobs_completed: nextIndex, jobs_total: meta.jobs.length,
      season_check: lastTeamForSeason ? seasonChecks.find(item => item.key === season.key) : null,
      daily_remaining: dailyRemaining, monthly_remaining: monthlyRemaining
    });
  } catch (error) {
    await sql`UPDATE public.provider_sync_state SET status='failed',
      metadata=(COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until')||
        jsonb_build_object('last_error',${String(error.message || error).slice(0,800)}::text)
      WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${BASKETBALL_SEASON_RESOURCE}`;
    console.error('Edge XI basketball season import failed', error);
    return res.status(502).json({
      ok: false, read_only: false, database_writes: true,
      provider_requests: providerRequests,
      error: String(error.message || 'Basketball season import failed').slice(0,800)
    });
  } finally {
    await sql`UPDATE public.provider_sync_state SET
      metadata=COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until'
      WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${BASKETBALL_SEASON_RESOURCE}
        AND metadata->>'lease_id'=${leaseId}`;
  }
}



export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  // source inspections call outside services without a login, so they are closed in Production
  if (req.query?.source_audit && process.env.VERCEL_ENV === 'production')
    return res.status(403).json({ ok: false, error: 'Source audits are Preview-only.' });
  if (req.method === 'GET' && req.query?.source_audit === 'parquet-sample') {
    try {
      const [fixturesFile,teamsFile,catalogueFile]=await Promise.all([
        openHfParquet('fixtures.parquet'),
        openHfParquet('teams.parquet'),
        openHfParquet('league_catalogue.parquet')
      ]);
      const [fixtures,teams,catalogue]=await Promise.all([
        readHfParquetRows(fixturesFile.file,['id','api_football_id','date_utc','league_id','home_team_id','away_team_id','goals_home','goals_away','status_norm','is_played'],0,5),
        readHfParquetRows(teamsFile.file,['id','name','api_football_id','fd_name'],0,5),
        readHfParquetRows(catalogueFile.file,['af_league_id','af_name','af_country','in_dataset','dataset_league_id','history_status'],0,5)
      ]);
      const clean=value=>{
        if(typeof value==='bigint') return Number(value);
        if(value instanceof Date) return value.toISOString();
        if(Array.isArray(value)) return value.map(clean);
        if(value&&typeof value==='object') return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,clean(item)]));
        return value;
      };
      return res.status(200).json({ok:true,read_only:true,database_writes:0,sportapi_requests:0,
        source:'eatpizzanot/soccer-dataset',parquet_reader:'hyparquet',
        samples:clean({fixtures,teams,league_catalogue:catalogue})});
    } catch(error) {
      return res.status(502).json({ok:false,read_only:true,database_writes:0,sportapi_requests:0,error:String(error.message||error).slice(0,1000)});
    }
  }
  if (req.method === 'GET' && req.query?.source_audit === 'parquet') {
    try {
      const result=await inspectHfParquetSource();
      return res.status(200).json(result);
    } catch(error) {
      return res.status(502).json({ok:false,read_only:true,database_writes:0,sportapi_requests:0,error:String(error.message||error).slice(0,1000)});
    }
  }
  if (req.method === 'GET' && req.query?.source_audit === 'telegram-bot') {
    const base='https://datasets-server.huggingface.co';
    const dataset='eatpizzanot/soccer-dataset';
    const configs=['fixtures','teams','leagues','league_catalogue','match_stats','odds','xg_training'];
    const fetchJson=async(path)=>{
      const response=await fetch(base+path,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(20000)});
      const body=await response.text();
      let parsed;try{parsed=JSON.parse(body)}catch{throw new Error('Hugging Face returned non-JSON for '+path+' (HTTP '+response.status+')')}
      if(!response.ok) throw new Error('Hugging Face '+path+' failed (HTTP '+response.status+'): '+String(parsed.error||'').slice(0,300));
      return parsed;
    };
    try {
      const targetLeagues=[
        {id:39,name:'Premier League',country:'England'},
        {id:66,name:'Coupe de France',country:'France'},
        {id:137,name:'Coppa Italia',country:'Italy'},
        {id:40,name:'Championship',country:'England'},
        {id:41,name:'League One',country:'England'},
        {id:42,name:'League Two',country:'England'},
        {id:43,name:'National League',country:'England'},
        {id:45,name:'FA Cup',country:'England'},
        {id:1156,name:'National League Cup',country:'England'},
        {id:323,name:'Indian Super League',country:'India'},
        {id:262,name:'Liga MX',country:'Mexico'},
        {id:112,name:'Welsh Cup',country:'Wales'},
        {id:263,name:'Liga de Expansión MX',country:'Mexico'},
        {id:255,name:'USL Championship',country:'USA'},
        {id:1168,name:'FIFA Intercontinental Cup',country:'World'}
      ];
      const focusIds=String(req.query?.focus||'').split(',').map(value=>Number(value)).filter(value=>Number.isInteger(value)&&value>0);
      const selectedLeagues=focusIds.length?targetLeagues.filter(league=>focusIds.includes(league.id)):targetLeagues;
      const catalogueWhere=selectedLeagues.map(league=>'"af_league_id"='+league.id).join(' OR ');
      const catalogue=await fetchJson('/filter?dataset='+encodeURIComponent(dataset)+'&config=league_catalogue&split=train&where='+encodeURIComponent(catalogueWhere)+'&offset=0&length=100');
      const catalogueRows=(catalogue.rows||[]).map(item=>item.row||item);
      const coverage=[];
      for(let i=0;i<selectedLeagues.length;i+=5) {
        const chunk=selectedLeagues.slice(i,i+5);
        const result=await Promise.all(chunk.map(async target=>{
          const source=catalogueRows.find(row=>Number(row.af_league_id)===target.id)||null;
          if(!source||!source.in_dataset||source.dataset_league_id==null) return {...target,source_found:Boolean(source),in_dataset:Boolean(source?.in_dataset),history_status:source?.history_status||'not_in_dataset',dataset_league_id:source?.dataset_league_id??null,fixture_rows_2022_2025:0};
          const where='"league_id"='+Number(source.dataset_league_id)+' AND "calendar_year">=2022 AND "calendar_year"<=2025 AND "is_played"=true';
          try {
            const count=await fetchJson('/filter?dataset='+encodeURIComponent(dataset)+'&config=fixtures&split=train&where='+encodeURIComponent(where)+'&offset=0&length=1');
            return {...target,source_found:true,in_dataset:true,dataset_league_id:Number(source.dataset_league_id),history_status:source.history_status,
              source_min_season:source.min_season,source_max_season:source.max_season,present_years:source.present_years,
              fixture_rows_2022_2025:Number(count.num_rows_total||0),filter_partial:Boolean(count.partial)};
          } catch(error) {
            return {...target,source_found:true,in_dataset:true,dataset_league_id:Number(source.dataset_league_id),history_status:source.history_status,coverage_error:String(error.message||error)};
          }
        }));
        coverage.push(...result);
      }
      const catalogueCovered=coverage.filter(row=>row.in_dataset);
      const fixtureCovered=coverage.filter(row=>row.fixture_rows_2022_2025>0);
      return res.status(200).json({
        ok:true,read_only:true,database_writes:0,sportapi_requests:0,
        source:'eatpizzanot/soccer-dataset',
        source_url:'https://huggingface.co/datasets/eatpizzanot/soccer-dataset',
        licence:'CC BY 4.0',
        source_description:'The exact Hugging Face source used by SportyBet_Agent_v2.ipynb. It combines API-Football and football-data.co.uk snapshots, reconciled by canonical match identity.',
        dataset_summary:{configs:['fixtures','teams','leagues','league_catalogue','match_stats','odds','xg_training','fixture_lineups','fixture_players','fixture_players_stats_flat'],format:'Parquet',full_dataset_size_mb:219},
        approved_competition_coverage:{target_count:selectedLeagues.length,found_in_dataset:catalogueCovered.length,with_played_fixtures_2022_2025:fixtureCovered.length,played_fixture_rows_2022_2025:fixtureCovered.reduce((sum,row)=>sum+row.fixture_rows_2022_2025,0),leagues:coverage},
        tables:[],
        notes:[
          'Historical tables are downloadable directly without using Edge XI SportAPI credentials or quota.',
          'Fixture IDs in this source are internal IDs. Match them by api_football_id when present, otherwise by canonical league/date/home/away identity. Never reuse its internal IDs as Edge XI primary keys.',
          'Only import competitions and seasons in Edge XI approved scope; inspect league_catalogue history_status and actual fixture rows first.',
          'Odds are closing-line observations with known_at around kick-off, not automatically pre-match executable prices.',
          'Post-match match_stats must be treated as known only at known_at; prevent temporal leakage.',
          'xG is a coarse provider estimate and NULL outside covered league-seasons; do not convert NULL to zero.',
          'Retain CC BY 4.0 attribution and API-Football / football-data.co.uk source attribution.'
        ]
      });
    } catch(error) {
      return res.status(502).json({ok:false,read_only:true,database_writes:0,sportapi_requests:0,error:String(error.message||error).slice(0,1000)});
    }
  }
  if (req.method === 'GET' && req.query?.hf_import_preview === '1') {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json');
    if (process.env.VERCEL_ENV !== 'preview')
      return res.status(403).json({ok:false,error:'Hugging Face historical import preview is Preview-only.'});
    const connection=process.env.EDGE_XI_BASKETBALL_POSTGRES_URL || process.env.POSTGRES_URL||process.env.DATABASE_URL||process.env.NEON_DATABASE_URL;
    if(!connection) return res.status(503).json({ok:false,error:'Database connection is not configured.'});
    try {
      const sql=neon(connection);
      const sportRows=await sql`SELECT id FROM public.sports WHERE code='football' LIMIT 1`;
      if(!sportRows.length) return res.status(409).json({ok:false,error:'Football sport is not configured.'});
      const {runHfFootballFixtureImport}=await import('../lib/huggingface-football-import.js');
      const requestedStart=Number(req.query?.row_start||0);
      const startCursor=Number.isSafeInteger(requestedStart)&&requestedStart>=0?Math.min(requestedStart,673966):0;
      const requestedRows=Number(req.query?.row_count||50000);
      const rowLimit=Number.isSafeInteger(requestedRows)?Math.min(50000,Math.max(5000,requestedRows)):50000;
      const result=await runHfFootballFixtureImport(sql,sportRows[0].id,findSeasonWindow,{dryRun:true,startCursor,rowLimit});
      return res.status(200).json(result);
    } catch(error) {
      console.error('Edge XI Hugging Face dry-run failed',error);
      return res.status(500).json({ok:false,read_only:true,database_writes:0,provider_requests:0,error:String(error.message||error).slice(0,800)});
    }
  }
  if (req.method !== 'POST') return res.status(405).json({ok:false,error:'POST required'});
  let body=req.body||{};
  if(typeof body==='string'){try{body=JSON.parse(body)}catch{body={}}}
  if(!process.env.EDGE_XI_INGEST_TOKEN || body.token!==process.env.EDGE_XI_INGEST_TOKEN)
    return res.status(401).json({ok:false,error:'Unauthorized. Check the Preview ingest token.'});
  const connection=process.env.EDGE_XI_BASKETBALL_POSTGRES_URL || process.env.POSTGRES_URL||process.env.DATABASE_URL||process.env.NEON_DATABASE_URL;
  if(!connection) return res.status(503).json({ok:false,error:'Database connection is not configured.'});
  try {
    const sql=neon(connection);
    if (body.mode === 'openfootball-history-status') {
      if (process.env.VERCEL_ENV !== 'preview')
        return res.status(403).json({ok:false,error:'OpenFootball history status is Preview-only.'});
      const sportRows=await sql`SELECT id FROM public.sports WHERE code='football' LIMIT 1`;
      if(!sportRows.length)return res.status(409).json({ok:false,error:'Football sport is not configured.'});
      const sportId=sportRows[0].id;
      const [state,counts,coverage,runs]=await Promise.all([
        sql`SELECT cursor_value,status,last_success_at,last_attempt_at,metadata FROM public.provider_sync_state
          WHERE sport_id=${sportId} AND provider='openfootball' AND resource=${OPENFOOTBALL_IMPORT_RESOURCE}`,
        sql`SELECT count(*)::int AS fixtures,count(*) FILTER(WHERE status='finished')::int AS finished,
          count(DISTINCT competition_id)::int AS competitions FROM public.fixtures
          WHERE sport_id=${sportId} AND provider='openfootball'`,
        sql`SELECT c.name,c.season,count(f.id)::int AS fixtures,min(f.scheduled_at)::date AS first_date,
          max(f.scheduled_at)::date AS last_date FROM public.competitions c
          JOIN public.sports s ON s.id=c.sport_id LEFT JOIN public.fixtures f ON f.competition_id=c.id
          WHERE s.code='football' AND c.provider='openfootball'
          GROUP BY c.name,c.season ORDER BY c.name,c.season`,
        sql`SELECT status,records_seen,records_inserted,records_updated,window_start,window_end,started_at,finished_at
          FROM public.ingestion_runs WHERE sport_id=${sportId} AND provider='openfootball'
          AND entity_type='openfootball_fixtures' ORDER BY started_at DESC LIMIT 5`
      ]);
      const saved=state[0]||null, cursor=saved?.cursor_value??'0';
      const completed=cursor==='COMPLETE'?OPENFOOTBALL_IMPORT_SOURCES.length:Math.max(0,Math.min(OPENFOOTBALL_IMPORT_SOURCES.length,Number(cursor)||0));
      return res.status(200).json({
        ok:true,read_only:true,database_writes:0,sportapi_requests:0,
        licence:'CC0-1.0',source_files_total:OPENFOOTBALL_IMPORT_SOURCES.length,
        source_files_completed:completed,next_file:completed<OPENFOOTBALL_IMPORT_SOURCES.length?OPENFOOTBALL_IMPORT_SOURCES[completed]:null,
        state:saved,counts:counts[0],coverage,runs
      });
    }
    if (body.mode === 'openfootball-history-run') {
      if (process.env.VERCEL_ENV !== 'preview')
        return res.status(403).json({ok:false,error:'OpenFootball history import is Preview-only.'});
      if (body.confirm !== OPENFOOTBALL_IMPORT_CONFIRM)
        return res.status(400).json({ok:false,error:'The exact Preview OpenFootball import confirmation phrase is required.'});
      const sportRows=await sql`SELECT id FROM public.sports WHERE code='football' LIMIT 1`;
      if(!sportRows.length)return res.status(409).json({ok:false,error:'Football sport is not configured.'});
      const sportId=sportRows[0].id,leaseId=Date.now()+'-'+Math.random().toString(36).slice(2);
      const lock=await sql`
        INSERT INTO public.provider_sync_state(sport_id,provider,resource,cursor_value,status,metadata,last_attempt_at)
        VALUES(${sportId},'openfootball',${OPENFOOTBALL_IMPORT_RESOURCE},'0','running',
          jsonb_build_object('lease_id',${leaseId}::text,'lease_until',(now()+interval '5 minutes')::text,
            'files_total',${OPENFOOTBALL_IMPORT_SOURCES.length}::int,'licence','CC0-1.0'),now())
        ON CONFLICT(sport_id,provider,resource) DO UPDATE SET
          status='running',last_attempt_at=now(),
          metadata=COALESCE(public.provider_sync_state.metadata,'{}'::jsonb)||
            jsonb_build_object('lease_id',${leaseId}::text,'lease_until',(now()+interval '5 minutes')::text)
        WHERE public.provider_sync_state.metadata->>'lease_until' IS NULL
          OR (public.provider_sync_state.metadata->>'lease_until')::timestamptz<now()
        RETURNING cursor_value,metadata
      `;
      if(!lock.length)return res.status(409).json({ok:false,error:'Another OpenFootball import batch is already running.'});
      try {
        const cursor=lock[0].cursor_value??'0';
        if(cursor==='COMPLETE'){
          await sql`UPDATE public.provider_sync_state SET status='success',metadata=COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until'
            WHERE sport_id=${sportId} AND provider='openfootball' AND resource=${OPENFOOTBALL_IMPORT_RESOURCE}
              AND metadata->>'lease_id'=${leaseId}`;
          return res.status(200).json({ok:true,complete:true,status:'success',source_files_completed:OPENFOOTBALL_IMPORT_SOURCES.length,
            source_files_total:OPENFOOTBALL_IMPORT_SOURCES.length,database_writes:false,sportapi_requests:0});
        }
        const index=Number(cursor);
        if(!Number.isInteger(index)||index<0||index>=OPENFOOTBALL_IMPORT_SOURCES.length)
          throw new Error('Saved OpenFootball source cursor is invalid.');
        const source=OPENFOOTBALL_IMPORT_SOURCES[index];
        const result=await importOpenFootballSource(sql,sportId,source);
        await sql`INSERT INTO public.ingestion_runs(sport_id,provider,entity_type,window_start,window_end,status,
          records_seen,records_inserted,records_updated,started_at,finished_at)
          VALUES(${sportId},'openfootball','openfootball_fixtures',${result.first_date},${result.last_date},'success',
            ${result.parsed_rows},${result.fixtures_inserted},${result.fixtures_updated},now(),now())`;
        const nextIndex=index+1,complete=nextIndex>=OPENFOOTBALL_IMPORT_SOURCES.length;
        const previous=lock[0].metadata||{};
        const metadata={
          ...previous,plan_id:'openfootball-cc0-major-football-2022-2027-v1',
          files_total:OPENFOOTBALL_IMPORT_SOURCES.length,files_completed:nextIndex,
          parsed_rows_total:Number(previous.parsed_rows_total||0)+result.parsed_rows,
          finished_rows_total:Number(previous.finished_rows_total||0)+result.finished_rows,
          fixtures_inserted_total:Number(previous.fixtures_inserted_total||0)+result.fixtures_inserted,
          fixtures_updated_total:Number(previous.fixtures_updated_total||0)+result.fixtures_updated,
          last_source:result.source,last_batch:result,last_completed_at:new Date().toISOString(),licence:'CC0-1.0'
        };
        await sql`UPDATE public.provider_sync_state SET cursor_value=${complete?'COMPLETE':String(nextIndex)},
          status=${complete?'success':'partial'},last_success_at=now(),last_attempt_at=now(),
          metadata=${JSON.stringify(metadata)}::jsonb-'lease_id'-'lease_until'
          WHERE sport_id=${sportId} AND provider='openfootball' AND resource=${OPENFOOTBALL_IMPORT_RESOURCE}
            AND metadata->>'lease_id'=${leaseId}`;
        return res.status(200).json({
          ok:true,read_only:false,database_writes:true,sportapi_requests:0,source_requests:1,
          status:complete?'success':'partial',complete,licence:'CC0-1.0',
          source_files_completed:nextIndex,source_files_total:OPENFOOTBALL_IMPORT_SOURCES.length,
          next_file:complete?null:OPENFOOTBALL_IMPORT_SOURCES[nextIndex],result
        });
      } catch(error) {
        await sql`UPDATE public.provider_sync_state SET status='failed',last_attempt_at=now(),
          metadata=(COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until')||
            jsonb_build_object('last_error',${String(error.message||error).slice(0,800)}::text)
          WHERE sport_id=${sportId} AND provider='openfootball' AND resource=${OPENFOOTBALL_IMPORT_RESOURCE}
            AND metadata->>'lease_id'=${leaseId}`;
        return res.status(500).json({ok:false,error:String(error.message||'OpenFootball import failed').slice(0,800),
          read_only:false,database_writes:false,sportapi_requests:0});
      }
    }
    if (body.mode === 'hf-football-import-status') {
      const sportRows = await sql`SELECT id FROM public.sports WHERE code='football' LIMIT 1`;
      if (!sportRows.length) return res.status(409).json({ok:false,error:'Football sport is not configured.'});
      const [state, counts] = await Promise.all([
        sql`SELECT cursor_value,status,last_success_at,last_attempt_at,metadata
            FROM public.provider_sync_state
            WHERE sport_id=${sportRows[0].id} AND provider='huggingface'
              AND resource='football_historical_fixtures'`,
        sql`SELECT
              count(*) FILTER(WHERE raw_data->>'source_dataset'='eatpizzanot/soccer-dataset')::int AS imported_fixtures,
              count(*) FILTER(WHERE raw_data->>'source_dataset'='eatpizzanot/soccer-dataset' AND provider='api-football')::int AS api_football_matched_fixtures,
              count(*) FILTER(WHERE raw_data->>'source_dataset'='eatpizzanot/soccer-dataset' AND provider='football-data-hf')::int AS hf_only_fixtures
            FROM public.fixtures WHERE sport_id=${sportRows[0].id}`
      ]);
      return res.status(200).json({
        ok:true,read_only:true,database_writes:0,provider_requests:0,
        state:state[0]||null,counts:counts[0]||{imported_fixtures:0,api_football_matched_fixtures:0,hf_only_fixtures:0}
      });
    }
    if (body.mode === 'hf-football-import-preview') {
      if (process.env.VERCEL_ENV !== 'preview')
        return res.status(403).json({ok:false,error:'Hugging Face historical import preview is Preview-only.'});
      const sportRows = await sql`SELECT id FROM public.sports WHERE code='football' LIMIT 1`;
      if (!sportRows.length) return res.status(409).json({ok:false,error:'Football sport is not configured.'});
      const { runHfFootballFixtureImport } = await import('../lib/huggingface-football-import.js');
      const result = await runHfFootballFixtureImport(sql, sportRows[0].id, findSeasonWindow, { dryRun: true });
      return res.status(200).json(result);
    }
    if (body.mode === 'hf-football-import-run') {
      if (process.env.VERCEL_ENV !== 'preview')
        return res.status(403).json({ok:false,error:'Hugging Face historical import is Preview-only.'});
      if (body.confirm !== 'START EDGE XI HUGGINGFACE FOOTBALL IMPORT')
        return res.status(400).json({ok:false,error:'The exact Preview import confirmation phrase is required.'});
      const sportRows = await sql`SELECT id FROM public.sports WHERE code='football' LIMIT 1`;
      if (!sportRows.length) return res.status(409).json({ok:false,error:'Football sport is not configured.'});
      const sportId = sportRows[0].id;
      const lockResource = 'football_historical_fixtures_import_lock';
      const leaseId = Date.now() + '-' + Math.random().toString(36).slice(2);
      const lock = await sql`
        INSERT INTO public.provider_sync_state(sport_id,provider,resource,cursor_value,status,metadata,last_attempt_at)
        VALUES(${sportId},'huggingface',${lockResource},'1','running',
          jsonb_build_object('lease_id',${leaseId}::text,'lease_until',(now()+interval '5 minutes')::text),now())
        ON CONFLICT(sport_id,provider,resource) DO UPDATE SET
          status='running',last_attempt_at=now(),
          metadata=COALESCE(public.provider_sync_state.metadata,'{}'::jsonb)||
            jsonb_build_object('lease_id',${leaseId}::text,'lease_until',(now()+interval '5 minutes')::text)
        WHERE public.provider_sync_state.metadata->>'lease_until' IS NULL
          OR (public.provider_sync_state.metadata->>'lease_until')::timestamptz < now()
        RETURNING sport_id
      `;
      if (!lock.length) return res.status(409).json({ok:false,error:'Another Hugging Face import batch is already running. Retry after it finishes.'});
      try {
        const { runHfFootballFixtureImport } = await import('../lib/huggingface-football-import.js');
        return res.status(200).json(await runHfFootballFixtureImport(sql, sportId, findSeasonWindow));
      } finally {
        await sql`UPDATE public.provider_sync_state SET status='idle',
          metadata=COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until'
          WHERE sport_id=${sportId} AND provider='huggingface' AND resource=${lockResource}
            AND metadata->>'lease_id'=${leaseId}`;
      }
    }
    if (body.mode === 'basketball-public-nbl-audit') {
      if (process.env.VERCEL_ENV !== 'preview')
        return res.status(403).json({ok:false,error:'NBL public-source audit is Preview-only.'});
      const result = await readNblHistory();
      const validation = validateNblHistory(result);
      return res.status(200).json({
        ok:validation.ok,read_only:true,database_writes:0,provider_requests:0,
        source:result.source,source_url:result.source_url,data_rights:result.data_rights,
        validation,import_allowed:false,
        note:'The public CSVs are parsed and quality-checked only. Underlying NBL data reuse rights are not verified, so this endpoint never writes the records.'
      });
    }
    if (['basketball-public-nba-plan','basketball-public-nba-status','basketball-public-nba-run'].includes(body.mode)) {
      if (process.env.VERCEL_ENV !== 'preview')
        return res.status(403).json({ok:false,error:'Public basketball history import is Preview-only.'});
      const sportRows = await sql`SELECT id FROM public.sports WHERE code='basketball' LIMIT 1`;
      if (!sportRows.length) return res.status(409).json({ok:false,error:'Basketball sport is not configured.'});
      const sportId = sportRows[0].id;
      const resource = 'basketball_nba_sportsdataverse_' + String(body.season || '');
      if (body.mode === 'basketball-public-nba-plan') {
        const [counts, states] = await Promise.all([
          sql`SELECT count(*) FILTER(WHERE status='finished')::int AS finished_fixtures,
              count(*)::int AS total_fixtures
            FROM public.fixtures WHERE sport_id=${sportId} AND provider='sportsdataverse'`,
          sql`SELECT resource,status,cursor_value,metadata FROM public.provider_sync_state
            WHERE sport_id=${sportId} AND provider='sportsdataverse'
              AND resource LIKE 'basketball_nba_sportsdataverse_%' ORDER BY resource`
        ]);
        return res.status(200).json({
          ok:true,read_only:true,database_writes:0,provider_requests:0,
          source:'SportsDataverse ESPN NBA play-by-play',license:'CC BY 4.0',
          seasons_available:Array.from({length:26},(_,index)=>2002+index),
          existing_counts:counts[0],season_states:states,
          note:'Plan only. Each season is read from the public Parquet release, validated, then imported idempotently into Preview.'
        });
      }
      const season = Number(body.season);
      if (!Number.isInteger(season) || season < 2002 || season > 2027)
        return res.status(400).json({ok:false,error:'Choose an NBA season ending year from 2002 to 2027.'});
      if (body.mode === 'basketball-public-nba-status') {
        const [state, counts] = await Promise.all([
          sql`SELECT status,cursor_value,last_success_at,last_attempt_at,metadata
            FROM public.provider_sync_state WHERE sport_id=${sportId}
              AND provider='sportsdataverse' AND resource=${resource}`,
          sql`SELECT count(*) FILTER(WHERE f.status='finished')::int AS finished_fixtures,
              count(p.id)::int AS period_score_rows
            FROM public.fixtures f LEFT JOIN public.fixture_period_scores p ON p.fixture_id=f.id
            WHERE f.sport_id=${sportId} AND f.provider='sportsdataverse'
              AND f.season=${String(season)}`
        ]);
        return res.status(200).json({ok:true,read_only:true,database_writes:0,provider_requests:0,season,state:state[0]||null,counts:counts[0]});
      }
      if (body.confirm !== 'START EDGE XI NBA PUBLIC HISTORY IMPORT')
        return res.status(400).json({ok:false,error:'The exact Preview confirmation phrase is required.'});
      const existing = await sql`SELECT status,cursor_value,metadata FROM public.provider_sync_state
        WHERE sport_id=${sportId} AND provider='sportsdataverse' AND resource=${resource}`;
      if (existing[0]?.status === 'success' && existing[0]?.cursor_value === 'COMPLETE')
        return res.status(200).json({ok:true,already_complete:true,season,metadata:existing[0].metadata});
      const leaseId = Date.now() + '-' + Math.random().toString(36).slice(2);
      const lock = await sql`
        INSERT INTO public.provider_sync_state(sport_id,provider,resource,cursor_value,status,metadata,last_attempt_at)
        VALUES(${sportId},'sportsdataverse',${resource},'0','running',
          jsonb_build_object('lease_id',${leaseId}::text,'lease_until',(now()+interval '5 minutes')::text),now())
        ON CONFLICT(sport_id,provider,resource) DO UPDATE SET status='running',last_attempt_at=now(),
          metadata=COALESCE(public.provider_sync_state.metadata,'{}'::jsonb)||
            jsonb_build_object('lease_id',${leaseId}::text,'lease_until',(now()+interval '5 minutes')::text)
        WHERE public.provider_sync_state.metadata->>'lease_until' IS NULL
          OR (public.provider_sync_state.metadata->>'lease_until')::timestamptz < now()
        RETURNING sport_id`;
      if (!lock.length) return res.status(409).json({ok:false,error:'Another NBA public-history season import is running.'});
      try {
        const result = await readNbaSeasonHistory(season);
        const validation = validateNbaSeasonHistory(result);
        if (!validation.ok) throw new Error('NBA public dataset did not pass validation: ' + validation.errors.slice(0,8).join(', '));
        const saved = await saveNbaSeasonHistory(sql,sportId,result);
        await sql`UPDATE public.provider_sync_state SET cursor_value='COMPLETE',status='success',
          last_success_at=now(),last_attempt_at=now(),
          metadata=(COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until')||
            ${JSON.stringify({season,source_rows:result.source_rows,fixtures:saved.fixtures,
              fixtures_inserted:saved.fixtures_inserted,fixtures_updated:saved.fixtures_updated,
              period_scores_upserted:saved.period_scores_upserted,license:result.license,
              source_url:result.source_url,completed_at:new Date().toISOString()})}::jsonb
          WHERE sport_id=${sportId} AND provider='sportsdataverse' AND resource=${resource}
            AND metadata->>'lease_id'=${leaseId}`;
        return res.status(200).json({ok:true,read_only:false,database_writes:true,...saved,source_rows:result.source_rows,source_url:result.source_url,license:result.license});
      } catch (error) {
        await sql`UPDATE public.provider_sync_state SET status='failed',last_attempt_at=now(),
          metadata=(COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until')||
            jsonb_build_object('last_error',${String(error.message||error).slice(0,800)}::text)
          WHERE sport_id=${sportId} AND provider='sportsdataverse' AND resource=${resource}
            AND metadata->>'lease_id'=${leaseId}`;
        return res.status(502).json({ok:false,read_only:false,database_writes:false,error:String(error.message||error).slice(0,800)});
      }
    }
    if (['basketball-season-plan','basketball-season-status','basketball-season-run'].includes(body.mode)) {
      const sportRows = await sql`SELECT id FROM public.sports WHERE code='basketball' LIMIT 1`;
      if (!sportRows.length) return res.status(409).json({ok:false,error:'Basketball sport is not configured.'});
      const mode = body.mode.slice('basketball-season-'.length);
      return await basketballSeasonImportHandler(sql, sportRows[0].id, {...body, mode}, res);
    }
    if(['basketball-plan','basketball-status','basketball-run'].includes(body.mode)) return await basketballSyncHandler(sql,body,res);
    if(['basketball-history-probe','basketball-history-plan','basketball-history-status','basketball-history-run'].includes(body.mode)) return await basketballHistoryHandler(sql,body,res);
    if(body.mode==='basketball-catalogue') {
      const providerKey=process.env.SPORTAPI_KEY;
      if(!providerKey) return res.status(503).json({ok:false,error:'SportAPI key is not configured.'});
      const date=new Date().toISOString().slice(0,10);
      const headers={'X-Api-Key':providerKey,Accept:'application/json'};
      const [leagueResponse,gameResponse]=await Promise.all([
        fetch('https://sportapi.ai/api/basketball/leagues',{headers,signal:AbortSignal.timeout(15000)}),
        fetch('https://sportapi.ai/api/basketball/games/date/'+date,{headers,signal:AbortSignal.timeout(15000)})
      ]);
      const [leagueText,gameText]=await Promise.all([leagueResponse.text(),gameResponse.text()]);
      let leaguePayload,gamePayload;
      try{leaguePayload=JSON.parse(leagueText);gamePayload=JSON.parse(gameText)}
      catch{return res.status(502).json({ok:false,error:'SportAPI returned a non-JSON basketball response.',requests_made:2})}
      if(!leagueResponse.ok||leaguePayload.success===false||!Array.isArray(leaguePayload.data))
        return res.status(502).json({ok:false,error:'Basketball league catalogue request failed.',http_status:leagueResponse.status,provider_error:leaguePayload.error||null,requests_made:2});
      if(!gameResponse.ok||gamePayload.success===false||!Array.isArray(gamePayload.data))
        return res.status(502).json({ok:false,error:'Basketball games sample request failed.',http_status:gameResponse.status,provider_error:gamePayload.error||null,requests_made:2});
      const leagues=leaguePayload.data.map(l=>{
        const gender=String(l.gender||'').toLowerCase(),slug=String(l.slug||'').toLowerCase(),name=String(l.name||'');
        const youth=/\b(u\s*\d{1,2}|under\s*\d{1,2}|youth|junior|academy)\b/i.test(name+' '+slug);
        const women=/women|woman|female|girls|\bwnba\b/i.test(name+' '+slug)||gender==='women';
        const amateur=/ncaa|college|university|amateur/i.test(name+' '+slug);
        const state=women||youth?'excluded':amateur?'review_amateur_scope':gender==='men'?'candidate':'review_gender';
        return {id:String(l.id),slug:l.slug||null,name,country:l.country||null,gender:l.gender||null,type:l.type||null,current_season:l.current_season||null,teams:Number(l.teams||0),games:Number(l.games||0),box_scores:Boolean(l.box_scores),state};
      });
      const games=gamePayload.data;
      const samples=games.slice(0,5).map(g=>({id:g.id,league:g.league?.name||null,league_id:g.league?.id??null,season:g.season||null,start:g.start||null,status:g.status||null,home:g.home?.name||null,away:g.away?.name||null,home_score:g.home?.score??null,away_score:g.away?.score??null,home_periods:Array.isArray(g.home?.periods)?g.home.periods:[],away_periods:Array.isArray(g.away?.periods)?g.away.periods:[],has_boxscore:Boolean(g.has_boxscore)}));
      return res.status(200).json({
        ok:true,read_only:true,database_writes:0,provider:'SportAPI.ai',requests_made:2,sample_date:date,
        rate_limits:{daily_remaining:leagueResponse.headers.get('x-ratelimit-remaining'),monthly_remaining:leagueResponse.headers.get('x-ratelimit-month-remaining')},
        league_count:leagues.length,classification_counts:leagues.reduce((a,l)=>(a[l.state]=(a[l.state]||0)+1,a),{}),
        league_candidates:leagues.filter(l=>l.state==='candidate'),review_leagues:leagues.filter(l=>l.state.startsWith('review')),excluded_leagues:leagues.filter(l=>l.state==='excluded'),
        sample_games_count:games.length,games_with_period_scores:games.filter(g=>Array.isArray(g.home?.periods)&&g.home.periods.length&&Array.isArray(g.away?.periods)&&g.away.periods.length).length,
        sample_games:samples,note:'Read-only basketball catalogue and period-score preflight. Men-only leagues are candidates; NCAA/college competitions and unknown gender remain for review. No database writes.'
      });
    }
    if(body.mode==='open-dataset-audit') {
      return res.status(409).json({ok:false,read_only:true,database_writes:0,provider_requests:0,error:'The old Telegram bot Hugging Face dataset is the preferred historical source. Use the source_audit=telegram-bot read-only route instead.'});
    }
    if(body.mode==='legacy-open-dataset-audit-disabled') {
      const result=await auditOpenFootballDataset();
      return res.status(200).json(result);
    }
    if(body.mode==='import-run') {
      return res.status(410).json({
        ok:false,read_only:true,database_writes:0,provider_requests:0,
        error:'The date-by-date SportAPI historical importer is paused pending the multi-source historical data migration. No provider request or database write was made.'
      });
    }
    if(['import-plan','import-status'].includes(body.mode)) {
      const importerMode=body.mode.slice('import-'.length);
      return historicalImportHandler({method:req.method,body:{...body,mode:importerMode}},res);
    }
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
        irish_cup_mapping:{sportapi_league_id:'86',api_football_competition_id:'249',status:'known_but_excluded',reason:'Irish Cup is deliberately excluded from the 15-league historical import plan; its exclusion is not a missing mapping.'},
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
