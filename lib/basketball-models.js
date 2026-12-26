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
