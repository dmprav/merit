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

Apply any schema changes with the migration credential before switching. The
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
the driver sends SIGTERM to the retired processes and waits for them to exit.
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

- **A Temporal service** reachable from both the web server and the worker. Set
  `TEMPORAL_ADDRESS` (`host:port` of the frontend) and `TEMPORAL_NAMESPACE` for the namespace
  that holds Merit's workflows. Any address other than loopback (`localhost`, `127.0.0.1`, or
  `[::1]`) uses TLS with the system trust store. An API key, CA, or client certificate forces
  TLS even on loopback. A hosted service also needs `TEMPORAL_API_KEY`.
  A private CA is `TEMPORAL_TLS_CA` (PEM, replacing the system roots). Mutual TLS is
  `TEMPORAL_TLS_CERT` and `TEMPORAL_TLS_KEY`, and is not combined with the API key. Set
  `TEMPORAL_ALLOW_INSECURE=1` only when the frontend cannot speak TLS and is unreachable except
  by Merit; that sends no API key or certificate. A plaintext frontend needs that setting before
  the new image starts. An older image does not read the certificate settings, so it cannot
  connect to a frontend that requires them. A deployment must set the address, which has
  no deployed default; the namespace defaults to `default`.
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
  access to Temporal, the database, and the email (Resend) and AI (OpenAI) providers its
  activities use. Stop it with `SIGTERM` so it finishes work in flight.
- **Recovery interval.** Invitation requests hand off to Temporal immediately after commit.
  If that handoff is lost, the worker recovers it on its next scheduled sweep or at worker startup.
  The shared recovery Schedule runs hourly by default. Set `MERIT_RECONCILE_INTERVAL_SECONDS`
  to a positive whole number of seconds on the worker and restart it to update the Schedule.

## Prepare the database

### First-time provisioning

Create an empty database on a managed PostgreSQL host, with separate credentials
for migrations and the running application. Apply the migrations and configure
runtime privileges using the steps below.

Set the Node server's `DATABASE_URL` to the application credential. The server
shares a PostgreSQL connection pool across requests. Each web process and each worker has a
pool capped at 10 connections. Budget up to 20 connections for the two main pools in one slot
and 40 during release overlap, with additional room for startup probes, migrations, and operations.
On sampled traces, `db.connect` measures acquisition time, `merit.db.pool.waiting` records
the number already waiting before checkout, and `db.pool.use` measures operation time holding the client.
Keep the migration credential separate.

After publishing, use the [organization administration app](organizations.md) to
create workspaces and invite their first owners. Configure an operator
and the Resend sender before onboarding. Publishing the application alone does not
create memberships; the example seed task remains limited to local databases.

### Apply migrations

For a new database or pending schema changes on an existing deployment, set
`DATABASE_URL` to the database's direct connection URL with the migration
credential, then run:

```sh
vp run @merit/db#db:migrate
```

The migrations create the complete current schema. Use an empty database
for the first deployment. Prototype databases must be recreated; they have no
upgrade path to this baseline, even if their migration used the same filename.
The [local reset procedure](development.md#local-database-recovery) applies only
to disposable Compose databases.

Workspace search needs the `pg_trgm` and `unaccent` extensions, which the migrations
create in the `public` schema. PostgreSQL 13 and later treat both as trusted, so the
migration credential only needs `CREATE` on the database; on a managed host that
restricts extensions, enable them there first. The runtime credential needs nothing
beyond the table privileges below, since the extensions' functions are executable by
every role.

### Check runtime privileges

Use dedicated logins with `NOSUPERUSER` and `NOBYPASSRLS`. The migration
credential owns the tables and policy functions. Keep the web and worker outside the
owner role and grant them database `CONNECT`. `merit_app` is a `NOLOGIN` group that
holds the shared table grants. `merit_web` is the web server's `DATABASE_URL`.
`merit_worker` is the worker's `WORKER_DATABASE_URL`; it is the only login that can
execute the cross-tenant reconciliation functions. Apply the
[runtime grants](../../foundation/db/database/runtime-grants.sql) and
[worker grants](../../foundation/db/database/worker-grants.sql) after migration:

```sh
psql "$MIGRATION_DATABASE_URL" <<'SQL'
CREATE ROLE merit_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE merit_web LOGIN PASSWORD '...' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE merit_worker LOGIN PASSWORD '...' NOSUPERUSER NOBYPASSRLS;
GRANT merit_app TO merit_web, merit_worker;
SQL
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -v runtime_role=merit_app -f foundation/db/database/runtime-grants.sql
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -v worker_role=merit_worker -f foundation/db/database/worker-grants.sql
```

Re-applying the runtime grant file revokes `UPDATE` on `app_users.id` and
`memberships.user_id`, and revokes the worker functions, from that role. The web
process reads `DATABASE_URL` only. `WORKER_DATABASE_URL` is the worker
container's login. Apply both grant files before starting the worker. Its grant
file includes `merit_settle_ai_provider_attempt`, which records a provider
attempt after the worker holds its receipt.

New application pool connections verify that row security applies to every public
table except the global identity, access-request and rate-limit tables. The local
Compose migration provisions `merit_web` and `merit_worker` automatically.
The [access contract](../../capabilities/access/README.md#isolate-a-workspace-operation)
explains transaction scope, action checks and the isolation tests.

Personal navigation pins require reads, insertion, reordering, and removal. The
[navigation integration tests](../../capabilities/grantmaking/business/tests/navigation.integration.ts)
check these operations with restricted runtime grants.

Application and round creation receipts and reviewer command receipts do not carry
audit payloads.
Grant `INSERT` on `audit_events` for audited writes and `SELECT` for every history
view, including the Activity page and its MCP tool. A missing `INSERT` grant fails the entire save. Audit events reject updates; deletion is restricted to expired
demos and the cleanup operator requires `DELETE` on `audit_events`. The
[audit capability guide](../../capabilities/audit/business/README.md) explains its
recording and retention contract.
Public access requests use the two `access_request` tables and their listed runtime
grants. The application uses the Node socket peer address for rate limiting; local development uses a shared
local bucket. Missing production address information fails closed.

Application intake updates the funder's case and appends material versions when
recorded content changes. Working revisions use `material_drafts`; review requests
have mutable completion state, while received assessments and recommendations
append versions. Reads compose these records, so the runtime needs `SELECT` on
all the listed grantmaking tables even for operations that write only one of them.

Recorded material, criteria, assessment, and recommendation versions reject
updates and direct deletion while their owner exists. Grant the runtime `SELECT` and `INSERT`, with
no direct version deletion. Deleting an eligible case or empty round removes its
owned version records through foreign-key cascades; the business operations check
eligibility first. Case and round audit records remain after those deletions, and
the runtime does not need to update or delete them. Operator cleanup separately
owns deletion of disposable demo history.

Contacts require profile reads and writes. The [contact and review integration tests](../../capabilities/grantmaking/business/tests/reviews.integration.ts)
exercise those operations with restricted runtime grants.

PostgreSQL row locks also require `UPDATE` privilege on at least one column of the
locked round, case, organization, user, and membership rows. The runtime grant uses
a column the application already updates (`name` on users, `version` on memberships)
so a lock does not also grant `UPDATE` on `app_users.id` or `memberships.user_id`.
Those identifier grants would be real update privileges, not lock-only permissions.
The [recommendation tests](../../capabilities/recommendations/business/tests/recommendations.integration.ts)
verify these locks and append-only recommendation writes. The
[round preparation tests](../../capabilities/rounds/business/tests/round-preparation.integration.ts)
verify creation, budget edits, history reads, deletion, and safe retries with a
restricted role. The [applications storage tests](../../capabilities/applications/business/tests/storage.integration.ts)
verify immutable versions and organization-scoped contact links. The
[grantmaking write tests](../../capabilities/grantmaking/business/tests/grantmaking-write.integration.ts)
verify that material and review bases belong to the same case.
The
[organization integration tests](../../capabilities/organizations/business/tests/organizations.integration.ts)
exercise provisioning with the additional grants. Organization provisioning additionally
inserts users and memberships, updates names and invitation state, and appends
organization events. Invitation acceptance locks the organization and user rows;
retain the listed column-level update grants. Team management updates membership
attributes and deletes membership rows on removal, while preserving users and
audit records. Acceptance stores the verified contact email and display name.

## Operate demo workspaces

The demo uses the same server and database as normal workspaces. Apply all migrations
before publishing. The runtime additionally needs `SELECT`, `INSERT`, and `UPDATE`
on `guest_sessions` and `demo_entry_limits`, and `UPDATE (demo_expires_at)` on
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
The runtime receives `EXECUTE` on `merit_enqueue_file_deletion` and `merit_discard_staged_pdf`
so a cascade or a failed upload can record an object key without a general delete grant.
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

When the public origin uses HTTPS, the application sends one year of HSTS.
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
