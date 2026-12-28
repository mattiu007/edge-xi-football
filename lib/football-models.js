const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const round = value => Number(value.toFixed(4));

export function poissonDistribution(lambda, maxGoals = 12) {
  const rate = clamp(Number(lambda), 0.05, 6);
  const probabilities = Array(maxGoals + 1).fill(0);
  probabilities[0] = Math.exp(-rate);
  for (let goals = 1; goals < maxGoals; goals++) {
    probabilities[goals] = probabilities[goals - 1] * rate / goals;
  }
  const known = probabilities.slice(0, maxGoals).reduce((sum, value) => sum + value, 0);
  probabilities[maxGoals] = Math.max(0, 1 - known);
  return probabilities;
}

export function footballScoreProbabilities(homeLambda, awayLambda) {
  const home = poissonDistribution(homeLambda);
  const away = poissonDistribution(awayLambda);
  let homeWin = 0, draw = 0, awayWin = 0, over15 = 0, over25 = 0, over35 = 0, btts = 0;
  const over = (distribution, line) => distribution.slice(Math.floor(line) + 1).reduce((sum, value) => sum + value, 0);
  const totalOver = { 1.5: 0, 2.5: 0, 3.5: 0 };
  for (let h = 0; h < home.length; h++) {
    for (let a = 0; a < away.length; a++) {
      const probability = home[h] * away[a];
      if (h > a) homeWin += probability;
      else if (h === a) draw += probability;
      else awayWin += probability;
      if (h + a > 1) over15 += probability;
      if (h + a > 2) over25 += probability;
      if (h + a > 3) over35 += probability;
      if (h > 0 && a > 0) btts += probability;
    }
  }
  return {
    home_win: homeWin,
    draw,
    away_win: awayWin,
    over_1_5: over15,
    over_2_5: over25,
    over_3_5: over35,
    home_over_0_5: over(home, 0.5),
    home_over_1_5: over(home, 1.5),
    home_over_2_5: over(home, 2.5),
    away_over_0_5: over(away, 0.5),
    away_over_1_5: over(away, 1.5),
    away_over_2_5: over(away, 2.5),
    btts_yes: btts
  };
}

/**
 * Transparent Poisson baseline. Team attack and defensive weakness are
 * calculated from strictly prior completed matches; competition scoring rates
 * are also prior-only. This is a research model, never an auto-publishing path.
 */
export function forecastFootballMatch(row, { shrinkage = 8 } = {}) {
  const required = [
    row?.home_prior_avg_for, row?.home_prior_avg_against,
    row?.away_prior_avg_for, row?.away_prior_avg_against,
    row?.competition_home_avg, row?.competition_away_avg
  ];
  if (!required.every(finite)) return null;
  const leagueTeamAverage = (Number(row.competition_home_avg) + Number(row.competition_away_avg)) / 2;
  if (!(leagueTeamAverage > 0)) return null;
  const priorWeight = games => {
    const count = Math.max(0, Number(games) || 0);
    return count === 0 ? 0 : count / (count + Math.max(0, Number(shrinkage) || 0));
  };
  const homeWeight = priorWeight(row.home_prior_games);
  const awayWeight = priorWeight(row.away_prior_games);
  const homeAttack = 1 + homeWeight * (Number(row.home_prior_avg_for) / leagueTeamAverage - 1);
  const awayAttack = 1 + awayWeight * (Number(row.away_prior_avg_for) / leagueTeamAverage - 1);
  const homeDefenceWeakness = 1 + homeWeight * (Number(row.home_prior_avg_against) / leagueTeamAverage - 1);
  const awayDefenceWeakness = 1 + awayWeight * (Number(row.away_prior_avg_against) / leagueTeamAverage - 1);
  const homeLambda = clamp(
    Number(row.competition_home_avg) * homeAttack * awayDefenceWeakness,
    0.1, 4.5
  );
  const awayLambda = clamp(
    Number(row.competition_away_avg) * awayAttack * homeDefenceWeakness,
    0.1, 4.5
  );
  const baseline = footballScoreProbabilities(row.competition_home_avg, row.competition_away_avg);
  const probabilities = footballScoreProbabilities(homeLambda, awayLambda);
  return {
    expected_home_goals: homeLambda,
    expected_away_goals: awayLambda,
    ...probabilities,
    baseline
  };
}

/**
 * Build leakage-safe match features from completed fixtures.
 * All matches sharing a kickoff timestamp are evaluated before any of them
 * are added to history, so simultaneous fixtures cannot leak into one another.
 * Team form uses the last five prior matches, not the last five timestamp buckets.
 */
export function buildFootballHistoryFeatures(fixtures) {
  const ordered = [...fixtures].sort((a, b) =>
    new Date(a.scheduled_at) - new Date(b.scheduled_at) ||
    Number(a.fixture_id || 0) - Number(b.fixture_id || 0)
  );
  const teamHistory = new Map();
  const competitionHistory = new Map();
  const output = [];
  let cursor = 0;

  while (cursor < ordered.length) {
    const kickoff = new Date(ordered[cursor].scheduled_at).getTime();
    let end = cursor + 1;
    while (end < ordered.length && new Date(ordered[end].scheduled_at).getTime() === kickoff) end++;

    for (let i = cursor; i < end; i++) {
      const row = ordered[i];
      const home = teamHistory.get(String(row.home_team_id)) || [];
      const away = teamHistory.get(String(row.away_team_id)) || [];
      const competitionKey = String(row.competition_key ?? row.competition_id);
      const comp = competitionHistory.get(competitionKey) || { games: 0, home: 0, away: 0 };
      const average = history => ({
        games: history.length,
        avg_for: history.length ? history.reduce((sum, x) => sum + x.for, 0) / history.length : null,
        avg_against: history.length ? history.reduce((sum, x) => sum + x.against, 0) / history.length : null
      });
      const h = average(home), a = average(away);
      output.push({
        ...row,
        home_prior_games: h.games,
        home_prior_avg_for: h.avg_for,
        home_prior_avg_against: h.avg_against,
        away_prior_games: a.games,
        away_prior_avg_for: a.avg_for,
        away_prior_avg_against: a.avg_against,
        competition_prior_games: comp.games,
        competition_home_avg: comp.games ? comp.home / comp.games : null,
        competition_away_avg: comp.games ? comp.away / comp.games : null
      });
    }

    for (let i = cursor; i < end; i++) {
      const row = ordered[i];
      const homeKey = String(row.home_team_id), awayKey = String(row.away_team_id);
      const home = teamHistory.get(homeKey) || [];
      const away = teamHistory.get(awayKey) || [];
      home.push({ for: Number(row.home_score), against: Number(row.away_score) });
      away.push({ for: Number(row.away_score), against: Number(row.home_score) });
      if (home.length > 5) home.shift();
      if (away.length > 5) away.shift();
      teamHistory.set(homeKey, home);
      teamHistory.set(awayKey, away);
      const compKey = String(row.competition_key ?? row.competition_id);
      const comp = competitionHistory.get(compKey) || { games: 0, home: 0, away: 0 };
      comp.games++;
      comp.home += Number(row.home_score);
      comp.away += Number(row.away_score);
      competitionHistory.set(compKey, comp);
    }
    cursor = end;
  }
  return output;
}

function outcome(row) {
  if (Number(row.home_score) > Number(row.away_score)) return 'home_win';
  if (Number(row.home_score) < Number(row.away_score)) return 'away_win';
  return 'draw';
}

function evaluate(rows, options = {}) {
  const labels = ['home_win', 'draw', 'away_win'];
  let correct = 0, modelBrier = 0, baselineBrier = 0, logLoss = 0;
  let overBrier = 0, bttsBrier = 0, homeAbs = 0, awayAbs = 0;
  const marketKeys = ['over_1_5','over_2_5','over_3_5','home_over_0_5','home_over_1_5','home_over_2_5','away_over_0_5','away_over_1_5','away_over_2_5'];
  const marketBrier = Object.fromEntries(marketKeys.map(key => [key, 0]));
  for (const row of rows) {
    const prediction = forecastFootballMatch(row, options);
    if (!prediction) continue;
    const actual = outcome(row);
    const actualGoals = Number(row.home_score) + Number(row.away_score);
    const actualBtts = Number(row.home_score) > 0 && Number(row.away_score) > 0 ? 1 : 0;
    const actualOver = actualGoals > 2.5 ? 1 : 0;
    const actualIndex = labels.indexOf(actual);
    const probabilities = [prediction.home_win, prediction.draw, prediction.away_win];
    const baseline = [prediction.baseline.home_win, prediction.baseline.draw, prediction.baseline.away_win];
    if (labels[probabilities.indexOf(Math.max(...probabilities))] === actual) correct++;
    for (let i = 0; i < 3; i++) {
      modelBrier += (probabilities[i] - (i === actualIndex ? 1 : 0)) ** 2;
      baselineBrier += (baseline[i] - (i === actualIndex ? 1 : 0)) ** 2;
    }
    logLoss -= Math.log(Math.max(1e-12, probabilities[actualIndex]));
    overBrier += (prediction.over_2_5 - actualOver) ** 2;
    bttsBrier += (prediction.btts_yes - actualBtts) ** 2;
    const actualMarkets = {
      over_1_5: actualGoals > 1, over_2_5: actualGoals > 2, over_3_5: actualGoals > 3,
      home_over_0_5: Number(row.home_score) > 0, home_over_1_5: Number(row.home_score) > 1, home_over_2_5: Number(row.home_score) > 2,
      away_over_0_5: Number(row.away_score) > 0, away_over_1_5: Number(row.away_score) > 1, away_over_2_5: Number(row.away_score) > 2
    };
    for (const key of marketKeys) marketBrier[key] += (prediction[key] - Number(actualMarkets[key])) ** 2;
    homeAbs += Math.abs(prediction.expected_home_goals - Number(row.home_score));
    awayAbs += Math.abs(prediction.expected_away_goals - Number(row.away_score));
  }
  const n = rows.length;
  if (!n) return { samples: 0 };
  return {
    samples: n,
    outcome_accuracy: round(correct / n),
    outcome_brier: round(modelBrier / n),
    baseline_outcome_brier: round(baselineBrier / n),
    brier_improvement_pct: round((baselineBrier - modelBrier) / Math.max(1e-12, baselineBrier) * 100),
    outcome_log_loss: round(logLoss / n),
    over_2_5_brier: round(overBrier / n),
    btts_brier: round(bttsBrier / n),
    goal_market_brier: Object.fromEntries(marketKeys.map(key => [key, round(marketBrier[key] / n)])),
    home_goals_mae: round(homeAbs / n),
    away_goals_mae: round(awayAbs / n),
    calibration: buildCalibrationReport(rows, options)
  };
}


/** Reliability diagnostics only. This does not post-hoc calibrate probabilities. */
function buildCalibrationReport(rows, options = {}) {
 const keys=['home_win','draw','away_win','over_1_5','over_2_5','over_3_5','home_over_0_5','home_over_1_5','home_over_2_5','away_over_0_5','away_over_1_5','away_over_2_5','btts_yes'];
 const bins=Object.fromEntries(keys.map(k=>[k,Array.from({length:10},()=>({count:0,predicted:0,observed:0}))]));
 for(const row of rows){
  const p=forecastFootballMatch(row,options);if(!p)continue;
  const result=outcome(row),goals=Number(row.home_score)+Number(row.away_score);
  const actual={home_win:result==='home_win'?1:0,draw:result==='draw'?1:0,away_win:result==='away_win'?1:0,
   over_1_5:goals>1?1:0,over_2_5:goals>2?1:0,over_3_5:goals>3?1:0,
   home_over_0_5:Number(row.home_score)>0?1:0,home_over_1_5:Number(row.home_score)>1?1:0,home_over_2_5:Number(row.home_score)>2?1:0,
   away_over_0_5:Number(row.away_score)>0?1:0,away_over_1_5:Number(row.away_score)>1?1:0,away_over_2_5:Number(row.away_score)>2?1:0,
   btts_yes:Number(row.home_score)>0&&Number(row.away_score)>0?1:0};
  for(const k of keys){const probability=Number(p[k]);if(!Number.isFinite(probability))continue;const b=bins[k][Math.min(9,Math.floor(clamp(probability,0,1)*10))];b.count++;b.predicted+=probability;b.observed+=actual[k];}
 }
 return Object.fromEntries(keys.map(k=>{
  const populated=bins[k].map((b,i)=>{if(!b.count)return null;const mean=b.predicted/b.count,observed=b.observed/b.count;return {lower:i/10,upper:(i+1)/10,samples:b.count,mean_predicted:round(mean),observed_rate:round(observed),absolute_gap:round(Math.abs(mean-observed))};}).filter(Boolean);
  const samples=populated.reduce((s,b)=>s+b.samples,0),ece=samples?populated.reduce((s,b)=>s+b.samples/samples*b.absolute_gap,0):null;
  return [k,{samples,expected_calibration_error:ece===null?null:round(ece),max_calibration_error:populated.length?Math.max(...populated.map(b=>b.absolute_gap)):null,bins:populated}];
 }));
}

export function runFootballBacktest(rows, options = {}) {
  const eligible = [...rows]
    .filter(row =>
      Number(row.home_prior_games) >= 3 &&
      Number(row.away_prior_games) >= 3 &&
      Number(row.competition_prior_games) >= 5 &&
      finite(row.home_score) && finite(row.away_score) &&
      forecastFootballMatch(row) !== null
    )
    .sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at));

  const trainRatio = clamp(Number(options.trainRatio ?? 0.8), 0.5, 0.9);
  const splitAt = Math.floor(eligible.length * trainRatio);
  const train = eligible.slice(0, splitAt);
  const test = eligible.slice(splitAt);
  const minimumTest = Number(options.minimumTest ?? 30);
  if (train.length < 100 || test.length < minimumTest) {
    return {
      status: 'insufficient_data',
      eligible_rows: eligible.length,
      train_rows: train.length,
      test_rows: test.length,
      minimum_train_rows: 100,
      minimum_test_rows: minimumTest,
      message: 'At least 100 earlier eligible fixtures and 30 chronological holdout fixtures are required.'
    };
  }

  // Select shrinkage using only a validation slice inside the earlier history.
  // The final chronological holdout remains untouched until the selected value is fixed.
  const validation = train.slice(Math.floor(train.length * 0.8));
  const shrinkageCandidates = options.shrinkageCandidates ?? [0, 2, 4, 6, 8, 12, 20, 40, 80];
  const tuning = shrinkageCandidates.map(shrinkage => ({
    shrinkage,
    metrics: evaluate(validation, { shrinkage })
  })).filter(item => item.metrics.samples > 0);
  tuning.sort((a, b) => a.metrics.outcome_brier - b.metrics.outcome_brier);
  const selectedShrinkage = tuning[0]?.shrinkage ?? 8;
  const validationMetrics = evaluate(validation, { shrinkage: selectedShrinkage });
  const metrics = evaluate(test, { shrinkage: selectedShrinkage });
  const byCompetition = new Map();
  for (const row of test) {
    const key = row.competition || 'Unknown competition';
    byCompetition.set(key, [...(byCompetition.get(key) || []), row]);
  }
  const competitionResults = [...byCompetition.entries()]
    .map(([competition, fixtures]) => ({
      competition,
      samples: fixtures.length,
      metrics: evaluate(fixtures, { shrinkage: selectedShrinkage })
    }))
    .sort((a, b) => b.samples - a.samples);

  return {
    status: 'evaluated',
    method: 'chronological_holdout',
    eligible_rows: eligible.length,
    train_rows: train.length,
    validation_rows: validation.length,
    selected_shrinkage: selectedShrinkage,
    validation_metrics: validationMetrics,
    test_rows: test.length,
    test_start: test[0]?.scheduled_at ?? null,
    test_end: test.at(-1)?.scheduled_at ?? null,
    metrics,
    by_competition: competitionResults,
    markets: {
      evaluated_probabilities: ['1X2', 'Total goals Over 1.5 / 2.5 / 3.5', 'Home team Over 0.5 / 1.5 / 2.5', 'Away team Over 0.5 / 1.5 / 2.5', 'Both teams to score'],
      odds_snapshots: 0,
      roi_available: false,
      note: 'No ROI or betting edge is claimed without timestamped pre-match odds.'
    },
    governance: {
      lifecycle: 'research',
      publish_allowed: false,
      database_writes: 0,
      predictions_published: 0,
      note: 'Research-only baseline. Calibration, independent validation and governance approval are still required.'
    }
  };
}
