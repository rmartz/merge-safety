/**
 * Posting the `merge-safety` check-run on a head SHA — create-or-update (#61).
 *
 * `invalidate` marks a PR pending with an `in_progress` run (the only post that
 * leaves one open: every verdict, a merge hold included, completes), and the dispatched
 * `evaluate` then posts the verdict. Creating a fresh run for the verdict left the
 * pending one `in_progress` forever — harmless to the gate (GitHub resolves the
 * required check from the newest run) but an orphan spinning on the PR's checks
 * list, one more per open PR per base move. So every post first completes the
 * head's still-open `merge-safety` runs **in place**, and only creates a run when
 * there is none to update.
 *
 * Every post also sets a **commit status** of the same `merge-safety` context (#73),
 * and that status is what the merge gate can rely on. A check-run created with
 * `GITHUB_TOKEN` gets no suite of its own: GitHub files it into the head SHA's
 * oldest `github-actions` check suite, typically some other `pull_request_target`
 * workflow. Once a newer run of that workflow lands on the same SHA, GitHub treats
 * the older suite as superseded and the merge gate ignores every check-run in it,
 * while the checks list still shows it green. The PR sits `BLOCKED` on a "passing"
 * check. A commit status belongs to no suite, so nothing can supersede it. The
 * check-run is kept, with the identical verdict, for tooling that reads it by name.
 */
import { MERGE_SAFETY_CHECK_NAME } from '../index.js';
import type { MergeSafetyConclusion } from '../merge-safety.js';
import { ghCall } from './github.js';

/** A Checks API annotation, in the API's own field names. */
export interface CheckAnnotation {
  path: string;
  start_line: number;
  end_line: number;
  annotation_level: 'notice' | 'warning' | 'failure';
  title: string;
  message: string;
}

export interface CheckOutput {
  title: string;
  summary: string;
  annotations?: readonly CheckAnnotation[];
}

/**
 * A verdict's conclusion, or `pending`: an incomplete (`in_progress`) run with no
 * conclusion, which blocks the merge until a verdict replaces it. Only invalidate's
 * "Re-evaluating" mark uses `pending`, so it always means a verdict is coming.
 */
export type CheckConclusion = MergeSafetyConclusion | 'pending';

interface OpenCheckRun {
  id: number;
  annotationCount: number;
}

/**
 * The head SHA's `merge-safety` runs that are not yet completed, or
 * `null` when they cannot be read. `check_name` is an exact match, so workflow-job
 * runs (`merge-safety / Evaluate one PR`) never qualify; `filter=all` (not
 * `latest`) so orphans left by earlier versions are swept up too.
 */
async function openCheckRuns(
  repo: string,
  headSha: string,
  cwd?: string,
): Promise<OpenCheckRun[] | null> {
  const out = await ghCall(
    {
      argv: [
        'gh',
        'api',
        '--paginate',
        `repos/${repo}/commits/${headSha}/check-runs?check_name=${encodeURIComponent(MERGE_SAFETY_CHECK_NAME)}&filter=all`,
        '--jq',
        '.check_runs[] | select(.status != "completed") | "\\(.id) \\(.output.annotations_count)"',
      ],
    },
    null,
    { cwd },
  );
  if (out === null) return null;
  return out
    .split('\n')
    .map((l) => {
      const [id, annotationCount] = l.trim().split(' ').map(Number);
      return { id: id ?? 0, annotationCount: annotationCount || 0 };
    })
    .filter(({ id }) => Number.isInteger(id) && id > 0);
}

/** GitHub rejects a commit-status description longer than this. */
const STATUS_DESCRIPTION_MAX = 140;

/**
 * The commit-status state for each conclusion. Statuses have no `action_required`, so
 * a merge hold becomes `failure`, the only completed state that blocks the merge; the
 * title in its description says it is a hold.
 */
const STATUS_STATE = {
  success: 'success',
  failure: 'failure',
  action_required: 'failure',
  pending: 'pending',
} as const satisfies Record<CheckConclusion, string>;

/**
 * Set the `merge-safety` commit status on `headSha` to mirror the verdict (#73), with
 * the title as its description. When the Actions run URL is known, it becomes the
 * status's details link. A failure is only warned about: the caller may not grant
 * `statuses: write` yet, and the check-run is still posted either way.
 */
async function postStatus(
  repo: string,
  headSha: string,
  output: CheckOutput,
  conclusion: CheckConclusion,
  cwd?: string,
): Promise<void> {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  const runUrl =
    GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID
      ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`
      : undefined;
  const out = await ghCall(
    {
      argv: ['gh', 'api', '-X', 'POST', `repos/${repo}/statuses/${headSha}`, '--input', '-'],
      stdin: JSON.stringify({
        state: STATUS_STATE[conclusion],
        context: MERGE_SAFETY_CHECK_NAME,
        description: output.title.slice(0, STATUS_DESCRIPTION_MAX),
        ...(runUrl ? { target_url: runUrl } : {}),
      }),
    },
    null,
    { cwd },
  );
  if (out === null) {
    console.warn(
      `::warning::could not set the ${MERGE_SAFETY_CHECK_NAME} commit status on ${headSha} ` +
        '— does the caller workflow grant `statuses: write`? (rmartz/merge-safety#73)',
    );
  }
}

/**
 * Post the `merge-safety` verdict (or a pending mark) on `headSha`: update every
 * still-open `merge-safety` run on it in place, or create one when none updates.
 * A failed lookup falls back to creating — the pre-#61 behavior — so an unreadable
 * checks list never costs the PR its verdict. The same verdict is then mirrored to
 * the `merge-safety` commit status (#73).
 *
 * GitHub **appends** a PATCH's annotations to the run's existing ones, so an update
 * sends them only to a run that has none. Two overlapping evaluations that both read
 * the run before either updates it can still leave a duplicate, which is harmless.
 */
export async function postCheck(
  repo: string,
  headSha: string,
  output: CheckOutput,
  conclusion: CheckConclusion,
  cwd?: string,
): Promise<void> {
  await postCheckRun(repo, headSha, output, conclusion, cwd);
  await postStatus(repo, headSha, output, conclusion, cwd);
}

async function postCheckRun(
  repo: string,
  headSha: string,
  output: CheckOutput,
  conclusion: CheckConclusion,
  cwd?: string,
): Promise<void> {
  const state =
    conclusion === 'pending'
      ? { status: 'in_progress' }
      : { status: 'completed', conclusion, completed_at: new Date().toISOString() };
  const { title, summary } = output;
  let updated = false;
  for (const { id, annotationCount } of (await openCheckRuns(repo, headSha, cwd)) ?? []) {
    const out = await ghCall(
      {
        argv: ['gh', 'api', '-X', 'PATCH', `repos/${repo}/check-runs/${id}`, '--input', '-'],
        stdin: JSON.stringify({
          ...state,
          output: annotationCount > 0 ? { title, summary } : output,
        }),
      },
      null,
      { cwd },
    );
    if (out !== null) updated = true;
  }
  if (updated) return;
  await ghCall(
    {
      argv: ['gh', 'api', '-X', 'POST', `repos/${repo}/check-runs`, '--input', '-'],
      stdin: JSON.stringify({
        // The fleet-contract check-run name (src/index.ts). Never a local literal —
        // every consumer's required status check matches exactly this name.
        name: MERGE_SAFETY_CHECK_NAME,
        head_sha: headSha,
        ...state,
        output,
      }),
    },
    null,
    { cwd },
  );
}
