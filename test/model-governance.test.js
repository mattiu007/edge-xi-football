import test from 'node:test';
import assert from 'node:assert/strict';
import { assessModelVersion, assessModelRegistry, canPublishPrediction } from '../lib/model-governance.js';

const validModel = () => ({
  sport: 'basketball',
  model_name: 'points-over',
  version: '1.0.0',
  is_active: true,
  trained_at: '2026-12-20T10:00:00.000Z',
  training_window_end: '2026-12-19',
  parameters: {
    lifecycle: 'active',
    market_family: 'points_over',
    market_codes: ['points_over'],
    feature_manifest_version: '1',
    feature_columns: ['home_form', 'away_form'],
    target_definition: 'Regulation points by selected period',
    settlement_definition: 'Official final period score',
    evaluation_method: 'expanding_window_chronological',
    training_cutoff: '2026-12-19',
    point_in_time_safe: true,
    leakage_checks_passed: true,
    settlement_rules_version: '1',
    code_revision: 'abcdef1234567'
  },
  evaluation_metrics: {
    evaluation_status: 'passed',
    eligible_rows: 200,
    train_rows: 160,
    test_rows: 40,
    baseline_improved: true,
    calibration: { status: 'passed', samples: 40, brier_score: 0.18, log_loss: 0.52 }
  }
});

test('valid active model passes governance', () => {
  const result = assessModelVersion(validModel());
  assert.equal(result.status, 'approved_active');
  assert.equal(result.publish_allowed, true);
  assert.deepEqual(result.errors, []);
});

test('active flag cannot bypass failed evaluation', () => {
  const model = validModel();
  model.evaluation_metrics.evaluation_status = 'insufficient_data';
  const result = assessModelVersion(model);
  assert.equal(result.status, 'active_but_blocked');
  assert.equal(result.publish_allowed, false);
  assert.ok(result.errors.some(error => error.includes('Evaluation has not passed')));
});

test('missing calibration blocks model', () => {
  const model = validModel();
  delete model.evaluation_metrics.calibration;
  assert.equal(assessModelVersion(model).publish_allowed, false);
});

test('duplicate active versions in one market family conflict', () => {
  const first = validModel();
  const second = validModel();
  second.version = '1.0.1';
  const result = assessModelRegistry([first, second]);
  assert.equal(result.publishable, 0);
  assert.ok(result.models.every(model => model.status === 'active_conflict'));
});

test('publication requires a future fixture and a valid model probability, not bookmaker odds', () => {
  const model = validModel();
  const fixture = {
    sport: 'basketball',
    home_team_id: 10,
    away_team_id: 20,
    scheduled_at: '2027-01-01T18:00:00.000Z'
  };
  const prediction = { market_code: 'points_over', probability: 0.62 };
  assert.equal(canPublishPrediction({
    modelVersion: model,
    fixture,
    prediction,
    now: new Date('2026-12-26T12:00:00.000Z')
  }).allowed, true);
  assert.equal(canPublishPrediction({
    modelVersion: model,
    fixture,
    prediction: { market_code: 'points_over', probability: 1.2 },
    now: new Date('2026-12-26T12:00:00.000Z')
  }).allowed, false);
  assert.equal(canPublishPrediction({
    modelVersion: model,
    fixture: { ...fixture, scheduled_at: '2026-12-25T18:00:00.000Z' },
    prediction,
    now: new Date('2026-12-26T12:00:00.000Z')
  }).allowed, false);
});
