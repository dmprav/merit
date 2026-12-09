# Checking architecture changes

Run `vp run architecture` after moving code or changing dependencies. It checks
package and runtime boundaries with JS Boundaries, library and I/O ownership
with native lint rules, dependency cycles within and across capabilities, capability TypeScript
program isolation, and the [cross-cutting mechanisms map](#inspect-cross-cutting-mechanisms).
The pre-commit hook and `vp run ready` run the same command. Dependencies need a
matching permission in the
[ordered dependency policies](../../tooling/verification/architecture/dependency-policies.ts).
Layer permissions cover the usual dependency directions. More specific rules
enforce source roles, public exports, and approved server integrations.

Package `exports` define the public API. Importing another capability's server
code also requires an approved consumer and entry. A new server export does not
grant access automatically. Private moves within a package need no policy change
when they preserve the source role. Packages under `capabilities/*/business`
share a common role policy, so moving production code between roles changes
which dependencies it may use. API definitions share one role;
tests may compose their capability’s layers wherever they are placed.

## What the checks protect

| Guarantee                         | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency direction              | Foundation stays independent of capabilities and application code; capabilities stay independent of interfaces and assembly; business never imports web code; interfaces never import assembly. These rules also apply to tests and types.                                                                                                                                                                                                                       |
| Public package APIs               | Cross-package production imports use `@merit/` exports. Private subpaths, relative paths, and aliases cannot bypass those exports. Tests use public APIs across packages, with access to repository test harnesses.                                                                                                                                                                                                                                              |
| Pure business rules and contracts | Domain and contract files cannot import server implementation or browser UI, including through types or re-export barrels.                                                                                                                                                                                                                                                                                                                                       |
| Cross-capability server imports   | Server entries require an approved consumer role or assembly location, public specifier, and resolved provider role. Unapproved consumer roles, public entries, and upstream/sibling dependencies are denied by default.                                                                                                                                                                                                                                         |
| Structured business roles         | Domain, API, handlers, persistence, assembly, and examples follow explicit dependency directions. Every production file under `capabilities/*/business/src/server/` needs a registered role, even if it has no imports.                                                                                                                                                                                                                                          |
| Browser/server separation         | Browser source cannot import server implementation. Interface server functions and server modules can adapt business operations. Request contexts use browser-safe API types; server types have no exception.                                                                                                                                                                                                                                                    |
| Production independence           | Runtime code cannot depend on tests, stories, mocks, scripts, or build configuration.                                                                                                                                                                                                                                                                                                                                                                            |
| Email presentation                | Email code can consume pure business contracts, but stays independent of business operations and browser UI.                                                                                                                                                                                                                                                                                                                                                     |
| Explicit I/O ownership            | Views, controllers, interface routes, and feature shells cannot access `fetch`, `localStorage`, or `sessionStorage`, including through `window` or `globalThis`. Data adapters, interface transport, and tests can.                                                                                                                                                                                                                                              |
| Web workflow ownership            | Views and controllers cannot import concrete data adapters or interface transport, including through types and re-exports. Views cannot import TanStack Query; controllers cannot import views; data adapters cannot import either.                                                                                                                                                                                                                              |
| Deterministic workflow code       | Files named `*.workflow.ts` can import only `@temporalio/workflow`, other workflow modules, local type-only imports (an `import type` from `@temporalio/client` is still rejected), and pure code. Node.js APIs, npm packages, the database, and capability server entries are rejected. `@temporalio/client`, `worker`, and `proto` belong to `foundation/workflows`, and `@temporalio/testing` is rejected everywhere because it downloads an unpinned server. |
| Acyclic dependencies              | Fallow detects file and package cycles. The capability check groups production imports by capability, including type-only imports and re-exports.                                                                                                                                                                                                                                                                                                                |

The [configuration](../../tooling/verification/architecture/config.ts) classifies packages by
location and files by runtime role. Business source is server-side by default;
`domain/`, `contracts/`, `api/`, and `examples/` identify pure code. The common
roles apply to new business packages automatically; `server/` remains server-only.
All of `foundation/storage/src/` is server-only, regardless of filename.
Interface `.functions.ts` files are server-function adapters whose exported functions can
be called from browser code; `.server.ts` files remain server-only.

The [resolver](../../tooling/verification/architecture/resolver.mjs) reads the importing file's
TypeScript configuration, including inherited aliases. For `@merit/` imports it
also resolves the package without aliases and requires the same exported file.
Local aliases can remain local; they cannot replace a package's public API.

## Application server seams

The [dependency policies](../../tooling/verification/architecture/dependency-policies.ts)
enforce these boundaries within application assembly. They apply to type imports,
re-exports, and resolvable dynamic imports as well as static imports.

- Code in `app/src/server/` and `app/src/worker/` uses owned database interfaces.
  Direct imports of `drizzle-orm` and `pg`, including subpaths, are rejected.
- Within `app/src/`, only `server/demo/`, `server/web-runtime.server.ts`, and
  `server/mcp.server.ts` may import app demo modules. Within `app/src/server/`,
  only `demo/` may use capability `@merit/*/server/demo` exports, subject to
  the approved consumers in the server allowlist. The operator cleanup script
  in `app/scripts/` calls the demo cleanup entry from outside `app/src/`.
- `server/assistant/operations.server.ts` and `server/application-pdfs/upload.server.ts`
  are transport-free. They cannot import `http.server.ts` adapters, shared app
  server HTTP helpers, or `@tanstack/react-start` and its subpaths.

The [PR Review Packet](verification-tooling.md#rule-enforcement) flags added
lines in `permitServer(...)` entries and additions to file allowlists such as the
`pure` role and lint exclusions. Review the consumer, provider, and scope before
approving an exception.

## Extend business code without crossing roles

Choose the source role by what the code does. The [architecture config](../../tooling/verification/architecture/config.ts)
defines the exact paths and allowed dependencies in `businessRoles`. The table
explains where to put new code. The rules cover values, types, re-exports, and
dynamic imports with a statically known source.

| Source role                              | Responsibility                                                                                                                                                        |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain and API                           | Keep business rules in the domain. Define public service and request contracts in the API using domain types.                                                         |
| Grant-work contract                      | Declare the downstream checks or changes a caller needs under its own transaction and locks.                                                                          |
| Command and query handlers               | Compose domain rules, API types, and the reads or writes for that kind of operation.                                                                                  |
| Command and query persistence            | Keep queries for deciding a write with command persistence. Keep consumer reads with query persistence.                                                               |
| Shared persistence                       | Share schema, locks, and projections across the two persistence groups.                                                                                               |
| Server assembly                          | Bind operations and their collaborators into the service described by the API.                                                                                        |
| Workflow                                 | Keep deterministic Temporal entry points in `server/*.workflow.ts`. Within their package they can use domain and API definitions, other workflows, and command types. |
| Integration and reading entries          | Expose narrow server operations to approved callers with the required authorization and transaction context.                                                          |
| AI consent and reviewer delivery entries | Expose the organization’s consent check and Reviews’ post-commit delivery operations to their approved callers.                                                       |
| Demo lifecycle and examples              | Keep fictional examples independent of persistence. Use the demo entry for authorized composition of seed and cleanup work.                                           |

Shared schema, encoding, locks, and SQL projections cannot depend on either persistence group, so placing a helper there
cannot conceal a dependency from a command onto a query or vice versa.

In `capabilities/*/business`, production code can import `drizzle-orm` and
persistence schemas only from `server/persistence/`. Demo entries delegate
database writes to command persistence.

API files may share types and definitions across commands, queries, and service
assembly. Keep their public meaning clear through review and contract tests;
the checker treats `api/` as one browser-safe role. Request contexts use that
interface without importing server types.

Pure business code (`domain/`, `api/`, and `examples/`) may import `pure` entries
from `@merit/` foundation and business packages (excluding cross-capability
`examples/`) as well as Zod, while `package.json` declarations, Fallow cycle
checks, and capability direction rules govern which packages may depend on one
another. Pure business code cannot use arbitrary external libraries, Node
builtins, database code, or browser UI. New capabilities inherit these rules
automatically without capability registration.

Access exposes its pure domain through the `@merit/access` root entry.
Its domain cannot import `src/persistence/`, which adapts the policy to SQL and
backs `@merit/access/scope`. Access persistence may use its own domain.

Tests and fixtures may compose local layers regardless of their directory.
Colocation helps readers find focused behavior checks; it does not restrict which
local implementation a test can exercise. Cross-package public exports and
dependency direction still apply, and production code cannot import tests.
Rounds, Applications, Reviews, Recommendations, and Decisions use owner fixtures
in their business and web tests and stories. Grantmaking examples, demo seeding,
and combined test factories are reserved for composition.
Keep scenarios focused on observable behavior and follow the
[test guidance](testing.md) when choosing fixtures and coverage.

Contacts, Rounds, and Applications have server-only `grant-work.ts` contracts supplied
by application assembly. Handlers and service assembly can use these contracts.
Callbacks that run within the caller’s transaction take a typed `Locked*` handle.
Contacts imports `LockedWorkspace` from Organizations. Rounds and Applications
import their handle types from their own command persistence. Organizations
passes `LockedWorkspace<"update">` to the membership review revocation callback.
These handles let collaborators check downstream usage or apply lifecycle effects
under the caller’s held locks without introducing reverse package dependencies.
The `capabilities/*/business/src/server/grant-work.ts` import rule rejects
`Transaction` from `@merit/db`.

Organizations has narrow server support modules for injected dependencies, operator
authorization, result handling, and invitation token encryption. Commands, queries, and
assembly may use them. Support modules can use domain, API definitions, and each other.
`dependencies.ts` can also import the workspace lock type for the review revocation callback.

`server/integrations.ts`, `server/read.ts`, `server/demo.ts`, `server/ai-consent.ts`,
and `server/delivery.ts` provide deliberate server-only integration entries.
Their callers must preserve the documented authorization,
lock, and transaction obligations. Ordinary command and query handlers cannot
depend on these privileged entries or the server assembly.

Only Grantmaking’s own capability packages may import `@merit/grantmaking` or
its subpaths in production capability code. Grantmaking combines the owners’ contracts for its web and AI
packages, the interfaces, and application assembly. The
[capability dependency check](../../tooling/verification/architecture/capabilities.ts)
also detects cycles across owners by grouping their business, web, and AI
packages. Test and Storybook fixtures may compose the combined views.

## Connect capabilities through declared integrations

`serverImports` declares permitted server imports between capabilities and from
application assembly by consumer role, public entry pattern, and resolved provider
role (`business-assembly`, `business-demo`, `business-shared-persistence`,
`business-command-persistence`, `business-query-persistence`, `business-grant-work`,
`business-integrations`, `business-reading`, `business-ai-consent`, and `business-delivery`).
All three must match. Outside composition tests (`tests/` and `testing/`),
Access and Audit cannot import any other business package, including newly added
ones. `capabilityGroups` lists the other capabilities in dependency order. A
capability can import from earlier groups when the entry and consumer match.
Imports between peers or into a later group are forbidden outside composition
tests. The policy covers types, re-exports, and dynamic imports with known sources.

The table lists common production consumers; the commented `serverImports` in
[the architecture config](../../tooling/verification/architecture/config.ts) is the
complete list of permitted integrations. Composition tests can also import public server
entries to exercise behavior across capabilities, including the assistant store in the
assignment-access integration suite.

| Consumer                                  | Permitted integration                                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Applications and Reviews commands         | Contact lookup through `@merit/contacts/scope`.                                                                     |
| Capability commands                       | Organization locks through `@merit/organizations/locks` (and downstream grant-work locks).                          |
| Contacts grant-work contract              | The type-only `LockedWorkspace` from `@merit/organizations/locks`.                                                  |
| Approved persistence roles                | Shared schemas and scopes through `./schema` and `./scope`; shared policy bindings may use `@merit/access/scope`.   |
| Applications and Reviews integrations     | The type-only `@merit/contacts/server/grant-work` interface, each implementing the part about its own records.      |
| Grantmaking demo seeding                  | Grant-work and contact demo seeding through `@merit/*/server/demo`, excluding `organizations/server/demo`.          |
| Audit recording and history               | Only local `audit-events.ts` imports `@merit/audit/server/record`. Queries read through `@merit/audit/server/read`. |
| Assistant host                            | Conversation operations and storage through `@merit/assistant/server` and `@merit/assistant/server/store`.          |
| Assistant persistence                     | Membership and consent under the workspace lock through `@merit/organizations/server/ai-consent`.                   |
| Assistant and Reviews command persistence | Workspace provider admission through `@merit/organizations/provider-admission`.                                     |
| Assistant host                            | Post-commit reviewer message delivery and retry through `@merit/reviews/server/delivery`.                           |
| Background work and worker activities     | Delivery and reconciliation through `@merit/reviews/server` and `@merit/organizations/server`.                      |
| Worker workflow bundle                    | Deterministic workflows through the Assistant, Reviews, and Organizations `/server/workflow` entries.               |

Organizations, Applications, Rounds, Reviews, Recommendations, and Decisions record
audit events in the same transaction as the command. Grantmaking, Organizations, and
Reviews authorize history reads through their queries. The
[audit guide](../../capabilities/audit/business/README.md) explains the recording contract.

Applications can read Rounds. Reviews, Recommendations, and Decisions can each
read Applications and Rounds. Those three capabilities remain independent of one
another, and Applications and Rounds cannot import their implementations.
Grantmaking composes reads across all five owners through their public exports.

Reviews, Recommendations, and Decisions each implement their part of the type-only
`@merit/applications/server/grant-work` contract. Applications uses Decisions to
block deletion once an application has a decision and to block withdrawal while its
current decision commits funding. Decisions also implements the commitment check in
`@merit/rounds/server/grant-work` so Rounds can reject a budget below the committed
total. Applications and Reviews each implement their part of the Contacts contract.
Application assembly wires these collaborators through each owner's
`@merit/*/server/integrations` entry. Grantmaking supplies no integrations: it cannot
relay downstream lifecycle work, and assembly cannot import an integrations entry
from it. The architecture fixtures check these allowed and rejected directions.

Grant lock contexts carry the transaction and the IDs of locked rows. Applications
takes the round context before locking a case. Reviews takes the case context
before locking an assignment. Round and application lifecycle contracts import
their own lock types, so callers pass the locked resource to each collaborator.

Organization `scope` exports contain read predicates. The `locks` entry lives in
command persistence, so neither queries nor the shared scope module can import
or re-export it. Public entry names alone cannot bypass this distinction: a scope
export redirected to command persistence also fails the check.

The web server and worker use the capabilities' workflow contracts and shared
application settings. Application server modules cannot import worker implementation,
including activity types.

Alongside the assistant and worker imports above, the application has permits for
service composition in `app/src/server/services.server.ts`, demo composition in
`app/src/server/demo/demo.server.ts` and `app/src/server/demo/demo-workspace.server.ts`,
and demo cleanup in `app/src/server/demo/demo-cleanup.server.ts`, which
`app/scripts/clean-demos.ts` runs.
Demo cleanup checks its database credential through `@merit/db` and passes
the checked connection to `@merit/applications/server/maintenance` for file reclamation.
Each location has its own permitted entries.
Interface adapters use the services supplied by assembly and browser-safe API
types; they cannot instantiate capability services through direct server imports.

For a new collaboration, let the receiving capability define the information or
behavior it needs. Supply the implementation from application assembly, as with
the contacts grant-work interface. New capabilities inherit standard assembly,
demo, persistence, lock, and audit policies automatically when they follow the
common `businessRoles` layout and `package.json` `exports`. Declare a direct
entry rule in `serverImports` only for non-standard server entries or specialized
consumer obligations, then add positive and negative architecture fixtures for it.
Keep permissions narrow when adding an entry or moving an assembly location.

Integration scenarios and seed helpers under `tests/` and `testing/` may compose
server entries. Colocated tests retain their source role’s cross-capability server
permissions while freely composing local layers and public browser-safe entries.
Production code cannot import those test helpers.

## What remains a design decision

Use the [architecture](../foundations/architecture.md) and
[web feature guide](web-features.md) to choose ownership and internal structure.
The checker enforces declared server integrations, pure dependency allowlists,
and the dependency directions of `views/`, `controllers/`, and `data/` in web
capabilities and browser interfaces. Named feature entries outside those directories
compose the roles through browser-safe contracts. Tests and stories may compose
them for verification. The rules cover resolved files, so a view cannot bypass a
data directory's ownership by importing its barrel or a type from it.

Production feature views use [`Timestamp` and `CalendarDate`](../../foundation/ui/src/patterns/timestamp/timestamp.tsx)
for standalone times and dates, and [`useFormat`](../../foundation/i18n/src/format.ts)
for values in translated sentences. The architecture lint checks direct `Date`
locale formatting calls in `views/`, including computed method names that
TypeScript resolves to a single string literal. It also flags `...At.slice(0, 10)`
when passed to a calendar date formatter. That slice uses the UTC day, which
can differ from the viewer's day.

Feature privacy within one interface package, the meaning of an operation's
interface, and abstraction level inside functions remain review decisions. Use the
[coding conventions](coding-conventions.md#keep-functions-at-a-coherent-level-of-abstraction)
to review what callers must understand and where future changes belong.
External-library ownership lives beside the graph policy in
[architecture import rules](../../tooling/verification/architecture/imports.ts).
Ordinary correctness, accessibility, and code style remain in the
[lint configuration](../../tooling/verification/lint.ts).

Static checks cover resolvable imports. Review computed module names and framework
transformations, and test their behavior at the affected runtime boundary.
Import rules do not prove that SQL only reads or that writes stay with the table's
owner. An approved Drizzle schema import can still be used in an update. Read-only
transactions protect query execution; stronger command write ownership would need
a separate database-permission or data-access design. Verify authorization,
transaction atomicity, retry handling, and lock ordering with database restrictions
and integration tests.

## Inspect cross-cutting mechanisms

Shared concerns that cut across capabilities and surfaces (authorization, audit
trails, locks and transactions, drafts and recovery, exact money, delegated MCP,
demo lifecycles, telemetry and analytics, background work, assistant conversations,
AI reviews, provider access, private PDF storage, and shared UI patterns) live in the
[cross-cutting mechanisms registry](../../tooling/verification/architecture/mechanisms.config.ts).
Each entry maps a mechanism's contract and adapter patterns to its owning
documentation, active decision records, and up to three single-line review
`invariants` (capped at 140 characters each).

- Run `vpx tooling/verification/architecture/mechanisms.ts --paths <paths...>`
  before planning or editing to list the guides, decisions, and invariants that
  govern candidate files.
- Run `vpx tooling/verification/architecture/mechanisms.ts --base <ref>` (with
  `--head <ref>` to compare a ref other than `HEAD`) on a branch to classify
  touched mechanisms as `extends` (changes to a mechanism's contract) or
  `composes` (changes to an adapter, view, schema, or controller) and print
  their `invariants`.
- `vp run architecture` runs `--check` to verify pattern matches, documentation
  paths, heading anchors, summary and invariant limits, and active decision
  statuses. CI's `docs-verify` job also runs it on documentation-only pull
  requests, which skip `architecture`.

## Change a guarantee deliberately

Run `vp run test:architecture` after changing the package policy, resolver, or
mechanisms checker, and
`vp run test:fallow` after changing Fallow configuration. The architecture tests
exercise the actual lint command against temporary workspace packages, including
deliberate private imports, aliases, runtime violations, library ownership, and
valid internal moves. `vp run architecture` also runs the
[TypeScript isolation checks](../../tooling/verification/architecture/typescript.test.ts),
which inspect every capability package’s compiler inputs, including referenced
projects, for source under `app/` or `interfaces/`. Disposable configurations
exercise detection through both source inclusion and project references.

Run `vp run code-health` for unused code and dependency declarations. Add implicit
framework entry points to [Fallow's configuration](../../.fallowrc.jsonc) when the
framework genuinely loads them; remove ordinary unused code.

Follow the [coverage policy](testing.md#coverage-policy-changes) before
weakening a required guarantee or removing its tests.
