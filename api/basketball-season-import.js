import { neon } from '@neondatabase/serverless';
import {
  buildBasketballSeasonJobs,
  normalizeBasketballTeamSchedule,
  verifyBasketballSeasonCoverage
} from '../lib/basketball-season-import.js';

const LEAGUES = [
  { id: '1', name: 'NBA', country: 'USA' },
  { id: '6', name: 'NBL Australia', country: 'Australia' },
  { id: '13', name: 'EuroLeague', country: 'Europe' },
  { id: '14', name: 'EuroCup', country: 'Europe' }
];
const PROVIDER = 'sportapi';
const RESOURCE = 'basketball_historical_team_seasons_v1';
const PLAN_ID = 'basketball-team-season-2022-v1';
const CONFIRM = 'START EDGE XI BASKETBALL SEASON IMPORT';
const BATCH_SIZE = 1;
const DAILY_RESERVE = 5;
const MONTHLY_RESERVE = 100;
const FINAL_STATUSES = new Set(['FT', 'AOT', 'POST']);

const num = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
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

async function checkSeasonInDatabase(sql, sportId, season) {
  const rows = await sql`
    SELECT
      count(*) FILTER (WHERE f.status='finished')::int AS finished_fixtures,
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
      AND f.competition_id IN (
        SELECT id FROM public.competitions
        WHERE sport_id=${sportId} AND provider='sportapi'
          AND provider_competition_id=${season.league_id} AND season=${season.season}
      )
  `;
  const finished = Number(rows[0]?.finished_fixtures || 0);
  const completeQuarters = Number(rows[0]?.complete_quarter_fixtures || 0);
  return verifyBasketballSeasonCoverage({
    expected_played: season.expected_played
  }, Array.from({ length: finished }, (_, index) => ({
    event_id: String(index),
    complete_quarters: index < completeQuarters
  })));
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST required' });
  let body = req.body || {};
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  if (!process.env.EDGE_XI_INGEST_TOKEN || body.token !== process.env.EDGE_XI_INGEST_TOKEN) {
    return res.status(401).json({ ok: false, error: 'Unauthorized. Check the Preview ingest token.' });
  }
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured.' });
  const sql = neon(connection);
  const sportRows = await sql`SELECT id FROM public.sports WHERE code='basketball' LIMIT 1`;
  if (!sportRows.length) return res.status(409).json({ ok: false, error: 'Basketball sport is not configured.' });
  const sportId = sportRows[0].id;

  if (body.mode === 'status') {
    const [state, counts] = await Promise.all([
      sql`SELECT cursor_value,status,last_success_at,last_attempt_at,metadata
          FROM public.provider_sync_state
          WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${RESOURCE}`,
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
      resource: RESOURCE, counts: counts[0], sync_state: saved ? {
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
        plan_id: PLAN_ID, scope: LEAGUES, seasons,
        team_season_jobs: plan.jobs.length,
        expected_finished_fixtures: seasons.reduce((sum, season) => sum + season.expected_played, 0),
        rate_limits: plan.limits,
        note: 'Season/team discovery only. No database writes or imports. Each team schedule is capped at 200 rows; capped responses will be rejected.'
      });
    } catch (error) {
      return res.status(502).json({ ok: false, read_only: true, database_writes: 0, error: String(error.message || error) });
    }
  }

  if (body.mode !== 'run' || body.confirm !== CONFIRM) {
    return res.status(400).json({
      ok: false,
      error: 'Run requires the exact confirmation phrase: ' + CONFIRM
    });
  }

  const key = process.env.SPORTAPI_KEY;
  if (!key) return res.status(503).json({ ok: false, error: 'SportAPI key is not configured.' });

  const leaseId = Date.now() + '-' + Math.random().toString(36).slice(2);
  const lock = await sql`
    INSERT INTO public.provider_sync_state(sport_id,provider,resource,cursor_value,status,metadata,last_attempt_at)
    VALUES(${sportId},${PROVIDER},${RESOURCE},'0','running',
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
    if (meta.plan_id && meta.plan_id !== PLAN_ID) throw new Error('Saved season import uses a different plan version; manual review is required.');
    if (!Array.isArray(meta.jobs) || !Array.isArray(meta.seasons)) {
      const plan = await readLeaguePlan(key);
      providerRequests += LEAGUES.length;
      meta = {
        ...meta, plan_id: PLAN_ID, jobs: plan.jobs, seasons: plan.seasons,
        next_job_index: 0, season_checks: [],
        daily_remaining: plan.limits.at(-1)?.daily_remaining ?? null,
        monthly_remaining: plan.limits.at(-1)?.monthly_remaining ?? null,
        plan_created_at: new Date().toISOString()
      };
      await sql`UPDATE public.provider_sync_state SET metadata=${JSON.stringify(meta)}::jsonb
        WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${RESOURCE}`;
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
        WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${RESOURCE}`;
      return res.status(200).json({
        ok: true, read_only: false, database_writes: true, complete: allPassed,
        status: allPassed ? 'success' : 'blocked_coverage',
        jobs_total: meta.jobs.length, jobs_completed: index, season_checks: meta.season_checks,
        reason: allPassed ? 'all_seasons_verified' : 'one_or_more_seasons_failed_coverage'
      });
    }

    const remainingDaily = num(meta.daily_remaining);
    const remainingMonthly = num(meta.monthly_remaining);
    if (remainingDaily !== null && remainingDaily <= DAILY_RESERVE ||
        remainingMonthly !== null && remainingMonthly <= MONTHLY_RESERVE) {
      await sql`UPDATE public.provider_sync_state SET status='paused_budget',
        metadata=(COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until')
        WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${RESOURCE}`;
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
      const check = await checkSeasonInDatabase(sql, sportId, season);
      seasonChecks = [...seasonChecks.filter(item => item.key !== season.key), {
        key: season.key, league_id: season.league_id, league_name: season.league_name,
        season: season.season, ...check
      }];
    }

    const next = {
      ...meta, next_job_index: nextIndex, season_checks: seasonChecks,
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
        WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${RESOURCE}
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
      WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${RESOURCE}`;
    console.error('Edge XI basketball season import failed', error);
    return res.status(502).json({
      ok: false, read_only: false, database_writes: true,
      provider_requests: providerRequests,
      error: String(error.message || 'Basketball season import failed').slice(0,800)
    });
  } finally {
    await sql`UPDATE public.provider_sync_state SET
      metadata=COALESCE(metadata,'{}'::jsonb)-'lease_id'-'lease_until'
      WHERE sport_id=${sportId} AND provider=${PROVIDER} AND resource=${RESOURCE}
        AND metadata->>'lease_id'=${leaseId}`;
  }
}

export default handler;
