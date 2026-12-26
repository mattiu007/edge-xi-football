const VALID_SPORTS = new Set(['football', 'basketball']);
const VALID_LIFECYCLES = new Set(['research', 'candidate', 'active', 'retired']);
const REQUIRED_MARKET_METADATA = ['market_codes', 'target_definition', 'settlement_definition'];

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finitePositive = value => Number.isFinite(Number(value)) && Number(value) > 0;
const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;

function uniqueStrings(value) {
  return Array.isArray(value) &&
    value.length > 0 &&
    value.every(nonEmpty) &&
    new Set(value).size === value.length;
}

function metricNumber(metrics, key) {
  return Number.isFinite(Number(metrics?.[key])) ? Number(metrics[key]) : null;
}

/**
 * Validate a model-version record against the Edge XI governance contract.
 * This function is pure: it does not persist, activate, deactivate or publish.
 *
 * Expected mapping to the existing model_versions table:
 * - parameters: governance metadata and feature manifest
 * - evaluation_metrics: chronological evaluation and calibration evidence
 * - is_active: operator-selected active flag, never sufficient by itself to publish
 */
export function assessModelVersion(record) {
  const errors = [];
  const warnings = [];
  if (!isObject(record)) {
    return {
      status: 'blocked',
      publish_allowed: false,
      errors: ['Model version record is missing or invalid.'],
      warnings: []
    };
  }

  const sport = String(record.sport ?? record.sport_code ?? '').toLowerCase();
  const metadata = isObject(record.parameters) ? record.parameters : {};
  const metrics = isObject(record.evaluation_metrics) ? record.evaluation_metrics : {};
  const lifecycle = String(metadata.lifecycle ?? 'research').toLowerCase();

  if (!VALID_SPORTS.has(sport)) errors.push('Sport must be football or basketball.');
  if (!nonEmpty(record.model_name)) errors.push('Model name is required.');
  if (!nonEmpty(record.version)) errors.push('Immutable model version is required.');
  if (!VALID_LIFECYCLES.has(lifecycle)) errors.push('Lifecycle must be research, candidate, active or retired.');

  if (!nonEmpty(metadata.feature_manifest_version)) errors.push('Feature manifest version is missing.');
  if (!uniqueStrings(metadata.feature_columns)) errors.push('Feature columns must be a non-empty, unique string list.');
  for (const key of REQUIRED_MARKET_METADATA) {
    if (key === 'market_codes' ? !uniqueStrings(metadata[key]) : !nonEmpty(metadata[key])) {
      errors.push(key + ' is missing or invalid.');
    }
  }
  if (!nonEmpty(metadata.evaluation_method)) errors.push('Evaluation method is missing.');
  if (metadata.evaluation_method && !['expanding_window_chronological', 'rolling_origin', 'chronological_holdout'].includes(metadata.evaluation_method)) {
    errors.push('Evaluation method must be chronological.');
  }

  const trainRows = metricNumber(metrics, 'train_rows');
  const testRows = metricNumber(metrics, 'test_rows');
  const eligibleRows = metricNumber(metrics, 'eligible_rows');
  if (trainRows === null || testRows === null || eligibleRows === null) {
    errors.push('Eligible, training and test sample counts are required.');
  } else if (trainRows < 1 || testRows < 1 || eligibleRows < trainRows + testRows) {
    errors.push('Training and test sample counts are inconsistent.');
  }
  if (!nonEmpty(metrics.evaluation_status) || metrics.evaluation_status !== 'passed') {
    errors.push('Evaluation has not passed.');
  }
  if (metrics.baseline_improved !== true) errors.push('Model has not demonstrated improvement over its baseline.');

  const trainedAt = record.trained_at ?? metadata.trained_at;
  if (!trainedAt || !Number.isFinite(Date.parse(trainedAt))) errors.push('Training timestamp is missing or invalid.');
  const cutoff = metadata.training_cutoff ?? record.training_window_end;
  if (!cutoff || !Number.isFinite(Date.parse(cutoff))) errors.push('Training cutoff is missing or invalid.');

  const calibration = metrics.calibration;
  if (!isObject(calibration) || calibration.status !== 'passed' ||
      !finitePositive(calibration.samples) ||
      !Number.isFinite(Number(calibration.brier_score)) ||
      !Number.isFinite(Number(calibration.log_loss))) {
    errors.push('Probability calibration evidence is missing or has not passed.');
  }
  if (metrics.odds_evaluation_required !== false && metrics.market_evaluation?.status !== 'passed') {
    errors.push('Market evaluation using timestamped pre-event odds has not passed.');
  }
  if (metadata.point_in_time_safe !== true) errors.push('Point-in-time feature safety has not been attested.');
  if (metadata.leakage_checks_passed !== true) errors.push('Temporal leakage checks have not passed.');
  if (metadata.settlement_rules_version == null || !nonEmpty(String(metadata.settlement_rules_version))) {
    errors.push('Settlement rules version is missing.');
  }
  if (metadata.code_revision && !/^[a-f0-9]{7,40}$/i.test(metadata.code_revision)) {
    errors.push('Code revision must be a Git commit SHA.');
  }
  if (!record.is_active && lifecycle === 'active') warnings.push('Lifecycle says active but the database active flag is false.');
  if (record.is_active && lifecycle !== 'active') warnings.push('Database active flag is set while lifecycle metadata is not active.');

  const activeFlag = record.is_active === true;
  const status = errors.length
    ? (activeFlag ? 'active_but_blocked' : 'blocked')
    : (activeFlag && lifecycle === 'active' ? 'approved_active' : lifecycle === 'retired' ? 'retired' : 'eligible_for_review');

  return {
    status,
    publish_allowed: status === 'approved_active',
    sport,
    model_name: record.model_name ?? null,
    version: record.version ?? null,
    errors,
    warnings
  };
}

/**
 * Assess a collection without changing its records. Duplicate active versions
 * for the same sport/model/market family are surfaced as a governance error.
 */
export function assessModelRegistry(records = []) {
  const assessments = records.map(assessModelVersion);
  const activeGroups = new Map();

  assessments.forEach((assessment, index) => {
    if (!records[index]?.is_active) return;
    const metadata = isObject(records[index]?.parameters) ? records[index].parameters : {};
    const key = [assessment.sport, assessment.model_name, metadata.market_family ?? 'unspecified'].join(':');
    activeGroups.set(key, [...(activeGroups.get(key) ?? []), index]);
  });

  for (const indices of activeGroups.values()) {
    if (indices.length < 2) continue;
    for (const index of indices) {
      assessments[index] = {
        ...assessments[index],
        status: 'active_conflict',
        publish_allowed: false,
        errors: [...assessments[index].errors, 'More than one active version exists for this sport/model/market family.']
      };
    }
  }

  return {
    total: assessments.length,
    publishable: assessments.filter(item => item.publish_allowed).length,
    blocked: assessments.filter(item => item.status.includes('blocked') || item.status === 'active_conflict').length,
    models: assessments
  };
}

/**
 * Final publication check. Call immediately before publication and fail closed.
 * This is a decision helper only; it does not create or publish a prediction.
 */
export function canPublishPrediction({ modelVersion, fixture, oddsSnapshot, now = new Date() }) {
  const governance = assessModelVersion(modelVersion);
  const errors = [...governance.errors];

  if (!governance.publish_allowed) errors.push('Model version is not approved and active.');
  if (!isObject(fixture)) errors.push('Fixture context is missing.');
  else {
    const start = Date.parse(fixture.scheduled_at);
    if (!Number.isFinite(start) || start <= now.getTime()) errors.push('Fixture must have a valid future start time.');
    if (!nonEmpty(String(fixture.home_team_id ?? '')) || !nonEmpty(String(fixture.away_team_id ?? ''))) {
      errors.push('Both fixture team identities are required.');
    }
    if (fixture.sport && String(fixture.sport).toLowerCase() !== governance.sport) {
      errors.push('Fixture sport does not match the model sport.');
    }
  }

  const oddsTime = Date.parse(oddsSnapshot?.captured_at);
  if (!isObject(oddsSnapshot) || !Number.isFinite(oddsTime) || oddsTime >= Date.parse(fixture?.scheduled_at)) {
    errors.push('A valid odds snapshot captured before the fixture is required.');
  }
  if (!finitePositive(oddsSnapshot?.decimal_odds)) errors.push('Valid decimal odds are required.');
  if (oddsSnapshot?.is_suspended === true) errors.push('Suspended odds cannot be used.');
  if (!nonEmpty(oddsSnapshot?.market_code)) errors.push('Odds market code is missing.');
  if (oddsSnapshot?.market_code && !modelVersion?.parameters?.market_codes?.includes(oddsSnapshot.market_code)) {
    errors.push('Odds market is not supported by this model version.');
  }

  return { allowed: errors.length === 0, errors };
}

export const MODEL_GOVERNANCE_STATUSES = Object.freeze([
  'blocked',
  'active_but_blocked',
  'active_conflict',
  'eligible_for_review',
  'approved_active',
  'retired'
]);
