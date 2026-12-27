const FINAL_STATUSES = new Set(['FT', 'AOT', 'POST']);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEAM_GAMES = 200;

const asId = value => value == null ? '' : String(value);
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const datePart = value => typeof value === 'string' ? value.slice(0, 10) : '';

function parsePeriods(team) {
  const periods = Array.isArray(team?.periods) ? team.periods : [];
  return periods.slice(0, 4).map(value => finite(value) ? Number(value) : null);
}

function isFinished(game) {
  return FINAL_STATUSES.has(String(game?.status || '').toUpperCase());
}

/**
 * Build a deterministic team/season work queue from the four approved league
 * detail responses. No provider or database access occurs in this module.
 */
export function buildBasketballSeasonJobs(leagueDetails, { floorDate = '2022-01-01', throughDate } = {}) {
  if (!DATE_PATTERN.test(floorDate)) throw new Error('Invalid historical floor date.');
  const endDate = throughDate || new Date().toISOString().slice(0, 10);
  if (!DATE_PATTERN.test(endDate) || endDate < floorDate) throw new Error('Invalid historical end date.');

  const jobs = [];
  const seasons = [];
  const seenLeagues = new Set();

  for (const entry of leagueDetails || []) {
    // Accept the explicit leagueId used by callers and the canonical `id` field
    // used by the season importer. The caller passes approved league objects
    // shaped as { id, name, country, payload }.
    const leagueId = asId(entry?.leagueId ?? entry?.id);
    const data = entry?.payload?.data;
    if (!leagueId || !data || asId(data.id) !== leagueId || !Array.isArray(data.seasons) || !Array.isArray(data.teams)) {
      throw new Error('League detail response is incomplete or does not match the requested league.');
    }
    if (seenLeagues.has(leagueId)) throw new Error('Duplicate league detail response: ' + leagueId);
    seenLeagues.add(leagueId);

    const teams = [...new Map(data.teams
      .filter(team => team?.id != null && team?.name)
      .map(team => [asId(team.id), {
        id: asId(team.id),
        name: String(team.name),
        abbreviation: team.abbreviation || null,
        logo_url: team.logo_url || null,
        raw_data: team
      }])).values()];

    if (!teams.length) throw new Error('No usable teams were returned for league ' + leagueId + '.');

    for (const season of data.seasons) {
      const seasonName = String(season?.season || '');
      const firstGame = datePart(season?.first_game);
      const lastGame = datePart(season?.last_game);
      const played = Number(season?.played);
      const games = Number(season?.games);
      if (!seasonName || !DATE_PATTERN.test(firstGame) || !DATE_PATTERN.test(lastGame) ||
          firstGame > lastGame || lastGame < floorDate || firstGame > endDate) continue;
      if (!Number.isInteger(played) || played < 0 || !Number.isFinite(games) || games < played) {
        throw new Error('Season catalogue counts are invalid for ' + leagueId + ' ' + seasonName + '.');
      }
      if (played === 0) continue;

      const seasonKey = leagueId + '|' + seasonName;
      seasons.push({
        key: seasonKey,
        league_id: leagueId,
        league_name: String(data.name || entry.name || leagueId),
        country: String(data.country || entry.country || ''),
        season: seasonName,
        first_game: firstGame,
        last_game: lastGame,
        expected_played: played,
        scheduled_games: games,
        team_count: teams.length
      });
      for (const team of teams) {
        jobs.push({
          key: seasonKey + '|' + team.id,
          league_id: leagueId,
          league_name: String(data.name || entry.name || leagueId),
          country: String(data.country || entry.country || ''),
          season: seasonName,
          expected_played: played,
          team
        });
      }
    }
  }

  if (!seenLeagues.size) throw new Error('No approved league details were supplied.');
  const uniqueSeasons = [...new Map(seasons.map(season => [season.key, season])).values()]
    .sort((a, b) => a.first_game.localeCompare(b.first_game) || a.league_id.localeCompare(b.league_id) || a.season.localeCompare(b.season));
  const seasonKeys = new Set(uniqueSeasons.map(season => season.key));
  const orderedJobs = jobs.filter(job => seasonKeys.has(job.league_id + '|' + job.season))
    .sort((a, b) => a.league_id.localeCompare(b.league_id) || a.season.localeCompare(b.season) || a.team.id.localeCompare(b.team.id));

  if (!uniqueSeasons.length || !orderedJobs.length) throw new Error('No historical team/season work was found from 2022 onward.');
  return { seasons: uniqueSeasons, jobs: orderedJobs };
}

/**
 * Validate and normalize one team schedule. A full 200-row response is treated
 * as potentially truncated because SportAPI documents 200 as the hard limit.
 */
export function normalizeBasketballTeamSchedule(payload, job) {
  if (!payload || payload.success === false || !Array.isArray(payload.data)) {
    throw new Error('SportAPI team schedule response is invalid.');
  }
  if (payload.data.length >= MAX_TEAM_GAMES || Number(payload.count) >= MAX_TEAM_GAMES) {
    throw new Error('Team schedule reached the 200-game API cap; refusing incomplete coverage.');
  }

  const queriedTeamId = asId(job?.team?.id);
  if (payload.team?.id != null && asId(payload.team.id) !== queriedTeamId) {
    throw new Error('SportAPI team identity does not match the requested team.');
  }
  const fixtures = new Map();
  for (const game of payload.data) {
    const leagueId = asId(game?.league?.id ?? game?.league_id);
    const season = String(game?.season || '');
    if (leagueId !== asId(job.league_id) || season !== String(job.season)) {
      throw new Error('Provider returned a fixture outside the requested league/season.');
    }
    const homeId = asId(game?.home?.id);
    const awayId = asId(game?.away?.id);
    if (homeId !== queriedTeamId && awayId !== queriedTeamId) {
      throw new Error('Provider returned a fixture that does not include the requested team.');
    }
    if (game?.id == null || !game?.start || !game?.home?.name || !game?.away?.name || !homeId || !awayId) {
      throw new Error('Provider returned a fixture with missing identity or team fields.');
    }
    if (!isFinished(game)) continue;
    if (!finite(game.home.score) || !finite(game.away.score)) {
      throw new Error('Finished fixture is missing a final full-game score.');
    }

    const homePeriods = parsePeriods(game.home);
    const awayPeriods = parsePeriods(game.away);
    const completeQuarters = homePeriods.length === 4 && awayPeriods.length === 4 &&
      homePeriods.every(finite) && awayPeriods.every(finite);
    const fixture = {
      event_id: asId(game.id),
      league_id: leagueId,
      league_name: String(job.league_name || game.league?.name || leagueId),
      country: String(job.country || ''),
      season,
      home_id: homeId,
      away_id: awayId,
      home_name: String(game.home.name),
      away_name: String(game.away.name),
      scheduled_at: String(game.start),
      status: String(game.status).toUpperCase(),
      home_score: Number(game.home.score),
      away_score: Number(game.away.score),
      venue: typeof game.venue === 'string' ? game.venue : game.venue?.name || null,
      neutral_site: typeof game.neutral_site === 'boolean' ? game.neutral_site : null,
      complete_quarters: completeQuarters,
      home_periods: homePeriods,
      away_periods: awayPeriods,
      raw_data: game
    };
    const previous = fixtures.get(fixture.event_id);
    if (previous) {
      const identityMatches = previous.league_id === fixture.league_id &&
        previous.season === fixture.season && previous.home_id === fixture.home_id &&
        previous.away_id === fixture.away_id && previous.scheduled_at === fixture.scheduled_at;
      const scoresMatch = previous.home_score === fixture.home_score &&
        previous.away_score === fixture.away_score;
      if (!identityMatches || !scoresMatch) {
        throw new Error('Conflicting provider records were returned for fixture ' + fixture.event_id + '.');
      }
      if (!previous.complete_quarters && fixture.complete_quarters) fixtures.set(fixture.event_id, fixture);
    } else {
      fixtures.set(fixture.event_id, fixture);
    }
  }

  return {
    team_id: queriedTeamId,
    response_rows: payload.data.length,
    finished_rows: [...fixtures.values()].length,
    fixtures: [...fixtures.values()]
  };
}

/**
 * A season is complete only when the deduplicated final fixture count equals
 * the provider's season-level played count and every fixture has Q1-Q4 scores.
 */
export function verifyBasketballSeasonCoverage(season, fixtures) {
  const unique = new Map((fixtures || []).map(fixture => [asId(fixture.event_id), fixture]));
  const rows = [...unique.values()];
  const completeQuarterRows = rows.filter(row => row.complete_quarters).length;
  const expected = Number(season?.expected_played);
  const fixtureCountMatches = Number.isInteger(expected) && rows.length === expected;
  const quartersComplete = rows.length > 0 && completeQuarterRows === rows.length;
  return {
    complete: fixtureCountMatches && quartersComplete,
    expected_played: Number.isInteger(expected) ? expected : null,
    distinct_finished_fixtures: rows.length,
    complete_quarter_fixtures: completeQuarterRows,
    missing_quarter_fixtures: rows.length - completeQuarterRows,
    fixture_count_matches: fixtureCountMatches,
    quarter_scores_complete: quartersComplete,
    reason: !fixtureCountMatches ? 'season_fixture_count_mismatch' : !quartersComplete ? 'incomplete_quarter_scores' : null
  };
}
