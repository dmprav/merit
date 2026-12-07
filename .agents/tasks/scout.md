# Autonomous Maintenance Scout

Audits Merit when enough has changed, proves each finding with something it ran,
and files it as an issue a work session can build from. Part of the loop in
[decision 0017](../../docs/decisions/0017-autonomous-maintenance-loop.md). Any
scheduled agent provider (for example Antigravity or Claude Code cloud) can run
it: the scout shares only GitHub issues, pushed evidence branches, and state
comments on `#219` with the [work sessions](work-session.md) that build its
findings.

A scout session commits nothing but failing-test evidence, never commits to or
pushes `main`, never leaves a mutation or any other edit in place, and never
opens pull requests or deletes `verifications/*.md`. Its outputs are issues
filed through [proposal.ts](../../tooling/agents/proposal.ts), cursor updates in
the state comments on issue `#219` through
[scout.ts](../../tooling/agents/scout.ts), and one commit per failing-test
finding on the run's evidence branch. Start with [AGENTS.md](../../AGENTS.md).

## Start a run

A scheduled task starts a fresh scout session every two hours, and the session
claims its own run. No dispatcher starts scouts: each scout session finds and
audits its work itself, so any provider with a scheduler can run it.

1. `git checkout main && git pull --ff-only`. If `./node_modules/.bin/vpx` is
   missing, run `bash .agents/install-environment.sh` (or
   `corepack enable && pnpm install --frozen-lockfile` when Node and pnpm are
   already pinned). If `vpx` or `vp` is not on `PATH`, invoke
   `./node_modules/.bin/vpx` and `./node_modules/.bin/vp`. If a finding needs
   database or browser verification and Compose services are not running, run
   `vp run services:start`.
2. Run `vpx tooling/agents/scout.ts next`. It prints one JSON object:
   - `{"status": "held", "reason": ...}`: `check.holdAtOpen.ready` `agent:ready` or
     `check.holdAtOpen.proposed` `agent:proposed` issues are open, so a new run would only
     add findings nobody has built or triaged yet. Print the reason and exit.
   - `{"status": "idle", ...}`: no run is due, every due run is in flight, or other sessions
     filled `check.maxRunsInFlight` first. Exit.
   - `{"status": "started", "run": {...}, "claim": "<claim>", "evidenceBranch": "scout/<claim>"}`:
     the run is yours. Follow the [run protocol](#run-protocol) with `run.id`,
     `claim`, and `evidenceBranch`.
3. Audit one run per session, then finish with a few lines: the run, the issues filed, the
   findings skipped, and where the cursor moved.

See [Run scheduling and state](#run-scheduling-and-state) for when a run is due and how
claims stay safe across sessions.

### Switching providers

To run the scout on another provider (such as Antigravity, Claude Code cloud, or
another scheduled agent runner):

1. Configure a recurring task on `dmprav/merit` with the prompt
   `Follow .agents/tasks/scout.md`.
2. Give the runner push access to `dmprav/merit` (for evidence branches),
   `gh` authenticated as an `OWNER`, `MEMBER`, or `COLLABORATOR` (required for
   `#219` state comments), and `.agents/install-environment.sh` (or Node, pnpm,
   Docker, and Playwright) so tests run as executable evidence.
3. Run one pass to verify `scout.ts next`, evidence-branch push, `proposal.ts`,
   and `scout.ts advance`, then disable the old provider's schedule. Overlapping
   schedules during cutover are safe because `#219` claims use compare-and-swap.

## Run protocol

You hold one run id, its claim id, and its default `evidenceBranch` from `next`.

1. **Load context.** `vpx tooling/agents/scout.ts context --run <id>`. It first fetches
   `origin main`, so `scanTipSha` is the remote tip, and fails if the fetch does. It fails
   unless the checkout is clean at `scanTipSha`; run the
   `git switch --detach <scanTipSha>` it names and retry. If the checkout has
   changes, stop and report them without advancing the cursor. Once `context`
   passes, move onto your evidence branch at the same commit: if your runner
   assigns a dedicated session branch that it requires you to push to (such as
   Claude Code cloud's `claude/*` branch), run
   `git switch -C <assigned branch> <scanTipSha>`; otherwise use the unique
   `evidenceBranch` returned by `next` (`git switch -C <evidenceBranch> <scanTipSha>`).
   Never commit to or push `main`, and never reuse an older evidence branch across runs.
   `context` prints `run`, `scanTipSha`, `cursor`, `commits`, `changedFiles`,
   `matchedMechanisms`, `concerns`, `openIssues`, `wontfixIssues` (with each
   maintainer rejection `reason`), `skippedFindings`, and, by run kind, `telemetry` (`area` and
   `mechanism` runs, filtered to the target; `capabilitySymmetry` for mechanisms,
   `entryWeights` for `app` and `interfaces/*` areas) or `unreadVerifications`
   (`records`). `commits` and `changedFiles` cover only the target's paths for
   `area` and `mechanism` runs.
2. **Audit the target against `concerns`, in order.** Each concern is a checklist
   below. The order is the weight: spend most effort on the first. Read each
   target file and its precedent in full before claiming a problem. Respect
   `trackedBy` on telemetry hotspots and clone groups: skip what an open or
   `wontfix` issue already tracks unless the root cause is clearly distinct.
3. **Prove each finding** (next section), then file it.
4. **File through `proposal.ts`.** One JSON object per finding on stdin of
   `vpx tooling/agents/proposal.ts` (add `--dry-run` to preview). Details below.
5. **Advance.** After inspection, even when nothing was filed:
   `vpx tooling/agents/scout.ts advance --run <id> --commit <scanTipSha> --claim <claim>`.
   For `records`, add `--pr <highest verification record pull request number read>`.
   Add one `--skipped "<what, where, why minor>"` per evidenced finding you judged
   `minor` (see [What to file](#what-to-file)); `advance` writes them into the state
   comment's summary, outside the parsed state.
   If `advance` fails because the run was superseded, a newer session owns it: stop
   without retrying or editing the state issue. Do not advance when `context` or
   `proposal.ts` failed for an unfiled finding (a `minor` refusal is not a failure); the run is due again once
   `check.startedRunTimeoutHours` pass.

## Evidence rules

A finding without executable evidence is not filed. A brief that cites code nobody
ran is a hypothesis, and the builder pays for testing it.

- **Behavioral bug:** write a failing test at the owning layer (see the testing
  guide), commit only that test to your evidence branch (see the run protocol),
  one commit per finding, and push that branch (`git push -u origin <evidence branch>`).
  Put each failing test in its own new test file, so every evidence commit
  cherry-picks cleanly on its own; the builder may move it into the owning test
  file. Evidence type `failing-test` with `command` (the test run), `output`
  (the failure excerpt), `branch`, `commit`, and `citations` to the production
  code at fault. `proposal.ts` fetches `origin/<branch>` and refuses to file
  unless `commit` is on it.
- **Test gap:** apply a focused mutation to production code (see
  [focused mutation checks](../../docs/guides/testing.md#focused-mutation-checks)),
  run the owning tests, and confirm they still pass. Revert the mutation with
  `git checkout -- <path>` (never `git reset --hard` or `git clean -fd`); leave
  no mutation committed, and never edit applied SQL migrations under
  `foundation/db/database/migrations/*.sql`. Evidence type `surviving-mutation`
  with the command, the passing output, and `file:line` of the mutated code.
- **Anything else** (architecture, duplication, docs drift, security, query
  shape): the output of a command you actually ran, such as `vp run architecture`,
  `vp run code-health`, fallow, or the documented command that shows the problem,
  with `file:line` citations. Evidence type `command`.

`output` is the relevant excerpt only (at most 1500 characters).

## What to file

- **Bar:** there is no per-run finding cap and no fixed reading budget. File what
  is worth a pull request: a reviewer reads the diff, so do not file
  micro-proposals (a one-line wording tweak, a single missing assertion, an
  isolated style nit) unless the evidence shows a real defect or a guarded
  invariant.
- **Impact gates filing.** Every proposal carries `impact` (`who`, `frequency`,
  `consequence`, single lines) and an `impactClass`: `core-workflow` (a path people
  use to do grant work), `data-integrity`, `security`, `code-reduction` (removes
  more code than it adds, including tests, and never adds production lines),
  `guardrail` (adds or tightens an architecture, type, lint, CI, or test check
  that prevents a recurring defect class and may include the minimal cleanup
  required for the new check to pass), or `minor`. State who hits the problem and
  how often. A rare edge case with no named affected user is `minor`.
  Use `guardrail` for enforcement-ladder upgrades. File docs and verification-record
  findings as `code-reduction` or `security`, or as `guardrail` when the fix automates
  a recurring rule. Record other findings of those kinds as skipped. A tooling or
  maintenance-loop bug is `core-workflow` only when it stops CI or the loop from
  working; other tooling quirks are `minor`. `proposal.ts` refuses `minor`. Record
  each evidenced `minor` finding with `advance --skipped` instead, and skip a finding
  already listed in `context`'s `skippedFindings`. The loop prefers fewer,
  higher-impact pull requests: a finding must justify the code it leaves behind.
- **Prove every finding, then file one proposal per bundle.** Bundle only findings
  in one area with the same concern, `kind`, `impactClass`, and `ambiguous` value;
  anything else is filed separately. Pass `evidence` as an array, one entry per
  finding; each renders with its own pick-up command and the work session
  cherry-picks every evidence commit. A single object still works.
- **Do not repeat work** covered by `openIssues` or rejected in `wontfixIssues`;
  read `reason` to honor maintainer taste. `proposal.ts` also refuses a duplicate.
- **`kind`:** `"pr"` (default) for a change one pull request can carry, with a
  self-contained `brief` (`behavior`, `outOfScope`, `precedents`, `plan`,
  `verification`). In `precedents`, cite at least one existing implementation and
  say what to reuse or extend and which behavior to preserve. When the change
  touches a seam, use `brief.contracts` to state settled ownership and type
  contracts. Use explicit `paths` so the renderer includes matched mechanisms
  and their invariants. File `"design"` when no precedent fits, a new cross-capability
  boundary or contract needs design, or the work needs a maintainer decision or
  several pull requests. Fill the bounded `design` fields (`options` 2-3,
  `recommendation`, `prSequence` 2-4 where PR 1 ships alone, `openQuestions` 1-4).
- **Source:** `"run": "<run id>"` on every finding.
- **Fields:** `title`, `why`, `impact`, `impactClass`, `evidence` (`type`, `command`,
  `output`, `citations`, plus `branch` and `commit` for a failing test; or an array of
  them), `change`
  (1-5 single-line bullets), `decision`, `whyNot`, explicit `paths`, and
  `ambiguous: true` whenever intended behavior or a trade-off is unsettled. Keep
  every field a crisp single line (`output` aside). Never pass `agent:*` labels in
  `extraLabels`.

`proposal.ts` labels a `pr` finding `agent:ready` when it is unambiguous, and
`agent:proposed` otherwise (a design, an ambiguous brief, or a follow-up more than
two steps from its finding). It records the tier, which does not decide the label.

### Write the issue for a maintainer scanning the queue

- Write a `title` that names the outcome. Use `why` as the opening paragraph.
  Name the affected person or workflow and the visible consequence at the point
  it occurs. Fill `impact` for the filing gate and proposal context.
- Write `change` as the observable behavior or guardrail the maintainer can
  expect. Put file names, implementation steps, edge cases, and checks in the
  self-contained `brief`. Use `decision` and `whyNot` to record the material
  trade-off and the reason for the choice.
- For a design, write `openQuestions` as the specific choices the maintainer
  needs to make and lead with the blocking question. State which option you
  recommend and why in `recommendation`. For an ambiguous `pr`, put the exact
  question and its options in `decision`, and use `change` for your proposed answer.
- Put the strongest source citation first in the first evidence entry. The issue
  links to that file and line, and the evidence section contains every transcript
  and pickup command. Use `--dry-run` to read the opening as a maintainer would.

For example, use the title “Fix the heading order in decision history”. Write
“Screen reader users navigating the decision overview hear Current decision and
each version at the same heading level, so the relationship is lost” in `why`.
In `change`, ask to nest Version history under Current decision and the versions
under Version history. Put component names and the story check in `brief`.

## Concern checklists

### `bugs-security`

Audit the target end to end across web, server, MCP, and database boundaries.

1. **Behavioral bugs:** logic that contradicts the documented workflow, unhandled
   states, off-by-one and rounding errors (money goes through `@merit/money`),
   races between reads and writes, and error paths that swallow failures.
2. **Authorization and RBAC:** missing or inconsistent checks
   (`capabilities/access/`) in server actions, loaders, API routes, and MCP tools,
   including IDOR and horizontal escalation.
3. **Tenant and organization isolation:** queries, mutations, storage keys, and
   cache entries that do not scope by organization, or accept caller-supplied ids
   across tenants.
4. **Validation and injection:** unvalidated external input, unsafe HTML, URL,
   iframe, or redirect handling, error messages that leak internal state or
   secrets, missing rate or size bounds.
5. **Supply chain and CI:** unpinned GitHub Actions, broad workflow permissions,
   unsafe secret handling.

### `architecture`

Read [architecture](../../docs/foundations/architecture.md),
[mechanisms.config.ts](../../tooling/verification/architecture/mechanisms.config.ts),
and [rule enforcement](../../docs/guides/verification-tooling.md#rule-enforcement).

- Ownership leaks across capabilities, `serverImports` exception creep,
  shared-persistence leaks, and orchestration accumulating in
  `app/src/server/services.server.ts`.
- Views absorbing controller or domain state, save-versus-refresh drift,
  inconsistent draft or revision-baseline recovery.
- Eager router or bundle weight, repeated server-function adapter boilerplate,
  route loader, redirect, and error-translation drift.
- Feature views bypassing `@merit/ui`, `@merit/forms`, or `@merit/tables`;
  money and date boundary inconsistencies.
- Write-owning capabilities drifting on audit events; demo seeders diverging from
  example builders; inconsistent `instrumentService`, `reportError`, or analytics
  wiring.
- Recurring prose or review rules that belong higher on the enforcement ladder
  (lint, types, fallow, mechanisms, architecture tests), and growing `oxlint`
  disables or fallow overrides. File enforcement upgrades as `guardrail` and
  specify how to prove the check catches the past mistake.
- For a `mechanism` run, check every adapter against the mechanism's `invariants`
  and `docs`.
- **Guardrail:** honor
  [design boundaries around behavior](../../docs/foundations/architecture.md#design-boundaries-around-behavior):
  "Neither implementation size nor the number of layers establishes its quality."
  Never propose splitting a file because of line count or density metrics. Every
  finding fixes a real coupling, ownership, bundle, invariant, or enforcement
  problem. Use `"kind": "design"` when the fix spans several pull requests or
  needs a maintainer architecture choice.

### `tests`

Read the [testing guide](../../docs/guides/testing.md) and
[verification guide](../../docs/guides/verification.md).

- **Owner feedback:** inspect merged pull requests in `commits` for review
  comments that asked to change, move, merge, or remove tests. Each is a defect
  pattern; scan the whole target for it.
- **Seven dimensions**, for the target's tests across all layers side by side:
  1. Owning layer: verified at the lowest layer that can observe it?
  2. Overlap: repeats another layer without
     [justification](../../docs/guides/testing.md#justify-overlapping-coverage)?
  3. Worth testing: asserts an outcome or contract, not call counts, framework
     behavior, discarded implementations, or restated constants?
  4. One behavior: independent setup, so rules fail independently?
  5. Assertion strength: would it fail if the rule broke? Prove a suspected gap
     with a surviving mutation.
  6. Test data: deciding values explicit; owning capability fixtures rather than
     demo records picked by position?
  7. Cohesion: consistent naming and fixtures, no near-duplicates differing only
     in incidental input?
- Include the owning package's full test command (`vp run @merit/<pkg>#test`) in
  the brief so coverage thresholds run, plus any touched integration, component,
  or browser suites.
- **Guardrails:** never propose removing the only test of a guarantee, lowering
  coverage thresholds, narrowing measured scope, adding coverage-ignore
  directives, or skipping a test, except as `ambiguous: true` for explicit owner
  approval ([coverage policy](../../docs/guides/testing.md#coverage-policy-changes)).
  Do not mix test cleanup with production edits; file production bugs separately
  (bundling above never merges different kinds).

### Deleting code

Dead code, duplicated logic, and overlapping or redundant tests are first-class
findings under `simplification` and `tests`. Find them in the fallow reports in
`telemetry` and the architecture checks (`vp run code-health`, `vp run architecture`)
you already run, and file them as `code-reduction` with the command output as
evidence. Their pull requests must remove more code than they add and never add production
lines. Pruning stale docs or verification records counts too.

### `simplification`

Read [coding conventions](../../docs/guides/coding-conventions.md) and
[engineering principles](../../docs/foundations/principles.md).

1. **Cross-file production clones** in `telemetry.cloneGroups` that can collapse
   onto an existing shared contract.
2. **Dead indirection:** pass-through wrappers, single-caller abstractions, and
   adapter glue that protects no boundary.
3. **Tangled modules** mixing unrelated responsibilities that can be simplified
   without changing capability boundaries.

**Guardrail:** preserve exact external behavior. No speculative rewrites,
stylistic churn, or LOC-driven splitting; every finding must measurably delete
complexity or duplication. Hand boundary redesigns to `architecture`.

### `mcp-db`

Audit MCP tools (`capabilities/*/ai`, `interfaces/mcp`, `app/tests/evals/mcp`) and
database layers (`foundation/db/`, capability repositories).

1. **Contracts and evals:** missing or weak MCP evals for real tool behavior,
   schema or permission mismatches between tools and domain services, tool
   contracts that invite agents to misuse mutations.
2. **Queries and indexes:** N+1 loops, unbounded `SELECT`s on growing tables, hot
   filter or join columns without a Drizzle index.
3. **Write integrity:** multi-step mutations missing transactions,
   revision checks, or idempotency guards.
4. **Guardrail:** never propose modifying or deleting applied SQL migrations under
   `foundation/db/database/migrations/*.sql`.

### `docs`

Read the [documentation guide](../../docs/guides/documentation.md) and
[docs/README.md](../../docs/README.md). Check docs affected by `commits` and every
document in the target against the code they describe. Prefer **shrinking,
pruning, and fixing real contradictions**:

- content superseded by a later decision, workflow, or implementation;
- explanations duplicated from their primary home (replace with a link);
- descriptions of code, commands, screens, or options that no longer exist;
- documents without a distinct reader task (merge into the owning page);
- detail that types, config, stories, or examples already explain;
- empty or redundant docs (remove and update inbound links);
- drift in the [drive-merit feature maps](../skills/drive-merit/SKILL.md#feature-maps-user-pov)
  when routes, workflows, or primary ARIA handles change.

**Guardrails:** file only `code-reduction` or `security` findings (otherwise record
them as skipped); cite the rule in the documentation guide a finding breaks; prefer
removal to rewriting; when code and docs disagree and intent is unclear, set
`ambiguous: true`. Skip a one- or two-line wording tweak unless it misleads
callers into bugs. Include `vp run check:docs` (and the public-doc checks in
`interfaces/site/src/features/docs/README.md` for site docs) in the brief.

### `verification`

Read the [verification guide](../../docs/guides/verification.md) and
[verification tooling](../../docs/guides/verification-tooling.md).

- **Inputs:** every file in `unreadVerifications`, with the pull request
  description and review threads when context is needed. For recurrence counting,
  also read records removed in the last 4 weeks:
  `git log --since='4 weeks ago' --diff-filter=D --format='commit %H' --name-only -- 'verifications/*.md'`
  (prior contents: `git show <commit>^:verifications/<pr>.md`).
- **Classify and count causes:**
  1. Could not verify: environment, runtime, credential, host, or unrelated check
     blockers.
  2. Did not verify: compare against the
     [verification guide](../../docs/guides/verification.md#verification); a skip
     the policy disallows is actionable once.
  3. Dismissed review findings: reviewer, request, dismissal reason; an invalid
     dismissal is actionable once.

  A cause recurs when it appears in **two or more records** inside the 4-week
  window. Leave harmless one-offs alone. File fixes only as `code-reduction`,
  `security`, or `guardrail`. Record other findings as skipped.

- **Fix routing:**
  - Environment blocks a check: update `.agents/install-environment.sh` or
    document the blocker.
  - Agents misjudge a documented check: tighten the owning guide.
  - CodeRabbit or Greptile repeats dismissed findings: tighten `.coderabbit.yaml`,
    `.greptile/rules.md`, or `.greptile/files.json` (keeping the parity
    `tooling/verification/docs.test.ts` verifies).
  - `feature-reviewer` repeats dismissed findings: tighten
    [review.md](../skills/build-feature/review.md) (within its 95-line, 4800-byte
    budget) or
    [mechanisms.config.ts](../../tooling/verification/architecture/mechanisms.config.ts).
  - An unexplained CI flake or invalid dismissal: file a focused diagnosis issue
    citing the pull requests and the unchecked gap.
- **Never delete `verifications/*.md`.**
  [prune-verifications.yml](../../.github/workflows/prune-verifications.yml)
  opens a weekly PR to remove records at least 7 days old once `prNumber <= records.lastPrNumber`.

## Run scheduling and state

`scout.ts due` reads the fetched `origin/main` and the state in the comments on issue
#219, so the checkout need not be at the scan tip, and lists the due runs without claiming
any; use it to look. `scout.ts next` applies the hold, lists the same runs, and claims the
first through `start`, which records it as in flight in those comments, so no other session
claims it while its session works, and gives it a claim id and default `evidenceBranch`.
`scout.ts start --run <id> ...` claims named runs by hand and prints them as
`{id, claim, evidenceBranch}` and, as `alreadyStarted`, any it found already in flight.
A run whose session ended before `advance` stays in flight until
`check.startedRunTimeoutHours` pass, then is due again.

`check.maxRunsInFlight` limits how many runs are in flight at once: `due` lists
the due runs that fit under it, counting runs already started, and `start` refuses
to exceed it. When more are due, `deferred` counts the rest; they wait for a later
session. A run is in flight while its cursor holds `startedAt` within
`check.startedRunTimeoutHours`, whatever `lastRunAt` says; `due` does not list it
until its session runs `advance` or the timeout passes, which retries a crashed
session. Both live in `SCOUT_RUN_POLICY`.

The state is a chain of comments on the pinned state issue, #219. Each comment ends with
a recognized agent footer, is posted by a trusted author (`OWNER`, `MEMBER`, or `COLLABORATOR`), and
carries one marker,
`<!-- merit-scout-state-v2: {"seq": <n>, "parent": <id>, "state": { "<run id>": cursor }} -->`:
the whole state after the write, the id of the comment it was computed from (`null` for the
first), and a count. Only [scout.ts](../../tooling/agents/scout.ts) writes it, through REST issue
comments, so every provider (including cloud runners whose proxies block the Git Data API) shares
the same state store; a session never posts, edits, or deletes a state comment by hand.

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

Overlapping sessions are safe: they may claim at the same time, and the in-flight limit holds
across them; `next` moves on to the next due run when another session claimed the first. `due` only reads. State comments
accumulate with every write. Nothing compacts them yet, so each command lists all of #219's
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
