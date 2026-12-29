import { OPENFOOTBALL_SOURCES, parseOpenFootballSource } from './openfootball-history.js';

const slug = value => String(value || '')
  .replace(/\s+\([A-Z]{3}\)$/, '')
  .normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
  .toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9]+/g,'-')
  .replace(/^-+|-+$/g,'');

export function normalizeOpenFootballTeamName(value) {
  return String(value || '').replace(/\s+\([A-Z]{3}\)$/,'').trim();
}

export function buildOpenFootballRows(source, parsedRows, nowDate = new Date().toISOString().slice(0,10)) {
  const finished = parsedRows.filter(row =>
    row.finished && row.home_score !== null && row.away_score !== null && row.date <= nowDate
  );
  const teams = new Map();
  const fixtures = finished.map(row => {
    const home = normalizeOpenFootballTeamName(row.home);
    const away = normalizeOpenFootballTeamName(row.away);
    const homeId = slug(home);
    const awayId = slug(away);
    for (const [teamId,name] of [[homeId,home],[awayId,away]]) {
      if (!teams.has(teamId)) teams.set(teamId,{
        team_id:teamId,name,country:source.country==='Europe'?null:source.country,
        abbreviation:null,logo_url:null,
        raw_data:{source:'openfootball',source_repo:source.repo,source_path:source.path,source_team_name:name,licence:'CC0-1.0'}
      });
    }
    return {
      event_id:`${source.code}:${source.season}:${row.source_index}:${row.date}:${homeId}:${awayId}`,
      league_id:source.code,season:source.season,home_id:homeId,away_id:awayId,
      scheduled_at:`${row.date}T12:00:00.000Z`,status:'finished',
      home_score:row.home_score,away_score:row.away_score,venue:null,neutral:null,
      raw_data:{
        source:'openfootball',source_repo:source.repo,source_path:source.path,
        source_url:`https://github.com/${source.repo}/blob/master/${source.path}`,
        licence:'CC0-1.0',source_index:row.source_index,source_round:row.round||null,
        source_time:row.time||null,kickoff_precision:'date_only',
        ht_home_score:row.ht_home_score,ht_away_score:row.ht_away_score
      }
    };
  });
  const competition = {
    league_id:source.code,name:source.name,country:source.country,season:source.season,
    raw_data:{
      source:'openfootball',source_repo:source.repo,source_path:source.path,
      source_url:`https://github.com/${source.repo}/blob/master/${source.path}`,
      licence:'CC0-1.0',sportapi_competition_id:source.sportapi_league_id||null
    }
  };
  return {
    competition,teams:[...teams.values()],fixtures,
    parsed_rows:parsedRows.length,finished_rows:finished.length,
    first_date:finished.map(row=>row.date).sort()[0]||null,
    last_date:finished.map(row=>row.date).sort().at(-1)||null,
    skipped_rows:parsedRows.length-finished.length
  };
}

export async function importOpenFootballSource(sql,sportId,source,{nowDate=new Date().toISOString().slice(0,10)}={}) {
  const url=`https://raw.githubusercontent.com/${source.repo}/master/${source.path}`;
  const response=await fetch(url,{headers:{Accept:'text/plain, application/json'},signal:AbortSignal.timeout(25000)});
  if(!response.ok) throw new Error(`OpenFootball source ${source.path} returned HTTP ${response.status}.`);
  const parsed=parseOpenFootballSource(await response.text(),source);
  const batch=buildOpenFootballRows(source,parsed,nowDate);
  if(!batch.fixtures.length) throw new Error(`No completed fixtures were available in ${source.path}; cursor was not advanced.`);
  const compRows=[batch.competition];
  const out=await sql`
    WITH ci AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(compRows)}::jsonb)
      AS x(league_id text,name text,country text,season text,raw_data jsonb)
    ),
    cu AS (
      INSERT INTO public.competitions(sport_id,provider,provider_competition_id,name,country,season,is_active,raw_data)
      SELECT ${sportId},'openfootball',league_id,name,country,season,true,raw_data FROM ci
      ON CONFLICT(provider,provider_competition_id,season) DO UPDATE SET
        name=EXCLUDED.name,country=EXCLUDED.country,is_active=true,raw_data=EXCLUDED.raw_data,updated_at=now()
      RETURNING id,provider_competition_id,season
    ),
    ti AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(batch.teams)}::jsonb)
      AS x(team_id text,name text,country text,abbreviation text,logo_url text,raw_data jsonb)
    ),
    tu AS (
      INSERT INTO public.teams AS existing(sport_id,provider,provider_team_id,name,country,abbreviation,logo_url,raw_data)
      SELECT ${sportId},'openfootball',team_id,name,country,abbreviation,logo_url,raw_data FROM ti
      ON CONFLICT(sport_id,provider,provider_team_id) DO UPDATE SET
        name=EXCLUDED.name,country=COALESCE(EXCLUDED.country,existing.country),
        raw_data=EXCLUDED.raw_data,updated_at=now()
      RETURNING id,provider_team_id
    ),
    fi AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(batch.fixtures)}::jsonb)
      AS x(event_id text,league_id text,season text,home_id text,away_id text,scheduled_at text,status text,
        home_score integer,away_score integer,venue text,neutral boolean,raw_data jsonb)
    ),
    fu AS (
      INSERT INTO public.fixtures(sport_id,competition_id,provider,provider_event_id,season,
        home_team_id,away_team_id,scheduled_at,status,home_score,away_score,venue,neutral_site,raw_data)
      SELECT ${sportId},c.id,'openfootball',f.event_id,f.season,h.id,a.id,
        f.scheduled_at::timestamptz,f.status,f.home_score,f.away_score,f.venue,f.neutral,f.raw_data
      FROM fi f
      JOIN cu c ON c.provider_competition_id=f.league_id AND c.season=f.season
      JOIN tu h ON h.provider_team_id=f.home_id
      JOIN tu a ON a.provider_team_id=f.away_id
      ON CONFLICT(sport_id,provider,provider_event_id) DO UPDATE SET
        competition_id=EXCLUDED.competition_id,season=EXCLUDED.season,
        home_team_id=EXCLUDED.home_team_id,away_team_id=EXCLUDED.away_team_id,
        scheduled_at=EXCLUDED.scheduled_at,status=EXCLUDED.status,
        home_score=EXCLUDED.home_score,away_score=EXCLUDED.away_score,
        raw_data=EXCLUDED.raw_data,updated_at=now()
      RETURNING (xmax=0) inserted
    )
    SELECT count(*)::int AS fixtures_seen,
      count(*) FILTER(WHERE inserted)::int AS fixtures_inserted,
      count(*) FILTER(WHERE NOT inserted)::int AS fixtures_updated
    FROM fu
  `;
  return {
    source:{repo:source.repo,path:source.path,competition:source.name,season:source.season},
    parsed_rows:batch.parsed_rows,finished_rows:batch.finished_rows,first_date:batch.first_date,last_date:batch.last_date,skipped_rows:batch.skipped_rows,
    fixtures_seen:Number(out[0]?.fixtures_seen||0),fixtures_inserted:Number(out[0]?.fixtures_inserted||0),
    fixtures_updated:Number(out[0]?.fixtures_updated||0),teams_in_file:batch.teams.length,
    sportapi_requests:0,database_writes:true
  };
}

export const OPENFOOTBALL_IMPORT_RESOURCE='football_openfootball_history';
export const OPENFOOTBALL_IMPORT_CONFIRM='START EDGE XI OPENFOOTBALL HISTORY IMPORT';
export const OPENFOOTBALL_IMPORT_SOURCES=OPENFOOTBALL_SOURCES;
