# Run background work on Temporal

Accepted 25 November 2026. The [Node.js runtime decision](0003-node-runtime.md)
now specifies how to deploy the web server and worker together on one host.

Merit uses [Temporal](https://temporal.io/) workflows for reviewer and organization
emails, [assistant conversations](0015-merit-ai-assistant.md), and
[AI reviews](0018-ai-review.md). PostgreSQL remains the record of
what must happen. Temporal makes sure that work starts, retries it within stated
limits, and resumes it after a restart.

## Reasons

Learning durable execution is an explicit objective of this
[portfolio and learning project](../foundations/strategy.md#current-purpose-and-working-context).
Before Temporal, requests sent emails after their records committed. A process
that stopped between commit and send left a message pending with nothing to
resume it. Merit AI turns relied on an in-process scheduler that scanned
PostgreSQL every ten seconds and coordinated work with time-limited claims.
One mechanism replaced both, and the longer-running
document processing anticipated by the runtime decision can build on it.

## Keep PostgreSQL the source of truth

Business changes and their audit records still commit together before any work
starts. Workflows start after commit with an identifier derived from the
committed record, such as the message, invitation, or conversation ID, so starting
the same work twice cannot duplicate it. Reconciliation recovers committed work
whose workflow failed to start or wake. When Temporal is unavailable, requests still commit and their work starts
once it returns. Organization invitations retain enough information in PostgreSQL to recover
a lost handoff using an encrypted copy of the token. See
[invitation delivery](../../capabilities/organizations/business/README.md#transactions-and-integration-entries)
for the envelope lifecycle.

Activities read current facts, recheck authority and state, and record outcomes
through the existing guards: delivery tokens, revisions, and the email provider's
idempotency key. Send limits, approvals, stopping a turn, watching committed
snapshots, and workspace consent keep their current meaning.

## Retry deliveries for a bounded time

Automatic delivery retries have a time limit so people can see when delivery needs
attention and decide whether to try again. See the
[Reviews](../../capabilities/reviews/business/README.md) and
[Organizations](../../capabilities/organizations/business/README.md#transactions-and-integration-entries)
delivery rules.

## Keep confidential material out of workflow history

Activities read business records from PostgreSQL under current authority. Workflow history
needs only the information required to resume work. An organization invitation carries its
token in an encrypted payload so delivery can resume after the handoff.

Updated 30 November 2026. Key rotation preserves readability for workflows that started
before the rollout. The [workflows package](../../foundation/workflows/README.md#keep-payloads-small-and-encrypted)
defines what history retains and how payload keys rotate.

## Ownership and local runtime

A technical `foundation/workflows` package owns the connection, client,
encryption codec, telemetry interceptors, and test helpers, independent of
capabilities. Each capability defines the workflows and activities for the work
it owns; application assembly builds the worker and binds activities to
authorized services with an explicit actor. Workflow code stays deterministic,
and architecture checks prevent it from importing Node.js APIs, the database, or
capability server entries.

Locally, Docker Compose runs the Temporal development server beside PostgreSQL,
and the worker runs as its own Node.js process, started by the development and
preview commands. There is no in-process fallback, so local development exercises
the only execution path.

## Secure the connection

Merit defaults to TLS for remote Temporal connections because plaintext exposes workflow
identifiers and lets anyone who can reach the frontend control workflows. The
[workflows package](../../foundation/workflows/README.md#configure-the-connection)
defines the allowed connection settings.

## Costs and reasons to reconsider

Merit takes on another service and process, a native SDK module, determinism
rules for workflow code, versioning when changing workflows that are still
running, and a second place to look when diagnosing stuck work. A deployment
runs the worker from the same release image as the web server. Both connect to a
[Temporal service](../guides/deployment.md#prepare-background-work), which operators
can host themselves or obtain from Temporal Cloud.

Reconsider if the SDK cannot support Merit's Node.js versions or build setup, or
if the operating cost outweighs what the project learns from durable execution.
A PostgreSQL-backed queue with the same commit-first and reconciliation rules is
the fallback.
