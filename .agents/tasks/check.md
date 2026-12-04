# Autonomous Maintenance Check

The single scheduled entry point of the loop in
[decision 0017](../../docs/decisions/0017-autonomous-maintenance-loop.md); only
Claude Code cloud sessions run it, every two hours. It does no engineering itself: one
command settles stale state and names the sessions to start, and you start them. Start
with [AGENTS.md](../../AGENTS.md).

## Protocol

1. Make sure you can start sessions: `create_session` is among your tools, or ToolSearch
   loads it. If it cannot, run `vpx tooling/agents/queue.ts check` without `--apply`, print
   that this session cannot start sessions, list the sessions the command would start and
   its `notes`, and exit. `--apply` reserves each issue, pull request, and scout run it
   names for a session to start, so applying it here would hold that work, with nobody
   working on it, until the reservation times out. A session a scheduled task starts
   fresh has no `create_session`; run the check in a session that does.
2. Run `vpx tooling/agents/queue.ts check --apply`. It prints one JSON object,
   `{"sessions": [...], "notes": [...], "closedTags": [...]}`. Never use `gh issue`, `gh pr`, or
   `gh api graphql`: Claude Code cloud sessions reject GitHub GraphQL with HTTP 403.
3. Call `create_session` once per entry in `sessions`, in this session's environment,
   passing the entry's `title`, `prompt`, `outcome_branch`, `tags`, `source_url`, and `model`
   unchanged. If a call fails, say so in the summary; the next check does not repeat a
   session it already recorded, so name its title.
4. Print each line of `notes` for the maintainer.
5. [Archive finished sessions](#archive-finished-sessions), then exit. Do not build,
   review, file, or advance anything yourself.

If the command itself fails, print its error and exit; the next check repeats it.

## What the command does

[queue.ts](../../tooling/agents/queue.ts) `check` (see
[check.ts](../../tooling/agents/queue/check.ts)) runs these in order, carrying on past a
failed step and reporting it in `notes`. Without `--apply` it reads the same things,
writes nothing, and prints the sessions it would start with `<claim>` for a scout run's
claim; use it to look, never to start work.

1. **Sweep** (`sweep --apply`): releases an issue whose session never opened a pull
   request, and closes an issue whose pull request was closed without merging, as not
   planned with the maintainer's reason. A pull request closed in the last five minutes
   waits for a later sweep, so a reason posted just after closing is the one recorded; a
   rejected issue a failed sweep closed but left labeled `agent:in-progress` loses the
   label. Issues labeled `agent:in-progress` with no dispatch marker are left alone and
   named in `notes`.
2. **Takeovers** (`stale`, then `take-pr <n>` for each): a session for each pull request
   `take-pr` reports as `taken`, with the prompt
   `Follow .agents/tasks/work-session.md to take over PR #<n> dispatched at <dispatchedAt>`
   and the pull request's head branch as its `outcome_branch`, tag `pr:<n>`. Of two
   checks taking the same pull request, the other gets `skipped` and starts none. A pull
   request is listed when its owner's last activity (a commit, or any comment, review, or
   reply ending in the agent footer from an `OWNER`, `MEMBER`, or `COLLABORATOR`;
   anyone else's footer counts as outside activity) is followed by an event that has gone
   unanswered long enough:
   - a red `verify`, or a review or comment from anyone but a trusted human, for
     `DISPATCH_TIMEOUT_HOURS`;
   - a comment, review, or reply from a trusted human (`OWNER`, `MEMBER`, `COLLABORATOR`,
     not an agent), for `HUMAN_COMMENT_WAIT_HOURS`.

   A bot's output needs an answer only as a review that requests changes or a comment in
   an unresolved review thread; its summaries, walkthroughs, Review Packet, and edits
   never do. A pull request waiting on the maintainer is not listed, nor one whose
   takeover marker, with no owner activity after it, is younger than
   `DISPATCH_TIMEOUT_HOURS`.

3. **Issues** (`ready`, then `take <n> ...` for the listed issues): a session for each
   issue `take` reports as `taken`, with the prompt
   `Follow .agents/tasks/work-session.md for issue #<n> dispatched at <dispatchedAt>`,
   `outcome_branch` `claude/issue-<n>`, tag `issue:<n>`. A failed take is named in `notes`
   and starts nothing. `ready` and `take` skip an issue any open pull request closes,
   labeled or not. `take` reserves each issue with a dispatch marker and keeps it only
   when its marker is the first since the issue was last released, so of two checks
   taking the same issue one takes it and the other reports it as `skipped`.
4. **Scout runs** (`scout.ts due`, then `scout.ts start --run <id> ...`, see
   [Scout check](#scout-check)): a session for each run `start` claims, with the prompt
   `Follow .agents/tasks/scout.md run protocol for run <id> with claim <claim>`,
   `outcome_branch` `claude/scout-<run id>-<claim first 8 chars>` with each `:` and `/` of
   the run id replaced by `-` (run `area:tooling/agents` with claim `3f9c2a1e-...` gets
   `claude/scout-area-tooling-agents-3f9c2a1e`), tag `scout`. `due` and `start` fetch
   `origin main` first, so a stale clone never decides what is due.
   While `check.holdAtOpen.ready` `agent:ready` or `check.holdAtOpen.proposed`
   `agent:proposed` issues are open, the check starts no run and names the hold in `notes`:
   a new run would only add to findings nobody has built or triaged yet.
5. **Desk** (`desk --apply`): rewrites the [agent desk](#agent-desk). A newly created desk
   and duplicate desks are named in `notes`.
6. **Auto-merge**: only while the desk issue carries `agent:auto-merge` and the desk's Tier 1
   gate passed, turns on squash auto-merge for each open `agent:pr` pull request that is
   `agent:skim` (not `agent:read` or `agent:needs-human`), not a draft, changes no protected
   path, has `verify`, `agent-policy`, and `CodeRabbit` completed with success on its head
   commit and every other check on it completed without failing, has no inline bot finding
   (resolved or outdated) or review requesting changes, has no comment, review, or review
   comment from any person that no agent session wrote, and whose session reported last: an
   agent-written comment, review, or reply later than the head commit, with no takeover
   marker after it. It turns auto-merge off for every
   open `agent:pr` pull request that has it but no longer qualifies or cannot be read (an
   unreadable pull request is turned off blind), including one the maintainer armed by hand,
   or while the label is missing or the gate has not passed; pull requests without `agent:pr`
   are left alone. Each
   change is a line in `notes` (`auto-merge on #<n>`, `auto-merge off #<n>: <reason>`), and one
   more names the missing label or gate when it holds back a pull request that would qualify.
   Without `--apply` it reports the same and changes nothing.

Every session carries the tag `merit-agent` too, so
[Archive finished sessions](#archive-finished-sessions) can tell what each was for, and
every `source_url` is `https://github.com/dmprav/merit`, because a session does not
inherit the repository from the environment. The session builds on its `outcome_branch`
(see its own task document) and pushes only to it.

[queue.ts](../../tooling/agents/queue.ts) sets how many agent pull requests and
sessions may exist at once (`MAX_OPEN_AGENT_PRS`), how long a dispatched issue, or an
unanswered bot or CI event or untrusted comment on a pull request, may wait before it is
released or taken over (`DISPATCH_TIMEOUT_HOURS`), and how long a trusted human's
comment may wait (`HUMAN_COMMENT_WAIT_HOURS`). A takeover's marker, which `take-pr`
posts, reserves the pull request for `DISPATCH_TIMEOUT_HOURS`, so no second takeover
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
unanswered maintainer comment, once it is `HUMAN_COMMENT_WAIT_HOURS` old, lists it, and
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
  [desk.ts](../../tooling/agents/queue/desk.ts). One line under the table says whether
  auto-merge is off (and how to turn it on), on but waiting for the gate, or on.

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
`closedTags` in the command's output lists the `issue:<n>` and `pr:<n>` tags of agent
issues and pull requests closed in the last 48 hours. When it is empty, archive nothing.
Otherwise call `list_sessions` with `mine: true` and `limit: 100` (no `tags` filter: it is
refused inside a session). Rows come newest first: page on with `after_id` set to
`last_id` while `has_more` is true and the page's oldest row was created within the last
7 days, then stop. Read each row's `tags`, and archive with `archive_session` each
listed session that is not archived, whose `status_bucket` is `completed` or
`review_ready` (never `working`, `blocked`, or `failed`, which the maintainer should
still see), whose tags include `merit-agent`, and whose tags intersect `closedTags`.
Never archive a session without `merit-agent`: it is not the loop's. Do no per-session lookups: the
command already read GitHub.

A work session waits idle, subscribed to its pull request, until the pull request is clean
(see [Shepherd](work-session.md#shepherd)), merges, closes, or escalates, so an open pull
request never appears in `closedTags` and its session is never archived: an archived
session stops receiving pull request events. A closed pull request that is reopened is
listed by `stale` like any other once its conditions hold. A session finished before the
48-hour window stays in the list; the maintainer archives it. Leave alone every session
without the tags, including the maintainer's own. If the session tools are unavailable or
a call fails, carry on and say so in the final summary; the next check repeats this step.

## Scout check

The scout audits Merit when enough has changed; see the
[run protocol](scout.md#run-protocol) a started session follows. This check only
decides which runs to start.

`scout.ts due` reads the fetched `origin/main` and the state in the comments on issue
#219, so the checkout need not be at the scan tip, and lists the due runs; `scout.ts start
--run <id> ...` records each as in flight in those comments, so the next check does not
start it again while its session works, and gives each a claim id. It prints the runs it
started as `{id, claim}` and, as `alreadyStarted`, any it found already in flight. A run
whose session could not be created stays in flight until `check.startedRunTimeoutHours`
pass, then is due again.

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
