# Maintain verification tooling

Use this guide when changing repository checks, task orchestration, or their
regression tests. [Verification](verification.md) explains which checks apply
and when the full suite runs. [Testing](testing.md) covers test design, fixtures,
and coverage policy. Run commands from the repository root.

## Ownership

Keep tooling with the responsibility it supports:

| Location               | Owns                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tooling/verification` | Repository checks and their regression tests; architecture policy and its resolver live together in `architecture/`.                                                                                                                                                                                                                                                              |
| `tooling/testing`      | The `@merit/test-support` package, with explicit database, component setup, and browser exports.                                                                                                                                                                                                                                                                                  |
| `tooling/storybook`    | Preview configuration, story execution, browser suites grouped by behavior, and visual baselines.                                                                                                                                                                                                                                                                                 |
| `tooling/agents`       | CLIs for scouting and filing issues, managing the queue and worktrees, recording session decisions (`vp run agent:ledger`), and identifying expired verification records ([prune-verifications.ts](../../tooling/agents/prune-verifications.ts)). The REST-only GitHub clients and CLI tests live here too. Larger CLIs keep their modules and tests together, as in `worktree/`. |
| `tooling/scripts`      | Repository operations such as resetting the local Compose database.                                                                                                                                                                                                                                                                                                               |

The root [Vite configuration](../../vite.config.ts) owns command orchestration
and imports ordinary [lint policy](../../tooling/verification/lint.ts). Architecture
configuration owns dependency, external-library, and I/O restrictions together.
Keep conventional tool configuration files at the repository root. Application seed and cleanup
scripts remain with the application, and migrations remain with the database
package. Shared compiler options stay in `tooling/react-compiler.ts`, and
argument and path helpers shared by tooling CLIs stay in [`tooling/cli.ts`](../../tooling/cli.ts).
Find the repository root with `REPO_ROOT` from [`tooling/paths.ts`](../../tooling/paths.ts)
rather than counting `..` segments from each script.
Run git with `runGit` from [`tooling/git.ts`](../../tooling/git.ts) rather than a private
`execFileSync` wrapper.
List a pull request's changed files with `readChangedFiles` and
`resolvePrRange` from `verification/verification-record.ts`, which reports a rename's old and new
path; CI runs it before installing dependencies and copies it with `agent-policy.ts` from the base
commit, so both files import only Node built-ins and keep local Git and REST
`gh api` calls. A label change reruns the required
[`agent-policy`](../../.github/workflows/agent-policy.yml) check independently of
the Verify workflow.

Autonomous pull requests that touch protected paths require a full read with
`agent:read`. The [protected paths](../../tooling/verification/agent-policy.ts)
include `tooling/stylelint/`, `.vite-hooks/`, `foundation/auth/src/`, and
`foundation/db/src/`, along with the root `stylelint.config.mjs`,
`.remarkrc.mjs`, `commitlint.config.mjs`, and `tsconfig.base.json` files.

Parse a CLI's arguments with `parseCliArgs` from `cli.ts`, a strict `util.parseArgs` wrapper:
declare every option, and unknown flags, missing values, and unexpected positionals
fail with the command's usage before any side effect. Read issue numbers, counts,
and other integers with `parseWholeNumber`, which rejects text such as `12abc`.
Start a CLI with `if (import.meta.main)` rather than comparing `process.argv[1]`
with the module path, and keep argument validation inside that entry point rather
than at import time. Scripts that CI runs before installing dependencies import only
Node built-ins, so they call `util.parseArgs` directly and keep local copies of these helpers.
Capability web, product, and app Vitest configurations use
[`webTestConfig`](../../tooling/testing/web-config.ts); business configurations use
[`businessTestConfig`](../../tooling/verification/business-test-config.ts). Package
configs retain their additional coverage paths and exclusions. The presets preserve
package-relative test discovery, UI setup, compiler options, and coverage thresholds.

The CI discovery test checks every tooling unit test against the files Vitest collects
through the root verification tasks and the tooling packages. Foundation packages
collect unit tests from both `src/` and `tests/`. App browser specs default to the
workspace suite, with `*.demo.spec.ts` owned by the demo suite.

When moving tooling, update its consumers, package exports, TypeScript inclusion,
test discovery, and documentation links together. Keep all existing scenarios and
browser projects discoverable, including the browser-fixture tests in
`test:browser:all`. Preserve the final, exclusive execution of the source-modifying
probes in `ready`.

## Task orchestration and caching

Follow [run-command conventions](development.md#define-run-commands) when defining
or changing tasks.

The [verification tasks](../../vite.config.ts) overlap independent work: after the
build generates application types, static checks and package tests can proceed
together. Tooling regression tests use disposable fixtures and run
alongside them. Package tests run without dependency ordering, with at most two
packages concurrently so worker pools do not saturate shared runners; they consume
workspace source rather than each other's outputs. In CI, the
[PR verification workflow](repository-maintenance.md#pull-request-verification) splits those
stages into jobs. The app integration suites use at most two Vitest workers per CI job
so PostgreSQL and Temporal have CPU available on the same runner. `test:ci` reads
workflow and composite action YAML to check job dependencies, permissions, pinned
references, and how the jobs cover `ready`.
Each `run:` block may contain up to 12 non-blank, non-comment lines, and steps
cannot use `actions/github-script`. Put longer scripts and GitHub API logic in
tested scripts under `tooling/`.

`ci:summary` ([`ci-summary.ts`](../../tooling/verification/ci-summary.ts))
publishes structured Playwright and Vitest step summaries on CI, marking each failed
browser test as failed or flaky. Each reporting job sets `MERIT_CI_REPORT_DIR` to
`$RUNNER_TEMP/ci-reports` once for the reporter, summary, and failure artifact.
The workspace browser container uses that directory through its existing runner
temp mount. After parallel package tests finish, CI stages each package's Vitest
report in the same directory.
Database and browser checks start after package tests locally to limit competing workers.
The application browser suites remain sequential locally, and the persisted workspace
suite retains its single worker. The coverage and lint probes run last, on their
own, because they temporarily write deliberately invalid source into the workspace.

Static checks restore no files. Coverage reports are outputs rather than inputs,
so unchanged coverage suites can reuse
their result and restore missing reports. Storybook's build caches `dist/` while
excluding its disposable internal cache from tracking. The Storybook browser
suite's server runs that cached build before serving `dist/`, so the suite reuses
an unchanged build and stays current when Playwright runs without `vp run`.

[Verification](verification.md#verification) explains which checks reuse results,
what invalidates them, and how to request a fresh run or inspect cache behavior.

## Find recurring CI flakes

Run `vp run ci:flake-history 50` with an authenticated GitHub CLI to inspect
all jobs in the last 50 completed Verify runs. The default sample is 100 runs.
`vp run ci:browser-history` remains an alias.

Each row groups a job and test signature, counts each workflow run once per row,
and lists the affected Playwright projects. Rows rank by the combined PR flake
and `main` failure counts. Numbered shards and the integration workflow shard
share a row when they report the same test.

- **PR flakes** count Playwright tests that passed on retry and jobs that passed
  on a later attempt of the same workflow run, commit, and shard. For a job
  rerun, failed attempts identify the tests and GitHub's conclusion
  confirms the job recovered.
- **`main` failures** count failed jobs and test failures on `main`, including
  failures that recovered on a retry. The workflow event identifies PR runs even
  when the source branch is named `main`.

The command reads [`ci:summary`](../../tooling/verification/ci-summary.ts)
findings and Playwright list output from job logs. Failed jobs without a named
failed test appear as `(job failure)` when the job conclusion provides evidence.
The command retries transient download errors. When logs
remain unavailable or GitHub has removed them, it warns and uses the available
job conclusions.

## Check documentation validation

Run `vp run test:docs` when changing the [Remark configuration](../../.remarkrc.mjs)
or upgrading its dependencies. Its [CLI regression tests](../../tooling/verification/docs.test.ts)
check Markdown and MDX parsing, links between documents, missing files and anchors,
and ignored generated files. `vp run check:docs` checks the actual documentation,
including `vp run` tasks and local `vpx` scripts in the root README, practical
guides, `AGENTS.md`, and Markdown under `.agents/skills/` and `.agents/tasks/`.

## Check verification records

The `preflight` job runs
[`verification-record.ts`](../../tooling/verification/verification-record.ts) on
pull requests. It owns the required record sections, exemptions, and diff rules
that the [verification guide](verification.md#record-verification) describes, and
fails on gap entries that leave a check to CI. Keep the guide's template and the
script's sections in step. Run `vp run test:ci`
after changing either. Change routing treats records as documentation, so a
record never widens the checks a pull request runs.

Records are data about one change, not guidance for later work. The root
[`.ignore`](../../.ignore) keeps `verifications/` out of ripgrep-based search, which
coding agents use to find guidance, while Git, formatting, the documentation check,
and secret scanning still include the records. The regression tests assert that
entry remains.

The [Review Packet workflow](../../.github/workflows/review-packet.yml) has permission
to update a sticky comment on same-repository pull requests. The required verification
workflow stays read-only. The packet updates earlier findings when a revision removes
them. Read the job summary for the full packet if the comment is truncated.

- To investigate a schema change, compare the migrations and runtime grants at base and
  head. The [schema comparison](../../tooling/verification/schema-delta.ts) reports net
  SQL changes in apply order and includes changes to access controls.
- To reproduce screenshot capture locally, install the current checkout's
  dependencies and Playwright Chromium. Then run
  `vpx tooling/storybook/pr-screenshot-capture.ts --base origin/main --out .tmp/pr-screenshots`
  with a fresh output directory. The command builds Storybook from the current
  checkout, selects up to 40 candidates using the PR ref (`--head`, defaulting
  to `HEAD` locally), and builds the base in a disposable checkout with its own
  dependency links. Read `selection.json` and `capture/capture.json` in the output
  directory. When dependencies change or the base build fails, capture uses
  head only and records the reason in `fallback-reason.txt`.
- The workflow publishes up to 6 Before/After/Diff entries to `ci/pr-screenshots`
  until the pull request closes. Publication omits pixel-identical stories.
- To preview the comment, run
  `vp run ci:review-packet -- --base origin/main --head HEAD --pr <number>`.
  Run `vp run test:ci` after changing the [packet](../../tooling/verification/pr-review-packet.ts).

## Check architecture enforcement

[Architecture checks](architecture-checks.md#change-a-guarantee-deliberately)
explain what `vp run test:architecture` covers and when to run it after changing
the [configuration](../../tooling/verification/architecture/config.ts),
[import rules](../../tooling/verification/architecture/imports.ts), resolver,
[business server role check](../../tooling/verification/architecture/local-rules.ts),
[capability dependency check](../../tooling/verification/architecture/capabilities.ts), or
[mechanisms checker](../../tooling/verification/architecture/mechanisms.ts).

## Check code health

Fallow checks cycles, unused code, production file length, and production
function complexity, configured
in [`.fallowrc.jsonc`](../../.fallowrc.jsonc). The
[complexity policy](coding-conventions.md#check-function-complexity) explains
`vp run check:complexity`; health-only exclusions do not exempt files from
dependency or unused-code checks.
Fallow explicitly includes `.agents/hooks/` in discovery, so the hook scripts
share the file length, complexity, and duplication limits.

`vp run code-health` checks dead code across the repository, including tests and
stories. A second pass checks production React components for unused props and
optional props omitted by every known production caller. Only production callers
count toward prop usage in that pass.

Run `vp run check:duplication` to check production code across the repository,
including copies in the same file or directory. It reports clone groups of
10 lines or more and fails when a group remains after exclusions. Generated
TypeScript is excluded. Reuse an existing implementation when the copies share
meaning and failure behavior. If both copies belong to separate contracts,
record the reason beside the group's fingerprint and instance count in
`duplicates.ignoredClones`. Adding another copy makes the group reportable again.

Run `vp run test:fallow` when changing the configuration or upgrading Fallow. The
[regression tests](../../tooling/verification/fallow.test.ts) cover package cycles
with type-only edges, framework entry points, exported interfaces, suppression
policy, production component props, complexity limits, production discovery,
duplication, exclusions, and the configured reviewer exception. They also verify
that the static suite uses the tested flags for the production component-prop,
complexity, and duplication checks. Upstream tests cover generic parser, file-cycle,
and unused-symbol algorithms that the repository checks run.

Run `vp run check:complexity` against the workspace after a policy change and review
any exception statuses in `fallow health --complexity --production --format json`.

## Check lint and coverage enforcement

Follow the [coverage policy](testing.md#coverage-policy-changes) before weakening
coverage or required tests.

The [CRAP gate](../../tooling/verification/coverage-reporting/crap.ts) also checks
for 0% measured statement coverage in PRs, regardless of cyclomatic complexity.
When CI supplies `PR_BASE_SHA`, it compares `PR_BASE_SHA...HEAD` and checks
functions in files added to production and functions that overlap changed hunks
in edited production files, including renames. It uses the Istanbul `coverage_pct`
that Fallow calculates from the merged report and prints the path, line, and
function name for each failure.

Run `vp run test:checks` when changing formatting, lint, or coverage policy. Run it
without other source checks or test commands, since its probes modify workspace
source temporarily. Its
[regression cases](../../tooling/verification/checks.test.ts) exercise exported arrow functions,
type declarations, CSS Modules, test integrity, and coverage enforcement through the actual tools.
Vitest lint covers unit, integration, and eval suites. Playwright lint covers browser specs,
including the Checkly demo monitor. It allows platform-specific skips and rejects focused tests,
duplicate titles, unconditional skips and fixmes, and fixed waits.
Stylelint requires a reason on every disable and reports disables that suppress no violation.

Use distinct keyframe names in `[data-entering]` and `[data-exiting]` rules so
React Aria can finish closing the overlay during a rapid dismiss. The CSS check
reads explicit names from both `animation` and `animation-name` declarations.

In component tests, use
[`waitForWithTimers`](../../tooling/testing/ui/timers.ts) to wait while fake
timers are active. It advances the simulated clock inside React's `act` with
the component-test timeout as its simulated-time budget. The lint rule catches
`vi.waitFor` after fake-timer setup or when its callback advances fake timers.
Real-timer polling can use `vi.waitFor`.

## Check commit-message validation

Run `vp run test:commits` when changing the [commitlint configuration](../../commitlint.config.mjs),
the [commit-msg hook](../../.vite-hooks/commit-msg), or commitlint dependencies.
The [regression tests](../../tooling/verification/commits.test.ts) exercise the
hook with accepted and rejected message files, including optional scopes,
breaking changes, Git-generated messages, and paths containing spaces.
The suite also runs in `ready:tooling`; it does not create commits.
[Commit conventions](development.md#commit-changes) own contributor guidance.

## Check security enforcement

The root configuration owns the uncached security tasks. The
[secret scanner command](../../tooling/verification/secrets.ts) owns local-only
invocation, redaction, and Git-aware file and history selection;
[its configuration](../../tooling/verification/secrets.config.ts) enables secretlint's
recommended provider rules, adds rules for Resend API keys and Clerk secret keys,
and records exceptions. The added rules report under their own IDs because
redaction hides finding details.
[Security verification](verification.md#security-checks) owns operational scope
and finding handling; [setup](development.md#security-tools) explains how the scanner is pinned.

Run `vp run test:security` after changing the scanner, its configuration, or its
version. The suite uses disposable Git repositories and synthetic credentials to
check untracked and ignored files, force-added files, staged snapshots before the
first commit, removed historical secrets, redaction, failure outside Git, and
each added provider rule against a matching key and near misses.
It never validates credentials against providers. Run `vp run check:security` to
scan the actual workspace and query current advisories.

Security lint policy remains in the ordinary lint configuration. Its rejection
and acceptance probes run through `vp run test:checks`, exclusively after other
source readers finish, like the existing lint and coverage probes.

## Check shared browser fixtures

The shared browser fixture's [regression tests](../../tooling/testing/browser/checks.spec.ts)
use synthetic pages and run without an application or Storybook server through
`vp run test:browser:tooling`. The same command runs the [UI verifier regression tests](../../tooling/storybook/tests/tooling/ui-verify.spec.ts)
once in Chromium, including an explicit mobile overflow case. Its `:all` variant adds the
shared fixture browser matrix and is included in `test:browser:all` and `ready`.

Follow the [browser fixture contract](testing.md#browser-fixtures) when changing
error handling, context creation, or cleanup.

## Rule enforcement

When the same mistake recurs, move enforcement up the ladder (**architecture ->
types -> lint or CI -> tests -> documentation**) and prove a new static or test
check fails on the past mistake. Rules still marked prose/review below are the
next candidates for tooling.

`vp run architecture` enforces the [application server seams](architecture-checks.md#application-server-seams)
for database libraries, demo composition, and transport-free operations.
The PR Review Packet lists added `permitServer(...)` lines from
[the server allowlist](../../tooling/verification/architecture/server-imports.ts)
and added `pure`, `excludeFiles`, or `ignorePatterns` entries from
[the architecture config](../../tooling/verification/architecture/config.ts) under
Verification Integrity. `vp run test:ci` covers this signal.

The `foundation/auth/src` import rule applies to the Clerk session adapter. It
allows Clerk and rejects `drizzle-orm`, `pg`, React, TanStack packages, i18next,
and MCP packages.

`merit/no-server-module-let` rejects top-level `let` in production TypeScript
in app server and worker code, capability business server and AI code, access
source, the AI, auth, database, storage, and workflows foundations, and
`.server.ts` modules. The rule excludes tests, fixtures, and mocks.

`merit/no-boolean-flag-params` runs on production TypeScript in app server,
capability business and AI, access, and non-UI foundation source. It rejects
unions with a `false` member, optional and defaulted positional booleans, and
signatures with multiple positional booleans. A single required boolean can
represent a domain value. Boolean settings can be named properties of an options
object. Tests, fixtures, and mocks are outside the rule's scope.

`merit/prefer-shared-tooling-clients` runs on production TypeScript under `tooling/`.
It directs raw git subprocess calls to `runGit` or `runGitBuffer`, changed-file
diffs to `readChangedFiles`, and GitHub REST URLs to `createGitHubRestClient`.
The shared implementations, the scratch repository helper, tests, and fixtures
are outside the rule's scope.

| Rule                                                                                          | Enforcer                                                                                                                                 |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Capability, role, and browser/server seams                                                    | `vp run architecture` ([architecture config](../../tooling/verification/architecture/config.ts))                                         |
| Public examples and site docs keep draft storage out of their runtime imports                 | `vp run architecture` ([public example import check](../../tooling/verification/architecture/capabilities.ts))                           |
| Transaction-scoped `grant-work.ts` callbacks use typed `Locked*` handles                      | `vp run architecture` bans `@merit/db`’s `Transaction` ([import rules](../../tooling/verification/architecture/imports.ts))              |
| Audit writer imports belong in capability `audit-events.ts`                                   | `vp run architecture` ([server imports](../../tooling/verification/architecture/server-imports.ts))                                      |
| AI tool source builds `/app/` routes with `productLinks`                                      | `vp run check:code` ([route literal rule](../../tooling/verification/lint-app-routes.ts))                                                |
| In `app/src`, server environment reads belong at production entry points                      | `vp run architecture` ([import and property rules](../../tooling/verification/architecture/imports.ts))                                  |
| SHA-256 hashing belongs in `@merit/crypto`                                                    | `vp run architecture` ([architecture config](../../tooling/verification/architecture/config.ts))                                         |
| Production browser media query access belongs in the shared viewport helper                   | `vp run architecture` ([global rules](../../tooling/verification/architecture/config.ts))                                                |
| Production keyboard composition checks use `isComposing` from `@merit/ui/is-composing`        | `vp run architecture` ([architecture config](../../tooling/verification/architecture/config.ts))                                         |
| Dead code, unused exports, package cycles                                                     | `vp run code-health` & `vp run architecture` ([Fallow config](../../.fallowrc.jsonc))                                                    |
| Unused React props and optional props omitted by production callers                           | `vp run code-health` ([Fallow regression tests](../../tooling/verification/fallow.test.ts))                                              |
| Function length, parameter count, complexity, unsafe `any`                                    | `vp run check:code` & `vp run check:complexity` ([lint rules](../../tooling/verification/lint.ts))                                       |
| No explicit `any` in linted TypeScript, including tests and fixtures                          | `vp run check:code` ([lint rules](../../tooling/verification/lint.ts))                                                                   |
| Tooling uses shared git, changed-file, and GitHub REST helpers                                | `vp run check:code` ([tooling clients rule](../../tooling/verification/lint-tooling-clients.ts))                                         |
| Production non-UI operation arguments are explicit                                            | `vp run check:code` ([operation argument rule](../../tooling/verification/lint-boolean-flag-params.ts))                                  |
| Production server modules disallow top-level `let`                                            | `vp run check:code` ([server state rule](../../tooling/verification/lint-server-state.ts))                                               |
| Exported `*Service`, `*Operations`, and `*Dependencies` contracts                             | `vp run check:code` caps production contracts at 12 top-level members ([rule](../../tooling/verification/lint-contract-members.ts))      |
| Server and AI code uses shared policy for membership-role checks                              | `vp run check:code` ([`merit/no-hardcoded-membership-role-check`](../../tooling/verification/lint-membership-roles.ts))                  |
| Production code duplication                                                                   | `vp run check:duplication` ([Fallow config](../../.fallowrc.jsonc))                                                                      |
| At most 15 direct files per source directory                                                  | Pre-commit and `vp run check:code` ([directory check](../../tooling/verification/source-directories.ts))                                 |
| No `!`, unsafe `as`, or unreasoned suppressions                                               | `vp run check:code` ([lint rules](../../tooling/verification/lint.ts))                                                                   |
| Component polling with fake timers uses `waitForWithTimers`                                   | `vp run check:code` ([lint rule](../../tooling/verification/lint-vitest-timers.ts))                                                      |
| Business core branch coverage                                                                 | `vp run <package>#test` ([probe tests](../../tooling/verification/checks.test.ts))                                                       |
| Shared components expose no escape hatches                                                    | `vp run @merit/ui#test`, `@merit/forms#test`, `@merit/tables#test` ([public contract](../../foundation/ui/src/public-contract.test.tsx)) |
| Notice controls sit in its `actions`                                                          | `vp run test:stories` ([Storybook preview](../../tooling/storybook/.storybook/preview.tsx))                                              |
| One labelled action per page header                                                           | `vp run test:stories` ([Storybook preview](../../tooling/storybook/.storybook/preview.tsx))                                              |
| Stories give `Sections` only sections and its footer                                          | `vp run test:stories` ([Storybook preview](../../tooling/storybook/.storybook/preview.tsx))                                              |
| Feature CSS leaves type and color to the UI                                                   | `vp run check:css` ([stylelint config](../../stylelint.config.mjs), [probe tests](../../tooling/verification/checks.test.ts))            |
| Feature CSS leaves the section spacing token to `Sections`                                    | `vp run check:css` ([stylelint config](../../stylelint.config.mjs), [probe tests](../../tooling/verification/checks.test.ts))            |
| Sibling sections are separated by `Sections`, evenly and by twice the largest gap inside each | Storybook browser sweep ([story sweep](../../tooling/storybook/tests/browser/sweep.spec.ts))                                             |
| No section opens with a divider                                                               | `vp run check:code` ([`merit/no-leading-section-divider`](../../tooling/verification/lint-sections.ts))                                  |
| Product and admin headings come from shared heading components                                | `vp run check:code` ([`merit/no-raw-section-heading`](../../tooling/verification/lint-sections.ts))                                      |
| Shared UI CSS takes spacing, corners, motion, layers and icon sizes from tokens               | `vp run check:css` ([stylelint config](../../stylelint.config.mjs), [probe tests](../../tooling/verification/checks.test.ts))            |
| Overlay enter and exit animations use distinct keyframes                                      | `vp run check:css` ([Stylelint rule](../../tooling/stylelint/overlay-animation-names.mjs))                                               |
| Documentation links, headings, agent budgets, review-config alignment                         | `vp run check:docs`, `vp run test:docs`, `vp run test:ci` ([verification record](../../tooling/verification/verification-record.ts))     |
| Shell commands receive Actions expressions through environment variables                      | `vp run test:ci` ([workflow contracts](../../tooling/verification/ci.test.ts))                                                           |
| Secret scanning and dependency advisories                                                     | `vp run check:security` ([secrets config](../../tooling/verification/secrets.config.ts))                                                 |
| Drizzle schema CHECKs use named values for string membership lists                            | `vp run check:code` ([CHECK list rule](../../tooling/verification/lint-check-lists.ts))                                                  |
| Migrated provenance CHECKs enforce valid interface and client ID pairs                        | `vp run @merit/app#test:integration` ([catalog test](../../app/tests/database-schema.integration.ts))                                    |
| Applied migration writes, Git hook bypass flags, and destructive Git commands                 | [Claude harness hooks](../../.claude/settings.json) & `vp run test:hooks`                                                                |
| Agent CLIs reach GitHub only via REST `gh api`, never GraphQL                                 | `vp run test:agents` ([GitHub client tests](../../tooling/agents/github.test.ts))                                                        |
| Autonomous `agent:pr` protected-path & migration policy                                       | `node tooling/verification/agent-policy.ts` ([CI check](../../tooling/verification/agent-policy.ts)) & `vp run test:ci`                  |
| Single-behavior tests, UI parity, benchmarks                                                  | Prose/review ([testing](testing.md), [UI verification](ui-verification.md), [verification](verification.md))                             |

The section spacing lint guards only against setting `--space-section` by hand in
feature CSS, and the two section lint rules against a section that opens with a
`Divider` and a raw `h2`–`h5` in product and admin code. The heading rule also
flags any element rendered `as` an `h2`–`h5`, and skips tests, stories, story
fixtures, `testing` helpers, `tests` folders and the development-only tools in
`app/src/development`, which sit outside the product. Other drift between
sections, such as a hand-drawn rule, a gap that differs from its siblings, or a
boundary, ruled or spaced, under twice the largest gap inside the section before it,
is the story sweep's job. It does not count the gap above a form's own action row
(`data-form-actions`), which belongs to the form, nor the gap under a section's
header. Only a `Sections layout="columns"` set may place sections side by side; side
by side in a stacked set is a `layout-mismatch` finding, and overlapping sections are
measured like any others. Any finding fails the feature or pattern story, and each
sweep chunk attaches its `section-findings` JSON and annotations to list them.

Claude checks file edits, recognized Bash write commands, and output redirections
that target applied SQL migrations. The Bash check inspects literal paths and Git
pathspecs.
The first available ref in `origin/main`, `main`, and `HEAD` identifies the
protected migrations in the checkout that owns the file. Bash commands can read
those files and write new migrations. For recognized commit and push commands,
the Bash Git guard rejects hook bypass flags, `HUSKY=0`, `VP_GIT_HOOKS=0`,
`VITE_GIT_HOOKS=0`, and `core.hooksPath` overrides, including `GIT_CONFIG_KEY_<n>`
assignments. It checks literal assignments inline, through `env`, or exported
earlier in the command. It also guards `git config` writes to `core.hooksPath`.
Set `MERIT_ALLOW_DESTRUCTIVE_GIT=1` to override the Git guard explicitly.

The directory check counts regular files directly in or below a `src` directory,
including colocated tests, styles, stories, and documentation. Git supplies tracked
files and new, unignored files. Child directories have
their own count. Three exact directories have exceptions.

- `capabilities/grantmaking/business/src/api/queries` keeps related query contracts and their tests together.
- `foundation/forms/src/form` keeps shared form code beside its tests, stories, and documentation.
- `interfaces/site/src/features/docs` grows by one component per guide.
