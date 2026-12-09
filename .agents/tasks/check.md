# Autonomous Maintenance Check

The scheduled entry point for work sessions in the loop in
[decision 0017](../../docs/decisions/0017-autonomous-maintenance-loop.md); only
Claude Code cloud sessions run it, every two hours. It does no engineering itself: one
command settles stale state and names the sessions to start, and you start them. Scout
runs are not part of it: each [scout session](scout.md#start-a-run) claims its own. Start
with [AGENTS.md](../../AGENTS.md).

## Protocol

1. Run `vpx tooling/agents/queue.ts check --apply`. It prints one JSON object,
   `{"sessions": [...], "notes": [...], "closedTags": [...]}`. Never use `gh issue`, `gh pr`, or
   `gh api graphql`: Claude Code cloud sessions reject GitHub GraphQL with HTTP 403.
2. Call `create_session` once per entry in `sessions`, in this session's environment,
   passing the entry's `title`, `prompt`, `outcome_branch`, `tags`, `source_url`, and `model`
   unchanged. If a call fails, say so in the summary; the next check does not repeat a
   session it already recorded, so name its title.
3. Print each line of `notes` for the maintainer.
4. [Archive finished sessions](#archive-finished-sessions), then exit. Do not build,
   review, file, or advance anything yourself.

If the command itself fails, print its error and exit; the next check repeats it.

## What the command does

[queue.ts](../../tooling/agents/queue.ts) `check` (see
[check.ts](../../tooling/agents/queue/check.ts)) runs these in order, carrying on past a
failed step and reporting it in `notes`. Without `--apply` it reads the same things,
writes nothing, and prints the sessions it would start; use it to look, never to start
work.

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

   A bot's review needs an answer if it requests changes, reports findings in its body,
   or leaves a comment in an unresolved thread. A pull request waiting on the maintainer is not listed, nor one whose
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
4. **Desk** (`desk --apply`): rewrites the [agent desk](#agent-desk). A newly created desk
   and duplicate desks are named in `notes`.
5. **Auto-merge**: only while the desk issue carries `agent:auto-merge` and the desk's Tier 1
   gate passed, squash-merges into `main` each open `agent:pr` pull request that is
   `agent:skim` (not `agent:read` or `agent:needs-human`), not a draft, still earns `agent:skim`
   from its current diff excluding its own verification record, changes no protected path,
   has `verify`, `agent-policy`, and the Gitar Bot app's `Gitar` check completed with success
   on its head commit, has a clean Gitar dashboard verdict from that run, and has every other
   check completed without failing. A bot finding in an inline comment or review body,
   a review requesting changes, or any comment, review, or review
   comment from a person that no agent session wrote holds the merge. The session reports last in an
   agent-written comment, review, or reply later than the head commit, with no takeover
   marker after it. GitHub rejects the merge if the evaluated head changed. Before each
   squash merge or preview, the dispatcher and the hosted runner check `verify` from the
   GitHub Actions app on `main`. A failed run holds the merge and adds
   `auto-merge held #<n>: verify failed on main` to `notes`. The check tries to turn
   native GitHub auto-merge off for every
   open `agent:pr` pull request that has it but no longer qualifies or cannot be read (an
   unreadable pull request is turned off blind), including one the maintainer armed by hand,
   or while the label is missing or the gate has not passed; pull requests without `agent:pr`
   are left alone. Each merge or cancellation is a line in `notes`, and one
   more names the missing label or gate when it holds back a pull request that would qualify.
   Without `--apply` it reports the same and changes nothing.

Run `vpx tooling/agents/queue.ts auto-merge` to preview just the merge step from any
checkout with authenticated GitHub access. Add `--apply` to run it with merge access.
This command reads the desk and skips issue dispatch, takeovers, and desk writes.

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
say who wrote it. Every comment, review, and reply an agent posts ends with a
recognized agent footer (`_Generated by Merit Agent_`, or legacy
`_Generated by [Claude Code](https://claude.ai/code)_`), which the queue
commands add to what they post and `stale` and `sweep` read to tell agent text
from the maintainer's.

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
