import { neon } from '@neondatabase/serverless';
import { trainBasketballModels, runBasketballBacktest } from '../lib/basketball-models.js';
import { assessModelRegistry } from '../lib/model-governance.js';
import { buildBasketballGovernanceReport } from '../lib/basketball-governance.js';
import { evaluateBasketballOverMarkets } from '../lib/basketball-market-evaluation.js';
import { buildBasketballDataQualityReport } from '../lib/basketball-data-quality.js';
import { runFootballBacktest } from '../lib/football-models.js';
import { auditOpenFootballHistory } from '../lib/openfootball-history.js';

const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
export default async function handler(req, res) {
  Object.entries(headers).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });
  if (req.query?.dataset === 'football-catalogue') return footballCatalogueDataset(req, res);
  if (req.query?.dataset === 'football-open-data-audit') return footballOpenDataAudit(req, res);
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });
  if (req.query?.dataset === 'basketball') return basketballDataset(req, res, connection);
  if (req.query?.dataset === 'basketball-readiness') return basketballReadinessDataset(req, res, connection);
  if (req.query?.dataset === 'football-model') return footballModelDataset(req, res, connection);
  try {
    const sql = neon(connection);
    const [statsRows, fixtureRows, predictionRows, syncRows, sportRows, basketballSummaryRows, basketballPeriodRows, basketballCompetitionRows, basketballTeamRows, basketballMarketStatsRows, modelVersionRows] = await Promise.all([
      sql`SELECT
        (SELECT count(*)::int FROM public.sports) AS sports,
        (SELECT count(*)::int FROM public.competitions) AS competitions,
        (SELECT count(*)::int FROM public.teams) AS teams,
        (SELECT count(*)::int FROM public.fixtures) AS fixtures,
        (SELECT count(*)::int FROM public.predictions WHERE published_at IS NOT NULL) AS published_predictions,
        (SELECT count(*)::int FROM public.odds_snapshots) AS odds_snapshots,
        (SELECT count(*)::int FROM public.model_versions) AS model_versions,
        (SELECT count(*)::int FROM public.prediction_results) AS settled_predictions`,
      sql`SELECT status, count(*)::int AS count FROM public.fixtures GROUP BY status ORDER BY status`,
      sql`SELECT m.id, m.market_code, m.name, m.period_scope, m.selection_scope, m.is_active, s.code AS sport FROM public.markets m JOIN public.sports s ON s.id = m.sport_id ORDER BY s.code, m.period_scope, m.selection_scope, m.name`,
      sql`SELECT provider, resource, status, last_success_at, last_attempt_at FROM public.provider_sync_state ORDER BY last_attempt_at DESC LIMIT 8`,
      sql`SELECT code AS sport,
        (SELECT count(*)::int FROM public.competitions c WHERE c.sport_id=s.id) AS competitions,
        (SELECT count(*)::int FROM public.teams t WHERE t.sport_id=s.id) AS teams,
        (SELECT count(*)::int FROM public.fixtures f WHERE f.sport_id=s.id) AS fixtures,
        (SELECT count(*)::int FROM public.predictions p JOIN public.fixtures f ON f.id=p.fixture_id WHERE f.sport_id=s.id AND p.published_at IS NOT NULL) AS published_predictions
        FROM public.sports s ORDER BY code`,
      sql`SELECT count(*)::int AS period_scores, count(*) FILTER (WHERE p.is_final)::int AS completed_period_scores, count(DISTINCT p.fixture_id)::int AS fixtures_with_period_scores, count(*) FILTER (WHERE p.period_type='quarter')::int AS quarter_scores, count(*) FILTER (WHERE p.period_type='half')::int AS half_scores FROM public.fixture_period_scores p JOIN public.fixtures f ON f.id=p.fixture_id WHERE f.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1) AND f.provider='sportapi'`,
      sql`WITH period_rows AS (
        SELECT f.id AS fixture_id,p.period_type,p.period_number,p.home_score,p.away_score,p.is_final
        FROM public.fixture_period_scores p JOIN public.fixtures f ON f.id=p.fixture_id
        WHERE f.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1) AND f.provider='sportapi'
      ), second_half AS (
        SELECT fixture_id,'half'::text AS period_type,2::smallint AS period_number,
          sum(home_score) AS home_score,sum(away_score) AS away_score,
          bool_and(is_final) AS is_final
        FROM period_rows WHERE period_type='quarter' AND period_number IN (3,4)
        GROUP BY fixture_id HAVING count(*)=2
      ), all_periods AS (
        SELECT period_type,period_number,home_score,away_score,is_final FROM period_rows
        UNION ALL SELECT period_type,period_number,home_score,away_score,is_final FROM second_half
      )
      SELECT period_type,period_number,count(*)::int AS score_rows,count(*) FILTER (WHERE is_final)::int AS completed_rows,
        round(avg(home_score+away_score)::numeric,1) AS avg_combined_points,
        round(avg(home_score)::numeric,1) AS avg_home_points,
        round(avg(away_score)::numeric,1) AS avg_away_points
      FROM all_periods GROUP BY period_type,period_number
      ORDER BY CASE period_type WHEN 'half' THEN 0 ELSE 1 END,period_number`,

      sql`SELECT c.name AS competition,c.country,c.season,count(DISTINCT f.id)::int AS fixtures,count(DISTINCT f.id) FILTER (WHERE f.status='finished')::int AS finished_fixtures,count(DISTINCT p.fixture_id)::int AS fixtures_with_period_scores,count(p.id)::int AS period_scores FROM public.competitions c JOIN public.sports s ON s.id=c.sport_id LEFT JOIN public.fixtures f ON f.competition_id=c.id LEFT JOIN public.fixture_period_scores p ON p.fixture_id=f.id WHERE s.code='basketball' AND c.provider='sportapi' GROUP BY c.name,c.country,c.season ORDER BY c.season DESC,c.name`,
      sql`WITH scored AS (SELECT f.id AS fixture_id,h.name AS team_name,p.period_type,p.home_score AS points_for,p.away_score AS points_against,p.is_final FROM public.fixture_period_scores p JOIN public.fixtures f ON f.id=p.fixture_id JOIN public.teams h ON h.id=f.home_team_id WHERE f.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1) AND f.provider='sportapi' UNION ALL SELECT f.id,a.name,p.period_type,p.away_score,p.home_score,p.is_final FROM public.fixture_period_scores p JOIN public.fixtures f ON f.id=p.fixture_id JOIN public.teams a ON a.id=f.away_team_id WHERE f.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1) AND f.provider='sportapi') SELECT team_name,count(DISTINCT fixture_id)::int AS games,count(*)::int AS completed_quarters,round(avg(points_for)::numeric,1) AS avg_points_for,round(avg(points_against)::numeric,1) AS avg_points_against,round(avg(points_for+points_against)::numeric,1) AS avg_total_points FROM scored WHERE period_type='quarter' AND is_final=true GROUP BY team_name HAVING count(*)>=4 ORDER BY avg_points_for DESC,completed_quarters DESC LIMIT 10`
      ,sql`SELECT m.id AS market_id,m.market_code,m.period_scope,m.selection_scope,
        count(DISTINCT p.id)::int AS predictions,
        count(DISTINCT pr.id)::int AS settled,
        count(DISTINCT p.id) FILTER (WHERE pr.outcome='win')::int AS wins,
        count(DISTINCT p.id) FILTER (WHERE pr.outcome='loss')::int AS losses,
        count(DISTINCT p.id) FILTER (WHERE pr.outcome='push')::int AS pushes,
        count(DISTINCT p.id) FILTER (WHERE pr.outcome='void')::int AS voids,
        round(coalesce(sum(pr.profit_units),0)::numeric,2) AS profit_units
      FROM public.markets m JOIN public.sports s ON s.id=m.sport_id
      LEFT JOIN public.predictions p ON p.market_id=m.id
      LEFT JOIN public.prediction_results pr ON pr.prediction_id=p.id
      WHERE s.code='basketball' AND m.is_active=true
      GROUP BY m.id,m.market_code,m.period_scope,m.selection_scope
      ORDER BY m.market_code,m.period_scope,m.selection_scope`,
      sql`SELECT s.code AS sport, m.model_name, m.version, m.parameters, m.evaluation_metrics,
        m.training_window_start, m.training_window_end, m.trained_at, m.is_active
      FROM public.model_versions m
      JOIN public.sports s ON s.id=m.sport_id
      ORDER BY s.code, m.model_name, m.version`
    ]);
    const recent = await sql`
      SELECT f.id, f.scheduled_at, f.status, f.home_score, f.away_score,
             h.name AS home_team, a.name AS away_team, c.name AS competition,
             c.country, f.provider, s.code AS sport
      FROM public.fixtures f
      LEFT JOIN public.teams h ON h.id = f.home_team_id
      LEFT JOIN public.teams a ON a.id = f.away_team_id
      LEFT JOIN public.competitions c ON c.id = f.competition_id
      LEFT JOIN public.sports s ON s.id = f.sport_id
      ORDER BY f.scheduled_at DESC LIMIT 12`;
    const modelGovernance = assessModelRegistry(modelVersionRows);
    return res.status(200).json({ ok: true, read_only: true, stats: statsRows[0], fixture_status: fixtureRows, markets: predictionRows, sync: syncRows, sport_stats: sportRows, recent_fixtures: recent, model_governance: modelGovernance, basketball_analytics: { summary: basketballSummaryRows[0], periods: basketballPeriodRows, competitions: basketballCompetitionRows, teams: basketballTeamRows, market_stats: basketballMarketStatsRows } });
  } catch (error) {
    console.error('Edge XI overview query failed', error);
    return res.status(500).json({ ok: false, error: 'Database query failed' });
  }
}


async function basketballDataset(req, res, connection) {
  Object.entries(headers).forEach(([key, value]) => res.setHeader(key, value));
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });

  const limit = Math.min(2000, Math.max(100, Number.parseInt(req.query?.limit || '1000', 10) || 1000));
  try {
    const sql = neon(connection);
    const [summaryRows, datasetRows, marketReadinessRows, marketSnapshotRows] = await Promise.all([
      sql`WITH basketball AS (
        SELECT f.id, f.status, f.home_score, f.away_score, f.scheduled_at
        FROM public.fixtures f
        JOIN public.sports s ON s.id=f.sport_id
        WHERE s.code='basketball' AND f.provider='sportapi'
      ), periods AS (
        SELECT p.fixture_id,
          count(*) FILTER (WHERE p.period_type='quarter' AND p.period_number BETWEEN 1 AND 4 AND p.is_final)::int AS completed_quarters,
          count(*) FILTER (WHERE p.period_type='quarter' AND p.period_number BETWEEN 1 AND 4)::int AS quarter_rows,
          count(*) FILTER (WHERE p.period_type='quarter' AND p.period_number IN (1,2) AND p.is_final)::int AS first_half_quarters,
          count(*) FILTER (WHERE p.period_type='quarter' AND p.period_number IN (3,4) AND p.is_final)::int AS second_half_quarters
        FROM public.fixture_period_scores p
        GROUP BY p.fixture_id
      )
      SELECT
        count(*)::int AS fixtures,
        count(*) FILTER (WHERE status='finished')::int AS finished_fixtures,
        count(*) FILTER (WHERE status='finished' AND home_score IS NOT NULL AND away_score IS NOT NULL)::int AS full_game_targets,
        count(*) FILTER (WHERE status='finished' AND quarter_rows=4 AND completed_quarters=4)::int AS complete_quarter_targets,
        count(*) FILTER (WHERE status='finished' AND first_half_quarters=2)::int AS first_half_targets,
        count(*) FILTER (WHERE status='finished' AND second_half_quarters=2)::int AS second_half_targets,
        max(scheduled_at) FILTER (WHERE status='finished') AS latest_finished_fixture
      FROM basketball b LEFT JOIN periods p ON p.fixture_id=b.id`,
      sql`WITH quarter_scores AS (
        SELECT fixture_id,
          max(home_score) FILTER (WHERE period_number=1 AND period_type='quarter' AND is_final) AS hq1,
          max(away_score) FILTER (WHERE period_number=1 AND period_type='quarter' AND is_final) AS aq1,
          max(home_score) FILTER (WHERE period_number=2 AND period_type='quarter' AND is_final) AS hq2,
          max(away_score) FILTER (WHERE period_number=2 AND period_type='quarter' AND is_final) AS aq2,
          max(home_score) FILTER (WHERE period_number=3 AND period_type='quarter' AND is_final) AS hq3,
          max(away_score) FILTER (WHERE period_number=3 AND period_type='quarter' AND is_final) AS aq3,
          max(home_score) FILTER (WHERE period_number=4 AND period_type='quarter' AND is_final) AS hq4,
          max(away_score) FILTER (WHERE period_number=4 AND period_type='quarter' AND is_final) AS aq4
        FROM public.fixture_period_scores
        GROUP BY fixture_id
      ), completed AS (
        SELECT f.id AS fixture_id, f.scheduled_at, f.home_team_id, f.away_team_id,
          f.home_score, f.away_score, h.name AS home_team, a.name AS away_team,
          c.name AS competition, f.season,
          q.hq1,q.aq1,q.hq2,q.aq2,q.hq3,q.aq3,q.hq4,q.aq4
        FROM public.fixtures f
        JOIN public.sports s ON s.id=f.sport_id
        JOIN public.teams h ON h.id=f.home_team_id
        JOIN public.teams a ON a.id=f.away_team_id
        LEFT JOIN public.competitions c ON c.id=f.competition_id
        LEFT JOIN quarter_scores q ON q.fixture_id=f.id
        WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished'
          AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
      )
      SELECT g.fixture_id, g.scheduled_at, g.competition, g.season, g.home_team, g.away_team,
        g.home_score AS target_home_full_game, g.away_score AS target_away_full_game,
        g.home_score+g.away_score AS target_combined_full_game,
        CASE WHEN g.home_score>g.away_score THEN 'home' WHEN g.home_score<g.away_score THEN 'away' ELSE 'draw' END AS target_moneyline,
        g.hq1 AS target_home_q1,g.aq1 AS target_away_q1,
        g.hq2 AS target_home_q2,g.aq2 AS target_away_q2,
        g.hq3 AS target_home_q3,g.aq3 AS target_away_q3,
        g.hq4 AS target_home_q4,g.aq4 AS target_away_q4,
        CASE WHEN g.hq1 IS NOT NULL AND g.hq2 IS NOT NULL THEN g.hq1+g.hq2 END AS target_home_first_half,
        CASE WHEN g.aq1 IS NOT NULL AND g.aq2 IS NOT NULL THEN g.aq1+g.aq2 END AS target_away_first_half,
        CASE WHEN g.hq3 IS NOT NULL AND g.hq4 IS NOT NULL THEN g.hq3+g.hq4 END AS target_home_second_half,
        CASE WHEN g.aq3 IS NOT NULL AND g.aq4 IS NOT NULL THEN g.aq3+g.aq4 END AS target_away_second_half,
        hf.games AS home_prior_games,hf.avg_for AS home_prior_avg_for,hf.avg_against AS home_prior_avg_against,hf.win_rate AS home_prior_win_rate,
        af.games AS away_prior_games,af.avg_for AS away_prior_avg_for,af.avg_against AS away_prior_avg_against,af.win_rate AS away_prior_win_rate
      FROM completed g
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS games,round(avg(x.points_for),2) AS avg_for,
          round(avg(x.points_against),2) AS avg_against,round(avg(x.won::int),3) AS win_rate
        FROM (
          SELECT CASE WHEN p.home_team_id=g.home_team_id THEN p.home_score ELSE p.away_score END AS points_for,
            CASE WHEN p.home_team_id=g.home_team_id THEN p.away_score ELSE p.home_score END AS points_against,
            CASE WHEN (p.home_team_id=g.home_team_id AND p.home_score>p.away_score) OR (p.away_team_id=g.home_team_id AND p.away_score>p.home_score) THEN true ELSE false END AS won
          FROM public.fixtures p
          WHERE p.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1)
            AND p.provider='sportapi' AND p.status='finished'
            AND p.home_score IS NOT NULL AND p.away_score IS NOT NULL
            AND (p.home_team_id=g.home_team_id OR p.away_team_id=g.home_team_id)
            AND p.scheduled_at<g.scheduled_at
          ORDER BY p.scheduled_at DESC LIMIT 5
        ) x
      ) hf ON true
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS games,round(avg(x.points_for),2) AS avg_for,
          round(avg(x.points_against),2) AS avg_against,round(avg(x.won::int),3) AS win_rate
        FROM (
          SELECT CASE WHEN p.home_team_id=g.away_team_id THEN p.home_score ELSE p.away_score END AS points_for,
            CASE WHEN p.home_team_id=g.away_team_id THEN p.away_score ELSE p.home_score END AS points_against,
            CASE WHEN (p.home_team_id=g.away_team_id AND p.home_score>p.away_score) OR (p.away_team_id=g.away_team_id AND p.away_score>p.home_score) THEN true ELSE false END AS won
          FROM public.fixtures p
          WHERE p.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1)
            AND p.provider='sportapi' AND p.status='finished'
            AND p.home_score IS NOT NULL AND p.away_score IS NOT NULL
            AND (p.home_team_id=g.away_team_id OR p.away_team_id=g.away_team_id)
            AND p.scheduled_at<g.scheduled_at
          ORDER BY p.scheduled_at DESC LIMIT 5
        ) x
      ) af ON true
      ORDER BY g.scheduled_at ASC LIMIT ${limit}`,
      sql`SELECT
        count(*) FILTER (WHERE m.is_active)::int AS active_markets,
        count(DISTINCT m.id) FILTER (WHERE m.is_active AND (m.line IS NOT NULL OR EXISTS (SELECT 1 FROM public.odds_snapshots o WHERE o.market_id=m.id AND o.line IS NOT NULL)))::int AS markets_with_lines,
        (SELECT count(*)::int FROM public.odds_snapshots o JOIN public.fixtures f ON f.id=o.fixture_id WHERE f.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1)) AS odds_snapshots
      FROM public.markets m
      WHERE m.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1)`,
      sql`SELECT o.fixture_id, f.scheduled_at, o.market_id, m.period_scope, m.selection_scope,
        o.selection_key, o.line, o.decimal_odds, o.bookmaker_id, o.captured_at,
        f.home_score AS target_home_full_game, f.away_score AS target_away_full_game,
        CASE WHEN q.hq1 IS NOT NULL AND q.hq2 IS NOT NULL THEN q.hq1+q.hq2 END AS target_home_first_half,
        CASE WHEN q.aq1 IS NOT NULL AND q.aq2 IS NOT NULL THEN q.aq1+q.aq2 END AS target_away_first_half,
        CASE WHEN q.hq3 IS NOT NULL AND q.hq4 IS NOT NULL THEN q.hq3+q.hq4 END AS target_home_second_half,
        CASE WHEN q.aq3 IS NOT NULL AND q.aq4 IS NOT NULL THEN q.aq3+q.aq4 END AS target_away_second_half,
        q.hq1 AS target_home_q1, q.aq1 AS target_away_q1,
        q.hq2 AS target_home_q2, q.aq2 AS target_away_q2,
        q.hq3 AS target_home_q3, q.aq3 AS target_away_q3,
        q.hq4 AS target_home_q4, q.aq4 AS target_away_q4
      FROM public.odds_snapshots o
      JOIN public.markets m ON m.id=o.market_id
      JOIN public.fixtures f ON f.id=o.fixture_id
      LEFT JOIN LATERAL (
        SELECT
          max(home_score) FILTER (WHERE period_type='quarter' AND period_number=1 AND is_final) AS hq1,
          max(away_score) FILTER (WHERE period_type='quarter' AND period_number=1 AND is_final) AS aq1,
          max(home_score) FILTER (WHERE period_type='quarter' AND period_number=2 AND is_final) AS hq2,
          max(away_score) FILTER (WHERE period_type='quarter' AND period_number=2 AND is_final) AS aq2,
          max(home_score) FILTER (WHERE period_type='quarter' AND period_number=3 AND is_final) AS hq3,
          max(away_score) FILTER (WHERE period_type='quarter' AND period_number=3 AND is_final) AS aq3,
          max(home_score) FILTER (WHERE period_type='quarter' AND period_number=4 AND is_final) AS hq4,
          max(away_score) FILTER (WHERE period_type='quarter' AND period_number=4 AND is_final) AS aq4
        FROM public.fixture_period_scores WHERE fixture_id=f.id
      ) q ON true
      WHERE f.sport_id=(SELECT id FROM public.sports WHERE code='basketball' LIMIT 1)
        AND f.provider='sportapi' AND f.status='finished' AND m.market_code='points_over'`
    ]);
    const summary = summaryRows[0] || {};
    const evaluation = trainBasketballModels(datasetRows);
    const backtest = runBasketballBacktest(datasetRows);
    const marketReadiness = marketReadinessRows[0] || { active_markets: 0, markets_with_lines: 0, odds_snapshots: 0 };
    const marketFixtures = [...new Map(marketSnapshotRows.map(row => [String(row.fixture_id), {
      fixture_id: row.fixture_id, scheduled_at: row.scheduled_at,
      target_home_full_game: row.target_home_full_game, target_away_full_game: row.target_away_full_game,
      target_home_first_half: row.target_home_first_half, target_away_first_half: row.target_away_first_half,
      target_home_second_half: row.target_home_second_half, target_away_second_half: row.target_away_second_half,
      target_home_q1: row.target_home_q1, target_away_q1: row.target_away_q1,
      target_home_q2: row.target_home_q2, target_away_q2: row.target_away_q2,
      target_home_q3: row.target_home_q3, target_away_q3: row.target_away_q3,
      target_home_q4: row.target_home_q4, target_away_q4: row.target_away_q4
    }])).values()];
    const marketEvaluation = evaluateBasketballOverMarkets({ fixtures: marketFixtures, snapshots: marketSnapshotRows });
    const governanceReport = buildBasketballGovernanceReport({ backtest, datasetRows, marketReadiness });
    return res.status(200).json({
      ok: true, read_only: true, source: 'sportapi',
      summary: {
        ...summary,
        dataset_rows: datasetRows.length,
        rows_with_three_prior_games: datasetRows.filter(r => Number(r.home_prior_games || 0) >= 3 && Number(r.away_prior_games || 0) >= 3).length,
        rows_with_all_four_quarters: datasetRows.filter(r => [r.target_home_q1,r.target_home_q2,r.target_home_q3,r.target_home_q4,r.target_away_q1,r.target_away_q2,r.target_away_q3,r.target_away_q4].every(v => v !== null)).length
      },
      feature_columns: ['home_prior_games','home_prior_avg_for','home_prior_avg_against','home_prior_win_rate','away_prior_games','away_prior_avg_for','away_prior_avg_against','away_prior_win_rate'],
      target_columns: ['target_moneyline','target_home_full_game','target_away_full_game','target_combined_full_game','target_home_first_half','target_away_first_half','target_home_second_half','target_away_second_half','target_home_q1','target_away_q1','target_home_q2','target_away_q2','target_home_q3','target_away_q3','target_home_q4','target_away_q4'],
      evaluation,
      backtest,
      governance: governanceReport,
      market_readiness: marketReadiness,
      market_evaluation: marketEvaluation,
      rows: datasetRows
    });
  } catch (error) {
    console.error('Edge XI basketball dataset query failed', error);
    return res.status(500).json({ ok: false, error: 'Could not prepare basketball dataset' });
  }
}



async function basketballReadinessDataset(req, res, connection) {
  try {
    const sql = neon(connection);
    const [summaryRows, coverageRows, marketRows] = await Promise.all([
      sql`
        WITH periods AS (
          SELECT fixture_id,
            count(*) FILTER (WHERE period_type='quarter' AND period_number BETWEEN 1 AND 4)::int AS quarter_rows,
            count(*) FILTER (WHERE period_type='quarter' AND period_number BETWEEN 1 AND 4 AND is_final)::int AS completed_quarters
          FROM public.fixture_period_scores GROUP BY fixture_id
        ),
        team_games AS (
          SELECT f.home_team_id AS team_id,f.scheduled_at FROM public.fixtures f
          JOIN public.sports s ON s.id=f.sport_id
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished' AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
          UNION ALL
          SELECT f.away_team_id,f.scheduled_at FROM public.fixtures f
          JOIN public.sports s ON s.id=f.sport_id
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished' AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
        ),
        team_time AS (SELECT team_id,scheduled_at,count(*)::int AS games_at_time FROM team_games GROUP BY team_id,scheduled_at),
        prior AS (
          SELECT team_id,scheduled_at,coalesce(sum(games_at_time) OVER (
            PARTITION BY team_id ORDER BY scheduled_at ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ),0)::int AS prior_games FROM team_time
        ),
        targets AS (
          SELECT f.id,f.competition_id,coalesce(f.season,c.season,'Unknown') AS season,f.scheduled_at,
            p.quarter_rows,p.completed_quarters,coalesce(h.prior_games,0) AS home_prior,coalesce(a.prior_games,0) AS away_prior
          FROM public.fixtures f JOIN public.sports s ON s.id=f.sport_id
          LEFT JOIN public.competitions c ON c.id=f.competition_id
          LEFT JOIN periods p ON p.fixture_id=f.id
          LEFT JOIN prior h ON h.team_id=f.home_team_id AND h.scheduled_at=f.scheduled_at
          LEFT JOIN prior a ON a.team_id=f.away_team_id AND a.scheduled_at=f.scheduled_at
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished'
            AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
        )
        SELECT count(*)::int AS finished_games,
          count(*) FILTER (WHERE quarter_rows=4 AND completed_quarters=4)::int AS complete_quarter_games,
          count(*) FILTER (WHERE home_prior>=3 AND away_prior>=3)::int AS feature_ready_games,
          count(*) FILTER (WHERE quarter_rows IS NULL OR completed_quarters<4)::int AS games_missing_quarter_data,
          count(*) FILTER (WHERE home_prior<3 OR away_prior<3)::int AS games_missing_team_history,
          count(DISTINCT competition_id)::int AS competitions_with_finished_games,
          max(scheduled_at) AS latest_finished
        FROM targets
      `,
      sql`
        WITH periods AS (
          SELECT fixture_id,count(*) FILTER (WHERE period_type='quarter' AND period_number BETWEEN 1 AND 4)::int AS quarter_rows,
            count(*) FILTER (WHERE period_type='quarter' AND period_number BETWEEN 1 AND 4 AND is_final)::int AS completed_quarters
          FROM public.fixture_period_scores GROUP BY fixture_id
        ),
        team_games AS (
          SELECT f.home_team_id AS team_id,f.scheduled_at FROM public.fixtures f JOIN public.sports s ON s.id=f.sport_id
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished' AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
          UNION ALL
          SELECT f.away_team_id,f.scheduled_at FROM public.fixtures f JOIN public.sports s ON s.id=f.sport_id
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished' AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
        ),
        team_time AS (SELECT team_id,scheduled_at,count(*)::int AS games_at_time FROM team_games GROUP BY team_id,scheduled_at),
        prior AS (SELECT team_id,scheduled_at,coalesce(sum(games_at_time) OVER (
          PARTITION BY team_id ORDER BY scheduled_at ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
        ),0)::int AS prior_games FROM team_time),
        targets AS (
          SELECT f.id,f.competition_id,coalesce(f.season,c.season,'Unknown') AS season,f.scheduled_at,p.quarter_rows,p.completed_quarters,
            coalesce(h.prior_games,0) AS home_prior,coalesce(a.prior_games,0) AS away_prior
          FROM public.fixtures f JOIN public.sports s ON s.id=f.sport_id
          LEFT JOIN public.competitions c ON c.id=f.competition_id
          LEFT JOIN periods p ON p.fixture_id=f.id
          LEFT JOIN prior h ON h.team_id=f.home_team_id AND h.scheduled_at=f.scheduled_at
          LEFT JOIN prior a ON a.team_id=f.away_team_id AND a.scheduled_at=f.scheduled_at
          WHERE s.code='basketball' AND f.provider='sportapi' AND f.status='finished' AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
        )
        SELECT c.name AS competition,t.season,count(*)::int AS finished_games,
          count(*) FILTER (WHERE t.quarter_rows=4 AND t.completed_quarters=4)::int AS complete_quarter_games,
          count(*) FILTER (WHERE t.home_prior>=3 AND t.away_prior>=3)::int AS feature_ready_games,
          count(*) FILTER (WHERE t.quarter_rows IS NULL OR t.completed_quarters<4)::int AS games_missing_quarter_data,
          count(*) FILTER (WHERE t.home_prior<3 OR t.away_prior<3)::int AS games_missing_team_history,
          min(t.scheduled_at) AS first_finished,max(t.scheduled_at) AS latest_finished
        FROM targets t LEFT JOIN public.competitions c ON c.id=t.competition_id
        GROUP BY c.name,t.season ORDER BY t.season DESC,c.name
      `,
      sql`
        SELECT m.market_code,m.period_scope,m.selection_scope,count(*)::int AS active_markets,
          count(*) FILTER (WHERE m.line IS NOT NULL)::int AS markets_with_lines,
          count(DISTINCT o.id)::int AS odds_snapshots,
          count(DISTINCT o.id) FILTER (WHERE o.line IS NOT NULL)::int AS odds_with_lines
        FROM public.markets m JOIN public.sports s ON s.id=m.sport_id
        LEFT JOIN public.odds_snapshots o ON o.market_id=m.id
        WHERE s.code='basketball' AND m.is_active=true
        GROUP BY m.market_code,m.period_scope,m.selection_scope
        ORDER BY m.market_code,m.period_scope,m.selection_scope
      `
    ]);
    const markets = marketRows.reduce((a,r) => {
      a.active_markets += Number(r.active_markets||0);
      a.markets_with_lines += Number(r.markets_with_lines||0);
      a.odds_snapshots += Number(r.odds_snapshots||0);
      a.odds_with_lines += Number(r.odds_with_lines||0);
      return a;
    },{active_markets:0,markets_with_lines:0,odds_snapshots:0,odds_with_lines:0});
    const dataQuality = buildBasketballDataQualityReport({ summary: { ...(summaryRows[0] || {}), ...markets }, coverage: coverageRows, markets: marketRows });
    return res.status(200).json({
      ok:true,read_only:true,source:'preview_database',
      summary:{...(summaryRows[0]||{}),...markets},
      data_quality: dataQuality,
      coverage:coverageRows,markets:marketRows,
      rules:{minimum_prior_games_per_team:3,quarter_score_requirement:'Q1-Q4 all present and final',
        history_order:'Only strictly earlier completed fixtures count; same-time fixtures are excluded.',
        provider_requests:0,database_writes:0}
    });
  } catch (error) {
    console.error('Edge XI basketball readiness query failed',error);
    return res.status(500).json({ok:false,error:'Could not load basketball readiness diagnostics'});
  }
}


async function footballModelDataset(req, res, connection) {
  try {
    const sql = neon(connection);
    const rows = await sql`
      WITH finished AS (
        SELECT f.id, f.sport_id, f.competition_id, f.scheduled_at, f.home_team_id, f.away_team_id,
          f.home_score::numeric AS home_score, f.away_score::numeric AS away_score,
          c.name AS competition, c.season
        FROM public.fixtures f
        JOIN public.sports s ON s.id=f.sport_id
        JOIN public.competitions c ON c.id=f.competition_id
        WHERE s.code='football' AND f.status='finished'
          AND f.home_score IS NOT NULL AND f.away_score IS NOT NULL
      ),
      team_events AS (
        SELECT home_team_id AS team_id,scheduled_at,home_score AS goals_for,away_score AS goals_against FROM finished
        UNION ALL
        SELECT away_team_id AS team_id,scheduled_at,away_score AS goals_for,home_score AS goals_against FROM finished
      ),
      team_time AS (
        SELECT team_id,scheduled_at,count(*)::int AS games,
          sum(goals_for)::numeric AS goals_for,sum(goals_against)::numeric AS goals_against
        FROM team_events GROUP BY team_id,scheduled_at
      ),
      team_roll AS (
        SELECT team_id,scheduled_at,
          coalesce(sum(games) OVER w,0)::int AS prior_games,
          sum(goals_for) OVER w / nullif(sum(games) OVER w,0) AS avg_for,
          sum(goals_against) OVER w / nullif(sum(games) OVER w,0) AS avg_against
        FROM team_time
        WINDOW w AS (PARTITION BY team_id ORDER BY scheduled_at ROWS BETWEEN 5 PRECEDING AND 1 PRECEDING)
      ),
      competition_time AS (
        SELECT competition_id,scheduled_at,count(*)::int AS games,
          sum(home_score)::numeric AS home_goals,sum(away_score)::numeric AS away_goals
        FROM finished GROUP BY competition_id,scheduled_at
      ),
      competition_roll AS (
        SELECT competition_id,scheduled_at,
          coalesce(sum(games) OVER w,0)::int AS prior_games,
          sum(home_goals) OVER w / nullif(sum(games) OVER w,0) AS avg_home,
          sum(away_goals) OVER w / nullif(sum(games) OVER w,0) AS avg_away
        FROM competition_time
        WINDOW w AS (PARTITION BY competition_id ORDER BY scheduled_at ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
      )
      SELECT f.id AS fixture_id,f.scheduled_at,f.competition,f.season,
        f.home_score,f.away_score,
        coalesce(hr.prior_games,0)::int AS home_prior_games,
        coalesce(ar.prior_games,0)::int AS away_prior_games,
        coalesce(cr.prior_games,0)::int AS competition_prior_games,
        hr.avg_for AS home_prior_avg_for,hr.avg_against AS home_prior_avg_against,
        ar.avg_for AS away_prior_avg_for,ar.avg_against AS away_prior_avg_against,
        cr.avg_home AS competition_home_avg,cr.avg_away AS competition_away_avg
      FROM finished f
      LEFT JOIN team_roll hr ON hr.team_id=f.home_team_id AND hr.scheduled_at=f.scheduled_at
      LEFT JOIN team_roll ar ON ar.team_id=f.away_team_id AND ar.scheduled_at=f.scheduled_at
      LEFT JOIN competition_roll cr ON cr.competition_id=f.competition_id AND cr.scheduled_at=f.scheduled_at
      ORDER BY f.scheduled_at ASC,f.id ASC
    `;
    const evaluation = runFootballBacktest(rows);
    const sourceRows = await sql`
      SELECT f.provider,count(*)::int AS fixtures,
        count(*) FILTER(WHERE f.home_score IS NOT NULL AND f.away_score IS NOT NULL)::int AS scored_fixtures,
        min(f.scheduled_at) AS first_fixture,max(f.scheduled_at) AS latest_fixture
      FROM public.fixtures f JOIN public.sports s ON s.id=f.sport_id
      WHERE s.code='football' GROUP BY f.provider ORDER BY f.provider
    `;
    return res.status(200).json({
      ok: true, read_only: true, source: 'preview_database',
      summary: {
        finished_fixtures: rows.length,
        eligible_fixtures: evaluation.eligible_rows || 0,
        competitions: new Set(rows.map(row => row.competition)).size,
        providers: sourceRows
      },
      evaluation,
      model: {
        name: 'Edge XI Football Poisson Baseline',
        version: '0.2.0-research',
        features: ['last five completed matches for each team','competition scoring rates before kickoff','shrinkage tuned on an earlier chronological validation slice'],
        targets: ['1X2','Total goals Over 1.5 / 2.5 / 3.5','Home team Over 0.5 / 1.5 / 2.5','Away team Over 0.5 / 1.5 / 2.5','Both teams to score'],
        temporal_rule: 'Only strictly earlier kickoff times contribute to team and competition features.',
        lifecycle: 'research',
        publish_allowed: false
      },
      constraints: {
        database_writes: 0,
        provider_requests: 0,
        odds_used: 0,
        roi_available: false,
        note: 'This is a research backtest, not a betting recommendation or published model.'
      }
    });
  } catch (error) {
    console.error('Edge XI football model evaluation failed', error);
    return res.status(500).json({ ok: false, error: 'Could not run football model evaluation' });
  }
}


async function footballCatalogueDataset(req, res) {
  const key = process.env.SPORTAPI_KEY;
  if (!key) return res.status(503).json({ ok: false, error: 'Football data provider is not configured.' });
  try {
    const response = await fetch('https://sportapi.ai/api/leagues', {
      headers: { 'X-Api-Key': key, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
      return res.status(502).json({
        ok: false,
        error: 'Football competition catalogue request failed.',
        provider_status: response.status,
        read_only: true,
        database_writes: 0
      });
    }
    const payload = await response.json();
    const groups = Array.isArray(payload?.data) ? payload.data : [];
    if (payload?.success === false || !groups.length) {
      return res.status(502).json({
        ok: false,
        error: 'Football provider returned an unexpected catalogue format.',
        read_only: true,
        database_writes: 0
      });
    }
    const competitions = groups.flatMap(group => {
      const country = group.country || group.name || 'International';
      const geo = group.geo || null;
      const entries = Array.isArray(group.leagues) ? group.leagues : [];
      return entries.map(league => ({
        id: String(league.id ?? ''),
        name: String(league.name ?? ''),
        country,
        geo: league.geo || geo,
        domestic: league.domestic ?? null,
        has_standings: league.has_standings ?? null,
        has_fixtures: league.has_fixtures ?? null,
        fixtures_count: Number.isFinite(Number(league.fixtures_count)) ? Number(league.fixtures_count) : null,
        teams_count: Number.isFinite(Number(league.teams_count)) ? Number(league.teams_count) : null
      })).filter(league => league.id && league.name);
    });
    const unique = [...new Map(competitions.map(item => [item.id, item])).values()];
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).json({
      ok: true,
      read_only: true,
      source: 'SportAPI.ai GET /api/leagues',
      provider_requests: 1,
      database_writes: 0,
      countries: groups.length,
      competition_count: unique.length,
      competitions: unique,
      rate_limits: {
        daily_remaining: response.headers.get('x-ratelimit-remaining'),
        monthly_remaining: response.headers.get('x-ratelimit-month-remaining')
      }
    });
  } catch (error) {
    console.error('Edge XI football catalogue request failed', error);
    return res.status(502).json({ ok: false, error: 'Could not load the football competition catalogue.', read_only: true, database_writes: 0 });
  }
}


async function footballOpenDataAudit(req,res) {
  try {
    const result = await auditOpenFootballHistory();
    res.setHeader('Cache-Control','public, s-maxage=86400, stale-while-revalidate=86400');
    return res.status(200).json(result);
  } catch (error) {
    console.error('Edge XI OpenFootball history audit failed',error);
    return res.status(502).json({ok:false,read_only:true,database_writes:0,sportapi_requests:0,error:'Could not audit public-domain football history sources.'});
  }
}
