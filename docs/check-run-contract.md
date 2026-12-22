---
type: Reference
title: The check-run contract
description: Why the name `merge-safety` is a fleet contract wired into every consumer's required status checks and the auto-merge gate, why renaming it is a coordinated fleet migration rather than a local edit, why the verdict is posted as both a check-run and a commit status, the three verdict states (success, merge hold, failure) consumers must tell apart and why a hold is `action_required` rather than pending, and why a transient API error cancels the run rather than failing it.
tags: [merge-safety, auto-merge, contract, check-run, commit-status]
---

# The check-run contract

merge-safety posts its verdict under the name **`merge-safety`**, as both a
check-run and a commit status with that context (see
[below](#the-commit-status-is-what-the-gate-relies-on)). That name is
not a private implementation detail or a cosmetic label — it is a **fleet
contract** that three separate things depend on by string:

1. **Every consumer's required status check.** Each repo that uses merge-safety
   configures a _required status check_ of exactly the name `merge-safety` on its
   default branch. GitHub matches required checks by name, so the posted check-run
   and the required-check config must agree character-for-character or the gate
   silently never satisfies (a required check that never appears hangs the PR
   forever). A name mismatch is one way the check never appears; a caller triggered
   on `pull_request` rather than `pull_request_target` is another — GitHub dispatches
   no `pull_request` run for an unmergeable PR, so the check is never posted (see
   [Setting up merge-safety in a consuming repo](consuming.md)).
2. **The auto-merge gate.** The fleet's auto-merge path gates on
   `goldenGateChecks = ['merge-safety']`. The
   verifier looks up the check by that name; a mismatch means auto-merge either
   never engages or engages without the safety verdict.
3. **The gate floor.** The bootstrap/golden config that seeds each consumer's
   required-check set carries `merge-safety` as a floor.

The single source of truth for the name in this package is
`MERGE_SAFETY_CHECK_NAME` in `src/index.ts`, and a package test pins it.

## Why the name is fixed

Because the name is duplicated across every consumer's GitHub settings, the
auto-merge verifier, and the gate floor, **renaming it is a coordinated fleet
migration** — every consumer's required-check config, the verifier, and the floor
must all change at once, or some repos gate on the old name and some on the new
one during the window. A local rename in this repo would post a check no consumer
requires, quietly disabling the safety gate everywhere.

So: the repository name is a free choice, but the **check-run name stays
`merge-safety`**. Treat `MERGE_SAFETY_CHECK_NAME` as frozen; changing it is a
deliberate cross-repo project, never a refactor.

## Three verdict states

The `merge-safety` check-run ends in one of three states:

| State          | Check-run                       | Commit status | Title                                                     | When                                                                              |
| -------------- | ------------------------------- | ------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **success**    | `completed` / `success`         | `success`     | `No update required`                                      | Safe to merge as-is.                                                              |
| **merge hold** | `completed` / `action_required` | `failure`     | `Update required: merge hold, not a CI failure`           | The PR is stale and nothing else is wrong. A branch update clears it.             |
| **failure**    | `completed` / `failure`         | `failure`     | `Merge conflict`, `Base CI failing`, `Could not evaluate` | Something a branch update alone cannot fix, including staleness combined with it. |

Before a verdict, the check can also be **pending** (`in_progress`, status
`pending`, title `Re-evaluating`): `invalidate` marked the PR after its base moved
and requested a new evaluation. Pending never means a finished verdict. If that
evaluation is lost (the dispatch failed, or a transient error cancelled the run), the
mark stays until the PR's next event, so tooling should still limit how long it waits.

The commit status carries the title as its description, cut to GitHub's
140-character limit.

`Could not evaluate` is for a PR whose facts genuinely could not be gathered. A
run stopped by an **external transient error** (an exhausted REST or GraphQL
quota, a GitHub 5xx, a network timeout) posts no verdict at all: it cancels its
own Actions run, so it shows up as `cancelled` rather than as a failure, and
the PR keeps whatever `merge-safety` state it already had until the next event
re-evaluates it. Cancelling uses the `actions: write` scope the caller already
grants for the `invalidate` fan-out; if the cancel cannot be requested, the CLI
exits `75` (`EX_TEMPFAIL`), which still fails the step. The cancel is
**run-wide**, so the caller workflow must be dedicated to merge-safety (see
[Setting up merge-safety](consuming.md#how-the-verdict-behaves)). Why a cancelled
run does not disturb the gate is covered
[below](#only-the-named-context-gates--sibling-entries-do-not).

### A merge hold is not a CI failure

Being stale is not a fault in the PR. The hold only stops it from merging before it has been
re-tested against what changed on its base. For a required check GitHub merges only on
`success`, `neutral`, or `skipped`, so `action_required` blocks the merge as a failure
does, and `neutral` would not.

GitHub and `gh pr checks` still group `action_required` with failures, and commit
statuses have no such state, so a hold's status is a plain `failure`. The output
therefore says what it is wherever a reader may look:

- The title, and so the status description, contains the phrase
  **`merge hold, not a CI failure`**. It is the fleet's shared phrase for a hold from any
  gate, so tooling can recognize one by it (ignore case: another gate may start its title
  with it). The `Update required` prefix says which hold it is. Both are part of the
  contract.
- The summary opens by saying that the check is not reporting anything broken and that
  updating the branch clears the hold, then lists why the update is needed. It speaks only
  for this check: merge-safety doesn't read the PR's own CI, which may be failing too.
- A `notice` annotation repeats that. It is attached to the path `.github`, because the
  Checks API requires a path and this one belongs to no file.

Tooling must neither wait on a hold nor send it to be debugged: update the branch. That
creates a new head SHA, which gets a fresh evaluation. The PR also carries the
`update required` label.

The CLI exits `0` for a held PR, so the workflow job stays green and adds no second,
unexplained red entry.

`Base CI failing` stays a `failure`, since someone has to fix the base, but its output
says that this PR did not cause it.

### Why a hold is no longer pending

[#58](https://github.com/rmartz/merge-safety/issues/58) made the stale-only verdict an
incomplete (`in_progress`) check, because a red ✗ made a routine state look broken.
That was reversed: agents read an incomplete check as "CI still running", so they waited
for a verdict that had already been given, often until their timeout. Telling the two
apart needed the title, which every consumer had to know to read. A completed check ends
the wait everywhere, at the cost of showing as failing, and the wording above covers that
cost.

## The commit status is what the gate relies on

Every post sets the check-run **and** a commit status with the context
`merge-safety`, both carrying the same verdict. The status exists because the
check-run alone could leave a PR `BLOCKED` while every check showed green
([#73](https://github.com/rmartz/merge-safety/issues/73)):

- A check-run created with `GITHUB_TOKEN` doesn't get a check suite of its own.
  GitHub files it into the **oldest `github-actions` suite** on the head SHA, which
  is usually some other workflow's suite, such as `bot-automerge` or `pr-policy`.
- When a **newer run of that same workflow and event** lands on the same SHA (a
  `pull_request_target` workflow fires on opened, labeled, edited, and so on),
  GitHub treats the older suite as superseded. **The merge gate ignores every
  check-run in a superseded suite.**
- The REST checks list and GraphQL's `isRequired` rollup still show the ignored run
  as `SUCCESS`, so nothing looks wrong except the `BLOCKED` merge state. Re-running
  merge-safety does not help, because the new run lands in the same old suite.

A commit status belongs to no suite, so no workflow run can supersede it. When the
check-run is in a live suite it agrees with the status, and when it is in a
superseded one the gate ignores it and the status decides. The check-run is kept for
the tooling that reads it by name, such as the auto-merge gate.

Setting the status needs `statuses: write` (see
[Setting up merge-safety](consuming.md)). If the token lacks it, the check-run still
posts and the run logs a warning, but the PR stays exposed to the superseded-suite
block.

## One run per head, completed in place

Before posting, merge-safety looks for any `merge-safety` check-run on the PR's
head SHA that is **not yet completed**. If it finds one, it updates that run in
place (`PATCH`) instead of creating a new one. It creates a run (`POST`) only when
there is nothing open to update, or when the lookup itself fails.

This matters because of `invalidate`. When the base moves, `invalidate` marks each
open PR pending by posting an `in_progress` run, then dispatches that PR's
`evaluate`. Before
[#61](https://github.com/rmartz/merge-safety/issues/61), `evaluate` posted its
verdict as a _second_ run, and nothing ever completed the pending one. The gate
still worked, since GitHub resolves a required check from the newest run, but each
base move left one run per open PR stuck `in_progress` forever. Now the verdict
lands on the pending run itself, so a head carries at most one open `merge-safety`
run at a time.

A few details:

- The lookup matches the exact name `merge-safety` and skips runs with no output title.
  Those are the caller's own workflow job, which is often named `merge-safety` too.
  GitHub refuses to let `GITHUB_TOKEN` update it, and adds a failure annotation to the
  job for each attempt.
- It checks every run on the head, not just the latest, so orphans that earlier
  versions left behind are completed the next time the PR is evaluated.
- GitHub **appends** the annotations in an update to those the run already has. The
  hold's annotation doesn't pile up, because a completed run is never updated: a later
  verdict on the same head is a new run. Two evaluations overlapping on the same open run
  can still leave a harmless duplicate.
- A pending run that never gets a verdict (for example, the dispatch failed) stays
  `in_progress` and keeps blocking the merge, which is the fail-safe outcome. The
  next evaluation of that head, from any PR event, completes it.

## Only the named context gates — sibling entries do not

Because the gate matches by the single name `merge-safety`, **nothing else on the
checks list gates the merge**. A single PR action can fire several PR events at once
(a Dependabot open emits `opened` + `labeled` + `edited` within ~1s), so a burst can
leave more than one `merge-safety` run on the list. Only the `merge-safety` context
is required, and GitHub gates on the latest value posted under that name. The
`merge-safety` verdict holds whatever sibling entries sit beside it, except that a
check-run in a superseded suite is ignored, which is why the commit status
[exists](#the-commit-status-is-what-the-gate-relies-on). See
[Setting up merge-safety in a consuming repo](consuming.md#3-require-the-check).

Those siblings used to be **cancelled** runs, because the reusable workflow declared a
per-PR `concurrency` group and GitHub cancels any pending run a newer event supersedes.
That group was removed in
[#48](https://github.com/rmartz/merge-safety/issues/48): a cancelled run renders red ✗
and is the same conclusion a timed-out run produces, so it read as a failure to anything
inspecting check conclusions. A burst happens on nearly every PR, so the cancelled runs
were routine noise on every consumer's checks list, and the runs were cancelled for no
reason of their own. The burst's runs now overlap and each completes normally.

A cancel on a [transient API error](#three-verdict-states) is acceptable where that
superseded-run cancel was not, for three reasons:

- **It is rare and honest.** It happens only when the run genuinely could not evaluate
  the PR (an exhausted quota, a GitHub 5xx, a network timeout), not as part of a PR's
  normal event flow, and `cancelled` is the accurate conclusion for it.
- **It posts no verdict.** The `merge-safety` check-run and commit status are never
  written, so the gate state this package owns is untouched and the next event
  re-evaluates the PR. The Actions job's own entry for the cancelled run is a sibling
  like any other (in a consuming repo the job is often named `merge-safety` too), so
  by the rule above it does not gate. A `cancelled` conclusion is never `success`,
  `neutral`, or `skipped`, so it cannot turn the gate green either.
- **The worst case fails safe.** If the cancelled run was the only evaluation of that
  head SHA, there is no earlier verdict to keep, the required `merge-safety` context
  is missing, and the PR stays blocked until the next event posts one. A PR that
  already had a verdict (for example the `Re-evaluating` mark `invalidate` left)
  keeps it.
