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
once it returns. Organization invitations save their verification hash and an
AES-GCM-encrypted copy of the token in the issuing transaction. The web server and
worker encrypt that copy with `INVITATION_TOKEN_KEY` and bind the ciphertext to the
invitation ID and its key id. The worker releases the database copy when its send
activity starts, and reconciliation releases it after confirming the same workflow.
The request that starts the workflow cannot erase the envelope. Reconciliation retries an
unconfirmed start under the same workflow ID and discards expired handoffs.
Delivery, acceptance and revocation clear the envelope in their own transactions.

Activities read current facts, recheck authority and state, and record outcomes
through the existing guards: delivery tokens, revisions, and the email provider's
idempotency key. Send limits, approvals, stopping a turn, watching committed
snapshots, and workspace consent keep their current meaning.

## Retry deliveries for a bounded time

A retryable email failure uses backoff for about fifteen minutes, and the message
shows as retrying meanwhile. Invalid sender configuration and Resend authentication
or permission failures are recorded as failed after one attempt. The existing
manual retry and resend actions remain available. Invitation expiry is checked
before each attempt.

## Keep confidential material out of workflow history

Workflow inputs and activity results contain record identifiers only. Activities
read everything else from PostgreSQL under current permissions. The sole
exception is the raw organization-invitation token, which travels in a payload
encrypted with a server-held key. Sending the email does not remove it: Temporal
history keeps the encrypted token for the namespace's retention period. Grant
content, email addresses, rendered messages, and AI conversations never enter
Temporal history.

Updated 30 November 2026. Payload encryption is a keyring. A bare
`TEMPORAL_PAYLOAD_KEY` is key id `1` and keeps the previous ciphertext while an older
release can still take work. A key list writes with its first id. Rotation adds the new
id everywhere before any process writes with it. Invitation handoffs use their own
keyring, `INVITATION_TOKEN_KEY`.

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

The frontend is reached over TLS except a loopback address with no API key and no TLS
material, which is the Compose development server. A hosted service uses an API key with the system trust store. A self-hosted
service that uses private certificates supplies a CA and, when it requires mutual TLS,
a client certificate and key. Those two credentials are not combined.

`TEMPORAL_ALLOW_INSECURE=1` is the explicit exception for a frontend that cannot speak
TLS, such as the development server on a private Docker network. It is refused when an
API key or TLS material is also set, so a credential never travels on that connection.
Plaintext leaves workflow identifiers visible and lets anyone who can reach the frontend
start, signal, cancel, or terminate workflows.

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
