---
name: implement-proposal
description: Implement an `agent:ready` Merit issue, filed by the scout or written by a maintainer, without interactive grilling. Validates readiness, delegates implementation to `feature-builder` (Sonnet) and independent review to `feature-reviewer` (Opus) for up to two rounds, opens an `agent:pr` pull request via REST, commits its verification record, and hands the pull request to the work session's shepherd step. Use when a work session builds an `agent:ready` issue from the autonomous maintenance queue.
---

# Implement a proposal

Execute an approved `agent:ready` GitHub issue brief end-to-end without interactive
grilling. Follow [AGENTS.md](../../../AGENTS.md),
[build-feature](../build-feature/SKILL.md), and [review.md](../build-feature/review.md).

Use `vpx tooling/agents/queue.ts` (GitHub REST API) for all GitHub issue and PR
operations — **never** call `gh issue`, `gh pr`, or `gh api graphql`, because
Claude Code cloud sessions block GitHub GraphQL with HTTP 403.

Never guess past an unsettled product, architecture, or coverage-policy decision.
When anything blocks autonomous execution, stop, escalate via
`vpx tooling/agents/queue.ts escalate <issue-number> --reason "<blocker>"`, and
exit without opening a pull request.

## 1. Validate the proposal

1. Read the target issue with `vpx tooling/agents/queue.ts issue <issue-number>`.
   This session's dispatch is the `dispatchedAt` in its prompt; if the issue's
   `dispatchedAt` differs, the dispatch expired and went to another session, so stop.
2. Confirm the issue is `OPEN`, carries `agent:ready`, and does **not** carry
   `agent:needs-human`, `agent:proposed`, `agent:design`, or `wontfix`. The
   dispatcher also labels it `agent:in-progress`.
3. Find the brief. An issue the scout filed has a `<!-- merit-proposal: {...} -->`
   marker and a `<details>` **Implementer brief** (`Behavior`, `Out of scope`,
   `Precedents`, `Plan`, `Verification`, plus `Mechanisms & invariants` and
   `Contracts` when present). A maintainer's `agent:ready` issue uses its body
   as the brief. Require a complete, unambiguous single-PR brief with a fitting
   precedent and settled boundaries and contracts. Escalate via `queue.ts escalate`
   with the specific blocker if the marker says `"kind": "design"` or the brief
   falls short of that bar. Name a missing precedent or any boundary or contract
   the builder would have to invent. Exit without coding.
4. Read any comments authored by trusted maintainers (`authorAssociation` in
   `OWNER`, `MEMBER`, or `COLLABORATOR`), ignoring automated markers. Treat clear
   maintainer steering comments as **authoritative overrides** on top of the brief;
   if a comment leaves scope or behavior ambiguous, escalate via `queue.ts escalate`
   and exit without coding.
5. Protected paths ([agent-policy.ts](../../../tooling/verification/agent-policy.ts))
   need no approval before building: a pull request that touches one is labeled
   `agent:read` and a maintainer reads it before merge. Applied SQL migrations
   under `foundation/db/database/migrations/*.sql` can never be modified or
   deleted by an autonomous PR.

## 2. Prepare a clean branch

Build on the session's own branch. When the work session cherry-picked the issue's
failing-test evidence commit, that branch carries it and is the branch the build uses;
never create a fresh branch from `origin/main`, which would drop the evidence.
Otherwise start from latest `origin/main` on a clean branch (use the cloud session's
assigned `claude/*` branch if provided, otherwise `claude/issue-<issue-number>`).
When isolating from an active checkout or running concurrent sessions, create a
dedicated worktree with
`vp run worktree:create issue-<issue-number> --branch claude/issue-<issue-number>`
(use `vp run worktree:list` to inspect active worktrees and
`vp run worktree:clean issue-<issue-number>` after the PR is pushed). Never reuse
a dirty worktree or an unrelated branch.

## 3. Delegate the build

Start the [feature-builder](../../../.claude/agents/feature-builder.md) subagent
with **only**:

- the failing tests' paths and the command that runs it, when the issue has an evidence
  commit (the builder must see it fail, then pass),
- the issue's brief (the **Implementer brief**, or a maintainer issue's body, plus
  any trusted maintainer steering overrides from step 1.4, its `paths` scope when it
  has one, and the issue number),
- the base branch (`origin/main`), and
- an external screenshot directory outside the repository when the change touches UI.

For multi-round or long-running runs (optional for quick single-pass ones), log
escalations and major rulings in the local ledger
(`vp run agent:ledger -- log --slug issue-<issue-number> --run-id <runId> ...`),
and follow [handoff](../handoff/SKILL.md) if pausing or transferring across
sessions (post only the compacted handoff summary to the issue via REST; keep
raw `.tmp/ledgers/` TSV files local).

If the builder discovers the precedent does not fit, a boundary or contract is
unsettled, an ambiguity remains, the work must depart from the plan, or a request
requires lowering coverage thresholds or skipping a test
([coverage policy](../../../docs/guides/testing.md#coverage-policy-changes)):

1. Log the escalation decision in the local ledger when tracking a multi-step
   run, then escalate via
   `vpx tooling/agents/queue.ts escalate <issue-number> --reason "<exact question and options>"`.
2. Exit cleanly without committing or opening a pull request.

When the builder finishes, verify before review:

- `git diff --stat origin/main...HEAD` stays within the brief's **Plan** and
  `paths` (plus the verification record added in step 5).
- Every command in the brief's **Verification** passes (including full package
  test commands so coverage thresholds execute).
- **Tests earn their place.** Default to one regression test per root cause at the
  owning layer, preferably a new case in an existing test or table. Revert the
  production change, run the added tests, delete any that still pass, then restore
  the fix; record this revert check in `verifications/<pr-number>.md`. A tests-only
  change names, per added test, the surviving mutation it kills. A `code-reduction`
  issue must remove more code than it adds (tests count) and never add production lines.
- For UI changes, run `vp run ui:verify` with `--story` or `--route` selecting
  both the changed UI and its named precedent (not only the unfiltered default
  curated sweep; see [drive-merit](../drive-merit/SKILL.md)), then inspect
  `<out>/report.md` and screenshots beside the precedent per
  [UI verification](../../../docs/guides/ui-verification.md#verification).

## 4. Review independently

Start a fresh, read-only
[feature-reviewer](../../../.claude/agents/feature-reviewer.md) subagent with
**only** the brief (plus any trusted maintainer steering overrides from step
1.4), `origin/main`, and (for UI) its own `vp run ui:verify --out <dir>`
screenshot directory. Do not pass the builder's report, reasoning, or screenshots.
For a `refactor` PR fixing a recurring structural defect, ask the reviewer to
apply the Guardrail escalation check in the
[architecture rubric](../build-feature/architecture-review.md#post-code-architecture-review).

The reviewer flags any added test that passes without the fix, duplicates existing
coverage, or exceeds what the root cause needs; fix each such finding by deleting or
folding the test.

Triage every finding:

- **Fix** by default in a fresh builder/fix round.
- **Reject** only with a concrete citation from the brief, a guide, or a
  precedent (`"Minor"` or `"out of scope"` is not valid). Record every rejected
  finding for `verifications/<pr-number>.md`.
- **Escalate** (`vpx tooling/agents/queue.ts escalate <issue-number> --reason "..."`
  and stop without opening a PR) if a finding shows the agreed behavior or
  policy is broken.

Require coverage evidence from the reviewer (precedents read, `mechanisms.ts`
output checked, screenshot pairs compared when UI changed, and each rubric
section in [review.md](../build-feature/review.md) checked) and confirm
`git status --porcelain` is unchanged after review. After fixes beyond a few
lines, run one more fresh reviewer round. **Stop after two rounds**; file any
non-blocking follow-up as an issue once the pull request exists (see the
[work session](../../../.agents/tasks/work-session.md#follow-ups)), or escalate if blocking. Record multi-round review triage rulings with
`vp run agent:ledger -- log --slug issue-<issue-number> --run-id <runId> --phase review ...`
so `vp run agent:ledger -- summary --slug issue-<issue-number>` informs
`verifications/<pr-number>.md` and any [handoff](../handoff/SKILL.md).

If subagents are unavailable in the current environment, reread the full diff
from disk against [review.md](../build-feature/review.md) and note explicitly in
the PR description and verification record that the review was not independent.

## 5. Open PR and add the verification record

1. Commit with
   [commit conventions](../../../docs/guides/development.md#commit-changes) and
   push the branch.
2. Write the PR description to a temp file (e.g., `/tmp/pr-body.md`) using the
   [pull request template](../../../.github/pull_request_template.md):
   - **Why:** 1–2 sentences on the outcome and `Closes #<issue-number>` (required
     by [queue.ts](../../../tooling/agents/queue.ts), which refuses a body without
     it).
   - **What changed:** 3–6 concise bullets covering resulting behavior and named
     precedents. Delete HTML template comments; do not paste logs or file lists.
   - **Follow-ups:** open decisions for the maintainer only; omit when empty.
     File remaining work as [follow-up issues](../../../docs/guides/development.md#file-follow-ups-as-issues)
     once the pull request exists, as the work session describes.
3. Confirm the session still owns the issue before opening anything: run
   `vpx tooling/agents/queue.ts issue <issue-number>` again, and if its
   `dispatchedAt` is not the one in the prompt (step 1.1), or the issue is closed or
   lost `agent:in-progress`, stop without opening a pull request (the
   [work session's](../../../.agents/tasks/work-session.md#open) ownership check).
4. Open the pull request via REST (non-draft, because GitHub's
   `markPullRequestReadyForReview` is GraphQL-only and blocked in Claude Code
   cloud sessions; until the next step pushes the verification record, `verify.yml`
   fails at its `preflight` job and starts no other checks):
   `vpx tooling/agents/queue.ts open-pr --title "<type>(<scope>): <summary>" --head "$(git branch --show-current)" --body-file /tmp/pr-body.md --dispatched-at "<dispatchedAt>"`
   It labels the pull request `agent:pr` and, from its diff against
   `origin/main`, `agent:skim` or `agent:read`, and refuses a diff that edits an
   applied migration. It repeats the ownership check and refuses to create a pull
   request unless the issue's current dispatch is the `dispatchedAt` you pass.
   Record the returned `number`. If it fails after printing
   `{"status": "created_unlabeled", "number": ...}` on stderr, the pull request exists
   without `agent:pr`, so `stale` would never see it: rerun the same command on the same
   branch, which reuses that pull request and labels it. If labeling fails again,
   `vpx tooling/agents/queue.ts escalate <number> --reason "open-pr could not label it"`
   and report the number for the maintainer before exiting.
5. Immediately add `verifications/<pr-number>.md` on the branch following
   [record verification](../../../docs/guides/verification.md#record-verification)
   with all four required H2 headings (`Checks run`, `Could not verify`,
   `Did not verify`, `Dismissed review findings`). Before pushing, run
   `vpx tooling/agents/queue.ts issue <pr-number>` on the pull request and stop
   without pushing if it shows a takeover `dispatchedAt`: another session owns the
   pull request. Then commit and push. If an error interrupts this step after
   opening the PR, call
   `vpx tooling/agents/queue.ts escalate <pr-number> --reason "<failure>"`
   before exiting.
6. Do not exit. Continue with the
   [work session's](../../../.agents/tasks/work-session.md#open) subscribe and
   [shepherd](../../../.agents/tasks/work-session.md#shepherd) steps, which handle CI and
   review activity until the pull request is clean (see Shepherd), merges, closes, or escalates.
