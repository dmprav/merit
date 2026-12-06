# Review agent maintenance work after it is built

Accepted 28 November 2026. Replaces the earlier scheduled scout and queue
worker with a [check](../../.agents/tasks/check.md) that starts one
[work session](../../.agents/tasks/work-session.md) per issue, and a scheduled
[maintenance scout](../../.agents/tasks/scout.md) session that claims its own run. The check and
sessions are implemented; each runs every two hours once the maintainer
creates its scheduled task, and until then only when started by hand.

Agents find maintenance work, prove it, build it, and carry each pull request to
merge. The maintainer reviews finished pull requests, not proposals. The check
and work sessions run on Claude Code cloud (for its session and pull request
subscription tools); the maintenance scout is provider-agnostic and can run on
any scheduled agent provider (such as Antigravity or Claude Code cloud).

## Reasons

In its first week the old loop filed eight proposals while about a hundred pull
requests merged by hand. The proposals that merged were small: one test
assertion, a guidance wording, a field swap, a docs table. Each larger one
returned to the maintainer at least once, twice because the scout's brief named
code that did not exist or a plan that could not meet its own behavior. The scout
read a few files under a fixed budget, never ran code, and filed at most two
findings per lens. Approving a proposal before anything was built gave the
maintainer little to judge, so approvals went unread. Supporting any runner
added claims, leases, and REST workarounds that produced defects of their own.

## Review the result, not the proposal

Agent work goes straight from evidence to a pull request, opened ready for review
because REST cannot mark a draft ready; its verification record follows in the next push. The maintainer's
review moves to the diff, the Review Packet, and its screenshots. Pull requests
carry `agent:skim` when they change only docs, or only tests in one slice, without
touching protected paths or extending a mechanism; everything else carries
`agent:read`. Protected paths need no approval before building, because building
in a disposable container changes nothing. A pull request that touches one is
always `agent:read` and never merges automatically. Applied SQL migrations stay
off-limits.

During the pilot the maintainer merges every agent pull request. The authoring
session applies `agent:read` itself, so the label is a review-effort hint, not
proof of maintainer review; that is safe only because the maintainer merges every
pull request. The required `agent-policy` check runs on every head commit and
refreshes independently of `verify` after a label change. Before Tier 1 merges
automatically, the GitHub branch rule must require `CodeRabbit` alongside
`verify` and `agent-policy` on the head commit. Agents open pull requests
under the maintainer's login, so GitHub cannot require the maintainer's approval of
them; `agent-policy` is the guard instead, failing `agent:skim` on a protected-path
change and so keeping those pull requests `agent:read`.

Tier 1 merges automatically once at least 90% of ten or more `agent:skim` pull
requests merged without a maintainer change, and none needed a revert or a fix, and
only while the maintainer has opted in by labeling the agent desk issue
`agent:auto-merge`. CodeRabbit is Tier 1's independent review: the check turns on
squash auto-merge for an `agent:skim` pull request only when `verify`, `agent-policy`,
and `CodeRabbit` passed on its head commit, every other check on it finished without
failing, and no protected path changed. Any inline CodeRabbit finding blocks it, resolved
or outdated, because neither an agent resolving a thread nor a moved line shows the
finding was fixed; so does any comment or review from a person, trusted or not, that no
agent session wrote, which leaves that pull request to the maintainer to merge. Each
check turns auto-merge off again for a pull request that stops qualifying or whose
activity or state it cannot read, and for every agent pull request while the label is
missing or the gate fails. That includes auto-merge the maintainer set by hand on an
agent pull request that does not qualify, because the check cannot tell who armed it.

The check enables auto-merge only once the pull request's session has reported on the
head commit, with an agent-written comment, review, or reply later than it, and no
takeover holds the pull request (a takeover marker later than that report blocks it).
Everything that could send a session back to push after its report, a failed check or
anyone's comment or finding, also blocks auto-merge, and a check that passes later gives
the session nothing to answer. A session that is still working can therefore race the
check only in the moment between the check's read and its write, which GitHub's
auto-merge endpoint cannot bind to a head. A session turns auto-merge off before it
pushes and again right after, and the next check turns it off on a head the session has
not reported on; the maintainer accepted that remaining window when opting in.

## Require evidence before filing

A bug needs a failing test on an evidence branch, a test gap needs a mutation
that survives, and any other finding needs the recorded output of a command the
scout ran. A finding without evidence is not filed. A brief that cites code no
one ran is a hypothesis, and the builder pays for testing it.

## Scale audits with change

Audits fire on activity, not a calendar: a change batch after a number of merges,
a vertical area audit when an area passes a churn threshold, a horizontal sweep
of one [architecture mechanism](../../tooling/verification/architecture/mechanisms.config.ts)
when enough merges touch it, and a records audit after new verification records.
Each run checks every concern, weighted by its scope. Change arrives unevenly, so
a rotation is too slow for the busiest areas and wasted on quiet ones, and
automatic merging will raise the rate further. The scout keeps each run's cursor in comments on
a pinned issue, not on a branch, because cloud sessions cannot write through the Git Data API
while issue writes work.

## One queue, one session per issue

Issues are the only work queue: scout findings, follow-ups that work sessions
file, and maintainer issues labelled `agent:ready`. One dispatcher, the
check, starts one cloud session per issue. Its dispatch step is one command,
`queue.ts check --apply`, that settles stale state and prints the sessions to
start, so the dispatcher creates them without reading the protocol. Each entry names the
model the session runs on, because a started session otherwise inherits the dispatcher's: a
Haiku dispatcher, tried to cut its cost, started Haiku sessions and stopped for the
maintainer's approval of each session tool call, so the dispatcher stays on Opus. Scouts
run on whichever capable model and scheduled provider the maintainer prefers (for example
Antigravity with Gemini 4, or Claude Code cloud with Opus), because a scout decides what is
worth building and needs no Claude session tools: it claims the most overdue run with
`scout.ts next`, writes state comments with a provider-neutral agent footer, pushes any
failing-test evidence to its run's `evidenceBranch` (or its runner's assigned branch), and
audits the run itself. The check no longer starts scouts: a session a scheduled task starts
fresh cannot create other sessions, and a dispatcher run that way reserved work for sessions
it could never start. Work sessions and takeovers
run on Sonnet: on Opus they cost $2 to $7 per pull request, and most of that work is coordinating
the builder and reviewer, which their skill starts on their own models. Each work session builds through
[implement-proposal](../../.agents/skills/implement-proposal/SKILL.md) with a
fresh builder and a fresh reviewer, opens the pull request, and handles its CI
and review activity until the pull request is clean (see Shepherd), merges, closes, or
escalates. The scout and the
builder share only the issue and its evidence branch, so the builder still tests
whether the brief stands on its own. Follow-ups more than two steps from a
finding wait for the maintainer. Work already covered or recently rejected is not
filed again. A pinned agent desk issue lists what needs the maintainer.
`queue.ts desk` rewrites it on every check and shows the pilot measures; the
maintainer labels a merged agent pull request `agent:bad-merge` when it was
reverted or needed a fix, and the pilot week starts when the desk is first
written.

## Start a session only when there is work

Measured on the live loop, the dispatcher cost about $0.50 a run even when nothing
happened, scout runs with nothing new to audit cost $0.6 to $1 each, and takeovers of
pull requests that only waited for the maintainer found nothing to do. Three rules cut
that:

- The scout fetches `origin main` before it reads the scan tip, and fails if the fetch
  does, so a fresh clone cannot audit and advance an old commit, which made the same run
  due again every hour.
- `stale` treats a bot's output as needing an answer only when it is a review that requests
  changes or a comment in an unresolved review thread. CodeRabbit's and the Review Packet's
  issue comments, edited again with every push, never count. A trusted human's comment,
  review, or reply is answered after two hours, while a red `verify`, bot output, or an
  untrusted comment waits six, as dispatch expiry does.
- A work session unsubscribes and ends once its pull request has green CI, no unresolved
  thread, and no unanswered human comment, instead of waking on every bot edit with its whole
  context. The trade-off is that a maintainer's later comment is answered on the next stale
  pass, up to two hours plus the check's interval, not immediately.
- The check prints `closedTags`, the `issue:<n>` and `pr:<n>` tags of agent issues and pull
  requests closed in the last 48 hours, so archiving finished sessions is one filtered
  `list_sessions` call with no per-session lookups. Archiving stays with the dispatcher
  because only it has the session tools; `queue.ts` cannot call them.

## Value over volume

Agent pull requests so far added about five test lines per production line, mostly
for rare edge cases no one reported. With auto-merge planned, the loop itself must
judge value. Every proposal states its impact (who, how often, what it costs) and an
impact class: `core-workflow`, `data-integrity`, `security`, `code-reduction`,
`guardrail`, or `minor`. A `minor` finding is recorded as skipped in the scout's
state comment so later runs do not rediscover it. Enforcement-ladder upgrades
are filed as `guardrail`, including upgrades prompted by docs or verification
records. Other docs and verification-record findings are filed only as
`code-reduction` or `security`. A tooling or loop bug is `core-workflow` only when
it stops CI or the loop from working. Every finding is proven first. Only findings
in one area with the same concern, kind, impact class, and ambiguity share an issue
and a pull request.
Tests must earn their place: one regression test per root cause, checked by
reverting the fix, and a reviewer who flags tests that pass without it. Dead code and
redundant tests are findings of their own, filed as `code-reduction`, which removes more
code than it adds (a tests-only cleanup counts) and never adds production lines. The
desk tracks, without thresholds, the mean net production lines per merged agent pull
request, the ratio of test lines added to production lines added, and the count of
skipped findings. Test files, stories, fixtures, and testing helpers count as tests;
markdown and verification records count as neither.

## Costs and reasons to reconsider

Building before review spends agent and CI time on work the maintainer may
close. Running the check and work sessions in Claude Code cloud ties dispatch
and pull request shepherding to its scheduled tasks, sessions, and pull request
subscriptions, while the scout stays portable across providers. A session that
stops before its pull request finishes must be detected and replaced.

Reconsider if the pilot misses its thresholds for yield, maintainer effort,
substance, or bad merges, or if closed agent pull requests cost more review time
than proposals did.
