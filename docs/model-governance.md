# Model Governance Layer

The shared governance helpers live in `lib/model-governance.js`. They are pure decision functions: they do not write to Neon, activate models, generate predictions or publish anything.

## Existing database mapping

The current `public.model_versions` table already provides the durable model identity and lifecycle anchor:

- `sport_id`: resolve through `public.sports.code` and pass as `sport` to the governance helper.
- `model_name` and `version`: immutable model identity.
- `parameters`: feature manifest, market family/codes, target and settlement definitions, evaluation method, lifecycle and point-in-time safety attestations.
- `evaluation_metrics`: sample counts, baseline comparison, calibration evidence and market evaluation evidence.
- `training_window_start`, `training_window_end`, `trained_at`: training provenance.
- `is_active`: operator-selected active flag. It is not proof of approval.

No schema migration is needed for this first implementation. Governance metadata is stored in the existing JSONB fields when a future, explicitly authorised registration workflow is implemented. Existing records without the required evidence are blocked by default.

## Functions

- `assessModelVersion(record)`: validates one model version and fails closed.
- `assessModelRegistry(records)`: assesses a registry and blocks multiple active versions for the same sport/model/market family.
- `canPublishPrediction({ modelVersion, fixture, oddsSnapshot, now })`: final fail-closed check requiring an approved active model, matching sport, future fixture and valid pre-event odds for a supported market.
- `MODEL_GOVERNANCE_STATUSES`: supported derived statuses.

An active database flag cannot override missing evidence. A model is publishable only when its lifecycle is active and every governance check passes.

## Required evidence

- Non-empty feature manifest and version.
- Explicit market codes, target definition and settlement definition.
- Chronological evaluation method with eligible/train/test counts.
- Passed evaluation and demonstrated improvement over a baseline.
- Passed probability calibration with Brier score, log loss and sample count.
- Passed market evaluation using timestamped pre-event odds.
- Point-in-time safety and leakage checks attested.
- Training timestamp, training cutoff, settlement rules version and code revision.

These checks are structural gates, not universal sample-size thresholds. Market-specific minimum samples and acceptance thresholds must be established from the completed datasets and evaluation reports. The helper must not be weakened merely to make a model pass.

## Validation

Run `npm test` to execute the Node.js test suite. Tests cover approval, fail-closed behavior, calibration requirements, duplicate active versions and pre-event odds timing.

## Current boundary

This implementation adds code and tests only. It does not alter the database schema or data, call SportAPI, activate a model, create predictions or change Production. The first integration with a persistent registry should be read-only; model registration and activation require a separately reviewed write workflow.
