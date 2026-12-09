# Deploy Merit

The public site, product, admin interface, and MCP share one origin. One Linux
host can run the [Node.js release image](../../Dockerfile) as two separate
containers, one for HTTP and one for the Temporal worker. An nginx container
keeps a stable listener while the two release slots alternate.

## Rehearse a release locally

With a BuildKit-enabled Docker Engine, Compose, Python 3.9 or later, and the repository's Node
dependencies installed, run these commands from the repository root:

```sh
docker compose up -d --wait
docker build -t merit:local .
python3 -B tooling/deploy/test_release_origin.py
vpx app/tests/overlapping-deploy.ts merit:local
```

The rehearsal creates an isolated PostgreSQL database and distinct web and worker logins, uses
unique Temporal queues and a Schedule, and captures invitation email in Mailpit. Only the email-capture release uses the
local worker setting.
It derives two images with different public files from the supplied release.
It restarts the proxy and verifies its reserved IP and the active route.
It samples container memory while both slots are running, continuously requests
the rendered home page, rejects an unhealthy candidate,
holds a 32 MiB response open across the switch, and checks that an old client
asset still loads. An invitation saved before dispatch must arrive once and its
link must work. During rollback, a second download holds the old generation past
the drain deadline. The restored release stays live through a failed redeploy
and executes a workflow. The command removes its containers, test images, database, logins,
Schedule, and release state on exit.

## Run overlapping releases on one host

Build an image for the host's architecture and keep a tag or digest for each
release. Supply public client settings such as `VITE_CLERK_PUBLISHABLE_KEY` at
build time with Docker build arguments. Keep database credentials, Temporal and
provider secrets in two mode-0600 Docker env files outside the build context.
Put `DATABASE_URL` in the web file and `WORKER_DATABASE_URL` in the worker file.
The release command copies each file down to the settings that process reads.
The web process does not receive `RESEND_API_KEY` or `WORKER_DATABASE_URL`. The worker
does not receive Clerk, object-storage secrets, or `DATABASE_URL`. A name the command
does not know is omitted, and its name is printed. A web file containing
`WORKER_DATABASE_URL`, or a worker file containing `DATABASE_URL`, is rejected.
Use the same `APP_ORIGIN`, payload key, invitation key, namespace, and task queues in both slots.

[Apply migrations and grants](#apply-migrations) before switching. The
old and new processes share the database and Temporal history during a deploy.
Schema changes, activities, and workflow code must work with both versions
through the rollback window. Create a bridge with a subnet that is free on the host.
Reserve nginx's address outside Docker's dynamic allocation range so the web containers
continue to trust the same peer after a proxy or Docker restart.

```sh
docker network create --subnet 10.81.0.0/24 --ip-range 10.81.0.128/25 merit-services
export MERIT_DEPLOY_NETWORK=merit-services
export MERIT_DEPLOY_PROXY_IP=10.81.0.2
export MERIT_DEPLOY_STATE=/var/lib/merit/release
export MERIT_DEPLOY_PORT=8080
tooling/deploy/release.py merit:release-a /etc/merit/web.env /etc/merit/worker.env
tooling/deploy/release.py merit:release-b /etc/merit/web.env /etc/merit/worker.env
# Roll back using the retained image and its compatible configuration.
tooling/deploy/release.py merit:release-a /etc/merit/web.env /etc/merit/worker.env
```

If the database and Temporal run on a second Docker network, set
`MERIT_DEPLOY_SERVICES_NETWORK` to that network's name. The web and worker can
then reach those services while nginx stays on the release network.

The [release command](../../tooling/deploy/release.py) starts the new web and
worker, checks each container's readiness, and validates the nginx configuration
before switching new requests. The proxy, web, and worker run with every
capability dropped, no new privileges, a read-only root, and a `/tmp` tmpfs.
The proxy is [nginxinc/nginx-unprivileged](https://hub.docker.com/r/nginxinc/nginx-unprivileged)
1.30.6, pinned by digest, and its master is not root. A proxy created by an
older command does not match this runtime. Remove that container once
(`docker rm -f <name>-proxy`) and rerun. The rerun rewrites the saved listener
config for the confirmed slot before starting the replacement. Until that
container is removed, the command leaves the current listener in place and
reports the mismatch. Web and worker memory limits default to
1536m and 1g, the proxy to 256m, and each process is limited to 256 tasks.
`MERIT_DEPLOY_WEB_MEMORY`, `MERIT_DEPLOY_WORKER_MEMORY`, `MERIT_DEPLOY_PROXY_MEMORY`,
and `MERIT_DEPLOY_PIDS_LIMIT` override those ceilings. The role tmpfs defaults
to 64m (`MERIT_DEPLOY_TMP_SIZE`). The proxy tmpfs defaults to 128m
(`MERIT_DEPLOY_PROXY_TMP_SIZE`) and must stay smaller than the proxy memory limit.
Retiring nginx workers use the `MERIT_DEPLOY_DRAIN_SECONDS`
from their own generation (30 seconds by default), then close remaining connections.
A disconnected assistant watch can reopen and read the latest committed snapshot.
The driver waits for the current deployment's `MERIT_DEPLOY_DRAIN_SECONDS` plus 15 seconds.
If previous workers still remain at that deadline and the candidate is healthy, the
driver records the verified candidate as the confirmed route, exits with an error,
and retains both slots. The next invocation keeps that release serving while
it drains the old workers before reusing their slot.
When the old nginx workers exit,
the driver sends SIGTERM to each retiring process. The worker allows 190 seconds for
in-flight work (a review attempt has a three-minute deadline), then up to five seconds
to close database and Temporal connections and flush telemetry. The standalone worker
exits with its recorded status by 195 seconds after the signal. Docker terminates any
remaining process at 200 seconds so release and rollback can complete.
The active release continues serving if candidate readiness fails. If the new
route fails verification after the switch, the driver restores the last confirmed
configuration before removing the candidate. Rerun with
the same state directory after an interrupted command. Budget memory and
database connections for both slots, plus nginx, during the overlap. A local Linux ARM64 rehearsal measured 2.14 GiB across the two
web servers, two workers, and nginx while the download was in flight. That
sample excludes Docker, the host OS, PostgreSQL, and Temporal. Retain
the state directory across releases and host restarts. Its client asset
directory grows with new content hashes so already-open tabs can load their
original assets.

The listener binds to `127.0.0.1`. Configure TLS on the host in front of that
port. Docker presents each connection to the published port as the release
network's gateway address. Demo entry and access requests are limited per
address, so every visitor would otherwise share one hourly allowance.

Set `MERIT_DEPLOY_TRUST_FORWARDED_IP=1` when that TLS proxy is the only client
of the published port and it sets `X-Forwarded-For` to the client address it
observed, by replacing the header or appending the address. nginx then trusts
forwarding headers only from the gateway Docker recorded for the release
network. Set `MERIT_DEPLOY_FORWARDED_PEER` to one IPv4 address when the peer
nginx sees is different. A request that still arrives as that peer is rejected.
Leave both unset when no TLS proxy is in front: client-supplied forwarding
headers stay ignored. Verify HTTPS headers, streaming, and separate client
allowances at the TLS boundary. This rehearsal exercises deploys while the
single host and its dependencies stay available. It does not place a TLS proxy
in front of the listener.

nginx accepts only the host in `APP_ORIGIN`. Any other `Host` gets 421 and is
not proxied, and the upstream `Host` is that public host. The application
checks the same host and discards `X-Forwarded-Host`, `Forwarded`, and forwarded
scheme headers before authentication, so a Clerk handshake redirect uses the
configured origin. The release driver reads that origin using the candidate
image and the same Docker env file as the web container. Pass the public host
through the TLS proxy.

The release nginx buffers incoming requests and enforces the same 26 MiB
body ceiling as the Node listener. Client bodies land on the proxy's `/tmp`
tmpfs, so `MERIT_DEPLOY_PROXY_TMP_SIZE` is the concurrent upload budget.
Buffering can use that space before the application checks access and route-specific limits.
PDF uploads, assistant commands, and MCP retain their smaller limits.
Allow large intake submissions at the TLS ingress as well.
The assistant route allows an hour between upstream reads for quiet
conversation watches. Other proxied routes use the nginx default of 60 seconds.
nginx writes errors to stderr at error level and does not write an access log.
A failed request can include its path, so an invitation URL can appear in the
proxy container log. Treat those logs as secret.

## Build and preview

To exercise the built application locally, start the Compose services, apply
the migrations, then start Vite preview:

```sh
docker compose up -d --wait
vp run @merit/db#db:migrate
vp run @merit/app#build
vp run @merit/app#preview
```

The preview task selects `MERIT_LOCAL_PREVIEW=1`, binds to loopback, and starts the
[application worker](../../app/src/worker/main.ts) beside the web server. This runs
the production build with local database and HTTP origin defaults. For a deployment,
leave the preview setting unset and supply both `DATABASE_URL` and an HTTPS
`APP_ORIGIN`. The server validates these when loading its entry point. Demo cookies
and server-function origin checks use that public origin through TLS termination.

Open [localhost:3000](http://localhost:3000). With the preview running, use
`vp run @merit/app#smoke` in a second terminal to check public pages and
signed-out access. See [verification](verification.md#verification) for the
full set of checks.

## Prepare private file storage

Set up a dedicated private S3-compatible bucket and server credentials before
using file operations. The [storage guide](../../foundation/storage/README.md#configure-a-bucket)
covers provider requirements, environment settings, and coordination with attachment owners during cleanup.

## Prepare background work

Merit's background work runs on [Temporal](../decisions/0016-temporal-background-work.md).
The packaged worker can connect to local Temporal or Temporal Cloud using the same queues.

- **A Temporal service** reachable from both the web server and the worker. Follow the
  [connection settings](../../foundation/workflows/README.md#configure-the-connection).
  For a frontend that cannot speak TLS and is reachable only by Merit, enable the plaintext
  exception before the new image starts. An older image cannot connect to a frontend that requires
  the new certificate settings.
- **A payload key.** Set `TEMPORAL_PAYLOAD_KEY` to the same value in the web server and
  worker environments, and in both deploy slots. A bare base64-encoded 32-byte key
  (`openssl rand -base64 32`) is key id `1` and writes the previous ciphertext, which a
  process still running the previous release can read. The development key is public, so a
  deployment without its own key refuses to start. Keep the key in the secret store.
  History already written under a leaked key stays readable for the namespace retention
  period. Revoke invitation tokens that history held.
  Rotate only after every running process is this release, and do it in two deploys so the
  slots overlap safely. First set `1:<current>,2:<new>` in both slots and restart them one
  at a time. Writes stay on id `1`, and each slot can decrypt either id. After both slots
  are running that list, set `2:<new>,1:<current>`. Only then do new payloads use id `2`.
  Keep id `1` until every workflow it sealed has closed. A list writes a key id into the
  payload and binds it with associated data. The previous release cannot read that shape,
  so do not switch to a list while a previous image can still take work.
- **An invitation key.** Set `INVITATION_TOKEN_KEY` in the same places. It is required
  outside local development. On the first deploy of this release, set it to the same bare
  key as `TEMPORAL_PAYLOAD_KEY`, and drain pending handoffs first if that deploy would
  change the bytes. A bare key writes the previous unprefixed envelope, which the previous
  release opens with the payload key. After that release is gone, rotate this key with the
  same two deploys. A list writes `v2:<keyId>:<base64>`. An unprefixed envelope opens with
  key id `1`.
- **A worker process.** Start the release image with the `worker` command, as the one-host deploy does,
  with its own environment file, the shared Temporal settings, and
  `WORKER_DATABASE_URL` set to the worker login described below. Keep `MERIT_LOCAL_WORKER` unset. It needs outbound
  access to Temporal, the database, and the email (Resend) and configured AI (Anthropic or OpenAI) providers its
  activities use. Stop it with `SIGTERM` so it finishes work in flight.
- **Recovery interval.** Use the [reconciliation settings](../../foundation/workflows/README.md#reconcile-committed-work)
  to change the worker's Schedule.

## Prepare the database

### First-time provisioning

Create an empty database on a managed PostgreSQL host, with separate credentials
for migrations and the running application. Apply the migrations and configure
runtime privileges using the steps below.

Set the Node server's `DATABASE_URL` to the application credential. The server
shares a PostgreSQL connection pool across requests. Each web process and each worker has a
pool capped at 10 connections. Budget up to 20 connections for the two main pools in one slot
and 40 during release overlap, with additional room for migrations and operations.
The startup database probe uses the web process’s pool.
On sampled traces, `db.connect` measures acquisition time, `merit.db.pool.waiting` records
the number already waiting before checkout, and `db.pool.use` measures operation time holding the client.
Keep the migration credential separate.

After publishing, use the [organization administration app](organizations.md) to
create workspaces and invite their first owners. Configure an operator
and the Resend sender before onboarding. Publishing the application alone does not
create memberships; the example seed task remains limited to local databases.

### Apply migrations

For the first deployment, [create the runtime roles](#check-runtime-privileges)
before running this step. For each release, set `MIGRATION_DATABASE_URL` to the
database's direct connection URL with the migration credential. Run the
migration and apply all three grant files from the same release before starting
the candidate processes.

```sh
DATABASE_URL="$MIGRATION_DATABASE_URL" vp run @merit/db#db:migrate &&
  psql "$MIGRATION_DATABASE_URL" -X --single-transaction -v ON_ERROR_STOP=1 \
    -v runtime_role=merit_app -v web_role=merit_web -v worker_role=merit_worker \
    -f foundation/db/database/runtime-grants.sql \
    -f foundation/db/database/web-grants.sql \
    -f foundation/db/database/worker-grants.sql
```

Include an explicit `REVOKE` for the affected role when removing a privilege.
Removing a `GRANT` from a file leaves permissions applied by earlier releases in
place. Stage revocations until the active and rollback releases can both run
without them.

The migrations create the complete current schema. Use an empty database
for the first deployment. Prototype databases must be recreated; they have no
upgrade path to this baseline, even if their migration used the same filename.
The [local reset procedure](development.md#local-database-recovery) applies only
to disposable Compose databases.

The migration command revokes `TEMP` on the current database from `PUBLIC`.
Use the database owner or a migration credential authorized to revoke that
privilege. The web and worker logins do not need temporary tables.

The migration connection waits up to 10 seconds per lock, including the lock
that serializes migration runners. Keep schema changes compatible with both
releases during the rollback window. Add new structures first, backfill in
bounded batches, and remove old structures after the rollback window. Drizzle
runs migrations in a transaction. Run operations such as
`CREATE INDEX CONCURRENTLY` separately with the migration credential and verify
they succeeded before applying migrations that depend on them.

Workspace search needs the `pg_trgm` and `unaccent` extensions, which the migrations
create in the `public` schema. PostgreSQL 13 and later treat both as trusted
extensions and allow a role with `CREATE` on the database to install them.
On a managed host that restricts extensions, enable them there first. The
extensions' functions are executable by every role.

### Check runtime privileges

The migration credential owns the tables and policy functions. Create two runtime
logins, both `NOSUPERUSER` and `NOBYPASSRLS`, outside the owner role. Grant both
`CONNECT` on the application database. Both inherit shared privileges from the
`merit_app` group for workspace operations. Set the web server’s
`DATABASE_URL` to the `merit_web` login and the worker’s `WORKER_DATABASE_URL`
to `merit_worker`. The web login also manages guest sessions, access requests,
demo entry, organization provisioning and team access, navigation pins, AI
consent, and staged PDF discard. The worker login alone may execute cross-tenant
discovery and delivery functions. The
local Compose migration provisions these roles automatically.

Create the roles once, using a login allowed to manage roles and grant database
access. Connect to the target database and replace the example passwords with
the two runtime credentials.

```sh
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE merit_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE merit_web LOGIN PASSWORD '...' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE merit_worker LOGIN PASSWORD '...' NOSUPERUSER NOBYPASSRLS;
GRANT merit_app TO merit_web, merit_worker;
GRANT CONNECT ON DATABASE :"DBNAME" TO merit_web, merit_worker;
SQL
```

The [migration step](#apply-migrations) applies the shared runtime grants and
the grants for each login in one transaction. The runtime file revokes former
broad table and function privileges from the shared group.
Invitation dispatch ciphertext is read through the
worker reconciliation function. The PDF deletion trigger is installed by the
migration owner and runs without a runtime grant to execute its function.

When a process cannot connect or an authorized operation fails, use the
reported error to choose the next check.

- **The pool says the role must enforce workspace row security.** Verify the
  process’s login, its role memberships, and that the database has the current
  policies. The [runtime pool check](../../app/src/server/database-pool.server.ts)
  rejects each new connection that bypasses the workspace boundary.
- **A write, audit insert, history read or row lock gets a permission error.**
  Check membership in `merit_app` and reapply the matching release’s runtime grants.
  An audit insert failure rolls back the save. Row locks use update privileges on
  ordinary writable columns. Keep user and membership identifiers protected.
- **A worker function is missing or its execution is denied.** Check that the release
  migration succeeded, that the worker uses its own login, and that its grant
  file ran against the same database. A denial with the web login is expected.

Recorded versions are append-only. Eligible case and round deletion cascades to
their owned versions and preserves audit history. Deleting expired demo audit
records requires a separate maintenance credential with `DELETE` on
`audit_events`. Follow the [demo cleanup procedure](#operate-demo-workspaces) for
its privileges and scope.

The [runtime grant tests](../../app/tests/runtime-grants.integration.ts) exercise
the web and worker roles, privilege revocation and row locking. The
[access contract](../../capabilities/access/README.md#isolate-a-workspace-operation)
explains how individual operations are scoped within those privileges.

## Operate demo workspaces

The demo uses the same server and database as normal workspaces. Apply all migrations
before publishing. The web login needs `SELECT` and `INSERT` on `guest_sessions`
and `demo_entry_limits`, plus `UPDATE` on their `expires_at` and `attempts`
columns, respectively. It also needs `UPDATE (demo_expires_at)` on
`organizations`. Account mapping may create an `app_users` row before invitation
acceptance; disabled users remain disabled. Prepared fictional history has an inactive
credential-free author. Ordinary grant/history privileges also cover demo seeding.

Web and MCP share an allowance of forty demo starts or resets per network address
per hour, stored in short-lived hashed buckets. Both return `unavailable` when the
production adapter supplies no address. Resume reads do not consume this allowance.
Keep application responses private and uncached. Cookie possession establishes
identity, while membership and expiry checks
continue to protect every operation.

Run `vp run @merit/app#demo:cleanup` regularly with the maintenance `DATABASE_URL` of the
primary that owns the configured bucket, and with that bucket's file-storage settings.
A restored or copied database pointed at the live bucket can delete objects it no
longer references. It removes expired demo content in bounded transactions and then expired guest
identities with no remaining membership. It then deletes objects queued in
`pending_file_deletions` for every workspace, and objects under `files/` that are
at least a day old and no longer referenced. Use a dedicated maintenance credential with row-security bypass and the required
table privileges for cleanup of expired workspaces and guest identities; do not grant blanket audit deletion to the web runtime.
The web login can execute `merit_discard_staged_pdf` to discard an unattached upload.
The migration owner installs the trigger that records the object key during a
discard or cascade.
Expiry denies access independently of cleanup. Standard workspaces and account
users are never removed by this command.

## Configure identity and the public address

Before publishing the invitation request form, set the project owner’s contact
email in the [public privacy notice](../../interfaces/site/src/app/messages.en.ts)
and verify that visitors can find it at `/privacy`.

Use a Clerk application configured for the deployed site. Set these values in
the Node process environment:

| Setting                 | Value                                    |
| ----------------------- | ---------------------------------------- |
| `APP_ORIGIN`            | The site's HTTPS origin.                 |
| `CLERK_PUBLISHABLE_KEY` | The Clerk application's publishable key. |
| `CLERK_ISSUER`          | Its HTTPS Frontend API URL.              |

Supply `CLERK_SECRET_KEY` for the web process and `RESEND_API_KEY` for the worker
through the runtime env file.
Use the same publishable key as `VITE_CLERK_PUBLISHABLE_KEY` when building the web
application. Configure the deployed `/mcp/workspace` URL in Clerk using the
[MCP authentication setup](mcp-operations.md#configure-workspace-authentication).

To enable browser and server product analytics, set `VITE_POSTHOG_KEY` to the
PostHog project token during the build. The image carries the same public project
token and host into the worker for events from background jobs. The ingest host
defaults to the EU. Set `VITE_POSTHOG_HOST` for a US or custom endpoint. A blank
key disables both adapters. Use the staging project token for a staging build.

After configuring a token, save a changed recommendation in a test workspace
through the web, then save another change through MCP. In PostHog, look for two
`funding_recommendation_saved` events with different surfaces. An invited
workspace should have the same `workspace_key` on both. A demo should have
`workspace_kind = demo` and omit the key. A rejected recommendation call should
produce only `mcp_tool_finished`. The [analytics contract](../../foundation/analytics/README.md)
defines the events and how to count repeat use.

## Verify a future deployment

Verify client assets, server-side rendering, and the shared origin for web and MCP.
The packaged HTTP adapter accepts forwarding headers from the exact nginx peer
address supplied by the release command. nginx overwrites client-supplied
forwarding headers with the address of its socket peer. Set
`MERIT_DEPLOY_TRUST_FORWARDED_IP=1` so that peer is the browser address recorded
by the host TLS proxy. Before launch, verify through that ingress that two
distinct client addresses receive separate allowances and that adding a forged
forwarding address leaves the allowance unchanged.
`vpx app/tests/forwarded-client.ts` checks the release nginx configuration for
those two results.

Set `MERIT_BASE_URL` to the deployed origin and run `vp run @merit/app#smoke`.
It checks public pages, 404 recovery, and workspace MCP authentication. It also verifies
that signed-out requests expose no workspace data. Check live Clerk sign-in and protected MCP separately with a
provisioned user: the permitted workspace should load and other organizations
should remain inaccessible. In a workspace with fictional data, save a manager
recommendation and reload the page to verify that the change persists through
the deployed server's runtime credentials.

## Verify HTTP security headers

The server applies MIME sniffing protection, a default referrer policy, and
browser restrictions for camera, microphone, and geolocation. Invitation and
reviewer links keep their stricter `no-referrer` policy.

HTTPS HTML carries an enforced nonce-based Content Security Policy. Scripts may
come from the document, the configured Clerk issuer, and Cloudflare challenges.
Connections may go to the app, Clerk, and the configured analytics host. Frames
may load the app, Clerk protection, and Cloudflare challenges. Images may load
from the app, `data:` URLs, and Clerk. Styles may be inline. Workers may use
same-origin and blob URLs. Forms may submit to the app and, when Clerk is
configured, its issuer. The policy disallows framing the HTML document, plugins,
and document base URLs.

The server generates a fresh nonce for TanStack's scripts and for one classic
script that sets Zod's `jitless` mode before any module runs. Zod's browser JIT
compiles parsers with `new Function`, which this policy blocks. Browser schema
validation uses Zod's interpreter. The server process keeps the JIT.

Set `MERIT_CSP_REPORT_URI` to an https URL to deliver reports. The HTML response
then includes `Reporting-Endpoints: merit-csp="…"` and `report-to merit-csp`.
Reports can include page URLs. Leave the variable unset to keep violations in
the browser developer tools only.

An inline PDF response sends its own Content Security Policy: no default
source, scripts, connections, or form submissions, and framing only by the app.
A downloaded PDF response disallows framing. Chromium's built-in viewer does
not apply those script, connection, and form directives to PDF content. Upload
inspection is what keeps active content out. qpdf rejects JavaScript, including
a 3D instantiation script, automatic actions, launches, form submissions, rich
media, embedded files (including a file specification outside the EmbeddedFiles
name tree), and XFA.

When the public origin uses HTTPS, the application sends one year of HSTS on all
responses it serves, including host rejections.
Configure the TLS ingress to serve HSTS on all HTTPS responses, including
static assets, redirects, and errors that bypass the application. Preserve the
application's route-specific headers and serve each nonce-bearing HTML response
without shared caching.

## Configure tracing and synthetic checks

To export
OpenTelemetry spans from Node.js to Checkly (or another OTLP/HTTP collector),
set these server environment variables:

| Setting                       | Value                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `OTEL_SERVICE_NAME`           | Service identifier recorded on spans (defaults to `merit`).                         |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Collector HTTPS URL (HTTP is accepted on loopback). Use the final ingestion URL.    |
| `OTEL_EXPORTER_OTLP_HEADERS`  | Server secret with comma-separated `key=value` headers (for example API auth).      |
| `OTEL_TRACE_FILTER`           | `checkly` (default, caps Checkly-marked requests) or `all` (exports every request). |

In `checkly` mode, each server process samples up to ten marked requests in a
rolling minute. The marker is a correlation hint anyone can send. Requests
share the budget across routes and callers, so a busy minute can leave a check
without a trace. Child spans follow their request's decision. The exporter
rejects redirects.

To enable PostHog traces, set `MERIT_POSTHOG_TRACING=1` and the project's
`VITE_POSTHOG_KEY` in the runtime environment of both the web process and the
worker. Set `VITE_POSTHOG_HOST` to `https://eu.i.posthog.com` (default) or
`https://us.i.posthog.com` for that project. Other origins disable this export.
The worker uses the web service name with a `-worker` suffix. Both processes
authenticate over HTTPS with the project token as a Bearer token.

Each process admits up to ten ordinary HTTP requests or worker activities in a
rolling minute, along with their child spans, to `/i/v1/traces`. Public requests
share the web allowance. An incoming W3C trace ID can be chosen by the caller,
so use it to correlate timing. The workspace-scoped receipt identifies the
provider work for accounting. Checkly's
collector and budget are configured independently. Every assistant and review
provider attempt goes to `/i/v0/ai/otel`. The available token counts, provider,
model, duration, HTTP status and bounded outcome can be inspected without
capturing prompts, completions, source text or provider request IDs. Missing
token counts stay absent. An HTTP success with rejected citations retains
its usage and has a separate validation outcome. Export is best effort. The
database remains the source for authorized usage and settlement.

After deploying, run a test assistant turn or review. In PostHog AI Observability,
check Generations for `gen_ai.chat` on the worker service. Attempts in the same
turn or review share a trace ID. Assistant turns share an opaque conversation
session ID. In Distributed Tracing, find a sampled web request or activity by
service name. On a generation, the `merit.app_trace_id` and `merit.app_span_id`
properties identify the application span that dispatched the call in a sampled distributed trace. Graceful shutdown drains the remaining batches.
[PostHog AI ingestion](https://posthog.com/docs/ai-observability/installation/opentelemetry)
and [distributed tracing](https://posthog.com/docs/distributed-tracing/start-here)
describe the two wire formats.

Synthetic checks live in [`tooling/checkly`](../../tooling/checkly/README.md). Set
`MERIT_BASE_URL` to your target origin and run `vp run @merit/checkly#test:synthetic` to
verify checks against Checkly or `vp run @merit/checkly#deploy` to sync schedules.
