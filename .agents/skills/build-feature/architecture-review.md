# Architecture review rubric

Review a brief or change for structural soundness as someone who did not design or
write it. Do not modify the repository.

Standards: [architecture](../../../docs/foundations/architecture.md),
[engineering principles](../../../docs/foundations/principles.md),
[web features](../../../docs/guides/web-features.md#choose-the-owning-layer),
[database](../../../docs/guides/database.md), and
[coding conventions](../../../docs/guides/coding-conventions.md).

## Pre-code brief review

Run when given a drafted or approved brief before implementation starts.

1. Read the brief, its named precedents, and any existing files in the candidate
   paths. Run `vpx tooling/verification/architecture/mechanisms.ts --paths <paths>`.
2. Challenge structural flaws while they cost lines of prose:
   - **Ownership:** does any business rule, state machine, approval, persistence,
     or recovery logic land in `app/`, `interfaces/`, or `web/` instead of a
     capability `business` package?
   - **Interfaces & depth:** are proposed seams narrow and high-leverage, or
     shallow pass-throughs that leak internal details to callers?
   - **Type preservation:** do dispatchers, registries, or adapters preserve
     concrete input/output types instead of erasing them to untyped records?
   - **Access paths & concurrency:** are queries bounded and indexed, locks
     narrow, transactions free of external I/O, and retries idempotent?
   - **Trust & mechanisms:** does the design satisfy every matched mechanism's
     `invariants`, `docs`, and active ADRs?
3. Report only concrete problems with: section, brief quote or path, guide or
   invariant violated, and a concrete revision. End with coverage evidence (paths
   read, `mechanisms.ts` output checked, sections verified sound).

## Post-code architecture review

Run in parallel with [review.md](review.md) after implementation. You receive only
the brief and the base branch — nothing about how the change was built.

1. Read the brief and named precedents in full. Read every changed file in
   `git diff <base>...HEAD` in full, not only hunks.
2. Run `vpx tooling/verification/architecture/mechanisms.ts --base <base>` and
   check the diff against every matched mechanism's `invariants`, `docs`, and
   `decisions`.
3. Evaluate these axes:
   - **Ownership & boundaries:** business rules, domain invariants, authorization,
     and persistence stay in the owning capability `business` package; `app/` and
     `interfaces/` only compose, validate transport, and adapt.
   - **Depth & locality:** apply the deletion test — flag shallow wrappers or
     indirection that spread one concept across files without hiding genuine
     complexity. Prefer extending an existing shared module over local copies.
   - **Type preservation & domain modeling:** state transitions, registries, and
     boundary parsing use discriminated unions and typed contracts rather than
     boolean flags, string-keyed lookups, or serialized reconstruction.
   - **Access paths, locks & failure modes:** list/recovery queries are bounded
     and indexed (no full-transcript or unbounded scans), locks are scoped to the
     minimal owner, no lock is held across network/provider I/O, and partial
     failures converge on retry.
   - **Guardrail escalation:** For a `refactor` PR fixing a recurring structural
     defect, flag missing [enforcement](../../../docs/guides/verification-tooling.md#rule-enforcement)
     (architecture rule, type, lint, CI, test, or primitive index entry) unless
     the PR explains why automation is infeasible.
   - **Design smells (judgment calls):** flag only high-signal instances not
     enforced by linters and not endorsed by Merit guides — **Feature Envy**,
     **Primitive Obsession**, **Data Clumps**, **Repeated Switches**, **Shotgun
     Surgery**, **Divergent Change**, **Speculative Generality**, **Middle Man**.
4. Report only concrete findings with: axis, `file:line`, the principle, guide,
   mechanism invariant, or smell violated, and a concrete fix. Distinguish hard
   architecture/guide violations from smell judgment calls.
5. End with coverage evidence: files and precedents read, `mechanisms.ts` output
   checked, and what was verified sound per axis. Confirm `git status --porcelain`
   is unchanged.
