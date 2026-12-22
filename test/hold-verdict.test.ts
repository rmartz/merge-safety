import { describe, it, expect } from 'vitest';
import { checkOutput } from '../src/check-output.js';
import { evaluateMergeSafety, type MergeSafetyFacts } from '../src/merge-safety.js';

// A stale-only verdict is a merge hold (`action_required`): finished, blocking, and
// not a failure. Anything a branch update alone cannot clear keeps `failure`,
// including staleness combined with it.

function makeFacts(overrides: Partial<MergeSafetyFacts> = {}): MergeSafetyFacts {
  return {
    isCurrent: true,
    baseBreakingSinceMergeBase: false,
    baseCiSinceMergeBase: false,
    prIsBreaking: false,
    prIsDocs: false,
    baseOnlyDocsSinceMergeBase: false,
    prIsCi: false,
    fileOverlap: false,
    hasConflict: false,
    baseCiFailing: false,
    prIsHotfix: false,
    baseBreakingCommits: [],
    baseCiCommits: [],
    overlappingFiles: [],
    failingBaseChecks: [],
    prBreakingDiffSignals: [],
    ...overrides,
  };
}

/** Stale on the file-overlap clause alone — the simplest stale-only PR. */
const stale = (overrides: Partial<MergeSafetyFacts> = {}) =>
  makeFacts({ isCurrent: false, fileOverlap: true, overlappingFiles: ['src/a.ts'], ...overrides });

describe('merge hold verdict', () => {
  it('holds a stale-only PR, with its reasons and label', () => {
    const d = evaluateMergeSafety(stale());
    expect(d.conclusion).toBe('action_required');
    expect(d.title).toBe('Update required: merge hold, not a CI failure');
    expect(d.summary).toMatch(/files the base also changed/i);
    expect(d.reasons).toHaveLength(1);
    expect(d.labels.add).toEqual(['update required']);
    expect(d.labels.remove).toEqual(['merge conflict']);
  });

  it('fails a stale PR that also has a merge conflict', () => {
    const d = evaluateMergeSafety(stale({ hasConflict: true }));
    expect(d.conclusion).toBe('failure');
    expect(d.title).toBe('Merge conflict');
    expect(d.labels.add).toEqual(['update required', 'merge conflict']);
  });

  it('fails a stale PR whose base CI is failing', () => {
    const d = evaluateMergeSafety(stale({ baseCiFailing: true, failingBaseChecks: ['test'] }));
    expect(d.conclusion).toBe('failure');
    expect(d.title).toBe('Base CI failing');
  });

  it('holds a stale hotfix when a failing base is its only other issue', () => {
    // hotfix exempts base health, so staleness is all that is left.
    const d = evaluateMergeSafety(
      stale({ baseCiFailing: true, failingBaseChecks: ['test'], prIsHotfix: true }),
    );
    expect(d.conclusion).toBe('action_required');
    expect(d.baseUnhealthy).toBe(false);
  });

  it('fails a current PR on the non-staleness axes (never a hold)', () => {
    expect(evaluateMergeSafety(makeFacts({ hasConflict: true })).conclusion).toBe('failure');
    expect(
      evaluateMergeSafety(makeFacts({ baseCiFailing: true, failingBaseChecks: ['test'] }))
        .conclusion,
    ).toBe('failure');
  });
});

describe('checkOutput', () => {
  it('opens a hold by saying nothing is broken and what clears it, then lists the reasons', () => {
    const d = evaluateMergeSafety(stale());
    const { title, summary } = checkOutput(d);
    expect(title).toBe(d.title);
    expect(summary).toMatch(
      /^This check is not reporting anything broken in this PR's code or CI\./,
    );
    expect(summary).toContain('It only stops the PR from merging out of process');
    expect(summary).toContain('To clear it, update the branch');
    expect(summary).toContain(`- ${d.reasons[0]}`);
  });

  it('annotates a hold with one file-less notice', () => {
    expect(checkOutput(evaluateMergeSafety(stale())).annotations).toEqual([
      {
        path: '.github',
        start_line: 1,
        end_line: 1,
        annotation_level: 'notice',
        title: 'Update required: merge hold, not a CI failure',
        message: expect.stringMatching(/not reporting anything broken.*update the branch/),
      },
    ]);
  });

  it.each([
    ['a clean PR', makeFacts()],
    ['a conflict', stale({ hasConflict: true })],
    ['a red base', stale({ baseCiFailing: true, failingBaseChecks: ['test'] })],
  ])('never calls %s a hold', (_, facts) => {
    const output = checkOutput(evaluateMergeSafety(facts));
    expect(output).not.toHaveProperty('annotations');
    expect(output.title).not.toContain('merge hold');
    expect(output.summary).not.toContain('not reporting anything broken');
  });

  it('says this PR did not cause a red base, even when a conflict takes the title', () => {
    const facts = { baseCiFailing: true, failingBaseChecks: ['test'] };
    for (const hasConflict of [false, true]) {
      const { summary } = checkOutput(evaluateMergeSafety(makeFacts({ ...facts, hasConflict })));
      expect(summary).toContain('which this PR did not cause');
    }
  });
});
