import { describe, it, expect } from 'vitest';
import { MERGE_SAFETY_CHECK_NAME } from '../src/index.js';
import {
  failingBaseChecks,
  isFailingCiConclusion,
  isPrGateCheck,
  type BaseCheckRun,
} from '../src/base-health.js';

const failing = (name: string): BaseCheckRun => ({
  name,
  conclusion: 'failure',
  appSlug: 'github-actions',
});

// A stacked PR's base tip is its parent PR's head, which carries the parent's own gate
// verdicts beside its real CI.
describe('PR-level gate verdicts on the base tip', () => {
  const parentHead = ['pr-policy', 'merge-safety', 'Test'].map(failing);

  it.each([
    ['fallback (no required checks readable)', null],
    ['fallback (none declared, as on a feature branch)', []],
    ['required', ['pr-policy', 'merge-safety', 'Test']],
  ])('are ignored by the %s classifier, while real CI still counts', (_, required) => {
    expect(failingBaseChecks(parentHead, required)).toEqual(['Test']);
  });

  it('are matched by exact name, so a real job with a similar name still counts', () => {
    expect(isPrGateCheck(MERGE_SAFETY_CHECK_NAME)).toBe(true);
    expect(isPrGateCheck('pr-policy')).toBe(true);
    const lookalikes = ['merge-safety-tests', 'pr-policy (evaluate)', 'Merge-Safety'];
    expect(failingBaseChecks(lookalikes.map(failing), null)).toEqual(lookalikes);
  });
});

it('does not count action_required as failing: a merge hold is not broken CI', () => {
  expect(isFailingCiConclusion('action_required')).toBe(false);
  const held = { ...failing('some-gate'), conclusion: 'action_required' };
  expect(failingBaseChecks([held], null)).toEqual([]);
  expect(failingBaseChecks([held], ['some-gate'])).toEqual([]);
});
