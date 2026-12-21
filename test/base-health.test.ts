import { describe, it, expect } from 'vitest';
import { failingBaseChecks, MERGE_SAFETY_CHECK_NAME } from '../src/index.js';
import { isFailingCiConclusion, isPrGateCheck, type BaseCheckRun } from '../src/merge-safety.js';

const run = (
  name: string,
  conclusion: string | null,
  appSlug = 'github-actions',
): BaseCheckRun => ({
  name,
  conclusion,
  appSlug,
});

describe('failingBaseChecks', () => {
  it('counts a failing required check', () => {
    expect(
      failingBaseChecks([run('Test', 'failure'), run('Lint', 'success')], ['Test', 'Lint']),
    ).toEqual(['Test']);
  });

  it("ignores a failing check that isn't required", () => {
    expect(failingBaseChecks([run('Docs', 'failure')], ['Test'])).toEqual([]);
  });

  it('treats a required check still running as not failing', () => {
    expect(failingBaseChecks([run('Test', null)], ['Test'])).toEqual([]);
  });

  it('is the same set before and after a required check turns green, so a verdict keyed on it holds', () => {
    const before = failingBaseChecks([run('Test', null)], ['Test']);
    const after = failingBaseChecks([run('Test', 'success')], ['Test']);
    expect(after).toEqual(before);
  });

  it('falls back to failing Actions runs when no required checks are declared', () => {
    expect(
      failingBaseChecks([run('Build', 'failure'), run('Deploy', 'failure', 'vercel')], null),
    ).toEqual(['Build']);
  });

  it('treats an empty required set like an unreadable one', () => {
    expect(failingBaseChecks([run('Build', 'timed_out')], [])).toEqual(['Build']);
  });
});

// A stacked PR's base tip is its parent PR's head, which carries the parent's own gate
// verdicts beside its real CI.
describe('PR-level gate verdicts on the base tip', () => {
  const parentHead = ['pr-policy', 'merge-safety', 'Test'].map((name) => run(name, 'failure'));

  it.each([
    ['fallback (required checks unreadable)', null],
    ['fallback (none declared, as on a feature branch)', []],
    ['required', ['pr-policy', 'merge-safety', 'Test']],
  ])('are ignored by the %s classifier, while real CI still counts', (_, required) => {
    expect(failingBaseChecks(parentHead, required)).toEqual(['Test']);
  });

  it('are matched by exact name, so a real job with a similar name still counts', () => {
    expect(isPrGateCheck(MERGE_SAFETY_CHECK_NAME)).toBe(true);
    expect(isPrGateCheck('pr-policy')).toBe(true);
    const lookalikes = ['merge-safety-tests', 'pr-policy (evaluate)', 'Merge-Safety'];
    expect(
      failingBaseChecks(
        lookalikes.map((name) => run(name, 'failure')),
        null,
      ),
    ).toEqual(lookalikes);
  });
});

it('does not count action_required as failing: a merge hold is not broken CI', () => {
  expect(isFailingCiConclusion('action_required')).toBe(false);
  const held = run('some-gate', 'action_required');
  expect(failingBaseChecks([held], null)).toEqual([]);
  expect(failingBaseChecks([held], ['some-gate'])).toEqual([]);
});
