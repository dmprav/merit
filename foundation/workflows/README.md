# Run background work on Temporal

`@merit/workflows` owns Merit's connection to [Temporal](../../docs/decisions/0016-temporal-background-work.md):
configuration, the workflow client, the payload encryption codec, worker creation with
connection retry, and test helpers. It depends on no capability. Each capability defines
the workflows and activities for the work it owns; [application assembly](../../app/src/worker/main.ts)
builds the worker and registers them. PostgreSQL stays the record of what must happen;
Temporal starts, retries, and resumes that work.

## Configure the connection

Call `readTemporalConfig(env, { local })` from host wiring, which owns reading the
environment, and pass the result to the client and worker.

| Setting                   | Local default    | Elsewhere | Purpose                                                                |
| ------------------------- | ---------------- | --------- | ---------------------------------------------------------------------- |
| `TEMPORAL_ADDRESS`        | `127.0.0.1:7233` | Required  | `host:port` of the Temporal frontend.                                  |
| `TEMPORAL_NAMESPACE`      | `default`        | `default` | Namespace for workflows and task queues.                               |
| `TEMPORAL_API_KEY`        | Unset            | Optional  | Set for API-key-authenticated hosted endpoints. Sent only over TLS.    |
| `TEMPORAL_TLS_CA`         | Unset            | Optional  | PEM CA bundle. Replaces the system trust store.                        |
| `TEMPORAL_TLS_CERT`       | Unset            | Optional  | PEM client certificate for mutual TLS. Required with the key.          |
| `TEMPORAL_TLS_KEY`        | Unset            | Optional  | PEM client private key for mutual TLS. Required with the certificate.  |
| `TEMPORAL_ALLOW_INSECURE` | Unset            | Optional  | Set to `1` to allow plaintext to a non-loopback address.               |
| `TEMPORAL_PAYLOAD_KEY`    | Development key  | Required  | Keyring for every payload. A bare 32-byte key is id `1`.               |
| `INVITATION_TOKEN_KEY`    | Development key  | Required  | Keyring for invitation handoffs. A different key from the payload key. |

`local` is true only for development and preview. The development payload and invitation
keys are published in the repository and protect nothing. A deployment without its own
payload key fails to start, and one without its own invitation key fails when it seals
or opens a handoff. Errors name the invalid setting and never its value. Generate each
key with `openssl rand -base64 32`.

A loopback address (`localhost`, `127.0.0.1`, or `[::1]`) connects in plaintext, which
is the Compose development server. Every other address uses TLS with the system trust
store. An API key, a CA, or a client certificate forces TLS even on loopback, so those
bytes never travel in the clear. `TEMPORAL_TLS_CA` replaces that trust
store; it does not add to it. `TEMPORAL_TLS_CERT` and `TEMPORAL_TLS_KEY` are PEM text
(a `\n` escape is accepted) and must be set together. An API key and a client
certificate are alternative credentials, so setting both fails. `TEMPORAL_ALLOW_INSECURE=1`
is the plaintext exception for a frontend that cannot speak TLS. It is refused when an
API key, CA, or client certificate is also set, so a credential never travels on that
connection. Plaintext leaves workflow identifiers visible and accepts unauthenticated
control of the frontend.

## Keep payloads small and encrypted

Workflow inputs and activity results carry record identifiers only; activities read
everything else from PostgreSQL under current permissions. The one exception, the raw
organization-invitation token, travels only inside an encrypted payload. Temporal keeps that
encrypted token in workflow history for the namespace's retention period, even after the email
is sent. Grant content, email addresses, rendered messages, and AI conversations stay out of
workflow history.

`createDataConverter` (worker) and `createClientDataConverter` (client) apply a codec to
every payload the client and worker exchange with the server. Each payload, metadata
included, is encrypted with AES-256-GCM under a fresh nonce. The server and its history
store the `binary/encrypted` encoding and the cipher name. A key list also stores the key
id, and those fields are then the associated data, so a stored payload cannot be decrypted
under a different id. Payloads written before key ids existed, and payloads written from a
bare key, omit the id and the associated data; they decrypt with key id `1`. The codec
rejects payloads that are not encrypted. Failures are covered
too: the failure converter moves error messages and stack traces into encoded attributes,
which the codec then encrypts, so history keeps only "Encoded failure" in plaintext. The
worker names the converter by path (`failureConverterPath`) because workflow code converts
failures inside its sandbox. The Temporal UI therefore shows ciphertext.

A bare key is id `1` and writes the ciphertext shape from before key ids, so a process
running the previous release can still read it. A comma-separated list of `id:base64`
entries writes with the first id, stores that id, and binds it into the associated data.
Decrypt uses only the stored id. Keep every id that still has an open workflow. Put a new
id on every running process before any of them writes with it: deploy `1:<current>,2:<new>`
first, then `2:<new>,1:<current>`. The
[deployment guide](../../docs/guides/deployment.md#prepare-background-work) has the overlap
rules. The same syntax applies to `INVITATION_TOKEN_KEY`, which encrypts only the
organization-invitation token saved until Temporal accepts the handoff. A bare invitation
key writes an unprefixed envelope. A list writes `v2:<keyId>:<base64>`. Unprefixed
envelopes open with key id `1`. Generate each key with `openssl rand -base64 32`.

## Start workflows

`createWorkflowClient(config)` returns a client whose connection opens on first use, so
creating it never fails when Temporal is down. Start a workflow after the business
change commits, with an ID derived from the committed record so that starting twice
cannot duplicate the work. A failed start reports the outage to its caller; the commit
stands.

Application code reaches this through `@merit/workflows/client`, which never loads the
worker's native module (the web server bundle must not). `createWorkflowStarter({ client,
taskQueue, report })` returns `start(request)`, the one way to start after commit:

- the ID is the caller's, derived from the record; a run that already exists is a no-op
  (`"exists"`), and `signal` turns the call into signal-with-start for a long-lived workflow;
- by default a completed run of the same ID is left alone and a failed one may run again, so a
  reconciler never repeats finished work; `closed: "restart"` lets a closed run start again, so a
  workflow that rereads Postgres and does nothing when its work is done can be restarted safely
  by a request or by reconciliation;
- `starter.signal({ workflowId, signal, operation })` sends a plain signal to a workflow that may
  be running and never starts one: `"signaled"`, `"absent"` when nothing runs under the ID, or
  `"failed"` (reported by operation name only);
- it never throws. A start that fails or takes longer than five seconds is passed to `report`
  by its operation name only, and answers `"failed"`. The commit stands, and reconciliation starts
  reviewer messages, organization invitations and Merit AI turns later
  ([see below](#reconcile-committed-work)). `client` is a function, so missing settings fail
  there, reported, not at startup.

## Wait briefly for the first outcome

`waitForOutcome(read, { timeoutMs, intervalMs })` polls Postgres, not Temporal, so a request can
answer with what the work did in its first seconds. `read` returns `undefined` while unfinished;
the wait returns `undefined` when it ends, even in the middle of a slow read, and the caller reports
`pending`. A read that fails rejects, so the caller decides how to contain it. By default the
first read is immediate and pauses double from 100 ms to a maximum of 500 ms within five seconds.
Callers that supply their own interval can set `maxIntervalMs` to enable backoff.

## Reconcile committed work

`ensureSchedule(client, settings)` creates a Schedule or updates the existing one in place,
keeping its paused state, so every worker start can call it. The application worker ensures
`merit-reconcile`, which runs the `reconcile` workflow hourly by default. Set
`MERIT_RECONCILE_INTERVAL_SECONDS` to a positive whole number of seconds on the worker and
restart it to change the interval. Pausing the Schedule in the Temporal UI stops recovery while
ordinary workflow starts continue.
The workflow runs a list of reconcilers, one activity each, that list committed unfinished work
in Postgres and start the workflows that are missing. Add a reconciler to
[`reconcile.workflow.ts`](../../app/src/worker/reconcile.workflow.ts) and its activity to
[`activities.ts`](../../app/src/worker/activities.ts). The Assistant and Reviews commands use
[`walkKeysetPages`](../db/src/paging.ts) to scan and start pending work in keyset order.
The `conversations` reconciler signals (signal-with-start) the workflow of every running Merit AI
conversation. After it opens readiness, the worker triggers the same four-part sweep on its active
Schedule. A retry reads the paused state again. The trigger skips overlap, and each reconciler
records its own result.
Organization invitations save an encrypted token until Temporal confirms the start. The reconciler
can recover a lost handoff using that token and the original workflow ID.

The review reconciler starts a workflow for each queued or running AI review under its
workspace and run ID. A claim gates the single provider attempt. After an interrupted
activity, a previously saved outcome remains readable and an unresolved claim becomes
unconfirmed. Each worker loads material under the initiating manager's current authority.

## Write workflow modules

Workflow code replays deterministically inside Temporal's sandbox. Name each workflow
module `*.workflow.ts`. The [architecture checks](../../docs/guides/architecture-checks.md)
let these files import only `@temporalio/workflow`, other workflow modules, type-only
imports such as an activities module's types, and pure code (`domain/`, `contracts/`).
They reject `node:*`, npm packages, `@merit/db`, and capability `server` entries. Keep
activities, which can use Node.js and the database, in modules that workflow code
imports only for types. Re-export every workflow from one entry module, such as the
app's [`workflows.workflow.ts`](../../app/src/worker/workflows.workflow.ts), and pass its
path as `workflows.workflowsPath`.

## Run a worker

`runWorker(settings, { logger, signal })` polls the main queue and any `activityQueues`: further
queues that run activities only, each with its own `maxConcurrentActivities`. Merit AI turns and
review execution share one such queue, so each worker process runs at most four of those activities
at once and keeps email delivery slots free. Long
activities wrap their work in `withHeartbeat`, which reports that the process is alive; with a
heartbeat timeout on the activity, a worker that dies is noticed within seconds instead of at the
activity's start-to-close timeout. The work receives the activity's cancellation signal:
Temporal delivers a cancellation with the next heartbeat's answer, so a workflow that cancels a
step (such as a cancelled AI review run) ends the work within about one heartbeat. The
SDK's native core logs are forwarded to the same safe logger, so no task tokens or failure text
reach the console. It connects with exponential backoff (1 s to 30 s)
while Temporal is unreachable, logs each attempt without credentials, then polls until the
signal aborts and in-flight work finishes. Failing to build the worker, for example from
invalid workflow code, rejects instead of retrying. `createWorker` builds a worker over a
connection you own.

The application worker is [`app/src/worker/main.ts`](../../app/src/worker/main.ts). It
registers `workerHealth`, which proves the path from client to worker, activity, and result;
`reconcile`; each capability's workflows, starting with Reviews' `reviewerMessage`; and
`assistantConversation`, Merit AI's per-conversation workflow. The process exits once the worker stops, with a non-zero code when
the worker failed. Run it with `vp run @merit/app#worker`, or let
[`vp run dev`](../../docs/guides/development.md#start-and-seed-postgresql) start it.

## Test against the Compose server

Tests never download a Temporal server. Start the Compose service with
`docker compose up -d --wait`, then use `@merit/workflows/testing`:

- `readTestTemporalConfig(process.env)` reads the local settings;
- `startTestWorker(config, { workflows, activities })` runs a worker on a unique task queue
  and returns a client and `stop()`;
- `uniqueName(prefix)` makes workflow IDs that cannot collide;
- `readStoredPayloads` and `readStoredFailures` return the payloads and failures exactly as
  the server stored them, `storedHistoryIncludes` searches the stored history for a probe
  string, and `createClientWithPayloadKey` builds a client with another key to prove they
  are unreadable. Close that client's `connection` when the test ends.

Put tests that need Temporal in the integration suite, as the
[worker integration test](../../app/tests/worker-temporal.integration.ts) does. Unit tests cover
configuration, the codec, and worker orchestration without a server. Use short timeouts in
tests, and end every test's work before stopping its worker.

## Worker logs

`quietRuntime` installs the SDK Runtime logger once per process with a format that keeps the level,
a short fixed message, and identifiers (workflow type and ID, activity type, task queue, attempt,
duration). Failure messages, stack traces and task tokens are never printed, because a failure can
carry what the encrypted history protects. `runWorker` accepts `onConnected` for start-up work that
needs a reachable server, such as `ensureSchedule`. It runs beside polling and is retried with
backoff until it succeeds or the worker stops, so a Schedule that could not be created at start
is created once Temporal answers. `afterConnected` is further start-up work that runs, with the
same retry, once `onConnected` has succeeded; the application uses it for startup recovery so a
failure there never delays readiness or repeats `ensureSchedule`. Shutdown stops waiting for
startup callbacks and drains running workers before closing their connection. If a connection
finishes opening during shutdown, it closes before any workers start. A failing worker's error
is the one reported.

## Telemetry

Temporal interceptors for OpenTelemetry are not installed. `@temporalio/interceptors-opentelemetry`
depends on OpenTelemetry 1.x packages, while Merit's [telemetry](../telemetry/README.md) uses
the 3.x line. Add the interceptors when the versions align or a second copy is acceptable.
