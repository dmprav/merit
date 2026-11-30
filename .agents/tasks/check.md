# Autonomous Maintenance Check

The single scheduled entry point of the loop in
[decision 0017](../../docs/decisions/0017-autonomous-maintenance-loop.md); only
Claude Code cloud sessions run it. It does no engineering itself: it settles stale
state, starts sessions for work that needs one, and exits. Start with
[AGENTS.md](../../AGENTS.md).

Use `vpx tooling/agents/queue.ts` (GitHub REST API) for every issue and pull
request operation, and never `gh issue`, `gh pr`, or `gh api graphql`, because
Claude Code cloud sessions reject GitHub GraphQL with HTTP 403. Start every session
with `create_session` in this session's environment, and pass `source_url`
`https://github.com/dmprav/merit` on every call (work sessions, takeovers, and scout
runs alike), because a session does not inherit the repository from the environment.
Pass `outcome_branch` on every call too, so the session has a branch it may push to:

- a work session for issue `<n>`: `claude/issue-<n>`;
- a takeover of pull request `<n>`: that pull request's head branch (`headRefName`, which
  `stale` lists);
- a scout run: `claude/scout-<run id>-<claim first 8 chars>`, with each `:` and `/` of the
  run id replaced by `-` (run `area:tooling/agents` with claim `3f9c2a1e-…` gets
  `claude/scout-area-tooling-agents-3f9c2a1e`).

The session builds on that branch (see its own task document) and pushes only to it.
Pass `tags` on every call too, so [Archive finished sessions](#archive-finished-sessions)
can tell what each session was for: `merit-agent` and one of `issue:<n>` (a work
session), `pr:<n>` (a takeover), or `scout` (a scout run).

## Protocol

1. `git fetch origin main`.
2. `vpx tooling/agents/queue.ts sweep --apply`. It releases an issue whose session
   never opened a pull request, and closes an issue whose pull request was closed
   without merging, as not planned with the maintainer's reason; a pull request
   closed in the last five minutes waits for a later sweep, so a reason posted just
   after closing is the one recorded, and a rejected issue a failed sweep closed but
   left labeled `agent:in-progress` loses the label. It lists, as
   `unmarked`, issues labeled `agent:in-progress` that carry no dispatch marker; it
   leaves them alone, so name them in the final summary for the maintainer. If
   `sweep` fails, carry on with the later steps, because the next check repeats it,
   and say in the final summary that the sweep failed and why.
3. `vpx tooling/agents/queue.ts stale`. For each pull request it lists, run
   `vpx tooling/agents/queue.ts take-pr <n>`, which reserves it with a takeover marker
   as `take` reserves an issue. Only when it prints `"status": "taken"`, start a session
   with the prompt
   `Follow .agents/tasks/work-session.md to take over PR #<n> dispatched at <dispatchedAt>`,
   carrying the `dispatchedAt` `take-pr` printed; of two checks taking
   the same pull request, the other prints `skipped` and starts none. A pull request is
   listed when its owner's last activity (a commit, or any
   comment, review, or reply ending in the agent footer from an `OWNER`, `MEMBER`,
   or `COLLABORATOR`; anyone else's footer counts as outside activity) is followed by a red
   `verify` or by a review or comment from anyone else, and the oldest such event
   has gone unanswered for `DISPATCH_TIMEOUT_HOURS`. A pull request waiting on the
   maintainer is not listed, nor one whose takeover marker, with no owner activity
   after it, is younger than `DISPATCH_TIMEOUT_HOURS`.
4. `vpx tooling/agents/queue.ts ready`.
   - `{"status": "idle"}`: go to step 5.
   - `{"status": "ready", "issues": [...]}`: run
     `vpx tooling/agents/queue.ts take <n> [<n> ...]` for exactly the listed
     issues. For each issue `take` reports as `taken`, start a session with the
     prompt `Follow .agents/tasks/work-session.md for issue #<n> dispatched at <dispatchedAt>`,
     carrying the `dispatchedAt` `take` printed; start none for
     `skipped` or `failed` issues, and name each failed issue and its error in the
     final summary. If `take` itself fails, start none. `ready` and `take` skip an
     issue any open pull request closes, labeled or not. `take` reserves each issue
     with a dispatch marker and keeps it only when its marker is the first since the
     issue was last released, so of two checks taking the same issue one takes it and
     the other reports it as `skipped`.
5. Run the [scout check](#scout-check).
6. `vpx tooling/agents/queue.ts desk --apply`. It rewrites the [agent desk](#agent-desk).
   If it fails, say so in the final summary and why; the next check repeats it.
7. [Archive finished sessions](#archive-finished-sessions).
8. Exit. Do not build, review, file, or advance anything yourself.

[queue.ts](../../tooling/agents/queue.ts) sets how many agent pull requests and
sessions may exist at once (`MAX_OPEN_AGENT_PRS`) and how long a dispatched
issue, or an unanswered review, comment, or red check on a pull request, may wait
before it is released or taken over (`DISPATCH_TIMEOUT_HOURS`). A takeover's
marker, which `take-pr` posts, reserves the pull request for `DISPATCH_TIMEOUT_HOURS`, so no second takeover
starts; it answers nothing, so once it is that old with no owner activity after it, a
pull request whose work is still unanswered is listed again.

Agents act through the maintainer's GitHub login, so a comment's author does not
say who wrote it. Every comment, review, and reply an agent posts ends with the
footer `_Generated by [Claude Code](https://claude.ai/code)_`, which the queue
commands add to what they post and `stale` and `sweep` read to tell agent text from
the maintainer's.

### Handing a pull request back

`queue.ts escalate` labels a pull request `agent:needs-human`, which `stale`
skips. To hand it back, the maintainer answers on the pull request and removes
`agent:needs-human`. From then on `stale` treats it like any other pull request: the
unanswered maintainer comment, once it is `DISPATCH_TIMEOUT_HOURS` old, lists it, and
a takeover session continues from the answer.

## Agent desk

`queue.ts desk` rewrites the one open issue labeled `agent:desk`, titled `Agent desk`,
so the maintainer sees everything that needs them in one place and can judge the pilot
week from its measures. It creates the issue when none exists and replaces the body only
when the rendered body changed; without `--apply` it prints the desk as JSON and writes
nothing. When it creates the issue it prints a `pin` note, because REST cannot pin an
issue: name it in the final summary so the maintainer pins the issue once in the GitHub
UI. When more than one open issue carries `agent:desk`, it updates the lowest-numbered
and lists the others as `duplicates`; name them in the final summary.

The body lists, one line per item:

- **Needs your answer**: open `agent:needs-human` issues and pull requests, with the latest
  reason `escalate` recorded, and open `agent:design` and `agent:proposed` issues.
- **Ready to merge**: open `agent:pr` pull requests whose `verify` passed on the head
  commit and that are not `agent:needs-human`, as **Skim** (`agent:skim`) and **Read**
  (`agent:read`, or no review label).
- **Recently rejected**: issues closed as not planned with `wontfix` in the last 14 days,
  with the recorded reason.
- **Pilot measures**: yield, maintainer touches per merged `agent:skim` and `agent:read`
  pull request, substance, bad merges, and the Tier 1 auto-merge gate, each with its
  value, threshold, and pass, fail, or not enough data. The thresholds live in
  [desk.ts](../../tooling/agents/queue/desk.ts).

The body carries a marker `<!-- merit-desk: {"pilotStartedAt": "<ISO>"} -->`, written when
the desk is first created and kept on every rewrite; a missing or corrupt marker falls
back to the issue's creation time. Every measure counts only agent pull requests created
at or after `pilotStartedAt`. A maintainer touch is a maintainer-written comment, review
with a body or a verdict, or review comment on the pull request, or a maintainer-written
comment on its closing issue after the pull request was created; the agent footer, not the
login, tells an agent's text from the maintainer's. The maintainer labels a merged agent
pull request `agent:bad-merge` when it was reverted or needed a fix pull request.

An item whose data cannot be read is listed as `#<n> (could not read: <error>)` and does
not fail the desk; a failure to list or write the desk itself exits non-zero.

## Archive finished sessions

Every session the check starts appears in the maintainer's session list, and the work it
reports already lives on GitHub, so the check archives each one once its work is over.
List the maintainer's sessions with `list_sessions` and `mine: true`, paging with
`after_id` until `has_more` is false, and keep the rows whose `tags` include
`merit-agent` and that are not already archived. Earlier checks started many of them, so
do not narrow the list to this session's children, and filter the rows yourself: the
`tags` filter of `list_sessions` is refused inside a session. Archive a session with
`archive_session` only when all of these hold:

- its `status_bucket` is `completed` or `review_ready`, never `working`, `blocked`, or
  `failed`, which the maintainer should still see;
- its work is over:
  - a `scout` session has finished its turn;
  - a `pr:<n>` session's pull request reads `"state": "CLOSED"` in
    `vpx tooling/agents/queue.ts issue <n>`;
  - an `issue:<n>` session's issue reads `"state": "CLOSED"` the same way, and no open
    pull request has the head branch `claude/issue-<n>`
    (`gh api "repos/dmprav/merit/pulls?state=open&head=dmprav:claude/issue-<n>"` returns
    `[]`; `queue.ts` has no command for this read).

A work session waits idle, subscribed to its pull request, until the pull request merges or
closes, so never archive one while that pull request is open: an archived session stops
receiving pull request events. A takeover ends with its pull request; a closed pull request
that is reopened is listed by `stale` like any other once its conditions hold. Leave alone every session without the tags, including
the maintainer's own. If the session tools are unavailable or a call fails, carry
on and say so in the final summary; the next check repeats this step.

## Scout check

The scout audits Merit when enough has changed; see the
[run protocol](scout.md#run-protocol) a started session follows. This check only
decides which runs to start.

1. `vpx tooling/agents/scout.ts due`. It reads `origin/main` and the state in the
   comments on issue #219, so the checkout need not be at the scan tip.
2. `{"status": "idle"}`: go on to step 6 of the [protocol](#protocol).
3. `{"status": "due", "runs": [...]}`: run
   `vpx tooling/agents/scout.ts start --run <id> [--run <id> ...]` for exactly the
   listed runs. It records each run as in flight in the state comments
   on issue #219, so the next check does not start it again while its session works, and
   gives each a claim id.
   It prints the runs it started as `{id, claim}` and, as `alreadyStarted`, any it
   found already in flight. Create one cloud session with `create_session` in the
   same environment, for each run in the `runs` it printed and for no other, then
   go on to step 6 of the [protocol](#protocol); do not audit, file, or advance anything. Each session's prompt is
   `Follow .agents/tasks/scout.md run protocol for run <id> with claim <claim>`,
   carrying that run's id and claim id. If `start` fails, create no
   session and go on to step 6. A run whose session could not be created stays in flight until
   `check.startedRunTimeoutHours` pass, then is due again.

`check.maxRunsInFlight` limits how many runs are in flight at once: `due` lists
the due runs that fit under it, counting runs already started, and `start` refuses
to exceed it. When more are due, `deferred` counts the rest; they wait for a later
check. A run is in flight while its cursor holds `startedAt` within
`check.startedRunTimeoutHours`, whatever `lastRunAt` says; `due` does not list it
until its session runs `advance` or the timeout passes, which retries a crashed
session. Both live in `SCOUT_RUN_POLICY`.

The state is a chain of comments on the pinned state issue, #219. Each comment ends with
the agent footer, is posted by a trusted author (`OWNER`, `MEMBER`, or `COLLABORATOR`), and
carries one marker,
`<!-- merit-scout-state-v2: {"seq": <n>, "parent": <id>, "state": { "<run id>": cursor }} -->`:
the whole state after the write, the id of the comment it was computed from (`null` for the
first), and a count. Only [scout.ts](../../tooling/agents/scout.ts) writes it, through issue
comments, because Claude Code cloud sessions cannot write through the Git Data API (their proxy
refuses it); a session never posts, edits, or deletes a state comment by hand.

The current state is the head of the winning chain. The chain starts at the earliest trusted
comment with `parent: null`, and each next link is the earliest trusted comment whose `parent`
is the current link. A comment from an untrusted author, without the agent footer, that does not
parse, or that lost a race (below) is on no chain and is ignored.

Every change is a compare-and-swap, first writer wins, as `take` reserves an issue. `start` and
`advance` read all the comments, find the head, compute the new state from that state alone, post
a comment with `seq` one past the head's and `parent` the head's id, then read the comments
again. The write won if its comment is on the winning chain, found by walking from the first link.
Otherwise another writer computed from the same head and posted first: the command edits its own
comment to say it was superseded (best effort, since readers ignore a loser anyway), waits a short
random pause, and computes again from the new head, up to `MAX_STATE_WRITE_ATTEMPTS` times before
it fails without writing. A post that fails without an answer counts if its comment is there when
the comments are read back. So:

- `start` re-checks which runs are in flight, and the `check.maxRunsInFlight` limit, on
  every attempt, and returns exactly the claims its winning state holds. A write that fails
  leaves no run claimed.
- `advance` re-checks its claim on every attempt and, when the claim changed, fails as
  superseded without writing. A restart replaces a cursor only from the state it read in the
  same compare-and-swap, so it cannot overwrite a baseline an `advance` just wrote.
- A trusted, agent-footed comment that carries the `merit-scout-state-v2:` prefix but whose marker
  does not parse, or a winning comment whose state is unreadable, fails every command until a maintainer edits it
  to valid cursors or deletes it, which makes the previous link the head.

Overlapping checks are safe: they may start at the same time, and the in-flight limit holds
across them. You do not need to run one check at a time. `due` only reads. State comments
accumulate with every write. Nothing compacts them yet, so each check lists all of #219's
comments; rolling over to a new state issue seeded from the head is a follow-up.

While no state comment exists, the state comes from the legacy marker in the body of `#219`
(`<!-- merit-scout-state: ... -->`), including seeding `records` from the old
`verification-flakes` cursor; the first `start` or `advance` posts that state as the
first state comment, and the marker is never read again. A corrupt legacy marker is
reported and read as no cursors, and `start` and `advance` refuse to write until it is
repaired or deleted.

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
