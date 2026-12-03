---
name: slice-feature
description: Break an approved feature spec, ADR, or large brief into a dependency graph of vertical tracer-bullet slices with explicit blocking edges, builder tiers, and landing strategy. Use when a feature spans multiple layers, new boundaries, or exceeds one clean build-feature pass.
---

# Slice a feature into vertical tracer bullets

Split a large or greenfield feature into small, verifiable slices so each builder
stays inside a fresh context window and structural flaws are caught on Slice 1
before later slices build on top of them.

Read [AGENTS.md](../../../AGENTS.md) and
[build-feature](../build-feature/SKILL.md) first.

## 1. Gather context

Start from the approved feature brief, [decision record](../../../docs/decisions/README.md),
or spec from the current conversation (or path/issue the requester passes). Read
the owning [domain concepts](../../../docs/domain/concepts.md), relevant guides,
and any `mechanisms.ts` output for the target packages.

Look for **prefactoring** work first: simplifying or extracting a seam so the
feature lands cleanly without routing around legacy code
([subtract before you add](../../../docs/foundations/principles.md#subtract-before-you-add)).

## 2. Draft vertical slices

Break the work into **tracer-bullet slices** with explicit `Blocked by` edges:

- **Vertical, not horizontal:** each slice delivers a narrow, end-to-end verifiable
  outcome (e.g., capability schema + domain command + integration test, or typed
  tool registry + first registered tool + parity test) rather than an untested
  layer dump.
- **Sized for one fresh context:** one builder session can implement, test, and
  verify the slice cleanly without cutting corners.
- **Prefactoring first:** any seam extraction or cleanup lands in an early slice
  that blocks the slices needing it.
- **Foundation slice establishes the precedent:** for novel capabilities, Slice 1
  locks down the owning capability's contracts, schema/locks, and primary test
  seam using `foundation-builder` (Opus); later slices that mirror that pattern
  use `feature-builder` (Sonnet).
- **Wide refactor exception:** when a mechanical change fans across many packages
  and cannot land green in one vertical slice, sequence it as **expand–contract**
  (expand with new form → migrate call sites in bounded batches blocked by expand
  → contract/delete old form blocked by all migrate batches).

## 3. Quiz the requester

Present the proposed graph as a numbered list showing for each slice:

- **Title** and **Builder tier** (`foundation-builder` or `feature-builder`)
- **Blocked by** (slice numbers that genuinely gate it, or `None`)
- **Outcome & verification** (what end-to-end behavior works and how it is verified)

Also propose the **landing strategy**:

- **Sequential PRs to `main` (default):** each slice opens and merges its own PR
  through CI, automated review, and independent review so later slices branch from
  verified code.
- **Integration branch (exception):** use one shared feature integration branch
  only when slices cannot land behind a safe boundary on `main` independently.

Ask the requester:

1. Does the granularity feel right, or should any slices merge or split?
2. Are the `Blocked by` edges minimal and accurate?
3. Confirm the landing strategy (default: sequential PRs to `main`) and storage
   (default: local `.tmp/slices/<slug>/`; optional: GitHub issues).

Iterate until the requester approves.

## 4. Write the slice files

By default, write one file per slice under `.tmp/slices/<slug>/<NN>-<slice>.md`
(numbered from `01` in topological order, blockers first). Keep `.tmp/slices/`
untracked and gitignored — never commit slice files.

Only publish slices as GitHub issues when the requester explicitly asks for
issue-tracker visibility: use `gh issue create` locally, or REST
(`gh api repos/<owner>/<repo>/issues -f title=... -f body=...`) where GraphQL is
blocked; if issue creation is unavailable in the current environment, keep the
slice files local under `.tmp/slices/` and report that publication was skipped.
Never apply `agent:ready` unless the requester explicitly wants the autonomous
loop to pick up a precedent-backed slice.

Use this shape for each slice file:

```markdown
# <NN>: <Slice title>

- **Feature:** <slug or ADR/issue link>
- **Builder:** `foundation-builder` | `feature-builder`
- **Landing:** `pr-to-main` | `integration-branch (<branch>)`
- **Blocked by:** <NN list, or None>
- **Status:** ready | in-progress | done (<PR # or commit>)

## Outcome

<One sentence: verifiable end-to-end behavior this slice delivers>

## Scope and contracts

<Agreed rules, owning capability/layer, interfaces/schema touched, and explicit
out-of-scope items deferred to later slices>

## Precedents and seams

<Precedents to follow — including earlier slices once merged — and test seams>

## Acceptance criteria and verification

- [ ] <Checkable behavior criterion>
- [ ] <Targeted verification commands from docs/guides/verification.md>
```

## 5. Execute the frontier

Before delegating a novel capability or foundation slice (when `slice-feature`
was invoked directly from a spec or ADR rather than after
[build-feature](../build-feature/SKILL.md#2b-architecture-gate-when-precedent-fit-is-weak-or-none)),
confirm the parent feature completed [design.md](../build-feature/design.md)
(or run the architecture gate for the novel boundary first). Keep already-settled
product behavior approved without re-grilling it.

Work slices whose `Blocked by` entries are all `done`:

1. Refresh the remote landing branch first so dependent slices include merged
   prerequisites, then create an isolated worktree per slice:
   - **Sequential PRs to `main`:**
     `git fetch origin main && vp run worktree:create <slug>-<NN> --base origin/main`
   - **Integration branch:**
     `git fetch origin <integration-branch> && vp run worktree:create <slug>-<NN> --base origin/<integration-branch>`
     (or omit `git fetch` and pass `--base <integration-branch>` when the
     integration branch is local-only)
2. Run [build-feature](../build-feature/SKILL.md) phases 3–5 for that slice using
   its tagged builder (`foundation-builder` or `feature-builder`) and parallel
   `architecture-reviewer` + `feature-reviewer` reviews. Skip re-grilling behavior
   already settled in the parent spec; stop and ask only if the slice uncovers an
   unsettled decision. Target each slice PR at its landing branch: `main` for
   sequential PRs, or `<integration-branch>` for integration-branch slices (or
   merge directly into `<integration-branch>` when it is local-only).
3. Update the slice file's `Status` once merged, clean the worktree with
   `vp run worktree:clean <slug>-<NN>`, and advance to the newly unblocked frontier.
4. For **integration-branch** mode, once every slice is `done`, refresh
   `origin/main` and the integration branch (`git fetch origin main <integration-branch>`
   when remote), check out the refreshed integration branch (or open a worktree
   at `origin/<integration-branch>`, or `<integration-branch>` when local-only)
   so `HEAD` holds all merged slices, and remove any slice `verifications/*.md`
   files added on the integration branch so the diff against `origin/main`
   carries only the final PR's own verification record. Then run
   [build-feature](../build-feature/SKILL.md#4-review-independently) phases 4–5
   against `origin/main` (parallel review, triage/fixes, verification record,
   and final PR into `main`) before considering the feature complete.
5. For multi-session features, log slice progress with `vp run agent:ledger` and
   use [handoff](../handoff/SKILL.md) between sessions.
