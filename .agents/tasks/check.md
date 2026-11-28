# Autonomous Maintenance Check

The single scheduled entry point of the loop in
[decision 0017](../../docs/decisions/0017-autonomous-maintenance-loop.md); only
Claude Code cloud sessions run it. It does no engineering itself: it settles stale
state, starts sessions for work that needs one, and exits. Start with
[AGENTS.md](../../AGENTS.md).

Use `vpx tooling/agents/queue.ts` (GitHub REST API) for every issue and pull
request operation, and never `gh issue`, `gh pr`, or `gh api graphql`, because
Claude Code cloud sessions reject GitHub GraphQL with HTTP 403. Start every session
with `create_session` in this session's environment.

## Protocol

1. `git fetch origin main`.
2. `vpx tooling/agents/queue.ts sweep --apply`. It releases an issue whose session
   never opened a pull request, and closes an issue whose pull request was closed
   without merging, as not planned with the maintainer's reason.
3. `vpx tooling/agents/queue.ts stale`. For each pull request it lists, start a
   session with the prompt
   `Follow .agents/tasks/work-session.md to take over PR #<n>`.
4. `vpx tooling/agents/queue.ts ready`.
   - `{"status": "idle"}`: go to step 5.
   - `{"status": "ready", "issues": [...]}`: run
     `vpx tooling/agents/queue.ts take <n> [<n> ...]` for exactly the listed
     issues. For each issue `take` reports as `taken`, start a session with the
     prompt `Follow .agents/tasks/work-session.md for issue #<n>`; start none for
     `skipped` issues. If `take` fails, start none.
5. Run the [scout check](#scout-check).
6. Exit. Do not build, review, file, or advance anything yourself.

[queue.ts](../../tooling/agents/queue.ts) sets how many agent pull requests and
sessions may exist at once (`MAX_OPEN_AGENT_PRS`) and how long a dispatched
issue or an unchanged pull request may wait before it is released or taken over
(`DISPATCH_TIMEOUT_HOURS`); a pull request a takeover session has marked as
dispatched within that time is not listed again.

## Scout check

The scout audits Merit when enough has changed; see the
[run protocol](scout.md#run-protocol) a started session follows. This check only
decides which runs to start.

1. `vpx tooling/agents/scout.ts due`. It reads `origin/main` and `#219`, so the
   checkout need not be at the scan tip.
2. `{"status": "idle"}`: done.
3. `{"status": "due", "runs": [...]}`: run
   `vpx tooling/agents/scout.ts start --run <id> [--run <id> ...]` for exactly the
   listed runs. It records each run as in flight on `#219` in one edit, so the next
   check does not start it again while its session works. It prints the runs it
   started and, as `alreadyStarted`, any it found already in flight. Create one
   cloud session for each run in the `runs` it printed and for no other, with the
   prompt `Follow .agents/tasks/scout.md run protocol for run <id>`; do not audit,
   file, or advance anything. If `start` fails, create no session. A run whose
   session could not be created stays in flight until `check.startedRunTimeoutHours`
   pass, then is due again.

`check.maxRunsInFlight` limits how many runs are in flight at once: `due` lists
the due runs that fit under it, counting runs already started, and `start` refuses
to exceed it. When more are due, `deferred` counts the rest; they wait for a later
check. A started run is not listed by `due` until its session runs `advance`, or
`check.startedRunTimeoutHours` pass and it is due again, which retries a crashed
session. Both live in `SCOUT_RUN_POLICY`.

`due` lists the runs in descending `metric / threshold`. Each kind has one
threshold, tuned in `SCOUT_RUN_POLICY` in
[runs.ts](../../tooling/agents/scout/runs.ts); this table does not restate the values.

| Run kind       | Id                         | Due when                                                                     |
| -------------- | -------------------------- | ---------------------------------------------------------------------------- |
| `change-batch` | `change-batch`             | `changeBatch.minCommits` commits merged since its cursor                     |
| `area`         | `area:<area>`              | `area.minChangedLines` changed lines in the area since its cursor            |
| `mechanism`    | `mechanism:<mechanism id>` | `mechanism.minCommits` commits since its cursor touched its contract/adapter |
| `records`      | `records`                  | `records.minRecords` `verifications/<n>.md` files newer than `lastPrNumber`  |

An area is a path's first two segments under `capabilities/`, `foundation/`,
`interfaces/`, and `tooling/`, else its first segment. Lockfiles, snapshots, images,
migration metadata, and `verifications/**` do not count as churn. A run never
audited measures from seven days ago.
