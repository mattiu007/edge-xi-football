import test from 'node:test';
import assert from 'node:assert/strict';
import { getHfBatchCursorDecision } from '../lib/huggingface-football-import.js';

test('advances the cursor when every candidate fixture is saved', () => {
  assert.deepEqual(getHfBatchCursorDecision({
    cursor: 0, end: 5000, totalRows: 10000,
    candidateFixtures: 120, savedFixtures: 120
  }), {
    blocked: false,
    complete: false,
    unresolvedMappings: 0,
    nextCursor: '5000',
    status: 'running'
  });
});

test('holds the cursor when a fixture cannot join its competition or teams', () => {
  const result = getHfBatchCursorDecision({
    cursor: 5000, end: 10000, totalRows: 20000,
    candidateFixtures: 120, savedFixtures: 118
  });
  assert.equal(result.blocked, true);
  assert.equal(result.complete, false);
  assert.equal(result.unresolvedMappings, 2);
  assert.equal(result.nextCursor, 5000);
  assert.equal(result.status, 'blocked_mapping');
});

test('holds the cursor when source team identities are missing', () => {
  const result = getHfBatchCursorDecision({
    cursor: 2500, end: 5000, totalRows: 10000,
    candidateFixtures: 0, savedFixtures: 0, missingTeamRows: 3
  });
  assert.equal(result.blocked, true);
  assert.equal(result.unresolvedMappings, 3);
  assert.equal(result.nextCursor, 2500);
});

test('marks the import complete only at the end of the source with no mapping gaps', () => {
  const result = getHfBatchCursorDecision({
    cursor: 5000, end: 673966, totalRows: 673966,
    candidateFixtures: 42, savedFixtures: 42
  });
  assert.equal(result.complete, true);
  assert.equal(result.nextCursor, 'COMPLETE');
  assert.equal(result.status, 'success');
});
