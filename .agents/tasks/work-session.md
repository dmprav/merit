# Autonomous Work Session

Builds one issue, opens its pull request, and shepherds that pull request to merge,
close, or escalation. Part of the loop in
[decision 0017](../../docs/decisions/0017-autonomous-maintenance-loop.md); the
[scheduled check](check.md) starts one session per issue, and only Claude Code
cloud sessions run it. Start with [AGENTS.md](../../AGENTS.md).

You were given one issue number, or one pull request to take over. The session owns
exactly that issue and its pull request, and nothing else.

Use `vpx tooling/agents/queue.ts` for the commands below, and the GitHub tools your
session already has for everything else. Never use `gh issue`, `gh pr`, or
`gh api graphql`, because Claude Code cloud sessions reject GitHub GraphQL with
HTTP 403. Never guess past an unsettled product, architecture, or coverage-policy
decision: escalate with
`vpx tooling/agents/queue.ts escalate <issue-or-pr-number> --reason "<blocker>"`
and stop.

## Take over a pull request

When the prompt names a pull request instead of an issue, its session is gone and the
pull request needs an owner.

1. Post the comment `<!-- merit-dispatch: {"takenAt": "<now, ISO 8601 UTC>"} -->` on
   the pull request, so the next check does not start a second takeover.
2. Check out the pull request's branch (`headRefName`), read its linked issue with
   `queue.ts issue <n>`, `verifications/<pr>.md`, and its failing checks and unanswered
   review comments.
3. [Subscribe](#shepherd) to the pull request and continue from its current state.

## Evidence

Read the issue with `queue.ts issue <n>`. Its marker names the evidence.

- **A failing-test evidence branch and commit:** `git fetch origin <branch> && git cherry-pick <commit>`
  before anything else. The test must fail before the fix and pass after it; show
  both runs.
- **No evidence** (a maintainer issue): reproduce the problem first, as
  [fix-bug](../skills/fix-bug/SKILL.md) does. When it cannot be reproduced, escalate
  instead of building.

## Build

Follow [implement-proposal](../skills/implement-proposal/SKILL.md) for the brief, the
builder and reviewer subagents, and the checks. Applied SQL migrations are never
modified.

## Open

1. `vpx tooling/agents/queue.ts open-pr --title "<type>(<scope>): <summary>" --head "$(git branch --show-current)" --body-file <path>`.
   It labels the pull request `agent:pr` and, from its actual diff, `agent:skim` or
   `agent:read`; it refuses a body without `Closes #<issue>` and a diff that edits an
   applied migration.
2. Add `verifications/<pr>.md` following
   [record verification](../../docs/guides/verification.md#record-verification), then
   commit and push.
3. Subscribe to the pull request's activity (`subscribe_pr_activity`).

## Shepherd

Handle each CI and review event until the pull request merges or closes. Read review
threads and reply to them with the GitHub tools you have.

- **Fix** valid CI failures and review findings, run the smallest covering checks per
  the [verification guide](../../docs/guides/verification.md), update
  `verifications/<pr>.md`, commit, and push.
- **Reject** a finding only with a concrete citation from the brief, a guide, or a
  precedent, reply with it, and record it under `## Dismissed review findings`.
- **Escalate** with `queue.ts escalate <pr> --reason "<reason>"` when a fix would
  change agreed behavior or weaken tests or coverage
  ([coverage policy](../../docs/guides/testing.md#coverage-policy-changes)).
- **A failure outside the pull request's diff** gets one comment saying so, as on a
  human pull request, and no fix.
- **Stay subscribed** until the pull request merges or closes.

### On close without merge

Run `vpx tooling/agents/queue.ts sweep --apply`, which records the rejection on the
issue, then stop. Do not reopen or recreate the pull request.

## Follow-ups

File out-of-scope discoveries, valid non-blocking review findings, and design pull
requests 2..N as issues through [proposal.ts](../../tooling/agents/proposal.ts), with
`parent: {"type": "pr", "number": <pr>}` and the
[evidence rules](scout.md#evidence-rules) the scout follows. Never leave a follow-up
only in the pull request's Follow-ups section.
