import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from 'hyparquet';

export const NBA_PBP_RELEASE = 'https://github.com/sportsdataverse/sportsdataverse-data/releases/download/espn_nba_pbp';
export const NBA_PBP_SOURCE = 'https://github.com/sportsdataverse/hoopR-nba-data';
export const NBA_PBP_LICENSE = 'CC BY 4.0';
const COLUMNS = [
  'game_id','season','game_date','game_date_time','period_number','order_index',
  'home_score','away_score','home_team_id','home_team_name','home_team_abbrev',
  'away_team_id','away_team_name','away_team_abbrev','score_source'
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

export function aggregateNbaPlayByPlay(rows, season) {
  const games = new Map();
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
        score_source: asText(row.score_source).toLowerCase(), periods: new Map()
      };
      games.set(gameId, game);
    }
    if (game.home_team_id !== asText(row.home_team_id) || game.away_team_id !== asText(row.away_team_id)) {
      throw new Error('NBA play-by-play team identity changed within game ' + gameId + '.');
    }
    const order = finite(row.order_index) ? Number(row.order_index) : 0;
    const previous = game.periods.get(period);
    if (!previous || order >= previous.order) {
      game.periods.set(period, {
        order, home: Number(row.home_score), away: Number(row.away_score)
      });
    }
    if (game.score_source !== asText(row.score_source).toLowerCase()) {
      throw new Error('NBA play-by-play score source changed within game ' + gameId + '.');
    }
  }

  const output = [];
  for (const game of games.values()) {
    if (!game.date || !game.scheduled_at || !game.home_team_id || !game.away_team_id ||
        !game.home_team_name || !game.away_team_name || game.home_team_id === game.away_team_id) continue;
    if (!['rebuilt','patched'].includes(game.score_source)) continue;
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
      event_id: 'espn:' + game.game_id,
      season: String(game.season),
      scheduled_at: game.scheduled_at,
      home_id: 'espn:' + game.home_team_id,
      away_id: 'espn:' + game.away_team_id,
      home_name: game.home_team_name,
      away_name: game.away_team_name,
      home_abbreviation: game.home_team_abbrev || null,
      away_abbreviation: game.away_team_abbrev || null,
      home_score: finalScore.home,
      away_score: finalScore.away,
      quarters,
      score_source: game.score_source,
      source_game_id: game.game_id
    });
  }
  return output;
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
    for (const game of aggregateNbaPlayByPlay(batch, year)) games.set(game.source_game_id, game);
  }
  return {
    season: year, source: 'SportsDataverse ESPN NBA play-by-play',
    source_url: url, source_repository: NBA_PBP_SOURCE, license: NBA_PBP_LICENSE,
    source_rows: totalRows, fixtures: [...games.values()]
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
