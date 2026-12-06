# Maintain the GitHub repository

The public GitHub repository is [dmprav/merit](https://github.com/dmprav/merit),
owned by Dmitrii Pravotorov. Both branch rulesets and the security settings below
were enabled and verified through the GitHub API on November 12, 2026.

## Branch protection

The repository owner can merge pull requests. The maintenance check and the
Merit auto-merge App can squash-merge eligible Tier 1 agent pull requests.
The maintainer reviews and merges other pull requests. Other contributors work in
forks and submit pull requests without write access to the upstream repository.

Two rulesets enforce this policy together:

- [Protect main](../../.github/rulesets/main.json) requires pull requests,
  resolved review conversations, passing `verify` and `agent-policy` checks
  from GitHub Actions, and a `Gitar` check from the Gitar Bot app. It blocks force
  pushes and deletion of `main`.
  It requires no approving reviews so a sole maintainer can merge their own work.
  The bypass list is empty, so administrators follow the same merge rules.
- [Restrict main merges](../../.github/rulesets/main-merge-access.json) restricts
  updates to `main`, with a pull-request-only exception for the repository
  administrator role (`RepositoryRole`, ID `5`) and the Merit auto-merge App.

Keep the owner as the sole repository administrator. The exception covers a role,
not a named account; granting another account administrator access would also
grant merge access. Give integrations separate identities where possible. The
Claude Code maintenance dispatcher uses the maintainer's existing login and inherits its
access. Keep the merge restriction separate from **Protect main** so its
exception cannot bypass the shared protections. GitHub applies
[both rulesets together](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets).

**Protect main** requires the [Verify](../../.github/workflows/verify.yml) and
[Agent Policy](../../.github/workflows/agent-policy.yml) workflows to report passing
`verify` and `agent-policy` checks from GitHub Actions (integration ID `15368`),
and the Gitar Bot app to report `Gitar` (integration ID `827041`).
A pending or failed required check blocks merging into `main`, including for administrators.

A pull request does not have to be up to date with `main` to merge. Requiring it
made every merge rerun the full suite on every other open pull request, which
queued them behind each other. A personal-account repository has no merge queue,
so the full run on each push to `main` checks pull requests together instead:

- A red `main` is fixed before anything else merges. Look first at the pull request
  that merged last; when several merged close together, CI checks only the newest
  `main` commit.
- Update a branch with `main` before merging it when its last passing run is old,
  or when a pull request merged since then changed the same code.
- Merge `main` into a branch only to resolve a conflict or for the reasons above,
  not because `main` moved.

These JSON files record the ruleset configurations; committing changes to them
does not update GitHub. Update the existing rulesets through the repository's
settings or the authenticated GitHub CLI from the repository root:

```sh
gh api --method PUT repos/dmprav/merit/rulesets/27139675 --input .github/rulesets/main.json
gh api --method PUT repos/dmprav/merit/rulesets/27139676 --input .github/rulesets/main-merge-access.json
```

Confirm that **Protect main** and **Restrict main merges** are both active in
GitHub and target `main`. Verify that the owner and the Merit auto-merge App can
merge a PR with resolved conversations and that GitHub blocks their direct
pushes. For later changes, update
the existing ruleset and its JSON together rather than creating a duplicate.
When renaming the workflow job, update the required check and
`.github/rulesets/main.json` together. Confirm that a failing or pending check
blocks merging.

### Run a single Tier 1 auto-merge check in GitHub Actions

Run **Merit Tier 1 Auto-Merge** on `main` and enter an open agent pull request
number. The **Apply** option is off by default. A preview uses a read-only App token
and reports the merge decision. Apply uses a write token to squash-merge only the
selected pull request if it passes the usual Agent Desk and eligibility checks.
The hosted runner holds merges when Verify has failed on the current `main`.

The `merit-auto-merge` Actions environment accepts deployments from `main`. Its
`MERIT_MERGE_APP_CLIENT_ID` variable identifies the App and its
`MERIT_MERGE_APP_PRIVATE_KEY` secret holds the App's PEM. To allow merging, give
the App a pull-request-only exception in **Restrict main merges**.

The workflow checks for eligible pull requests every hour at 17 minutes past the
hour when the repository variable `MERIT_MERGE_SCHEDULE_ENABLED` is set to `true`.
The App token's write access is used for squash merges. Manual previews and
scheduled runs report their results in Actions.

### Pause Tier 1 auto-merge

Remove `agent:auto-merge` from the [Agent Desk](https://github.com/dmprav/merit/issues/367)
to pause automatic merges on the next maintenance check. Add the label again to
resume while the Tier 1 pilot gate passes.

## Security reports and alerts

The [security policy](../../SECURITY.md) links to the enabled GitHub private
reporting form. A separate security email address is not required.

The following settings are enabled in **Settings → Advanced Security**:

- **Private vulnerability reporting** for the public repository.
- **Dependency graph** and **Dependabot alerts**.
- **Dependabot security updates** for ecosystems outside the root npm workspace.
- **Secret scanning** and repository **push protection**.
- **CodeQL default setup** with the default query suite. Setup is configured,
  and scans begin when supported source code reaches the default branch.

Follow GitHub's [security settings guide](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-security-and-analysis-settings-for-your-repository)
and [private reporting setup](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository).
Confirm that **Report a vulnerability** appears on the repository's **Advisories**
page before advertising GitHub private reporting. Enable maintainer notifications
for private reports and security alerts, and review existing findings. Keep the
reporting link in [the security policy](../../SECURITY.md) current. These settings
complement the [local security checks](verification.md#security-checks).
Committing documentation does not enable them.

## Dependency updates

[Renovate configuration](../../renovate.json) allows new update branches on
weekdays from midnight to 06:00 in Europe/Berlin, with at most five ordinary
update PRs open. Lockfile maintenance runs in the Monday window. These windows
allow work when Renovate runs; they do not trigger a run.

Updates require manual merging, and major upgrades require approval in the
Dependency Dashboard before Renovate opens a PR. The Playwright ceiling preserves
the [Firefox workaround](verification.md#browser-compatibility); remove it only
after verifying a stable upstream fix. The npm release-age preset delays ordinary
updates for three days, but does not enforce that age for dependencies selected
during lockfile maintenance.

The [pnpm security workflow](../../.github/workflows/pnpm-security.yml) audits
`main` daily at 05:23 UTC and on manual dispatch. A clean audit ends the run.
For advisories, it runs `pnpm audit --fix=update` with lifecycle scripts disabled,
checks the frozen install, and audits again. When a Vite+ advisory identifies
a stable minimum patched release, it aligns the workspace toolchain with that
release's published manifest. Review any release-age exceptions in the diff.

The workflow maintains one `chore/pnpm-security` PR with its verification record.
Partial fixes stay in draft with the outstanding findings. A run with advisories
and no dependency changes reports the blocker in its summary. Select **Approve
workflows to run** if GitHub requests it, then review and merge through the normal
checks. [Dependabot alerts](#security-reports-and-alerts) remain enabled;
the [npm update configuration](../../.github/dependabot.yml) delegates npm PRs
to this workflow and Renovate.

Renovate groups ordinary Vite+ and core alias updates. For a toolchain PR, read
`dependencies.vite` and `dependencies.vitest` from
`pnpm view vite-plus@<target-version> dependencies --json`. Set the workspace
`vite` alias to the declared alias and align `vitest`, `@vitest/browser-playwright`,
and `@vitest/coverage-v8` with that bundled Vitest version in the same PR.
Standalone Vitest updates wait in the Dependency Dashboard for a compatible
runner. Refresh the lockfile and verify the build and coverage tests.

When a pull request changes `renovate.json`, or on manual Verify runs, the `renovate`
job validates the repository configuration with Renovate's strict validator using
a version- and digest-pinned container. Warnings, errors, and required configuration
migrations fail the check. Use **Actions → Verify → Run workflow** to recheck the
configuration. Review the onboarding preview or Dependency Dashboard as well:
validation checks configuration validity, not whether package rules select the
intended updates.

## Pull-request verification

The [Verify workflow](../../.github/workflows/verify.yml) runs on pull requests
targeting any branch, pushes to `main`, and manual dispatch. On a pull request it
starts with the `preflight` job, which checks the verification record
before classifying changes. A failure there blocks dependent jobs. The same
job runs the classifier on pushes and manual dispatches. On pull requests,
[`ci-changes.ts`](../../tooling/verification/ci-changes.ts) compares the head and
base commits to select checks.

The Agent Policy workflow evaluates the pull request on each new head commit,
when its base is edited, and when labels change. Label edits refresh the required
`agent-policy` check independently of the Verify workflow.

- Documentation-only pull requests (including package `README.md` files and
  verification records) route through `docs-verify` (`check:docs`, the
  [mechanism reference check](architecture-checks.md), `test:docs`, formatting,
  `check:secrets`, and `test:ci`).
- `renovate.json`-only pull requests, with or without a verification record, route
  through `renovate` and `docs-verify`.
- Pull requests touching root/workflow configuration, pushes to `main`, and manual
  dispatch runs execute every `ready` stage with fresh task results
  (`--no-cache`).
- Package-scoped pull requests always run `build`, `static-checks`, and
  `security-checks`. Package tests, Storybook Vitest, and both integration jobs
  run in full to produce comparable [coverage and change-risk reports](testing.md#repository-wide-coverage-and-change-risk).
  The workspace dependency graph selects Playwright and tooling checks for
  affected dependents.
- `.vite-hooks/` changes run `tooling-self-tests`. The `release-image` job runs
  when the Dockerfile, build context rules, runtime startup, deployment tooling,
  Verify workflow, or dependency inputs change, and on manual runs or unknown
  diffs. The job builds the production image and checks the entrypoint and
  runtime origin configuration in local containers.
- `security-checks` always fails on secrets. The dependency audit fails it only
  when the change edits a `package.json`, `pnpm-lock.yaml`, or `pnpm-workspace.yaml`,
  when the diff is unknown, or on manual dispatch. Pushes diff against the
  previous commit for this decision. Other runs report advisories as a
  warning in the job summary.

The Storybook, demo, and workspace browser suites start after the build alongside
static checks. Browser tooling, DevTools, and the three database integration
shards can start after `preflight`. The required `verify` job waits for them all.
Each database integration shard starts its own Compose services. The `built-app-integration`
job tests production startup, workspace isolation, and server telemetry with
the emitted app. The build always checks docs and emits the app.
Storybook builds and its standalone Playwright suite run on full runs and when a
change can reach a story through its host package. Demo browser tests exercise the built
app in loopback preview. The unsharded `browser-devtools` job exercises the same
app on the dev server and publishes its own result. Each job connects to its own
PostgreSQL service through `TEST_DATABASE_URL`. Workspace browser tests use the
local-workspace dev server and one worker per isolated database.
Storybook and workspace distribute stable test IDs across shards to mix browser engines.
Storybook also spreads the story sweep, which checks header action wrapping and section
boundaries, across shards at each viewport.
Ordinary pull requests run Chromium (`desktop` and `mobile`, plus `ui-verify` for
tooling) across smaller shard matrices (`4` Storybook, `2` demo, `4` workspace) to
keep feedback fast and preserve runner concurrency across parallel agent pull requests.
Pushes to `main`, manual dispatches, pull requests labelled `ci:cross-browser`, and
pull requests changing browser-test, Playwright, container, or `verify.yml`
configuration run the full cross-browser matrix (`firefox`, `webkit`, and
`webkit-mobile` on `@cross-browser` checks) across the full shards (`5`, `3`, `6`).
The change classifier passes the coverage decision to Playwright through
`MERIT_CI_CROSS_BROWSER`. The [shared Playwright config](../../tooling/testing/browser/config.ts)
selects Chromium projects when the flag is `false` and defaults to all projects.
Browser jobs retry a failure once, fail on flaky tests, and retain the failed trace.

The build verifies the frozen lockfile online and includes pnpm’s verdict in
its build artifact. Jobs that download the artifact reuse that run’s result.
Jobs that start independently, including Review Packet, check the lockfile online.

The [workspace shard runner](../../tooling/verification/workspace-browser/run-ci-shard.sh)
builds the checked-out [PDF-enabled Playwright image](../../tooling/verification/workspace-browser/Dockerfile)
while its Compose services start. The integration and workspace browser jobs
pull their pinned Compose images first through the same action, with up to
three attempts and waits of 5 and 15 seconds. Verify publishes the results,
collects failure evidence, and tears down the services.

On every pull request, the `preflight` job
([`verification-record.ts`](../../tooling/verification/verification-record.ts)) checks
the pull request's [verification record](verification.md#record-verification).
The `verify` aggregator job passes all job results to
[`ci-verify-gate.ts`](../../tooling/verification/ci-verify-gate.ts) and publishes the required
`verify` status check. The gate runs with Node.js alone and is covered by `vp run test:ci`.
Jobs use the repository’s Vite+, Node.js, and pnpm pins.

New commits cancel the previous run for that PR. Vitest and Playwright emit GitHub
annotations and structured job summaries via `ci:summary`
([`ci-summary.ts`](../../tooling/verification/ci-summary.ts)). Failed test jobs
retain the reports and diagnostics they produced for seven days, including
tooling and built-app Vitest reports, Compose logs, and browser screenshots and
traces. The release image job retains the Python smoke check log. A manual run is
also available through **Actions → Verify** after the workflow reaches the default
branch. For screenshot failures, follow [visual baseline review](ui-verification.md#review-visual-changes);
CI never accepts new screenshots automatically.

PR verification runs without production credentials, using disposable databases
and fixture identities. The workflow uses `pull_request`, read-only repository
permissions, no persisted checkout credentials, and full commit SHA pins for
external actions. Keep deployment credentials in a separate deployment environment
restricted to trusted branches; do not execute untrusted pull-request code in a
privileged workflow. Follow GitHub's
[Actions security guidance](https://docs.github.com/en/actions/reference/security/secure-use).
