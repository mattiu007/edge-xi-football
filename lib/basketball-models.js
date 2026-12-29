const FEATURES = [
  'bias',
  'home_prior_avg_for',
  'home_prior_avg_against',
  'home_prior_win_rate',
  'away_prior_avg_for',
  'away_prior_avg_against',
  'away_prior_win_rate',
  'home_offense_vs_away_defense',
  'away_offense_vs_home_defense'
];

const asNumber = value => Number.isFinite(Number(value)) ? Number(value) : 0;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function vector(row) {
  const homeFor = asNumber(row.home_prior_avg_for);
  const homeAgainst = asNumber(row.home_prior_avg_against);
  const awayFor = asNumber(row.away_prior_avg_for);
  const awayAgainst = asNumber(row.away_prior_avg_against);
  return [
    1,
    homeFor,
    homeAgainst,
    asNumber(row.home_prior_win_rate),
    awayFor,
    awayAgainst,
    asNumber(row.away_prior_win_rate),
    homeFor - awayAgainst,
    awayFor - homeAgainst
  ];
}

function standardize(trainRows, rows) {
  const rawTrain = trainRows.map(vector);
  const rawRows = rows.map(vector);
  const means = rawTrain[0].map((_, j) => j === 0 ? 0 : rawTrain.reduce((sum, x) => sum + x[j], 0) / rawTrain.length);
  const scales = means.map((mean, j) => {
    if (j === 0) return 1;
    const variance = rawTrain.reduce((sum, x) => sum + (x[j] - mean) ** 2, 0) / Math.max(1, rawTrain.length);
    return Math.sqrt(variance) || 1;
  });
  const apply = x => x.map((v, j) => j === 0 ? 1 : (v - means[j]) / scales[j]);
  return { train: rawTrain.map(apply), rows: rawRows.map(apply), means, scales };
}

function sigmoid(value) {
  if (value < -35) return 0;
  if (value > 35) return 1;
  return 1 / (1 + Math.exp(-value));
}

function fitLogistic(x, y, { learningRate = 0.025, iterations = 1800, l2 = 0.02 } = {}) {
  const weights = Array(x[0].length).fill(0);
  for (let step = 0; step < iterations; step++) {
    const gradient = Array(weights.length).fill(0);
    for (let i = 0; i < x.length; i++) {
      const error = sigmoid(x[i].reduce((sum, value, j) => sum + value * weights[j], 0)) - y[i];
      for (let j = 0; j < weights.length; j++) gradient[j] += error * x[i][j];
    }
    for (let j = 0; j < weights.length; j++) {
      const penalty = j === 0 ? 0 : l2 * weights[j];
      weights[j] -= learningRate * (gradient[j] / x.length + penalty);
    }
  }
  return weights;
}

function fitRidge(x, y, { learningRate = 0.008, iterations = 2200, l2 = 0.08 } = {}) {
  const weights = Array(x[0].length).fill(0);
  for (let step = 0; step < iterations; step++) {
    const gradient = Array(weights.length).fill(0);
    for (let i = 0; i < x.length; i++) {
      const error = x[i].reduce((sum, value, j) => sum + value * weights[j], 0) - y[i];
      for (let j = 0; j < weights.length; j++) gradient[j] += error * x[i][j];
    }
    for (let j = 0; j < weights.length; j++) {
      const penalty = j === 0 ? 0 : l2 * weights[j];
      weights[j] -= learningRate * (gradient[j] / x.length + penalty);
    }
  }
  return weights;
}

function predict(x, weights) {
  return x.map(row => row.reduce((sum, value, j) => sum + value * weights[j], 0));
}

function metrics(actual, predicted, binary = false) {
  if (!actual.length) return { samples: 0 };
  const errors = actual.map((value, i) => predicted[i] - value);
  const mae = errors.reduce((sum, value) => sum + Math.abs(value), 0) / errors.length;
  const rmse = Math.sqrt(errors.reduce((sum, value) => sum + value * value, 0) / errors.length);
  if (!binary) return { samples: actual.length, mae: Number(mae.toFixed(3)), rmse: Number(rmse.toFixed(3)) };
  const accuracy = actual.reduce((sum, value, i) => sum + ((predicted[i] >= 0.5) === (value === 1) ? 1 : 0), 0) / actual.length;
  const brier = errors.reduce((sum, value) => sum + value * value, 0) / errors.length;
  return { samples: actual.length, accuracy: Number(accuracy.toFixed(4)), brier: Number(brier.toFixed(4)) };
}

function chronologicalSplit(rows, ratio = 0.8) {
  const sorted = [...rows].sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at));
  const splitAt = Math.floor(sorted.length * ratio);
  return { train: sorted.slice(0, splitAt), test: sorted.slice(splitAt) };
}

/**
 * Train-only utility. It never writes to the database or publishes predictions.
 * Call only with chronologically ordered, pre-match feature rows.
 */
export function trainBasketballModels(rows, options = {}) {
  const eligible = rows.filter(row =>
    Number(row.home_prior_games) >= 3 &&
    Number(row.away_prior_games) >= 3 &&
    row.target_home_full_game != null &&
    row.target_away_full_game != null &&
    row.target_moneyline !== 'draw'
  );
  const { train, test } = chronologicalSplit(eligible, options.trainRatio ?? 0.8);
  const minimumTrain = options.minimumTrain ?? 30;
  const minimumTest = options.minimumTest ?? 8;
  if (train.length < minimumTrain || test.length < minimumTest) {
    return {
      status: 'insufficient_data',
      eligible_rows: eligible.length,
      train_rows: train.length,
      test_rows: test.length,
      minimum_train_rows: minimumTrain,
      minimum_test_rows: minimumTest,
      message: 'More completed historical games are required before model evaluation.'
    };
  }

  const moneylineTrain = train.filter(row => row.target_moneyline === 'home' || row.target_moneyline === 'away');
  const moneylineTest = test.filter(row => row.target_moneyline === 'home' || row.target_moneyline === 'away');
  const moneylineScale = standardize(moneylineTrain, moneylineTest);
  const moneylineY = moneylineTrain.map(row => row.target_moneyline === 'home' ? 1 : 0);
  const moneylineWeights = fitLogistic(moneylineScale.train, moneylineY);
  const moneylineProbabilities = predict(moneylineScale.rows, moneylineWeights).map(sigmoid);
  const moneylineActual = moneylineTest.map(row => row.target_moneyline === 'home' ? 1 : 0);

  const homeScale = standardize(train, test);
  const homeWeights = fitRidge(homeScale.train, train.map(row => asNumber(row.target_home_full_game)));
  const awayWeights = fitRidge(homeScale.train, train.map(row => asNumber(row.target_away_full_game)));
  const homePredictions = predict(homeScale.rows, homeWeights);
  const awayPredictions = predict(homeScale.rows, awayWeights);

  const periodTargets = {};
  const periods = [
    { key: 'first_half', home: 'target_home_first_half', away: 'target_away_first_half' },
    { key: 'second_half', home: 'target_home_second_half', away: 'target_away_second_half' },
    ...[1,2,3,4].map(q => ({ key: `q${q}`, home: `target_home_q${q}`, away: `target_away_q${q}` }))
  ];
  for (const period of periods) {
    const periodTrain = train.filter(row => row[period.home] != null && row[period.away] != null);
    const periodTest = test.filter(row => row[period.home] != null && row[period.away] != null);
    if (periodTrain.length < minimumTrain || periodTest.length < minimumTest) {
      periodTargets[period.key] = { status: 'insufficient_data', train_rows: periodTrain.length, test_rows: periodTest.length };
      continue;
    }
    const scaled = standardize(periodTrain, periodTest);
    const homeModel = fitRidge(scaled.train, periodTrain.map(row => asNumber(row[period.home])));
    const awayModel = fitRidge(scaled.train, periodTrain.map(row => asNumber(row[period.away])));
    periodTargets[period.key] = {
      status: 'evaluated',
      home: metrics(periodTest.map(row => asNumber(row[period.home])), predict(scaled.rows, homeModel)),
      away: metrics(periodTest.map(row => asNumber(row[period.away])), predict(scaled.rows, awayModel))
    };
  }

  return {
    status: 'evaluated',
    eligible_rows: eligible.length,
    train_rows: train.length,
    test_rows: test.length,
    moneyline: metrics(moneylineActual, moneylineProbabilities, true),
    full_game_points: {
      home: metrics(test.map(row => asNumber(row.target_home_full_game)), homePredictions),
      away: metrics(test.map(row => asNumber(row.target_away_full_game)), awayPredictions)
    },
    periods: periodTargets,
    feature_columns: FEATURES,
    note: 'Chronological holdout evaluation only. No model is saved and no prediction is published.'
  };
}

/** Convert a regression estimate and training residuals into an empirical over probability. */
export function estimateOverProbability(predictedPoints, line, residuals = []) {
  if (!Number.isFinite(Number(line)) || !residuals.length) return null;
  const hits = residuals.filter(error => Number(predictedPoints) + error > Number(line)).length;
  return clamp(hits / residuals.length, 0, 1);
}


const BACKTEST_TARGETS = [
  { period: 'full_game', home: 'target_home_full_game', away: 'target_away_full_game', combined: 'target_combined_full_game' },
  { period: 'first_half', home: 'target_home_first_half', away: 'target_away_first_half' },
  { period: 'second_half', home: 'target_home_second_half', away: 'target_away_second_half' },
  ...[1, 2, 3, 4].map(q => ({ period: `q${q}`, home: `target_home_q${q}`, away: `target_away_q${q}` }))
];

function targetValue(row, target, selection) {
  if (selection === 'home') return row[target.home] == null ? null : asNumber(row[target.home]);
  if (selection === 'away') return row[target.away] == null ? null : asNumber(row[target.away]);
  if (target.combined && row[target.combined] != null) return asNumber(row[target.combined]);
  const home = row[target.home], away = row[target.away];
  return home == null || away == null ? null : asNumber(home) + asNumber(away);
}

function scoreMetrics(actual, predicted, baseline) {
  if (!actual.length) return { samples: 0 };
  const errors = actual.map((v, i) => predicted[i] - v);
  const baselineErrors = actual.map((v, i) => baseline[i] - v);
  const mae = errors.reduce((s, v) => s + Math.abs(v), 0) / errors.length;
  const rmse = Math.sqrt(errors.reduce((s, v) => s + v * v, 0) / errors.length);
  const baselineMae = baselineErrors.reduce((s, v) => s + Math.abs(v), 0) / errors.length;
  return {
    samples: actual.length,
    mae: Number(mae.toFixed(3)),
    rmse: Number(rmse.toFixed(3)),
    baseline_mae: Number(baselineMae.toFixed(3)),
    improvement_vs_baseline_pct: baselineMae > 0 ? Number(((baselineMae - mae) / baselineMae * 100).toFixed(2)) : null
  };
}

/**
 * Expanding-window, chronological backtest. Each test batch is predicted only
 * by models fitted on earlier fixtures. It evaluates score forecasts and
 * moneyline classification; it never writes predictions or settles markets.
 */
export function runBasketballBacktest(rows, options = {}) {
  const minimumTrain = options.minimumTrain ?? 30;
  const batchSize = options.batchSize ?? 10;
  const eligible = [...rows]
    .filter(row => Number(row.home_prior_games) >= 3 && Number(row.away_prior_games) >= 3)
    .sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at));
  if (eligible.length <= minimumTrain) {
    return {
      status: 'insufficient_data',
      eligible_rows: eligible.length,
      minimum_train_rows: minimumTrain,
      test_rows: 0,
      batch_size: batchSize,
      message: 'More completed historical games are required before chronological backtesting.'
    };
  }

  const collected = {};
  for (const target of BACKTEST_TARGETS) {
    for (const selection of ['home', 'away', 'combined']) {
      collected[`${target.period}:${selection}`] = { actual: [], predicted: [], baseline: [] };
    }
  }
  const moneylineActual = [], moneylineProbabilities = [], moneylineBaseline = [], moneylineBaselineProbabilities = [];
  let batches = 0;

  for (let start = minimumTrain; start < eligible.length; start += batchSize) {
    const trainRows = eligible.slice(0, start);
    const testRows = eligible.slice(start, Math.min(start + batchSize, eligible.length));
    if (!testRows.length) continue;
    batches++;

    for (const target of BACKTEST_TARGETS) {
      for (const selection of ['home', 'away', 'combined']) {
        const key = `${target.period}:${selection}`;
        const train = trainRows.map(row => ({ row, value: targetValue(row, target, selection) })).filter(x => x.value != null);
        const test = testRows.map(row => ({ row, value: targetValue(row, target, selection) })).filter(x => x.value != null);
        if (train.length < minimumTrain || !test.length) continue;
        const scaled = standardize(train.map(x => x.row), test.map(x => x.row));
        const weights = fitRidge(scaled.train, train.map(x => x.value));
        const forecasts = predict(scaled.rows, weights);
        const baselineValue = train.reduce((sum, x) => sum + x.value, 0) / train.length;
        const bucket = collected[key];
        bucket.actual.push(...test.map(x => x.value));
        bucket.predicted.push(...forecasts);
        bucket.baseline.push(...test.map(() => baselineValue));
      }
    }

    const mlTrain = trainRows.filter(row => row.target_moneyline === 'home' || row.target_moneyline === 'away');
    const mlTest = testRows.filter(row => row.target_moneyline === 'home' || row.target_moneyline === 'away');
    if (mlTrain.length >= minimumTrain && mlTest.length) {
      const scaled = standardize(mlTrain, mlTest);
      const weights = fitLogistic(scaled.train, mlTrain.map(row => row.target_moneyline === 'home' ? 1 : 0));
      const probabilities = predict(scaled.rows, weights).map(sigmoid);
      const homeCount = mlTrain.filter(row => row.target_moneyline === 'home').length;
      const majority = homeCount >= mlTrain.length / 2 ? 1 : 0;
      const baselineProbability = (homeCount + 1) / (mlTrain.length + 2);
      moneylineActual.push(...mlTest.map(row => row.target_moneyline === 'home' ? 1 : 0));
      moneylineProbabilities.push(...probabilities);
      moneylineBaseline.push(...mlTest.map(() => majority));
      moneylineBaselineProbabilities.push(...mlTest.map(() => baselineProbability));
    }
  }

  const scoreResults = {};
  for (const [key, bucket] of Object.entries(collected)) {
    const [period, selection] = key.split(':');
    scoreResults[key] = { period, selection, ...scoreMetrics(bucket.actual, bucket.predicted, bucket.baseline) };
  }
  let moneyline = { samples: 0 };
  if (moneylineActual.length) {
    const accuracy = moneylineActual.reduce((sum, value, i) => sum + ((moneylineProbabilities[i] >= 0.5) === (value === 1) ? 1 : 0), 0) / moneylineActual.length;
    const brier = moneylineActual.reduce((sum, value, i) => sum + (moneylineProbabilities[i] - value) ** 2, 0) / moneylineActual.length;
    const logLoss = moneylineActual.reduce((sum, value, i) => {
      const probability = clamp(moneylineProbabilities[i], 1e-15, 1 - 1e-15);
      return sum - (value * Math.log(probability) + (1 - value) * Math.log(1 - probability));
    }, 0) / moneylineActual.length;
    const baselineBrier = moneylineActual.reduce((sum, value, i) => sum + (moneylineBaselineProbabilities[i] - value) ** 2, 0) / moneylineActual.length;
    const baselineLogLoss = moneylineActual.reduce((sum, value, i) => {
      const probability = clamp(moneylineBaselineProbabilities[i], 1e-15, 1 - 1e-15);
      return sum - (value * Math.log(probability) + (1 - value) * Math.log(1 - probability));
    }, 0) / moneylineActual.length;
    const baselineAccuracy = moneylineActual.reduce((sum, value, i) => sum + (moneylineBaseline[i] === value ? 1 : 0), 0) / moneylineActual.length;
    moneyline = {
      samples: moneylineActual.length,
      accuracy: Number(accuracy.toFixed(4)),
      brier: Number(brier.toFixed(4)),
      log_loss: Number(logLoss.toFixed(4)),
      baseline_accuracy: Number(baselineAccuracy.toFixed(4)),
      baseline_brier: Number(baselineBrier.toFixed(4)),
      baseline_log_loss: Number(baselineLogLoss.toFixed(4)),
      calibration_improved_vs_baseline: brier < baselineBrier && logLoss < baselineLogLoss
    };
  }

  const evaluatedMarkets = Object.values(scoreResults).filter(result => result.samples > 0).length;
  return {
    status: evaluatedMarkets || moneyline.samples ? 'evaluated' : 'insufficient_data',
    method: 'expanding_window_chronological',
    eligible_rows: eligible.length,
    initial_training_rows: minimumTrain,
    test_rows: eligible.length - minimumTrain,
    batches,
    batch_size: batchSize,
    feature_columns: FEATURES,
    moneyline,
    score_forecasts: scoreResults,
    note: 'Every test batch is forecast using earlier fixtures only. Score metrics are not betting hit rates. No market lines or odds were available, so over probabilities, ROI and settlement are not calculated.'
  };
}
