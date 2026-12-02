# Develop Merit locally

Run commands from the repository root. Choose the [public demo](#run-the-public-demo)
or a [protected workspace](#protected-workspace), then use [verification](verification.md)
to check a change.

## Set up the toolchain

Install the [Vite+ global CLI](https://viteplus.dev/guide/global-cli) (`vp`),
enable environment management when prompted, and open a new shell. The global
CLI provisions Node.js and pnpm; Node.js does not need to be installed first.
The project's `vite-plus` dependency supplies the development tools, while the
global CLI supplies `vp env` and runtime management.

```sh
vp env install
vp env current
```

Vite+ reads the exact Node.js version from [`.node-version`](../../.node-version)
and the pnpm version from [`devEngines.packageManager`](../../package.json).
`vp env current` shows the resolved versions. If environment management was
disabled in an existing Vite+ installation, run `vp env on` to enable it.

To update Node.js, run `vp env pin node@<version> --target node-version` with a
version satisfying `engines.node` in `package.json`. Review the resulting exact
pin and run `vp run ready` before committing the update.

Local PDF uploads and the application PDF tests require Poppler and qpdf. Install them with
`brew install poppler qpdf` on macOS or `sudo apt-get install poppler-utils qpdf util-linux`
on Debian or Ubuntu. The inspector runs under `taskpolicy -m` on macOS and
`prlimit` on Linux. Both platforms need the launcher available to accept uploads.

### Security tools

Secret scanning needs no separate installation. The
[scanner command](../../tooling/verification/secrets.ts) runs
[secretlint](https://github.com/secretlint/secretlint) from the workspace
dependencies, so the lockfile pins the same rule set for every contributor and CI.
Update it like any other catalog dependency and run `vp run test:security` with the
upgrade.

Dependency auditing uses the workspace's existing pnpm and needs access to the
npm advisory registry. [Security checks](verification.md#security-checks) explain
scan scope and how to handle findings.

## Run the public demo

```sh
vp install
docker compose up -d --wait
vp run @merit/db#db:migrate
vp run dev
```

Open [localhost:3000](http://localhost:3000). The public website needs no database. The demo uses PostgreSQL, but needs no
Clerk account or keys. Choosing **Explore the example** or **Browse the workspace**
from the introduction provisions a personal fictional workspace;
regular workspace routes and server operations carry out its work. Development
runs on Node.js. MCP requires an authenticated account.

The [README](../../README.md#available-today) describes the available workflows.
For client connections, follow the [MCP guide](mcp.md).

## Protected workspace

The persisted workspace uses PostgreSQL. For everyday feature development, run
it with a local fixture identity; no Clerk account or keys are needed. Use a
Clerk development application when checking real sign-in or protected MCP OAuth.

### Start and seed PostgreSQL

```sh
docker compose up -d --wait
vp run @merit/db#db:migrate
vp run @merit/app#db:seed
```

PostgreSQL listens on `127.0.0.1:55432`. Its local credentials are `merit` / `merit`;
the database is `merit`. Docker stores data in a named volume across restarts.
Use `docker compose stop` to stop it without deleting data.

`vp run services:start` runs the same Compose command. In a root session where
Docker is installed but its daemon is stopped, such as a cloud agent environment,
it first starts the daemon. When `/etc/docker/daemon.json` does not exist, it
writes one that sets the `mirror.gcr.io` registry mirror, because Docker Hub
rate-limits anonymous pulls from shared addresses. Compose pins every image by
digest, so the mirror cannot change what runs. The
[agent environment setup](../../.agents/install-environment.sh) runs it, so agents
can run database, workspace, and email checks themselves.

Compose also starts [Mailpit](organizations.md#try-the-complete-flow-locally) for
local invitation emails, SeaweedFS for
[private file storage](../../foundation/storage/README.md#configure-a-bucket), and a
[Temporal](#run-background-work-locally) development server.
The seed creates example workspaces for Alder and Birch. Repeating it preserves
existing content, review work, memberships, and revoked permissions. If you have a database from before the current
schema baseline, see [local database recovery](#local-database-recovery).

### Run background work locally

Merit runs background work as [Temporal](../decisions/0016-temporal-background-work.md)
workflows. Compose starts the Temporal development server, which accepts connections on
`127.0.0.1:7233` and serves its web UI at [127.0.0.1:8233](http://127.0.0.1:8233). It keeps
workflow history in a named volume across restarts; `vp run db:reset` deletes that volume
with the others. The development server is a local tool, not a deployment.

`vp run dev`, `vp run dev:workspace`, and `vp run @merit/app#preview` start the
[application worker](../../app/src/worker/main.ts) as a separate Node.js process beside the
web server; there is no in-process fallback. The worker reruns when its files change in
development when a file it imports, a `*.workflow.ts` module, or `app/.env.local` changes,
retries connecting with backoff when Temporal is not running, and logs each attempt without
credentials. The worker does not read the terminal, so Vite's keyboard shortcuts reach Vite.
The web server is unaffected either way. If the worker stops, for example from an invalid
setting or a namespace that does not exist, the command says so and keeps the web server
running: the development watcher prints that the worker exited and reruns it on the next
change, such as a fix in `app/.env.local`, and preview prints that it stopped. Press Ctrl+C once to stop everything after work in flight finishes, and again to
force the worker to exit. Run the worker alone with `vp run @merit/app#worker`.

Every worker started this way polls the `merit` task queue by default, and `merit-assistant-turns`
for Merit AI turn and review execution activities, on the one Compose server. The queue runs up to
four of those activities per worker process, reserving separate slots for email delivery. A dev worker from another worktree can pick up your work, running its code against its
checkout. Stop other worktrees' workers while you work on workflows. A run that must not share work
with a developer's worker, such as the workspace browser tests, sets `MERIT_TASK_QUEUE`,
`MERIT_TURN_TASK_QUEUE`, and `MERIT_RECONCILE_SCHEDULE_ID` for both its web server and worker, and
`MERIT_WORKER_APP_ORIGIN` for the origin the worker puts in email links (`scripts/with-worker.ts`
passes it to the worker as `APP_ORIGIN`, leaving the web server's origin alone).

Each worker start ensures one Temporal Schedule, `merit-reconcile`, which runs the `reconcile`
workflow hourly by default. Set `MERIT_RECONCILE_INTERVAL_SECONDS` on the worker to change the
interval. Its activities list committed unfinished work in Postgres, such as organization invitations
awaiting handoff, reviewer messages still `pending`, and conversations still `running`, and start or wake the
workflow of anything that has none. This is how
work recovers when Temporal was unreachable at commit, or the process stopped between commit and
start. Starting a workflow that is already running is a no-op, and a start that lets a closed run of
the same ID run again (`closed: "restart"`, which reviewer messages and conversations use) starts a
new run that rereads Postgres and does nothing for work already done. The Schedule shows in the
Temporal UI; pausing it pauses recovery only. A new kind of work joins reconciliation by adding a reconciler to the
[reconcile workflow](../../app/src/worker/reconcile.workflow.ts).

Both processes read `app/.env.local`. The defaults need no configuration:

| Setting                | Local default             | Purpose                                                                                        |
| ---------------------- | ------------------------- | ---------------------------------------------------------------------------------------------- |
| `TEMPORAL_ADDRESS`     | `127.0.0.1:7233`          | Temporal frontend (`host:port`).                                                               |
| `TEMPORAL_NAMESPACE`   | `default`                 | Namespace for workflows and task queues.                                                       |
| `TEMPORAL_API_KEY`     | Unset                     | Hosted-service credential. Sent only over TLS.                                                 |
| `TEMPORAL_PAYLOAD_KEY` | Published development key | Base64 AES-256 keyring for every payload. A bare key is id `1`. Not secret locally.            |
| `INVITATION_TOKEN_KEY` | Published development key | Base64 AES-256 keyring for invitation handoffs. A different published key. Not secret locally. |

The Temporal UI shows ciphertext for payloads because the worker and client encrypt them.
A non-loopback address uses TLS. See the [workflows package](../../foundation/workflows/README.md)
for the codec, certificates, the plaintext opt-in, workflow conventions, and test helpers.

### Work locally without Clerk

After migrating and seeding PostgreSQL, run:

```sh
vp run dev:workspace
```

Open [the local workspace](http://127.0.0.1:3000/app) as fictional program manager
Dana Reed. Alder's funding rounds should appear; Birch remains inaccessible.
Edits persist in PostgreSQL. Use the workspace's Docs link for supported tasks
and the [workflow index](../workflows/README.md) for their rules.
On a freshly seeded database, the local Dana identity also owns Alder and can
manage its Team. Existing memberships are preserved when reseeding; provision a new
organization through the operator flow to try ownership on an older database.
Access uses the same database permissions and business operations as real sign-in.

The TanStack DevTools button sits midway down the left edge to keep form footer
actions reachable. It is available across the website, admin app, and workspace
in development. Its **Merit** tab shows the authentication
mode and links to the admin app, workspace, and Mailpit; **TanStack Router** inspects
routes and loaders; **TanStack Query** inspects cached reads and mutations. In local workspace mode, switch between Dana Reed, reviewer Robin Ellis (`reviewer@example.test`), the Merit
operator, and the invitation recipient. Robin opens Alder’s My work with two seeded
review invitations; accept an assignment to read, draft, and submit an assessment.
Switching opens the workspace home and
clears unsaved changes. The selected fixture persists across pages until you switch
again. See [organization provisioning](organizations.md) for the invitation flow.
DevTools and fixture controls are excluded from production builds.

Local mode binds to `127.0.0.1` and requires a loopback database connection.
Use only fictional local data; do not expose this server through a tunnel or proxy.
Starting it does not reseed data or restore revoked permissions. To return to
ordinary development, stop the server and run `vp run dev`.

The default Compose setup uses an owner connection for migration and seeding and
a restricted login for the running server. For another local database, set
`DATABASE_URL` separately for those commands using the corresponding credentials
in the [deployment guide](deployment.md#check-runtime-privileges). Set
`WORKER_DATABASE_URL` to that database’s restricted worker login when starting
the local worker or running the application with background work. The [reset command](#local-database-recovery) ignores
remote URLs and resets only the local Compose database.

Clerk keys, if present, are ignored for web identity in this mode. Protected MCP
still requires real OAuth. Local mode is available only in the development server.
Both development modes allow `CLERK_SECRET_KEY` and `RESEND_API_KEY` to be absent:
the local server supplies empty defaults, and invitation emails use Mailpit.
Configure Clerk credentials when testing real sign-in or protected MCP.

The [application configuration](../../app/local-workspace.config.ts) and
[isolation tests](../../app/tests/local-workspace.integration.ts) define how
local mode selects the database and identity adapter and stays out of builds.

### Configure real sign-in

1. Create a development application in the [Clerk dashboard](https://dashboard.clerk.com/)
   and enable a sign-in method, such as email.
2. Copy [`app/.env.example`](../../app/.env.example) to `app/.env.local` and set
   `VITE_CLERK_PUBLISHABLE_KEY` to the application's publishable key.
3. In that same file, set `CLERK_PUBLISHABLE_KEY` to the matching key,
   `CLERK_SECRET_KEY` to the secret key, and `CLERK_ISSUER` to the HTTPS Frontend
   API URL. Only variables prefixed with `VITE_` are exposed to the browser.
   Restart the dev server after changing its environment.
4. Run `vp run dev`, visit `/app/sign-in`, and create a development user. Copy its
   `user_…` ID from Clerk's user page, then link it to the local Alder manager:

   ```sh
   vp run @merit/app#db:seed user_YOUR_DEVELOPMENT_USER_ID
   ```

5. Open [the workspace](http://localhost:3000/app). Alder's round should
   appear. Changing `alder` to `birch` in the round URL must show “Round not available.”

A new sign-up needs a Merit membership to enter a workspace. Use
[organization provisioning](organizations.md) to invite real users into new
workspaces. Members with program-manager access can
read round and application details and save recommendations. Saves persist in
PostgreSQL, reject stale edits, and record the change and its author together.

## Change the application

Use the [architecture](../foundations/architecture.md) to choose the owning capability or interface.
Follow the [application structure](../foundations/architecture.md#application-structure)
when placing interface code, app composition, and test helpers.
The [web feature guide](web-features.md) maps editing behavior, data/cache effects,
and typed navigation to their owners. See [UI development](ui.md) for components, interface copy, and Storybook,
[email development](emails.md) for invitation templates and previews, and
[documentation](documentation.md) when changing written guidance.

### Define run commands

Define commands in the owning package's `vite.config.ts` under `run.tasks`;
the root configuration owns workspace shortcuts and verification orchestration.
Use a command string for a simple task, an array for sequential commands, and
an object when the task needs `dependsOn` or cache settings. Run them with
`vp run <task>` or `vp run <package>#<task>`. Only package-manager lifecycle hooks,
such as `prepare`, belong in `package.json` scripts.

Tasks are cached by default. Set `cache: false` for development servers, watch
commands, database operations, deployment, and checks that must always execute.
Keep coverage-report exclusions and build outputs with their owning task.
The [verification guide](verification.md) explains cache behavior and the
ordering of required checks.

### Isolated worktrees

To work on a branch in parallel without port or database collisions, create an
isolated worktree under `.tmp/worktrees/<slug>` instead of running manual
`git worktree` commands or stashing work in progress:

```sh
vp run worktree:create feat-example
vp run worktree:list
vp run worktree:clean feat-example
```

`worktree:create` branches from `origin/main` (or `main` if no remote exists),
allocates collision-free local ports (`MERIT_DEV_PORT`, `MERIT_APP_PORT`,
`MERIT_WORKSPACE_PORT`, `MERIT_STORYBOOK_DEV_PORT`, `MERIT_STORYBOOK_PORT`),
avoiding the defaults, any ports set in the `.env.local` or `app/.env.local` of
the primary checkout or any linked worktree, and the ports of every registered
worktree that still exists, including one moved with `git worktree move`, and
a dedicated `merit_<slug>` database on the shared Compose PostgreSQL instance,
writes `.env.local` in the worktree, installs dependencies from the local pnpm
store, and activates `.vite-hooks` via `vp config --no-agent`. Pass `--base`,
`--branch`, `--dir`, `--with-db`, `--no-db`, `--doctor`, or `--json` as needed.
In default auto mode, database creation is skipped with a warning if Compose
PostgreSQL is not running; start services with `vp run services:start` and pass
`--with-db` when a database is required. If database creation was skipped, run
`vp run db:reset` inside the worktree once Compose is running to create,
migrate, and seed its database—`db:migrate` connects to the target database and
does not create it. An exported shell `DATABASE_URL` takes precedence over
`.env.local` for `db:reset`, `db:migrate`, and `db:seed`, so before running any
of them check `echo "$DATABASE_URL"`, run `unset DATABASE_URL` if it is set,
and confirm the worktree's `.env.local` names its own `merit_<slug>` database on
`127.0.0.1:55432`; inside a worktree, `db:reset` refuses to run while an
exported value differs from the worktree's `.env.local` database or while
`.env.local` sets no `DATABASE_URL`, but `db:migrate` and `db:seed` do not
check. `db:reset` drops `merit_<slug>` first if it already exists,
such as one left by an earlier worktree with the same slug, which deletes its
data. If that database holds data you need and was created from the current
schema baseline, keep it and run `vp run @merit/db#db:migrate` followed by
`vp run @merit/app#db:seed` instead. Migrations and the seed do not upgrade a
database from before the baseline (see
[Local database recovery](#local-database-recovery)), so preserve such data
separately, for example with `pg_dump`, before creating a fresh database.
When the database was created during `worktree:create`, run
`vp run db:reset` or `vp run @merit/db#db:migrate` followed by
`vp run @merit/app#db:seed` inside the worktree to initialize its schema and
seed data, after the same `DATABASE_URL` check.

`worktree:clean` idempotently force-removes the checkout directory, prunes stale
worktrees, drops the dedicated database when its registry record confirms that
Merit created it, and deletes the worktree branch with `git branch -D` unless
`--keep-branch` is passed. Force-removing the checkout discards uncommitted
changes and `git branch -D` discards unmerged commits (`--keep-branch` preserves
the branch, not uncommitted files). `worktree:create` stores a per-checkout
token in the worktree's Git metadata. `worktree:clean` refuses to clean a
checkout that `git worktree move` relocated, before dropping its database, and
names its new path so you can move it back; it also refuses a directory that no
longer holds the registered checkout (such as a replacement checkout at the same
path), that contains another worktree, or that Git refuses to remove, such as a
locked worktree. A registered checkout without a recorded token or Git metadata
path requires manual cleanup. Inspect the checkout, branch, and database named
in the refusal before retiring their registry entry.

If bootstrap fails after a move, rollback keeps the moved checkout, branch,
database, and registry record. Rollback briefly locks the checkout during
removal. If the process exits while holding that lock, check its reason with
`git worktree list --verbose` and release it with `git worktree unlock <path>`
before cleanup. If the original path is a symlink to the moved checkout, verify
its destination and unlink that symlink first. Move the checkout back and run
`vp run worktree:clean <slug>` to finish cleanup.

A failed `worktree:create` leaves the branch for inspection because Git can
reuse its name while setup runs. Inspect the reported branch before reusing
the name, or retry with a different `--branch`. Cleanup of a retained record
from that attempt also preserves the branch, including database cleanup retries.
If recovery may already have finished, pass `--keep-branch` when repeating
`worktree:clean`: once the record is gone, the command treats the slug as
unregistered and can delete the default `worktree/<slug>` branch.
Older records already marked as cleaning also keep their branch when the
registry cannot distinguish a failed create from an interrupted clean.
If `worktree:create` fails after creating the checkout and Git
refuses to remove it, the checkout and its registry record stay for
`worktree:clean <slug>` once the cause is fixed. If a `worktree:create` process
exits before finishing, `worktree:clean <slug>` cleans the identifiable checkout
and database and leaves the branch for inspection. Clean skips the database when
create reused an existing one, when creation was skipped, or when the slug has
no registry record. If create exited
between creating the database and recording that success, inspect the named
database manually. A successful `db:reset` in a registered worktree records
ownership of the database it recreated.
If Git removed a custom `--dir` checkout's `.git` but not its files,
`worktree:clean` does not delete that directory outside `.tmp/worktrees/`
itself: check it, delete it, and rerun `vp run worktree:clean <slug>`. If
PostgreSQL is stopped when cleaning an owned database, clean keeps the branch and
registry record for a retry. Start services with `vp run services:start` and rerun
`vp run worktree:clean <slug>` before reusing the slug. Pass `--keep-branch`
again on the retry if you want to retain the branch. Once clean attempts a
drop, it consumes the ownership record for that database. If the command is
interrupted during the drop, inspect the named database before removing it
manually.

## Schema changes

Follow the [database schema guide](database.md) when designing or altering
tables. After changing a table definition:

```sh
vp run @merit/db#db:generate
# Review the generated SQL and metadata in foundation/db/database/migrations.
vp run @merit/db#db:migrate
```

Every schema change has a reviewed, committed migration so each environment can
reproduce the same database structure. Until the first deployment, fold schema
changes into the existing baseline and its Drizzle snapshot. Local databases
initialized with an earlier revision of the baseline need
[recreation](#local-database-recovery). When regenerating the baseline, carry forward
the handwritten SQL for public IDs, deferred foreign keys, content checks, the
outstanding-review index, the audit organization foreign key, and immutability
triggers. Keep the search extensions and indexes, workspace row-security policies
and helpers, the assignment and reviewer-draft policies (assignment reads match
the case together with the request or assessment id), the per-kind onboarding
policies, the invitation organization lock, the organization-kind trigger that
limits provisioning and demo bootstrap to their own kind, the reviewer
delivery, retry, and pending-message functions, the invitation outbox functions
and cleanup trigger, the assistant conversation functions and access triggers,
the AI review run discovery functions and cancellation triggers, the
provider-attempt settlement function and policy with their restricted privileges,
and the application PDF deletion trigger and `merit_discard_staged_pdf`.
Once deployed, keep applied migrations unchanged and add a migration for each change.
`vp run @merit/db#db:check` checks migration metadata.

## Local database recovery

[`0000_baseline.sql`](../../foundation/db/database/migrations/0000_baseline.sql)
creates the complete schema in one migration. Drizzle records it as applied on
first use. Recreate disposable databases initialized with an earlier revision
of the baseline or with the prototype `0000_initial.sql`.

To replace the disposable local Compose database, stop the development server and run:

```sh
vp run db:reset
```

In the primary checkout (when `DATABASE_URL` is unset or targets the default
`merit` database), `db:reset` removes the local Compose PostgreSQL and SeaweedFS
volumes—deleting any sibling worktree databases on the same Compose
project—restarts the Compose services, waits for readiness, applies migrations,
and seeds fresh Alder and Birch workspaces. When `DATABASE_URL` is validated as
a non-default database on the local Compose PostgreSQL instance
(`127.0.0.1:55432` or `localhost:55432`, such as a worktree's `merit_<slug>`
database from `.env.local`), `db:reset` drops, recreates, migrates, and seeds
only that single database without restarting Compose or removing volumes.
Non-local `DATABASE_URL` values are never modified: the primary checkout ignores
them and resets the local Compose volumes, while a linked worktree stops with an
error instead of falling back to volume deletion. A local `DATABASE_URL` whose
`host`, `hostaddr`, `port`, or `user` query parameters redirect the connection,
or whose database name is not a lowercase identifier after a single leading
slash, stops with an error in either checkout. The command stops if any step fails.

Restart the development server afterward. Repeat the
[Clerk user-linking step](#configure-real-sign-in) if using real sign-in;
resetting removes those membership links too.

Browser drafts use IndexedDB through [`@merit/drafts`](../../foundation/drafts/README.md).
They recover in the same browser profile after reload or reopening the browser.
Features own versioned draft formats; only the current version is accepted.
Incompatible payloads remain stored and produce a recovery warning. Sign-out,
account changes, and demo reset clear the appropriate drafts.

## Verification

For ordinary tasks, choose targeted checks and stop when they pass, following the
[verification policy](verification.md#verification). Browser commands default to
desktop Chromium; include other supported browsers when the changed behavior
requires them.

At the full verification milestones defined by that policy, run the workspace
checks with the Compose services (PostgreSQL, Mailpit, storage, and Temporal) running. Install the browsers once, and again
after upgrading Playwright:

```sh
pnpm --filter @merit/test-support exec playwright install chromium firefox webkit
vp run ready
```

[Verify a change](verification.md) explains targeted checks, browser compatibility,
performance, and database integration. [Write and maintain tests](testing.md)
covers test design, fixtures, and coverage. Use [coding conventions](coding-conventions.md)
when writing or reviewing code.

## Commit changes

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/)
so history communicates each change's intent. Keep each commit focused on one
coherent outcome and write its subject as `type(scope): description`, with the
scope optional.

| Type       | Use for                                    |
| ---------- | ------------------------------------------ |
| `feat`     | New product capabilities                   |
| `fix`      | Corrections to existing behavior           |
| `docs`     | Documentation changes                      |
| `refactor` | Code restructuring that preserves behavior |
| `test`     | Test additions or corrections              |
| `perf`     | Performance improvements                   |
| `build`    | Dependencies and build tooling             |
| `ci`       | Continuous integration configuration       |
| `chore`    | Maintenance outside the categories above   |

Choose the type for the overall outcome: a feature with tests is still `feat`.
When a scope helps, name the capability or shared area, such as `applications`,
`reviews`, or `organizations`. Scopes are optional and have no fixed registry.
Use lowercase types and scopes, a concrete imperative description, no trailing
period, and at most 100 characters in the subject. Preserve names and acronyms.
Separate an optional body or footer from the preceding section with a blank line.

```text
feat(reviews): add reviewer assignment
fix(organizations): prevent duplicate invitations
docs: clarify local verification steps
```

For a breaking change, add `!` before the colon and explain the incompatibility
and migration in the body. A `BREAKING CHANGE:` footer is also recognized.

```text
feat(mcp)!: require a workspace identifier for review queries

Clients must include the workspace identifier when requesting reviews.
Update integrations to pass the selected workspace before upgrading.
```

`vp install` runs the existing `prepare` lifecycle to install Vite+ hooks.
The [commit-msg hook](../../.vite-hooks/commit-msg) validates the message file
with the root [commitlint configuration](../../commitlint.config.mjs), after
the existing pre-commit checks. If validation fails, correct the reported message
and retry the commit. To check a draft message without committing:

```sh
vp run check:commit /path/to/commit-message.txt
```

Commitlint's default ignores allow Git-generated merge and revert messages and
temporary `fixup!` and `squash!` messages. Resolve temporary messages during the
rebase before merging. The hook checks message syntax; reviewers still assess
scope, clarity, and migration instructions. Validation is local and does not
enforce messages created through GitHub.

Pull requests are squash-merged. GitHub uses the PR title as the commit subject
and the description as its body, so the description is the lasting record of
why the change was made; the [PR template](../../.github/pull_request_template.md)
explains what to include. Edit the message in the merge box when the description
holds anything that won't stay true, such as notes for the reviewer.

### File follow-ups as issues

Issues are the only [work queue](../decisions/0017-autonomous-maintenance-loop.md#one-queue-one-session-per-issue),
so work left out of a pull request becomes an issue, not a line in its
description. Once the pull request is open, file each piece of follow-up work
through [`proposal.ts`](../../tooling/agents/proposal.ts), following the
[scout's evidence rules](../../.agents/tasks/scout.md#evidence-rules), with
`"parent": { "type": "pr", "number": <pr> }` in place of `run`, and with `impact`
and `impactClass` (drop a `minor` follow-up). Depth follows
the issue the pull request closes. Run it with `--dry-run` first to check the
rendered issue; only a real run checks for duplicates. A `duplicate` result
names the open or rejected issue that already covers the work, which is never
the issue the pull request closes: link that issue instead. `proposal.ts` labels
a follow-up `agent:proposed` for the maintainer when it is ambiguous, a design,
or more than two steps from its scout finding. Add the issue links to the pull
request's **Follow-ups**.

A follow-up needs the same executable evidence as a scout finding. When you
cannot show it, the item is an open decision, not work: leave it as a bullet
under **Follow-ups** for the maintainer, together with tradeoffs to revisit.
Drop anything that is neither.

## GitHub repository rules

The public GitHub repository is [dmprav/merit](https://github.com/dmprav/merit),
owned by Dmitrii Pravotorov. Both branch rulesets and the security settings below
were enabled and verified through the GitHub API on November 12, 2026.

### Branch protection

The repository owner reviews contributions and is the only person allowed to
merge. Bots may open and update pull requests, but the owner reviews and merges
them manually. Other contributors work in forks and submit pull requests without
write access to the upstream repository.

Two rulesets enforce this policy together:

- [Protect main](../../.github/rulesets/main.json) requires pull requests
  and resolved review conversations and a passing `verify` check from GitHub
  Actions, and blocks force pushes and deletion of `main`.
  It requires no approving reviews so a sole maintainer can merge their own work.
  The bypass list is empty, so administrators follow the same merge rules.
- [Restrict main merges](../../.github/rulesets/main-merge-access.json) restricts
  updates to `main`, with a pull-request-only exception for the repository
  administrator role (`RepositoryRole`, ID `5`). It grants no bot exceptions.

Keep the owner as the sole repository administrator. The exception covers a role,
not a named account; granting another account administrator access would also
grant merge access. Bots must use separate identities, such as GitHub Apps, rather
than the owner's credentials: automation authenticated as the owner inherits the
owner's access. Keep the merge restriction separate from **Protect main** so its
exception cannot bypass the shared protections. GitHub applies
[both rulesets together](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets).

**Protect main** requires the [PR verification workflow](../../.github/workflows/verify.yml)
to report a passing `verify` check from GitHub Actions (integration ID `15368`).
A pending or failed check blocks merging into `main`, including for administrators.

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
GitHub and target `main`. Verify that the owner can merge a PR with resolved
conversations, while a bot using its own identity cannot merge it. Confirm that
direct pushes remain blocked for the owner as well. For later changes, update
the existing ruleset and its JSON together rather than creating a duplicate.
When renaming the workflow job, update the required check and
`.github/rulesets/main.json` together. Confirm that a failing or pending check
blocks merging.

### Security reports and alerts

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

### Dependency updates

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

### Pull-request verification

The [Verify workflow](../../.github/workflows/verify.yml) runs on pull requests
targeting any branch, pushes to `main`, and manual dispatch. On a pull request it
starts with the `changes` preflight job, which checks the agent policy and verification
record before classifying changes. A failure there blocks dependent jobs. The same
job runs the classifier on pushes and manual dispatches. On pull requests,
[`ci-changes.ts`](../../tooling/verification/ci-changes.ts) compares the head and
base commits to select checks.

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
  `security-checks`, and use the workspace dependency graph to run `package-tests`,
  `storybook-vitest`, `integration`, `tooling-self-tests`, and the `browser-*`
  suites only for affected dependents.
- `security-checks` always fails on secrets. The dependency audit fails it only
  when the change edits a `package.json`, `pnpm-lock.yaml`, or `pnpm-workspace.yaml`,
  when the diff is unknown, or on manual dispatch. Pushes diff against the
  previous commit for this decision. Other runs report advisories as a
  warning in the job summary.

The browser suites start after the build alongside static checks. The required
`verify` job waits for both. The build always checks docs and emits the app. It
also bundles Storybook on full runs and when a change can reach a story through
its host package. Demo browser tests exercise the built app in loopback preview;
the development-tools test runs separately on the dev server. Workspace browser
tests use the local-workspace dev server and one worker per isolated database.
Storybook and workspace distribute stable test IDs across shards to mix browser engines.
Browser jobs retry a failure once, fail on flaky tests, and retain the failed trace.

The build verifies the frozen lockfile online and includes pnpm’s verdict in
its build artifact. Jobs that download the artifact reuse that run’s result.
Jobs that start independently, including Review Packet, check the lockfile online.

Workspace shards use the [PDF-enabled Playwright image recipe](../../tooling/verification/workspace-browser/Dockerfile).
BuildKit imports matching layers from the GHCR image pinned in `verify.yml`.
A fresh runner can build the recipe when the cache is unavailable. To refresh
the image, build for `linux/amd64` with `BUILDKIT_INLINE_CACHE=1`, publish the
image to GHCR, and update the workflow to its published manifest digest.

On every pull request, the `changes` preflight job
([`verification-record.ts`](../../tooling/verification/verification-record.ts)) checks
the pull request's [verification record](verification.md#record-verification).
The `verify` aggregator job collects all job results and publishes the required `verify`
status check. Jobs use the repository’s Vite+, Node.js, and pnpm pins.

New commits cancel the previous run for that PR. Vitest and Playwright emit GitHub
annotations and structured job summaries via `ci:summary`
([`ci-summary.ts`](../../tooling/verification/ci-summary.ts)), and failed package,
integration, or browser jobs retain service logs, browser screenshots, traces, and
JSON/JUnit reports in artifacts for seven days. A manual run is also available through
**Actions → Verify** after the workflow reaches the default branch. For screenshot
failures, follow [visual baseline review](ui-verification.md#review-visual-changes);
CI never accepts new screenshots automatically.

PR verification runs without production credentials, using disposable databases
and fixture identities. The workflow uses `pull_request`, read-only repository
permissions, no persisted checkout credentials, and full commit SHA pins for
external actions. Keep deployment credentials in a separate deployment environment
restricted to trusted branches; do not execute untrusted pull-request code in a
privileged workflow. Follow GitHub's
[Actions security guidance](https://docs.github.com/en/actions/reference/security/secure-use).

## Demo lifecycle checks and cleanup

`vp run test:browser:app` creates a disposable database and checks the anonymous
demo through the real application in desktop Chromium. Use its `:all` variant for
the [full browser matrix](verification.md#browser-compatibility). Integration tests in
`app/tests/demo.integration.ts` cover separate visitors, concurrent starts,
reset retries, expiry, rollback, and cleanup. Identity tests cover account mapping
and hashed guest sessions. No Clerk credentials are needed for these checks.

Run `vp run @merit/app#demo:cleanup` to remove expired demo content and unused
expired guest identities, then delete queued and unreferenced application files.
It uses `DATABASE_URL` (the local database by default) and the file-storage settings.
The command only removes expired demo workspaces; standard workspaces and signed-in
users remain. Use an operator database credential for this command, not the web
runtime credential, because deletion includes the disposable demo's audit history.
