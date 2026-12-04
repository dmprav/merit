# Verify a change

Run commands from the repository root after [local setup](development.md).
Use this guide to choose and run checks; [testing guidance](testing.md) explains
test design and the coverage policy, and [UI verification](ui-verification.md)
covers interaction and visual review. To change check configuration, orchestration,
or regression tests, use [verification tooling](verification-tooling.md).

## Verification

Choose the smallest set of checks that covers the changed behavior and affected
boundaries. For ordinary tasks, targeted verification is sufficient: contributor
documentation needs the documentation link check; business rules need the owning
package's tests and applicable coverage; persistence and permissions need relevant
integration tests; interface changes need checks of the affected interaction and
rendered behavior. Use the [commands below](#while-developing) and the
[test guidance](testing.md) to select those checks.

Stop once the applicable checks pass. Reuse passing results while their relevant
source, dependencies, configuration, and runtime conditions remain unchanged.
Repeat or broaden checks when subsequent edits, failures, or unresolved risks
justify it. Report the checks performed and any remaining verification gaps in
the pull request's [verification record](#record-verification).

Push once the targeted checks pass. Do not hold a push for `vp run ready`,
`vp run -r test`, `vp run test:stories`, or full integration and browser suites:
the [PR workflow](repository-maintenance.md#pull-request-verification) runs the affected
`ready` checks on every push, so read its result instead. Run a broad suite
locally only to reproduce a CI failure or for a check CI does not run. After a
follow-up fix, rerun the checks covering the code it touched rather than the whole
earlier set; task caching replays the tasks whose inputs did not change.

Full workspace verification with `vp run ready` must pass before merging or
releasing completed changes. The
[PR workflow](repository-maintenance.md#pull-request-verification) runs the `ready` checks
affected by a pull request. Run `ready` locally only when explicitly requested or
when a change has broad effects that neither targeted checks nor CI cover. Its `verify` check is required by the
[branch rules](repository-maintenance.md#branch-protection); pending or failed verification
blocks merging. A passing run on the current PR commit
satisfies the required PR gate while its inputs remain unchanged.
Targeted checks can defer discovery of unrelated regressions to that milestone.
All existing suites and coverage thresholds remain part of full verification.

For a full run, start the Compose services (PostgreSQL, Mailpit, file storage, and Temporal) with `vp run services:start`
([local setup](development.md#start-and-seed-postgresql) explains how it starts
Docker in agent environments).
`vp run ready` checks documentation links and their regression
tests, builds the application, and checks formatting, TypeScript and CSS lint,
React Compiler diagnostics, independent capability types, dependency boundaries,
unused code, and limits on production file length, function complexity, and code
duplication. It also runs tests (including core coverage checks and all Storybook
stories), checks migration metadata,
scans for secrets and dependency advisories, and verifies representative browser
flows. [Install the Playwright engines](#browser-compatibility) before running browser checks.

Every check in a full run is required, and any failed task makes `ready` fail.

Successful builds, package tests, and static checks can reuse results through
[Vite+ input tracking](https://viteplus.dev/guide/automatic-data-tracking).
Source, configuration, dependency, and directory changes invalidate the affected
task; this includes newly added files.

Package typechecks always invoke TypeScript, which reuses incremental state in each
package’s `node_modules/.cache` and tracks changes to imported workspace types.

Security checks, database integration, browser checks, and tooling regression tests
always execute when selected. Use `vp run --no-cache ready` when a fresh run of
every check is needed, and `vp run --last-details` to inspect cache hits and misses.
Run cached checks through
`vp run`; calling a tool directly, such as `vp check`, bypasses task caching.
In environments where an inherited seccomp user-notify listener blocks Vite
Task file tracking with `EBUSY` (such as WSL2 or sandboxed runners), set
`MERIT_TASK_CACHE=off` to disable task caching globally. Set it only after a run
fails that way: with caching off, every repeated run executes all of its tasks
again. The [agent environment setup](../../.agents/install-environment.sh) sets it
only when its probe run fails with `EBUSY`.
App unit tests (`@merit/app#test`) always run untracked, because Vite Task file
tracking aborts `pdfinfo` under the PDF inspector's 256 MB memory limit and fails the
`application-pdfs` tests with `unavailable`. That failure is this tracking, not load or
the container, so do not record it as one.

To repeat a flaky test, select its file and line or test name and use
`--repeat-each`. For example,
`vp run @merit/app#test:workspace --repeat-each=2 navigation.spec.ts:440` reports
`Running 2 tests`. Put the selector after an option: the task already passes
`--project desktop`, which reads a selector that directly follows it as another
project name. Check the reported test count before trusting the result: a filter
that does not reach the test runner runs the whole suite.

### While developing

The ordinary browser commands use desktop Chromium for targeted checks.
Use the additional browser projects when the changed behavior calls for
[compatibility checks](#browser-compatibility). The `:all` variants and `ready`
include the full matrix for the [full verification milestones](#verification).

Choose checks for the part you changed:

| When you need to…                                                 | Run…                                                                  |
| ----------------------------------------------------------------- | --------------------------------------------------------------------- |
| Check formatting, lint, and types                                 | `vp run check:code` (build first to generate route types)             |
| Check React Compiler diagnostics across UI code                   | `vp run check:react-compiler`                                         |
| Check capability packages without application-generated types     | `vp run -r typecheck`                                                 |
| Typecheck one extracted web capability                            | `vp run @merit/grantmaking-web#typecheck`                             |
| Check CSS correctness and spacing                                 | `vp run check:css`                                                    |
| Check local documentation links and heading anchors               | `vp run check:docs`                                                   |
| Check dependency boundaries after moving code or changing imports | `vp run architecture`                                                 |
| Check for unused code and incorrect dependency declarations       | `vp run code-health`                                                  |
| Check production file length and function complexity              | `vp run check:complexity`                                             |
| Check production code duplication                                 | `vp run check:duplication`                                            |
| Scan repository files for secrets and audit dependencies          | `vp run check:security`                                               |
| Run package tests                                                 | `vp run -r test`, or `vp run <package>#test` for the affected package |
| Check all stories, their interactions, and accessibility          | `vp run test:stories`                                                 |
| Check Storybook layouts and interactions without the application  | `vp run test:browser:stories`                                         |
| Check visual baselines in the pinned Playwright container         | `vp run test:browser:stories:container`                               |
| Update visual baselines in the pinned Playwright container        | `vp run ui:verify --container --update`                               |
| Check application flows                                           | `vp run test:browser:app`                                             |
| Check shared browser fixtures and the UI verifier independently   | `vp run test:browser:tooling`                                         |
| Run shared browser checks, Storybook, and application flows       | `vp run test:browser`                                                 |
| Build the workspace                                               | `vp run -r build`                                                     |
| Check one package’s PostgreSQL integration suites                 | `vp run @merit/decisions#test:integration` (substitute the package)   |
| Check database integration                                        | `vp run @merit/app#test:integration`                                  |
| Check persisted workspace navigation without Clerk                | `vp run @merit/app#test:workspace`                                    |

Visual comparisons and baseline updates are valid only inside the pinned Playwright image
(`vp run test:browser:stories:container`, or CI). Every host run that includes the Storybook
browser suite, such as `vp run test:browser:stories`, `test:browser`, the `:all` variants, and
`ready`, also runs `visual.spec.ts`; its failures there are expected on any OS and are not
signal. Every other test in that run must pass; check visual changes with the container row.
That failure also stops the steps queued after the Storybook suite: `test:browser` and
`test:browser:all` skip the application flows, and `ready` also skips
`@merit/app#test:workspace:all` and `test:checks`. Run the skipped steps separately; after a host
`ready` run, that is `vp run test:browser:app:all`, `vp run @merit/app#test:workspace:all`, and
`vp run test:checks`. Do not skip a baseline for a new story because the host run diffs; see
[Review visual changes](ui-verification.md#review-visual-changes).

The application owns the browser compilation: `app/tsconfig.json` includes
product, site, and admin source and the generated router context. Their
adapters are checked by `vp run @merit/app#build`; do not restore reverse source
includes or independent interface TypeScript projects. Each capability web package
has its own `typecheck` task with no application source. `vp run ready` runs both
the assembled build and these independent checks.

The pre-commit hook fixes and checks staged files, including CSS, runs the
architecture check and the production file length and function complexity check, and scans
staged changes for secrets. CSS fixes run before formatting so the two tools do
not write the same file concurrently. Full verification includes the CSS and
check-configuration tests; no separate editor setup is required.

The commit-msg hook separately validates [commit conventions](development.md#commit-changes).
Use `vp run check:commit /path/to/commit-message.txt` to check a draft message.

## Record verification

Each pull request adds a verification record, `verifications/<pull request number>.md`,
stating what its author checked and what stayed unchecked. Writing the record makes
skipped checks explicit, keeps the pull request description short for readers of
the history, and leaves data for finding where verification repeatedly falls short.

1. Open the pull request as a draft to get its number.
2. Add the record on the branch, using the template below.
3. Update it as verification continues, including review findings you dismiss
   after the pull request opens.
4. Mark the pull request ready for review.

The `preflight` job in the required `verify` check fails until the
record is present and complete, and when the pull request adds or changes another
pull request's record. Renovate and Dependabot pull requests, and pull requests
that only remove records, need none. The workflow's other checks start only once
the record passes, so add it as soon as the pull request has a number: until then,
CI reports no test results.

```md
# Verification record

## Checks run

- `vp run @merit/reviews#test`: passed.

## Could not verify

- Live Clerk sign-in: the environment has no Clerk credentials.

## Did not verify

None.

## Dismissed review findings

- <Finding and who raised it>: <the guide, brief, or precedent that answers it>.
```

| Section                   | Contains                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| Checks run                | Checks you ran for this change and their results. CI reports its own checks.                             |
| Could not verify          | Checks the change needed that the environment prevented and CI does not run, with what blocked each one. |
| Did not verify            | Checks the change needed that you chose not to run and CI does not run, with the reason.                 |
| Dismissed review findings | Reviewer and automated review findings you did not act on, each with its reason.                         |

Write "None." in a section with nothing to report. Defaults, timeouts, fallbacks,
state transitions, permission rules, and tradeoffs you chose belong in the pull
request description, which reviewers read and the squash commit keeps. A check you left to CI is not a
gap: CI reports its result, and listing it hides the checks nobody ran. The
`preflight` job warns about gap entries that leave a check to CI.
Omit the expected host refusal from `Could not verify` when the pinned container
run or the PR’s CI job covers the same `visual.spec.ts` check.
Record facts about this change in the past tense. Future work becomes a
[follow-up issue](development.md#file-follow-ups-as-issues) linked from the pull
request's **Follow-ups**, or a guide change.

The [review packet](verification-tooling.md#check-verification-records) highlights gaps,
dismissed findings, and changes that need closer inspection. Use its sticky comment
alongside the diff when reviewing a pull request.

The `records` run of the
[maintenance scout](../../.agents/tasks/scout.md#verification) reads new records
once enough have accumulated and proposes fixes for recurring blockers or
dismissals. A weekly
[pruning workflow](../../.github/workflows/prune-verifications.yml) runs on `main`
and opens or updates the pruning pull request for scouted records whose last
change is at least 7 days old. To preview the selection, run
`node tooling/agents/prune-verifications.ts --ref origin/main`. The
[publisher](../../tooling/agents/publish-pruned-verifications.ts) preserves the
pull request's head when the base and proposed deletions match, and stops if the
pruning branch contains maintainer commits.

## Security checks

`vp run check:security` runs secret scanning and dependency auditing and is required
by `ready`. Both checks always execute: the Git index and advisory registry can
change independently of tracked source. Security lint rules run with `check:code`
and staged-file linting: they reject raw HTML injection, script URLs (including
the shared `Link` component), and unsafe iframe sandboxing.

| Scope                                        | Command                        |
| -------------------------------------------- | ------------------------------ |
| Current repository files                     | `vp run check:secrets`         |
| Staged changes, as the commit hook sees them | `vp run check:secrets:staged`  |
| Every file version in local Git history      | `vp run check:secrets:history` |
| Known dependency vulnerabilities             | `vp run check:dependencies`    |

The current-file scan includes tracked files and new files not ignored by Git.
It excludes ignored local credentials and generated output, but still checks
force-added ignored files. The staged scan checks the index, including the first
commit; changing a working copy does not hide a staged secret. Run the history
scan when adopting the check in an existing repository or investigating a leak.
CI and full local verification scan the checked-out files. Use the history scan
to check credentials that appeared only in an earlier commit of a pull request.

Secretlint runs locally, never contacts providers, and masks findings. The staged
scan checks the full staged content of each added or modified file. The history
scan checks every file version reachable from local refs and labels findings with
their blob; `git log --all --find-object=<blob>` lists the commits that contain one.
Binary files are skipped. GitHub secret scanning and push protection cover the
remote side.

If it reports a real credential, revoke or rotate it and remove it from source;
deleting the current line does not remove earlier commits. Review false positives
individually and record exceptions as exact values in
[the scanner configuration](../../tooling/verification/secrets.config.ts). Inline suppression
comments have no effect. Keep provider rules enabled and avoid excluding entire
source or test directories.

The dependency audit includes production and development dependencies. High and
critical advisories fail the check; registry failures also fail it. Because new
advisories appear without any change to the repository, CI enforces the audit only
for changes to dependency files and reports other findings as warnings; the
[pull-request verification](repository-maintenance.md#pull-request-verification) section lists
when it blocks. `vp run check:security` and `vp run ready` still fail on any
finding locally. Run
`pnpm audit` to review lower-severity findings. Prefer a supported dependency
update or a targeted override, verify affected behavior, and document any
accepted advisory exception with its scope and reason. The audit does not apply
fixes automatically. These checks complement authorization and tenant-isolation
tests; they do not establish the correctness of access policy.

## Browser compatibility

The [browser-support policy](../foundations/architecture.md#browser-support)
defines the supported browsers and how to choose platform features. For a change
to browser APIs, shared interactions, or responsive layout, verify the affected
behavior across that set, including mobile input and scrolling where relevant.
Exercise the base behavior as well as any optional enhancement or fallback.

Install the engines once, and repeat after a Playwright upgrade:

```sh
pnpm --filter @merit/test-support exec playwright install chromium firefox webkit
```

The shared [browser projects](../../tooling/testing/browser/config.ts) retain the complete
matrix for Storybook, the public application, and persisted workspaces:

| Projects            | Coverage                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| `desktop`           | Full suites in desktop Chromium; visual baselines only in the container or CI; the short-loop default. |
| `mobile`            | Full suites in mobile Chromium; visual baselines only in the container or CI.                          |
| `firefox`, `webkit` | Representative `@cross-browser` checks at desktop width.                                               |
| `webkit-mobile`     | The same representative checks with a narrow, touch viewport.                                          |

The selected checks cover navigation, drafts, saving and reloading, conflicting
edits, access recovery, responsive tables, enlarged text, confirmation retry, and
browser-error reporting. They reuse the same assertions as the full Chromium
suites. Tag representative tests with `@cross-browser` when extending this
coverage. Use the project's `isMobile` setting for input-mode branches so a test
works with each browser project's name. Visual comparisons stay in Chromium.

At the [full verification milestones](#verification), `vp run ready` runs all five
projects for Storybook, both application suites, and the shared browser fixtures.
In CI, ordinary pull requests run Chromium (`desktop` and `mobile`) to keep agent
loops fast, while pushes to `main`, manual dispatches, browser-infrastructure changes,
and pull requests carrying the `ci:cross-browser` label run the full five-project
matrix (see [pull-request verification](repository-maintenance.md#pull-request-verification)).
To run just the browser checks across the full matrix locally:

```sh
vp run test:browser:all
vp run @merit/app#test:workspace:all
```

Use `test:browser:stories:all`, `test:browser:app:all`, or `test:browser:tooling:all`
for one suite. For a
focused run of the representative checks across all five projects:

```sh
vp run test:browser:stories:all --grep @cross-browser
vp run test:browser:app:all --grep @cross-browser
vp run @merit/app#test:workspace:all --grep @cross-browser
```

Append `--project mobile`, `--project firefox`, `--project webkit`, or
`--project webkit-mobile` to a single-suite `:all` command to focus on one additional project.
The engines follow the locked Playwright version. These checks do not establish compatibility with every current branded release
or a physical device. Check Chrome, Edge, Firefox, and Safari releases and real
devices where behavior depends on them, including Safari on iOS. Record the
browsers and versions, exercised behavior, results, and any gaps in the change's
[verification record](#record-verification). Follow the [UI checks](ui-verification.md#verification) for accessibility
and interaction details.

Playwright is temporarily pinned to 1.64.1 because 1.65.0's Firefox crashes when
accessible-name queries and accessibility scans read the same ARIA references
([upstream issue](https://github.com/microsoft/playwright/issues/43967)). Remove
the pin when a stable release includes the Firefox fix, reinstall the browsers,
and run all three suites. Keep the accessibility assertions enabled.

## Performance verification

Use a production build and representative data volumes to assess loading,
navigation, and interactions. Record the scenario, browser, device or throttling
conditions, data size, and measurements so comparisons are reproducible. Set a
budget from the workflow's needs and measured behavior, then verify it when the
relevant loading, query, or rendering path changes.

Distinguish input delay, event processing, and rendering from the time a server
operation takes to complete. Trace the slow part before choosing an optimization,
and compare the same scenario before and after the change. Include the effect on
loaded code and work moved to another stage; a faster initial screen must still
leave subsequent interaction usable. See the
[performance responsibilities](../foundations/architecture.md#bound-the-work-for-the-next-interaction) when
choosing where a change belongs.

## Integration and runtime checks

Integration tests create and remove isolated PostgreSQL databases. Set
`TEST_DATABASE_URL` for another test server; use a dedicated development server
where the test role may create databases and roles, because tests that connect as
the runtime role create one.

Workflow integration tests run against the Compose Temporal service, on task queues and
workflow IDs of their own; start it with `vp run services:start`. No test downloads a
Temporal server. Build the application before running integration tests. They substitute identities to
exercise persisted operations and access; browser workspace checks use local mode
with an isolated test database. See the [database](testing.md#database-fixtures) and
[browser fixture guidance](testing.md#browser-fixtures) when adding tests.

Keep the workspace suite on one worker because its application server
uses the same database throughout the run. Run it through the application command so the
fixture receives the disposable database address; for example,
`vp run @merit/app#test:workspace --repeat-each=2` checks desktop Chromium
repeatability; use `test:workspace:all` for the complete matrix. Check live web sign-in and sign-out
after configuring Clerk; fixture checks do not verify Clerk sessions. Follow [MCP verification](mcp-operations.md#verify-the-connection)
for delegated access, and [UI checks](ui-verification.md#verification) for component behavior
and browser review.

With the app running in ordinary mode (`vp run dev`), `vp run @merit/app#smoke` checks public web access, 404 recovery, and workspace MCP authentication
and verifies that unauthenticated workspace requests return no tenant data. Run
it against the [production preview](deployment.md#build-and-preview) as well; set `MERIT_BASE_URL`
when testing a different port or a deployed instance.

## Scripted and live evals

From the repository root, use `vp run eval --help` to see the available suites
and `vp run eval report --help` for the report command. Each suite defaults to
scripted runs and prints the path to its report under `.tmp/evals/`. Use
`vp run eval report <suite> REPORT.json` to inspect a run or pass two report
paths to compare. The six `eval:<suite>` and `eval:<suite>:report` tasks also
accept the same suite arguments.

One source integration shard in Verify runs these scripted cases with the
Compose PostgreSQL service and without provider credentials. If the smoke step
fails, its saved reports are in the shard's `verification-failure-integration-*`
artifact. Use the same commands locally with PostgreSQL running.
`TEST_DATABASE_URL` can point at a
dedicated test server for the MCP and Assistant cases.

```sh
vp run eval mcp --case compose-invite
vp run eval ai-review --case clear-fit
vp run eval assistant --case changed-recipient
```

Run the full suites and live models on demand. See the options and prerequisites
for [MCP catalog use](../../interfaces/mcp/README.md#evaluate-how-an-assistant-uses-the-catalog),
[AI reviews](merit-ai.md#evaluate-ai-review-prompts-or-models), and
[Assistant conversations](merit-ai.md#evaluate-assistant-conversations).
