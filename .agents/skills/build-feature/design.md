# Architecture design gate

Use this gate inside [build-feature](SKILL.md) to settle ownership, interfaces,
access paths, and seams before writing code.

Read [architecture](../../../docs/foundations/architecture.md) and
[engineering principles](../../../docs/foundations/principles.md) first.

## 1. Assess precedent fit

During [grounding](SKILL.md#1-ground-the-request), classify precedent fit as
**Strong** or **Weak / None**.

Use **Weak / None** and run steps 2–4 when any of the following applies:

- the change introduces a new capability or moves ownership across capabilities,
  interfaces, or `app/`;
- no existing screen, controller, operation, or worker matches the core state
  machine or orchestration shape;
- the change adds a new persistence, locking, recovery, or concurrency pattern;
- the change introduces an async/worker runtime, external provider, or new trust
  or authorization boundary;
- the change introduces a shared registry, tool catalog, or cross-capability
  contract.

### Check for incremental erosion

For **Strong** precedent, answer these questions about the proposed change.

- Does it add a boolean control flag, a method to an existing `*Service` or
  `*Operations` interface, or a prop to a shared UI component?
- Does it add a database query or cross-layer wire schema, or add or change a
  lock scope?
- Would it create a third copy of a helper or handler prologue?

If any trigger applies, fill in both **Ownership & contracts** and **Access paths
& concurrency** with specifics in place of `Precedent-defined`. Sketch the
concrete contract or seam, including the shared primitive to extract for a third
copy. State any effects on queries, locks, and retries, or record that they are
unchanged. If the plan adds or changes a shared contract or lock, run
`architecture-reviewer` on the brief using the
[pre-code architect review](#4-pre-code-architect-review).

## 2. Design it twice

Before proposing an architecture to the requester, explore distinct shapes so the
first idea that compiles does not become the permanent boundary
([match the best precedent](../../../docs/foundations/principles.md#match-the-best-precedent)).

Spawn **2–3 fresh read-only subagents in parallel** with the grounded facts (domain
behavior, candidate paths, matched `mechanisms.ts` output, and relevant guides).
Give each subagent a different design constraint:

1. **Minimal deep interface:** hide complexity behind 1–3 high-leverage entry
   points with narrow, type-preserving contracts and strong locality.
2. **Ownership and data-access first:** design around capability `business`
   ownership, relational facts, bounded queries, narrow locks, and crash recovery.
3. **Seams and testability (optional third when multiple transports or external
   I/O exist):** design around explicit ports/adapters so callers and tests cross
   the fewest, highest seams.

Each subagent returns:

- owning package/layer and concrete TypeScript contract or schema sketch;
- what complexity sits behind the seam and what callers must know;
- query, lock, and failure/recovery behavior;
- main trade-offs and risks.

Compare the proposals on **depth** (leverage per unit of interface), **locality**
(where future changes concentrate), **type preservation across seams**, and
**query/lock bounds**. Present a concise comparison and one opinionated
recommendation (or hybrid) to the requester — not an unranked menu.

## 3. Architecture grill

Follow [grill](../grill/SKILL.md) for a short **Architecture & Interface** round
covering only consequential decisions the guides do not already settle:

- capability and package ownership (keeping business rules out of `app/` and
  `interfaces/`);
- public module interfaces and type preservation across dispatch or transport
  seams (typed registries and discriminated unions instead of untyped payloads);
- persistence shape, access paths, indexes, lock scope, and crash/retry recovery
  (never holding database locks across external I/O);
- trust boundaries, authorization/revocation checks, and what data crosses
  external boundaries;
- the test seams — prefer the fewest, highest seams that observe each invariant.

Include concrete TypeScript interface or schema sketches in the brief's
**Ownership & contracts** section when prose alone would leave types ambiguous.
When a choice has lasting trade-offs, include a
[decision record](../../../docs/decisions/README.md) in the change.

## 4. Pre-code architect review

Once the brief is drafted — before presenting it for final requester approval (or
before delegating if a brief was revised) — start one fresh read-only
`architecture-reviewer` subagent following
[architecture-review.md](architecture-review.md#pre-code-brief-review).

Pass **only**:

- the drafted brief (including contracts, data model, and access paths);
- the candidate paths and `mechanisms.ts` output;
- the base branch.

Do not pass your design-it-twice reasoning or conversation transcript. Triage
findings before asking the requester for final approval:

- **Revise the brief** for any ownership, type-erasure, lock/query, or mechanism
  issue. If the brief was already approved, obtain the requester's explicit
  agreement on every revision per [grill](../grill/SKILL.md#write-and-approve-the-brief)
  before delegating.
- **Reject** only with a concrete citation from a guide, ADR, or brief requirement.
- If the approved brief spans multiple vertical concerns or exceeds one clean
  builder context, run [slice-feature](../slice-feature/SKILL.md) before delegating.
