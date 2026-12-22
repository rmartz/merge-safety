/**
 * What a reader sees on the `merge-safety` check-run for a gathered verdict: its
 * title, summary, and (for a merge hold) annotation.
 *
 * A hold blocks the merge with `action_required`, which GitHub and `gh pr checks`
 * group with failures. So its output says, before anything else, that this check found
 * nothing broken and what clears it: a reader (often an agent) must not debug the hold.
 */
import type { CheckOutput } from './lib/check-run.js';
import type { MergeSafetyDecision } from './merge-safety.js';

const HOLD_EXPLANATION =
  "This check is not reporting anything broken in this PR's code or CI. It only stops the PR " +
  'from merging out of process, before it has been re-tested against what changed on its base. ' +
  'To clear it, update the branch from its base: the new commit gets a fresh evaluation.';

/**
 * The path for an annotation that belongs to no file. The Checks API requires one;
 * `.github` is what GitHub's own runner uses, and the API accepts it at line 1.
 */
const NO_FILE_PATH = '.github';

/** Render a decision as the check-run output to post. */
export function checkOutput(decision: MergeSafetyDecision): CheckOutput {
  const { title, reasons } = decision;
  const detail = reasons.length ? reasons.map((r) => `- ${r}`).join('\n') : decision.summary;
  if (decision.conclusion !== 'action_required') {
    return { title, summary: `${decision.summary}\n\n${detail}` };
  }
  return {
    title,
    summary: `${HOLD_EXPLANATION}\n\nWhy the branch must be updated:\n\n${detail}`,
    annotations: [
      {
        path: NO_FILE_PATH,
        start_line: 1,
        end_line: 1,
        annotation_level: 'notice',
        title,
        message: HOLD_EXPLANATION,
      },
    ],
  };
}
