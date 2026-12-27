import {
  HF_DATASET,
  HF_SOURCE_URL,
  HF_TARGETS,
  openHfParquet,
  readHfParquetRows
} from './huggingface-football-source.js';

const FIXTURE_COLUMNS = [
  'id','api_football_id','date_utc','league_id','home_team_id','away_team_id',
  'goals_home','goals_away','status','status_norm','is_played','calendar_year','btts',
  'in_csv','in_pq','merged_rows','merged_football_data'
];

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
function dateIso(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
function parseJson(value) {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === 'object' ? value : {};
}

async function saveHfFixtureBatch(sql, sportId, fixtures, teams) {
  if (!fixtures.length) return {seen:0,inserted:0,updated:0};
  const teamRows = [...teams.values()];
  const result = await sql`
    WITH ti AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(teamRows)}::jsonb)
      AS x(provider text,provider_team_id text,name text,country text,raw_data jsonb)
    ),
    tu AS (
      INSERT INTO public.teams(sport_id,provider,provider_team_id,name,country,raw_data)
      SELECT ${sportId},provider,provider_team_id,name,country,raw_data FROM ti
      ON CONFLICT(sport_id,provider,provider_team_id) DO NOTHING
      RETURNING id,provider,provider_team_id
    ),
    tm AS (
      SELECT id,provider,provider_team_id FROM public.teams WHERE sport_id=${sportId}
      UNION ALL
      SELECT id,provider,provider_team_id FROM tu
    ),
    fi AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(fixtures)}::jsonb)
      AS x(source_fixture_id text,provider text,provider_event_id text,competition_api_id text,
        season text,home_provider text,home_id text,away_provider text,away_id text,
        scheduled_at text,status text,home_score integer,away_score integer,raw_data jsonb)
    ),
    fu AS (
      INSERT INTO public.fixtures(sport_id,competition_id,provider,provider_event_id,season,
        home_team_id,away_team_id,scheduled_at,status,home_score,away_score,raw_data)
      SELECT ${sportId},c.id,f.provider,f.provider_event_id,f.season,h.id,a.id,
        f.scheduled_at::timestamptz,f.status,f.home_score,f.away_score,f.raw_data
      FROM fi f
      JOIN public.competitions c ON c.sport_id=${sportId} AND c.provider='api-football'
        AND c.provider_competition_id=f.competition_api_id AND c.season=f.season
      JOIN tm h ON h.provider=f.home_provider AND h.provider_team_id=f.home_id
      JOIN tm a ON a.provider=f.away_provider AND a.provider_team_id=f.away_id
      ON CONFLICT(sport_id,provider,provider_event_id) DO UPDATE SET
        competition_id=EXCLUDED.competition_id,season=EXCLUDED.season,
        home_team_id=EXCLUDED.home_team_id,away_team_id=EXCLUDED.away_team_id,
        scheduled_at=EXCLUDED.scheduled_at,status=EXCLUDED.status,
        home_score=EXCLUDED.home_score,away_score=EXCLUDED.away_score,
        raw_data=COALESCE(public.fixtures.raw_data,'{}'::jsonb)||EXCLUDED.raw_data,
        updated_at=now()
      RETURNING (xmax=0) inserted
    )
    SELECT count(*)::int total,
      count(*) FILTER(WHERE inserted)::int inserted,
      count(*) FILTER(WHERE NOT inserted)::int updated
    FROM fu
  `;
  return {
    seen: fixtures.length,
    inserted: Number(result[0]?.inserted || 0),
    updated: Number(result[0]?.updated || 0)
  };
}

export async function runHfFootballFixtureImport(sql, sportId, findSeasonWindow) {
  const resource = 'football_historical_fixtures';
  const [stateRows, competitionRows] = await Promise.all([
    sql`SELECT cursor_value,status,metadata FROM public.provider_sync_state
        WHERE sport_id=${sportId} AND provider='huggingface' AND resource=${resource}`,
    sql`SELECT provider_competition_id,name,country,season,raw_data
        FROM public.competitions
        WHERE sport_id=${sportId} AND provider='api-football'
          AND season IN ('2022','2023','2024')`
  ]);
  const state = stateRows[0] || null;
  if (state?.status === 'success') {
    const metadata = parseJson(state.metadata);
    return {ok:true,complete:true,already_complete:true,read_only:false,database_writes:true,
      provider_requests:0,source:HF_DATASET,...metadata};
  }
  let cursor = Number(state?.cursor_value || 0);
  if (!Number.isSafeInteger(cursor) || cursor < 0) cursor = 0;

  const competitionWindows = new Map();
  for (const row of competitionRows) {
    const apiId = String(row.provider_competition_id);
    const raw = parseJson(row.raw_data);
    const window = findSeasonWindow(raw, row.season);
    if (!window) continue;
    if (!competitionWindows.has(apiId)) competitionWindows.set(apiId, []);
    competitionWindows.get(apiId).push({
      apiId,name:row.name,country:row.country,season:String(row.season),
      start:window.start,end:window.end
    });
  }

  const catalogueFile = await openHfParquet('league_catalogue.parquet');
  const catalogueRows = await readHfParquetRows(
    catalogueFile.file,
    ['af_league_id','af_name','af_country','in_dataset','dataset_league_id','history_status'],
    0,
    catalogueFile.rows
  );
  const targets = new Map(HF_TARGETS.map(item => [String(item.apiFootballId), item]));
  const datasetLeagueMap = new Map();
  const coverage = [];
  for (const row of catalogueRows) {
    const apiId = String(numberOrNull(row.af_league_id) ?? '');
    const target = targets.get(apiId);
    if (!target) continue;
    if (row.in_dataset && row.dataset_league_id != null) {
      datasetLeagueMap.set(String(Number(row.dataset_league_id)), {
        apiId,name:target.name,country:target.country,history_status:row.history_status
      });
    }
    coverage.push({
      api_football_league_id:Number(apiId),name:target.name,country:target.country,
      in_dataset:Boolean(row.in_dataset),dataset_league_id:numberOrNull(row.dataset_league_id),
      history_status:row.history_status||'not_in_dataset'
    });
  }

  const teamFile = await openHfParquet('teams.parquet');
  const teamRows = await readHfParquetRows(
    teamFile.file,['id','name','api_football_id','fd_name'],0,teamFile.rows
  );
  const teamBySourceId = new Map(teamRows.map(row => [String(Number(row.id)),row]));
  const fixtureFile = await openHfParquet('fixtures.parquet');
  const chunkSize = 100000;
  let rowsScanned = cursor;
  let fixturesSeen = 0;
  let inserted = 0;
  let updated = 0;
  let skippedNoCompetitionWindow = 0;
  let skippedMissingTeams = 0;
  let skippedInvalidScore = 0;
  let skippedOutsideScope = 0;
  const perLeagueSeason = {};

  await sql`
    INSERT INTO public.provider_sync_state(sport_id,provider,resource,cursor_value,status,last_attempt_at,metadata)
    VALUES(${sportId},'huggingface',${resource},${String(cursor)},'running',now(),
      jsonb_build_object('source',${HF_DATASET},'source_url',${HF_SOURCE_URL},'license','CC BY 4.0'))
    ON CONFLICT(sport_id,provider,resource) DO UPDATE SET
      status='running',last_attempt_at=now(),
      metadata=COALESCE(public.provider_sync_state.metadata,'{}'::jsonb)||
        jsonb_build_object('source',${HF_DATASET},'source_url',${HF_SOURCE_URL},'license','CC BY 4.0')
  `;

  try {
    for (let start=cursor; start<fixtureFile.rows; start+=chunkSize) {
      const end=Math.min(start+chunkSize,fixtureFile.rows);
      const sourceRows=await readHfParquetRows(fixtureFile.file,FIXTURE_COLUMNS,start,end);
      const batch=[];
      const batchTeams=new Map();

      for (const row of sourceRows) {
        if (row.is_played !== true || row.goals_home == null || row.goals_away == null) {
          if (row.is_played === true) skippedInvalidScore++;
          continue;
        }
        const league=datasetLeagueMap.get(String(Number(row.league_id)));
        if (!league) { skippedOutsideScope++; continue; }
        const matchDate=dateIso(row.date_utc);
        if (!matchDate) { skippedInvalidScore++; continue; }
        const day=matchDate.slice(0,10);
        const season=competitionWindows.get(league.apiId)?.find(item=>day>=item.start&&day<=item.end);
        if (!season) { skippedNoCompetitionWindow++; continue; }

        const home=teamBySourceId.get(String(Number(row.home_team_id)));
        const away=teamBySourceId.get(String(Number(row.away_team_id)));
        if (!home?.name || !away?.name) { skippedMissingTeams++; continue; }

        const homeApi=numberOrNull(home.api_football_id);
        const awayApi=numberOrNull(away.api_football_id);
        const homeProvider=homeApi!=null?'api-football':'football-data-hf';
        const awayProvider=awayApi!=null?'api-football':'football-data-hf';
        const homeId=homeApi!=null?String(homeApi):String(Number(home.id));
        const awayId=awayApi!=null?String(awayApi):String(Number(away.id));
        for (const [team,provider,providerId] of [[home,homeProvider,homeId],[away,awayProvider,awayId]]) {
          const key=provider+'|'+providerId;
          if (!batchTeams.has(key)) batchTeams.set(key,{
            provider,provider_team_id:providerId,name:String(team.name),
            country:league.country,
            raw_data:{
              source_dataset:HF_DATASET,source_license:'CC BY 4.0',
              source_team_id:Number(team.id),api_football_id:numberOrNull(team.api_football_id),
              football_data_name:team.fd_name||null
            }
          });
        }

        const apiFixtureId=numberOrNull(row.api_football_id);
        const provider=apiFixtureId!=null?'api-football':'football-data-hf';
        const providerEventId=apiFixtureId!=null?String(apiFixtureId):'hf:'+String(Number(row.id));
        const sourceFixtureId=String(Number(row.id));
        const homeScore=Math.trunc(Number(row.goals_home));
        const awayScore=Math.trunc(Number(row.goals_away));
        if (!Number.isFinite(homeScore)||!Number.isFinite(awayScore)) { skippedInvalidScore++; continue; }

        batch.push({
          source_fixture_id:sourceFixtureId,provider,provider_event_id:providerEventId,
          competition_api_id:league.apiId,season:season.season,
          home_provider:homeProvider,home_id:homeId,away_provider:awayProvider,away_id:awayId,
          scheduled_at:matchDate,status:'finished',home_score:homeScore,away_score:awayScore,
          raw_data:{
            source_dataset:HF_DATASET,source_url:HF_SOURCE_URL,source_license:'CC BY 4.0',
            source_fixture_id:Number(row.id),api_football_id:apiFixtureId,
            status:row.status||null,status_norm:row.status_norm||null,
            is_played:true,calendar_year:numberOrNull(row.calendar_year),btts:row.btts??null,
            in_csv:row.in_csv??null,in_pq:row.in_pq??null,
            merged_rows:numberOrNull(row.merged_rows),merged_football_data:Boolean(row.merged_football_data),
            attribution:'eatpizzanot/soccer-dataset, CC BY 4.0; upstream sources include API-Football and football-data.co.uk'
          }
        });
        const key=league.name+'|'+season.season;
        perLeagueSeason[key]=(perLeagueSeason[key]||0)+1;
      }

      const saved=await saveHfFixtureBatch(sql,sportId,batch,batchTeams);
      fixturesSeen+=saved.seen;inserted+=saved.inserted;updated+=saved.updated;
      rowsScanned=end;
      skippedNoCompetitionWindow+=0;
      await sql`
        UPDATE public.provider_sync_state SET cursor_value=${String(end)},status='running',
          last_attempt_at=now(),
          metadata=COALESCE(metadata,'{}'::jsonb)||${JSON.stringify({
            source:HF_DATASET,source_url:HF_SOURCE_URL,license:'CC BY 4.0',
            rows_scanned:rowsScanned,total_source_rows:fixtureFile.rows,
            fixtures_seen:fixturesSeen,fixtures_inserted:inserted,fixtures_updated:updated,
            skipped_no_competition_window:skippedNoCompetitionWindow,
            skipped_missing_teams:skippedMissingTeams,skipped_invalid_score:skippedInvalidScore,
            skipped_outside_scope:skippedOutsideScope,per_league_season:perLeagueSeason
          })}::jsonb
        WHERE sport_id=${sportId} AND provider='huggingface' AND resource=${resource}
      `;
    }

    const summary={
      source:HF_DATASET,source_url:HF_SOURCE_URL,license:'CC BY 4.0',
      rows_scanned:rowsScanned,total_source_rows:fixtureFile.rows,
      fixtures_seen:fixturesSeen,fixtures_inserted:inserted,fixtures_updated:updated,
      skipped_no_competition_window:skippedNoCompetitionWindow,
      skipped_missing_teams:skippedMissingTeams,skipped_invalid_score:skippedInvalidScore,
      skipped_outside_scope:skippedOutsideScope,per_league_season:perLeagueSeason,
      source_league_coverage:coverage
    };
    await sql`
      UPDATE public.provider_sync_state SET cursor_value='COMPLETE',status='success',
        last_success_at=now(),last_attempt_at=now(),
        metadata=COALESCE(metadata,'{}'::jsonb)||${JSON.stringify(summary)}::jsonb
      WHERE sport_id=${sportId} AND provider='huggingface' AND resource=${resource}
    `;
    return {ok:true,complete:true,read_only:false,database_writes:true,provider_requests:0,...summary};
  } catch(error) {
    await sql`
      UPDATE public.provider_sync_state SET status='failed',last_attempt_at=now(),
        metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('last_error',${String(error.message||error).slice(0,1000)})
      WHERE sport_id=${sportId} AND provider='huggingface' AND resource=${resource}
    `;
    throw error;
  }
}
