import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';

export const NBA_PBP_RELEASE = 'https://github.com/sportsdataverse/sportsdataverse-data/releases/download/espn_nba_pbp';
export const NBA_PBP_SOURCE = 'https://github.com/sportsdataverse/hoopR-nba-data';
export const NBA_PBP_LICENSE = 'CC BY 4.0';
const COLUMNS = [
  'game_id','season','game_date','game_date_time','period_number','order_index',
  'home_score','away_score','home_team_id','home_team_name','home_team_abbrev',
  'away_team_id','away_team_name','away_team_abbrev','score_source','season_type'
];
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const asText = value => value == null ? '' : String(value);
const dateOnly = value => {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0,10);
  const text = asText(value);
  const match = text.match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : '';
};
const isoDateTime = (value, fallback) => {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  const text = asText(value);
  if (text && Number.isFinite(Date.parse(text))) return new Date(text).toISOString();
  return fallback ? fallback + 'T00:00:00Z' : null;
};

function accumulateNbaPlayByPlay(games, rows, season) {
  for (const row of rows || []) {
    const gameId = asText(row.game_id);
    const period = Number(row.period_number);
    if (!gameId || !Number.isInteger(period) || period < 1 || !finite(row.home_score) || !finite(row.away_score)) continue;
    let game = games.get(gameId);
    if (!game) {
      game = {
        game_id: gameId, season: Number(row.season || season), date: dateOnly(row.game_date),
        scheduled_at: isoDateTime(row.game_date_time, dateOnly(row.game_date)),
        home_team_id: asText(row.home_team_id), home_team_name: asText(row.home_team_name),
        home_team_abbrev: asText(row.home_team_abbrev),
        away_team_id: asText(row.away_team_id), away_team_name: asText(row.away_team_name),
        away_team_abbrev: asText(row.away_team_abbrev),
        score_source: asText(row.score_source).toLowerCase(),
        season_type: Number(row.season_type), periods: new Map()
      };
      games.set(gameId, game);
    }
    if (game.home_team_id !== asText(row.home_team_id) || game.away_team_id !== asText(row.away_team_id)) {
      throw new Error('NBA play-by-play team identity changed within game ' + gameId + '.');
    }
    if (game.score_source !== asText(row.score_source).toLowerCase() ||
        game.season_type !== Number(row.season_type)) {
      throw new Error('NBA play-by-play metadata changed within game ' + gameId + '.');
    }
    const order = finite(row.order_index) ? Number(row.order_index) : 0;
    const previous = game.periods.get(period);
    if (!previous || order >= previous.order) {
      game.periods.set(period, { order, home: Number(row.home_score), away: Number(row.away_score) });
    }
  }
}

function finalizeNbaPlayByPlay(games) {
  const output = [];
  for (const game of games.values()) {
    if (!game.date || !game.scheduled_at || !game.home_team_id || !game.away_team_id ||
        !game.home_team_name || !game.away_team_name || game.home_team_id === game.away_team_id) continue;
    if (!['rebuilt','patched'].includes(game.score_source) || ![2,4,5,6].includes(game.season_type)) continue;
    const regulation = [1,2,3,4].map(period => game.periods.get(period));
    if (regulation.some(period => !period)) continue;
    const cumulative = regulation.map(period => [period.home, period.away]);
    if (cumulative.some(([home,away]) => home < 0 || away < 0) ||
        cumulative.some((score,index) => index > 0 && (score[0] < cumulative[index-1][0] || score[1] < cumulative[index-1][1]))) continue;
    const quarters = cumulative.map((score,index) => [
      score[0] - (index ? cumulative[index-1][0] : 0),
      score[1] - (index ? cumulative[index-1][1] : 0)
    ]);
    if (quarters.some(([home,away]) => home < 0 || away < 0)) continue;
    const allPeriods = [...game.periods.entries()].sort((a,b)=>a[0]-b[0]);
    const finalScore = allPeriods.at(-1)?.[1];
    if (!finalScore || finalScore.home < cumulative[3][0] || finalScore.away < cumulative[3][1]) continue;
    output.push({
      event_id: 'espn:' + game.game_id, season: String(game.season),
      scheduled_at: game.scheduled_at, home_id: 'espn:' + game.home_team_id,
      away_id: 'espn:' + game.away_team_id, home_name: game.home_team_name,
      away_name: game.away_team_name, home_abbreviation: game.home_team_abbrev || null,
      away_abbreviation: game.away_team_abbrev || null,
      home_score: finalScore.home, away_score: finalScore.away,
      quarters, score_source: game.score_source, season_type: game.season_type,
      source_game_id: game.game_id
    });
  }
  return output;
}

export function aggregateNbaPlayByPlay(rows, season) {
  const games = new Map();
  accumulateNbaPlayByPlay(games, rows, season);
  return finalizeNbaPlayByPlay(games);
}

export async function readNbaSeasonHistory(season, { chunkRows = 50000 } = {}) {
  const year = Number(season);
  if (!Number.isInteger(year) || year < 2002 || year > 2027) throw new Error('NBA play-by-play season must be between 2002 and 2027.');
  const url = NBA_PBP_RELEASE + '/play_by_play_' + year + '.parquet';
  const file = await asyncBufferFromUrl({ url });
  const metadata = await parquetMetadataAsync(file);
  const totalRows = Number(metadata.num_rows);
  if (!Number.isSafeInteger(totalRows) || totalRows <= 0) throw new Error('NBA Parquet season has no readable rows.');
  const games = new Map();
  for (let start = 0; start < totalRows; start += chunkRows) {
    const batch = await parquetReadObjects({
      file, columns: COLUMNS, rowStart: start, rowEnd: Math.min(totalRows, start + chunkRows)
    });
    accumulateNbaPlayByPlay(games, batch, year);
  }
  return {
    season: year, source: 'SportsDataverse ESPN NBA play-by-play',
    source_url: url, source_repository: NBA_PBP_SOURCE, license: NBA_PBP_LICENSE,
    source_rows: totalRows, fixtures: finalizeNbaPlayByPlay(games)
  };
}

export function validateNbaSeasonHistory(result) {
  const fixtures = result?.fixtures || [];
  const ids = new Set();
  const errors = [];
  for (const fixture of fixtures) {
    if (ids.has(fixture.event_id)) errors.push('duplicate_game_id:' + fixture.event_id);
    ids.add(fixture.event_id);
    const homeRegulation = fixture.quarters.reduce((sum, score) => sum + score[0], 0);
    const awayRegulation = fixture.quarters.reduce((sum, score) => sum + score[1], 0);
    if (homeRegulation > fixture.home_score || awayRegulation > fixture.away_score) errors.push('regulation_exceeds_final:' + fixture.event_id);
    if (fixture.quarters.length !== 4 || fixture.quarters.some(pair => pair.length !== 2 || pair.some(value => !Number.isInteger(value) || value < 0))) {
      errors.push('invalid_quarter_scores:' + fixture.event_id);
    }
  }
  return {
    ok: errors.length === 0 && fixtures.length > 0,
    season: result?.season ?? null,
    fixtures: fixtures.length,
    complete_quarter_fixtures: fixtures.filter(f => f.quarters?.length === 4).length,
    source_rows: result?.source_rows ?? null,
    errors
  };
}


export async function saveNbaSeasonHistory(sql, sportId, result) {
  const validation = validateNbaSeasonHistory(result);
  if (!validation.ok) throw new Error('NBA season validation failed: ' + validation.errors.slice(0, 8).join(', '));
  const fixtures = result.fixtures;
  const competition = [{
    league_id: 'NBA', name: 'NBA', country: 'USA', season: String(result.season),
    raw_data: { source: 'SportsDataverse ESPN NBA play-by-play', license: NBA_PBP_LICENSE, source_url: result.source_url }
  }];
  const teams = new Map();
  const scores = [];
  for (const fixture of fixtures) {
    teams.set(fixture.home_id, { team_id: fixture.home_id, name: fixture.home_name, country: 'USA', abbreviation: fixture.home_abbreviation, raw_data: { source_team_id: fixture.home_id.replace(/^espn:/, '') } });
    teams.set(fixture.away_id, { team_id: fixture.away_id, name: fixture.away_name, country: 'USA', abbreviation: fixture.away_abbreviation, raw_data: { source_team_id: fixture.away_id.replace(/^espn:/, '') } });
    fixture.quarters.forEach(([home, away], index) => scores.push({
      event_id: fixture.event_id, period_type: 'quarter', period_number: index + 1,
      home_score: home, away_score: away, is_final: true
    }));
    scores.push({
      event_id: fixture.event_id, period_type: 'half', period_number: 1,
      home_score: fixture.quarters[0][0] + fixture.quarters[1][0],
      away_score: fixture.quarters[0][1] + fixture.quarters[1][1], is_final: true
    }, {
      event_id: fixture.event_id, period_type: 'half', period_number: 2,
      home_score: fixture.quarters[2][0] + fixture.quarters[3][0],
      away_score: fixture.quarters[2][1] + fixture.quarters[3][1], is_final: true
    });
  }
  const fixtureRows = fixtures.map(fixture => ({
    event_id: fixture.event_id, league_id: 'NBA', season: String(result.season),
    home_id: fixture.home_id, away_id: fixture.away_id, scheduled_at: fixture.scheduled_at,
    status: 'finished', home_score: fixture.home_score, away_score: fixture.away_score,
    raw_data: {
      source: 'SportsDataverse ESPN NBA play-by-play', source_game_id: fixture.source_game_id,
      source_season: result.season, score_source: fixture.score_source,
      season_type: fixture.season_type, license: NBA_PBP_LICENSE, source_url: result.source_url
    }
  }));
  const start = fixtures.map(f => f.scheduled_at).sort()[0];
  const end = fixtures.map(f => f.scheduled_at).sort().at(-1);
  const resultRows = await sql`
    WITH ci AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(competition)}::jsonb)
      AS x(league_id text,name text,country text,season text,raw_data jsonb)
    ), cu AS (
      INSERT INTO public.competitions(sport_id,provider,provider_competition_id,name,country,season,is_active,raw_data)
      SELECT ${sportId},'sportsdataverse',league_id,name,country,season,true,raw_data FROM ci
      ON CONFLICT(provider,provider_competition_id,season) DO UPDATE SET
        name=EXCLUDED.name,country=EXCLUDED.country,is_active=true,raw_data=EXCLUDED.raw_data,updated_at=now()
      RETURNING id,provider_competition_id,season
    ), ti AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify([...teams.values()])}::jsonb)
      AS x(team_id text,name text,country text,abbreviation text,raw_data jsonb)
    ), tu AS (
      INSERT INTO public.teams(sport_id,provider,provider_team_id,name,country,abbreviation,raw_data)
      SELECT ${sportId},'sportsdataverse',team_id,name,country,abbreviation,raw_data FROM ti
      ON CONFLICT(sport_id,provider,provider_team_id) DO UPDATE SET
        name=EXCLUDED.name,country=EXCLUDED.country,abbreviation=EXCLUDED.abbreviation,
        raw_data=EXCLUDED.raw_data,updated_at=now()
      RETURNING id,provider_team_id
    ), fi AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(fixtureRows)}::jsonb)
      AS x(event_id text,league_id text,season text,home_id text,away_id text,
        scheduled_at text,status text,home_score integer,away_score integer,raw_data jsonb)
    ), fu AS (
      INSERT INTO public.fixtures(sport_id,competition_id,provider,provider_event_id,season,
        home_team_id,away_team_id,scheduled_at,status,home_score,away_score,raw_data)
      SELECT ${sportId},c.id,'sportsdataverse',f.event_id,f.season,h.id,a.id,
        f.scheduled_at::timestamptz,f.status,f.home_score,f.away_score,f.raw_data
      FROM fi f JOIN cu c ON c.provider_competition_id=f.league_id AND c.season=f.season
      JOIN tu h ON h.provider_team_id=f.home_id JOIN tu a ON a.provider_team_id=f.away_id
      ON CONFLICT(sport_id,provider,provider_event_id) DO UPDATE SET
        competition_id=EXCLUDED.competition_id,season=EXCLUDED.season,
        home_team_id=EXCLUDED.home_team_id,away_team_id=EXCLUDED.away_team_id,
        scheduled_at=EXCLUDED.scheduled_at,status=EXCLUDED.status,
        home_score=EXCLUDED.home_score,away_score=EXCLUDED.away_score,
        raw_data=EXCLUDED.raw_data,updated_at=now()
      RETURNING id,provider_event_id,(xmax=0) AS inserted
    ), si AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(scores)}::jsonb)
      AS x(event_id text,period_type text,period_number smallint,
        home_score numeric,away_score numeric,is_final boolean)
    ), su AS (
      INSERT INTO public.fixture_period_scores(fixture_id,period_type,period_number,home_score,away_score,is_final,raw_data)
      SELECT fu.id,si.period_type,si.period_number,si.home_score,si.away_score,si.is_final,to_jsonb(si)
      FROM si JOIN fu ON fu.provider_event_id=si.event_id
      ON CONFLICT(fixture_id,period_type,period_number) DO UPDATE SET
        home_score=EXCLUDED.home_score,away_score=EXCLUDED.away_score,
        is_final=EXCLUDED.is_final,raw_data=EXCLUDED.raw_data
      RETURNING id
    )
    SELECT (SELECT count(*)::int FROM fu) AS fixtures_upserted,
      (SELECT count(*) FILTER(WHERE inserted)::int FROM fu) AS fixtures_inserted,
      (SELECT count(*) FILTER(WHERE NOT inserted)::int FROM fu) AS fixtures_updated,
      (SELECT count(*)::int FROM su) AS period_scores_upserted
  `;
  await sql`
    INSERT INTO public.ingestion_runs(sport_id,provider,entity_type,window_start,window_end,status,
      records_seen,records_inserted,records_updated,started_at,finished_at)
    VALUES(${sportId},'sportsdataverse','basketball_nba_pbp',${start},${end},'success',
      ${fixtures.length},${Number(resultRows[0]?.fixtures_inserted || 0)},
      ${Number(resultRows[0]?.fixtures_updated || 0)},now(),now())
  `;
  return {
    ...validation,
    fixtures_inserted: Number(resultRows[0]?.fixtures_inserted || 0),
    fixtures_updated: Number(resultRows[0]?.fixtures_updated || 0),
    period_scores_upserted: Number(resultRows[0]?.period_scores_upserted || 0),
    provider: 'sportsdataverse'
  };
}
