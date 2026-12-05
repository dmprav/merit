---
name: build-feature
description: Plan, build, and review a Merit product feature end to end. Grills the requester on behavior, applies a precedent-based architecture gate, slices large features when needed, delegates to a tiered builder subagent, and runs parallel independent architecture and feature reviewers before opening a pull request. Use when asked to implement a user story, product feature, or new screen or workflow in Merit.
---

# Build a feature

Turn a request into a pull request the requester can merge with little checking.
The requester spends attention in one place, approving the
[feature brief](#2-grill-until-the-brief-is-approved); the rest is verified before
they see it.

Most poor results come from code written without a strong existing example to
match. Every phase anchors the work to the best established precedent and makes
each departure from it explicit and approved.

Read [AGENTS.md](../../../AGENTS.md) first. Its guidance applies throughout.

## Roles

**Separate agents share the work so judgment stays with the session that talked
to the requester, and each check starts without the context that would bias it.**

| Role                  | Owns                                                                           | Instructions                                     |
| --------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------ |
| This session          | Grounding, design gate, grilling, brief, slicing, triage, the PR               | This file & [design.md](design.md)               |
| Builder               | Implementing the approved brief, its tests, checks, screenshots                | [build.md](build.md)                             |
| Architecture reviewer | Pre-code brief review and post-code ownership, depth, types, locks, and smells | [architecture-review.md](architecture-review.md) |
| Feature reviewer      | Independently checking behavior, scope, reuse, mechanisms, tests, and UI       | [review.md](review.md)                           |

Delegate the Builder and both Reviewers to separate subagents told to follow
their instructions file and given only the inputs for that role. Keep both
Reviewers read-only where your harness supports tool restrictions. Harnesses that
read preconfigured agent definitions in `.claude/agents/` can start:

- `foundation-builder` (Opus) for novel-architecture or foundation slices (weak/no
  precedent, new capability, schema/lock model, or shared contract);
- `feature-builder` (Sonnet) for precedent-backed features and follow-on slices;
- `architecture-reviewer` (Opus) and `feature-reviewer` (Opus) in parallel for
  post-code review, and `architecture-reviewer` alone for pre-code brief review.

Without subagents, do these yourself, rereading files from disk for review, and
say in the PR that the review was not independent.

## 1. Ground the request

Before asking anything, learn what the codebase already answers.

1. Read the relevant [workflow](../../../docs/workflows/README.md) and
   [domain concepts](../../../docs/domain/concepts.md) for the business behavior.
2. Find **candidate precedents** for each part: screen or story, controller, data
   adapter, business operation, and tests. Start from
   [find an existing workflow](../../../docs/guides/web-features.md#find-an-existing-workflow),
   then search for screens that present similar records or actions.
3. Choose the best candidate, not the first. Compare at least two where they
   exist, rendered in Storybook or the demo as well as in code. Prefer the one
   built most recently and most carefully: a local README or MDX, stories for its
   states, focused tests, shared components rather than local copies, and recent
   history (`git log --format='%cs %s' -- <path>`). A screen the guides name is
   usually a deliberate example. Note why the choice beat the alternative.
4. Note what each precedent offers to reuse: shared components and patterns from
   [UI development](../../../docs/guides/ui.md), controller and recovery behavior,
   test files, fixtures, and helpers.
5. Run `vpx tooling/verification/architecture/mechanisms.ts --paths <candidate paths>`
   for the packages you expect to touch so relevant guides and active decision
   records inform the brief.
6. **Assess precedent fit** as **Strong** or **Weak / None** using the triggers in
   [design.md](design.md#1-assess-precedent-fit).

## 2. Grill until the brief is approved

Follow the [grill](../grill/SKILL.md) skill to interview the requester and
approve the brief. For a feature, the interview also covers:

- Where relevant: who acts and with what authority; states and transitions;
  validation and business rules; what is saved and audited; empty, long, and
  missing content; failed saves, conflicts, and recovery; MCP and other interfaces.
- When persistence changes, follow the [database schema guide](../../../docs/guides/database.md)
  and settle entity cardinality, primary/foreign keys, SQL `CHECK` invariants,
  deletion/cascade lifecycle, and query/index access paths before writing code.
- Show the chosen UI precedent and the runner-up, and ask which the new screen
  should match. This question prevents most UI that looks worse than its neighbors.

### 2a. Strong-precedent changes

For **Strong** precedent, apply the [incremental erosion check](design.md#check-for-incremental-erosion)
before marking brief fields `Precedent-defined`. Reapply the check when the plan
changes during the build, before approving the departure.

### 2b. Architecture gate (when precedent fit is weak or none)

Whenever Step 1.6 classified precedent fit as **Weak / None**, follow
[design.md](design.md) before writing code:

1. Run **Design it twice** (2–3 parallel fresh subagents with competing design
   constraints) and present a concise comparison with one opinionated
   recommendation.
2. Run a short **Architecture & Interface** grill to settle ownership,
   type-preserving contracts, access paths/locks, and test seams.
3. Run a **Pre-code architect review** on the drafted brief with a fresh
   read-only `architecture-reviewer` subagent and fold triaged fixes into the
   brief before requesting final approval (if run after approval, confirm any
   brief revision with the requester per [grill](../grill/SKILL.md#write-and-approve-the-brief)).

### 2c. Slice large features

If the approved brief spans multiple new layers or concerns (for example, new
persistence + worker runtime + tool catalog + UI) and would strain one builder
context, run [slice-feature](../slice-feature/SKILL.md) to split it into vertical
tracer-bullet slices (defaulting to sequential PRs to `main`, with an
integration-branch option when slices cannot land independently) before building.

The builder is the brief's reader. Write it in this shape:

```markdown
## Feature brief

**Outcome:** <one sentence: who can now do what, and why it matters>

**Evidence:** <what product decision could change after release, which existing
metric, new signal, or observation would inform it, and who will revisit it
when>

**Precedent fit:** <Strong | Weak / None — and why>

**Builder:** <feature-builder (Sonnet) | foundation-builder (Opus)>

**Behavior:** <agreed rules, states, edge cases, and interface effects, as
checkable bullets>

**Out of scope:** <what was discussed and deliberately excluded>

**Precedents:** <file paths; for each, what to reuse and why it beat the alternative>

- UI: <screen, story, and its stylesheet>
- Behavior: <controller, data adapter, business operation>
- Tests: <test files, fixtures, and helpers to mirror>

**Mechanisms & invariants:** <applicable mechanisms, guide and decision links,
and active invariants from the Step 1.5 `mechanisms.ts --paths` output; "None" if none apply>

**Ownership & contracts:** <owning capability/layer, public interfaces, and
concrete TypeScript type/registry sketches for new or changed seams;
"Precedent-defined" only for Strong precedent with no Step 2a trigger>

**Data model:** <tables/columns added or altered, PK/FK strategy, SQL `CHECK`
invariants, covering FK/query indexes, and cascade/retention behavior; "None" when
persistence is unchanged>

**Access paths & concurrency:** <bounded/indexed read and recovery queries, lock
scope, external I/O boundaries, and retry/failure convergence; "Precedent-defined"
only when unchanged under Strong precedent with no Step 2a trigger, or "None"
when there are no access paths or concurrency concerns>

**Test seams:** <fewest, highest seams at which each invariant is verified;
"Precedent-defined" when precedent fit is Strong>

**Plan:** <owning capability and layer for each change, from the web features
guide; the business operation; shared components to use or extend>

**Departures:** <each place the plan differs from a precedent, and the concrete
requirement that justifies it; "None" is a good answer>

**Verification:** <targeted checks from the verification guide, leaving full
suites to CI; UI states and widths to screenshot beside the precedent>
```

The approved brief is the contract for the builder, the reviewers, and the PR.

## 3. Delegate the build

Start the chosen builder (`foundation-builder` when **Builder** is Opus / novel
foundation, `feature-builder` otherwise) with the approved brief, the base branch,
and a screenshot directory outside the repository. Send nothing else: no
conversation summary or extra advice. Anything the builder needs belongs in the
brief. When running parallel workers or isolating a mutating worker from the
primary checkout, create a dedicated worktree with `vp run worktree:create <slug>`
(which allocates collision-free ports and a dedicated Postgres database), inspect
active worktrees with `vp run worktree:list`, and remove it afterward with
`vp run worktree:clean <slug>`.

The builder stops and returns a question instead of guessing when it meets a
behavior choice the brief does not settle or a departure the brief does not
approve. For each one, answer from the code and docs where they decide it, ask the
requester otherwise, and update the brief. Then send the answer to the builder,
or start a fresh one with the updated brief when the change is large. Optional
for short single-session builds, but for multi-round or multi-session builds
record approved brief rulings in the local ledger
(`vp run agent:ledger -- log --slug <slug> --run-id <run-id> --phase brief ...`)
and follow [handoff](../handoff/SKILL.md) whenever work spans sessions or
context windows.

When the builder reports completion, check its work before review:

- Open the screenshots and compare them with the precedent yourself. Send back any
  difference the brief does not explain.
- Read `git diff --stat <base>...HEAD`. Every file should sit where the **Plan**
  says; unexpected files mean an unplanned departure.

## 4. Review independently

Start **two fresh read-only reviewers in parallel** so structural critique and
behavior/test/UI verification do not crowd each other out:

1. **`architecture-reviewer`** following
   [architecture-review.md](architecture-review.md#post-code-architecture-review),
   given only the brief and the base branch.
2. **`feature-reviewer`** following [review.md](review.md), given only the brief,
   the base branch, and its own screenshot directory (when UI changed).

Do not pass the builder's report, reasoning, or screenshots, or your view of the
change, to either reviewer. Keep their findings separate under **Architecture**
and **Behavior, Tests & UI** rather than merging or reranking across axes.

Triage each finding:

- **Fix** by default. Return the findings to the builder as written.
- **Reject** only with a concrete reason from the brief, a guide, or a precedent.
  "Minor" or "out of scope" is not a reason for a finding about UI, reuse,
  architecture, code, or tests.
- **Ask the requester** when a finding questions agreed behavior.

A review with no findings counts only if it shows what it checked: the files and
precedents it read, the `mechanisms.ts` output, the screenshots it compared (for
`feature-reviewer`), and each rubric section. Confirm `git status --porcelain` is
unchanged after both reviews. Otherwise run the incomplete review again. After
fixes beyond a few lines, rerun fresh reviewer(s) for the affected axis (both axes
when fixes touch boundaries or interfaces). Stop after two rounds and carry what
remains to **Follow-ups**. For multi-round reviews, log triage rulings (`fix`,
`reject`, or `ask`) with
`vp run agent:ledger -- log --slug <slug> --run-id <run-id> --phase review ...`
so `summary` feeds `verifications/<pr>.md` and any later handoff cleanly.

## 5. Hand off

Commits follow the
[commit conventions](../../../docs/guides/development.md#commit-changes). Open a
draft pull request with the [repository template](../../../.github/pull_request_template.md),
keeping the description concise rather than pasting the approved brief:

- **Why:** 1–2 sentences on the outcome and the issue link.
- **What changed:** concise bullets for the resulting behavior, key departures,
  and the **precedents** reused (file/story paths for review).
- **Follow-ups:** links to [follow-up issues](../../../docs/guides/development.md#file-follow-ups-as-issues)
  filed for unresolved findings or concrete friction, and open decisions for the
  maintainer; omit when empty. File them once the draft is open, then add the
  links.

Then add the [verification record](../../../docs/guides/verification.md#record-verification):
the checks from the brief's **Verification** and their results, gaps, review
findings rejected with their reasons, and for UI changes the stories/routes,
states, and widths compared, as
[UI verification](../../../docs/guides/ui-verification.md#verification) asks.
Attach side-by-side screenshots to the pull request where possible. Mark the
pull request ready.

Automated PR review (CodeRabbit and Greptile) runs after the pull request opens.
Triage its comments like reviewer findings, and add any you reject to the
record.

## 6. Learn from escapes

When the requester finds a problem the review missed, fix it and move prevention
up the [rule-enforcement ladder](../../../docs/guides/verification-tooling.md#rule-enforcement)
in the same pull request:

- First prefer a static check, lint rule, Storybook assertion, or regression
  test that catches the whole class.
- When no automated check can decide it, tighten the owning guide and, for a
  cross-cutting mechanism, add a single-line invariant in
  [mechanisms.config.ts](../../../tooling/verification/architecture/mechanisms.config.ts)
  (capped at 3 per mechanism). Keep [review.md](review.md) and
  [architecture-review.md](architecture-review.md) universal rather than
  accumulating domain-specific escape lists.
- When the cause was a weak brief, architecture gate, or precedent choice, tighten
  [grounding](#1-ground-the-request), [design.md](design.md), or the
  [brief](#2-grill-until-the-brief-is-approved) here instead.
