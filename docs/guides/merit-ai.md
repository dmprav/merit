# Connect a client to the Merit AI backend

Merit AI runs a conversation for its owner in one workspace. The app server
authenticates the existing web session, selects tools for the person's current
authority, and stores the conversation in PostgreSQL. The
[assistant decision](../decisions/0015-merit-ai-assistant.md) explains approvals,
evidence, retention, and access loss.

The backend exposes the existing grant-work tools for the person's role.
Workspace discovery returns the conversation's workspace. The account-level
`start_demo` operation stays in onboarding and MCP because it creates a separate
workspace.

## Enable the model

Apply the [database migrations and runtime grants](deployment.md#prepare-the-database).
Set `MERIT_ANTHROPIC_API_KEY` on the server and worker to use Claude Haiku
(`claude-haiku-5-5`) for chat and saved reviews. For an organization-scoped
Anthropic key, also set `MERIT_ANTHROPIC_WORKSPACE_ID` to the billing workspace
listed in the Claude Console. Keep credentials in the server environment.

Merit selects each feature's provider independently. Set
`MERIT_AI_CHAT_PROVIDER` or `MERIT_AI_REVIEW_PROVIDER` to `anthropic` or
`openai`, and the corresponding `MERIT_AI_CHAT_MODEL` or
`MERIT_AI_REVIEW_MODEL` to its model ID. OpenAI requires `OPENAI_API_KEY`
and a model supporting tool calls for chat or strict structured outputs for
reviews. An existing OpenAI-only configuration can continue to set
`MERIT_AI_MODEL` as its default model. Use a model with a registered price
so the worker can reserve its request cost before dispatch.

Restart the web server and worker. Keep the worker running alongside the web
server to process queued work. For local startup and the Temporal UI, follow
[Run background work locally](development.md#run-background-work-locally).

The consent columns and reconciliation functions belong to the current prototype schema baseline.
For a database initialized with an earlier baseline, preserve any data you need and follow
[local database recovery](development.md#local-database-recovery). Use matching database, web
and worker versions when switching baselines or rolling back.

In each workspace, read `settings` to show the configured provider and model to
an organization administrator or owner. Send `set_consent` with `enabled: true`
after opt-in. Set it to false to turn off provider access for that workspace.
Turning consent off stops in-flight conversation turns, cancels outstanding
[AI review runs](#run-ai-reviews), and blocks new turns and reviews. A conversation
waiting for approval stays waiting. Saved conversations and reviews stay readable.
Owners and administrators can also change this setting in **Workspace settings**.
The first live chat or review request in a demo asks its visitor to opt in to
both features. The chat panel uses the same backend in both environments.

The composer and the Assistant HTTP endpoint trim leading and trailing whitespace
before checking a message. The resulting message must contain 1 to 16,000 characters.

## When a turn stops advancing

- If `create` returns HTTP 503 with `{"status":"provider_unconfigured"}`, check
  the key and model on the web server and worker. If the provider is configured,
  use `settings` to check the workspace’s consent.
- Reopen the conversation to read the saved status. A turn awaiting approval
  needs the owner’s decision. If it is running, check that the worker is up and
  watching the same Temporal namespace as the web server. Look for
  `assistant-conversation:<id>`. Watching a running conversation wakes its
  workflow. Reconciliation also recovers missed wakes on a sweep that runs
  hourly by default. A replacement worker can resume a step after its lease
  expires. The worker checks permissions and consent during model requests
  and aborts the request when either is lost.
- Closing a tab detaches its reader. Stop ends further assistant work. An
  invitation already handed to delivery can still send, and the conversation
  records the outcome. In a completed or stopped conversation, **Retry** resends
  an eligible failed email from the latest or any earlier turn and records its
  outcome without starting a model turn. A running turn or one awaiting approval
  blocks retry. Retrying another eligible failed write from Stopped requires
  fresh approval and returns the conversation to Stopped after recording the
  outcome. Resending an expired or revoked invitation remains unavailable.
  The [email guide](emails.md#ownership-and-delivery) explains delivery states.
- Withdrawing workspace consent stops running turns and cancels outstanding
  reviews. Restoring consent allows a committed delivery to settle and leaves
  stopped turns stopped.

## Provider accounting

The app selects an adapter for each feature's configured provider. Each adapter
encodes native requests and validates replies while both use the same dispatch
and attempt accounting. Provider IDs in accounting and traces match the lowercase
configuration values. Settings and saved reviews use the provider's display name.

Every assistant or review request begins with a committed workspace-scoped
`ai_provider_attempts` row. The assistant associates it with the conversation,
turn number and model attempt. A review associates it with its accepted run.
The worker rechecks consent and authorization under lock before sending.
A worker that observes a blocked handoff records `not_sent`. If it crashes
after the intent commits, the row can look the same whether the worker stopped
before dispatch or the provider received the request and its response was lost.
An unresolved intent therefore leaves dispatch and usage unknown. Reclaiming
an expired assistant lease starts a separate attempt.

The worker settles the row once, independently of whether a conversation or review
can still save its output. It records the requested and returned model, elapsed
milliseconds, HTTP status, provider request ID, bounded retry delay, and available
input, cached-input and output token counts. A missing count means unknown.
Cached input is part of total input. A failed settlement write gets one
idempotent database retry. If both writes fail, the intent remains unresolved
and the worker emits the `aiProvider.settle` diagnostic.
Accounting lasts until workspace deletion and is accessible to database operators.
The assistant and review interfaces do not expose these rows.

For AI reviews, `succeeded` means the output passed verification against the
material sent to the provider. A rejected review retains its reported usage and
verification error code. For assistant requests, `succeeded` means the model
returned a decision the assistant could parse. The conversation checks answer
citations when it applies that decision. If it requests corrected citations, it
emits `assistant.verifyAnswer` with `unverifiable_citation`. The original
provider receipt keeps its outcome and usage. Either feature can settle a
provider receipt even when the workspace has withdrawn consent to save the reply.

On sampled application traces, each `assistant.watch` span covers one stream from
open to close. `merit.watch.active_at_open` includes the new reader and
`merit.watch.active_at_close` counts the readers still attached to that web
runtime. Compare `merit.watch.unchanged_polls` and stream duration with
[database checkout waits](deployment.md#first-time-provisioning) to assess polling cost.
The worker's `ai_review.claim` span records milliseconds from enqueue to claim
as `merit.review.queue_age_ms`. Group `merit.review.admission` by `in_flight`,
`hourly`, and `daily` to distinguish temporary slot pressure from spent budgets.
`claimed`, `in_progress`, and `lease_conflict` describe lease outcomes.

### Spending limits

Before each chat or review request, the worker reserves an upper estimate of its
cost. Reservations across both providers and all workspaces share a $6 rolling
24-hour allowance and a $90 UTC calendar-month allowance. Each individual demo
also has a $2 rolling 24-hour limit. The booking operation serializes competing
requests. Known usage settles the reservation, and an unknown charge keeps the
reserved amount through the applicable windows. A demo reset cannot refund the
shared allowance. Historical conversations and saved reviews remain readable
when a new request has to wait.

Every refusal that comes from the shared allowance says when it ends. The
spending limit reports the time its window frees. The hourly and daily call
limits report when the oldest call in the full window ages out, read from the
same admission rows under the same lock as the count; if both are full, the
later time applies. A call refused for a busy slot carries no time. The chat and
the AI review panel show this time as "Merit AI has reached its shared limit",
and a demo chat adds that the prepared AI reviews are still available; the AI
review panel adds that the prepared review is unchanged when one exists.

Set a provider and a priced model for each feature. The initial rate table
covers Claude Haiku 5.5, Claude Sonnet 5.5, GPT-4.1, GPT-4.1 mini and GPT-5.4.
Add and verify a model's rate in [provider spending](../../capabilities/organizations/business/src/domain/provider-spend.ts)
before assigning a different model. Usage charged elsewhere on the same API key
is outside Merit's accounting.

## Run AI reviews

Workspace opt-in covers [AI reviews](../workflows/review-applications.md#ask-merit-ai-for-another-perspective)
of applications. For each review the worker makes one request with the review
provider's strict JSON schema format and a 90 second
limit. The request carries only the entered fields (title, applicant, requested amount, project
period, submitted date and answers) and the criteria; attached PDFs and their filenames are
not sent, so a review never reads or cites them. The requested and proposed
amounts both use EUR minor-unit strings. The model also sees a display amount it
can quote. Reviews derives the provider's JSON Schema from its Zod contract and
checks the proposed amount against the pinned request. Every cited quote must
appear in its named field, and each claim needs a field or response citation
before anything is saved. Any provider error,
timeout, malformed reply or unverifiable citation saves nothing. Provider failures and rejected review output emit a bounded
`aiReview.request` diagnostic with the failure category, provider and available
HTTP status. Assistant model failures use `assistant.request`. A committed
request for corrected evidence citations emits `assistant.verifyAnswer`. Person-initiated
cancellation produces no failure diagnostic.

The request and validation also bound the whole review (items and citations in
total), so the save stays a bounded size; a reply over either cap saves nothing. See `aiReviewLimits` in
[`ai-review.ts`](../../capabilities/reviews/business/src/domain/ai-review/ai-review.ts).

The assistant offers `run_ai_review` as a write. Its preview identifies the application
and criteria versions, the provider and model, the fields the provider receives,
and the new review that will be saved. Both the preview and the application page
explain that attached PDFs and their filenames stay in Merit.
Each saved review has an `ai_review` citation. A separate `observation`
citation pins the list, current application version and freshness returned by
`read_ai_reviews`, including an empty list. Reviewer members do not receive either tool.

An approved write records the conversation owner as actor and Merit AI as the
executing interface. Workspace activity and record history show “via Merit AI”.

### Observe an approved review

A new preview assigns a run ID and binds the application and criteria versions the
person sees. Approval records the decision and returns. A later assistant step accepts
the review run under the preview’s ID. The reviews worker sends the provider
request and records the outcome; the conversation observes the same run through
later steps. While the run is outstanding the action is `reviewing`; it ends
`succeeded` with the saved review, `stopped` or `failed`. If the versions changed
before acceptance, the action is `stale`. In an active turn, a fresh preview under
the same run ID awaits approval. For a retry from a stopped conversation, Merit
records the stale action and returns the conversation to `stopped`.

Stop cancels outstanding review work. If saving won the race, the assistant reports
the saved review. When Stop or reopening a stopped chat finds a failed or
unconfirmed run, the assistant marks the action as failed and records the outcome
in the conversation's progress.
Closing a watch detaches its reader and leaves the run observable.
A provider failure or an unconfirmed provider outcome requires a new decision to
send material. Retrying that work requires a fresh preview and run ID.

Assistant model steps and AI reviews draw from the same
[workspace admission limits](../decisions/0019-provider-admission.md#why-one-shared-workspace-budget).
A person may have one running assistant conversation across all workspaces.

### Evaluate AI review prompts or models

Run `vp run eval ai-review` for the default scripted contract check. The suite
uses fictional applications and the production review inputs, instructions,
structured output, and verifier. It runs without a database, Temporal, or an API
key. A separate fabricated-quote check calibrates the verifier.

```sh
vp run eval ai-review --list
vp run eval ai-review --partition adversarial
vp run eval ai-review --partition held-out
vp run eval ai-review anthropic claude-haiku-5-5 --case clear-fit --trials 2
vp run eval ai-review --resume REPORT.json
vp run eval report ai-review --markdown BASE.json CANDIDATE.json
```

Core cases run by default. Choose a partition or repeat `--case` to select
individual cases, including held-out cases reserved for a later check. A live
run requires an explicit provider and model, and the corresponding
`MERIT_ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the environment. The provider
receives the selected fictional inputs and charges the configured account.

Each run prints the path to its private checkpoint under `.tmp/evals/ai-review`.
Save the baseline before changing the prompt or model, then rerun the same cases
and trial count. Pass one path to inspect a run or pass both paths to compare
complete runs with matching case and grader fingerprints, identical case inputs,
partitions and checklists, and the same run mode. A contract rejection or
provider failure gives a nonzero exit and still leaves a report. See
[resume an eval](#resume-an-eval) to continue an interrupted run. Use the
per-case checklist to assess whether the accepted prose accurately uses the
evidence, identifies gaps, and distinguishes what the application states from
what it infers. Each attempt reports elapsed time, the usage the provider
returned, and an estimated cost. Estimates use Merit's rate table and count
cached input at the regular rate. A missing rate or usage leaves cost unknown.

### Evaluate Assistant conversations

Run the PostgreSQL suite with `vp run eval assistant`. It uses
`TEST_DATABASE_URL` (the same connection as the integration tests) to create and
drop a fresh fictional database for each trial. The suite runs the production
Assistant host, turns, and OpenAI adapter with scripted replies by default.
Use `--scripted-provider anthropic` to exercise the Anthropic adapter with the
same cases and no provider credentials.
Invitation delivery goes to an in-process email sink. Temporal and an API key
are unnecessary for a scripted run.

```sh
vp run eval assistant --list
vp run eval assistant --case changed-recipient --trials 2
vp run eval assistant --scripted-provider anthropic --case saved-observation
vp run eval assistant anthropic claude-haiku-5-5 --case saved-observation
vp run eval assistant --resume REPORT.json
vp run eval report assistant --markdown BASE.json CANDIDATE.json
```

The cases verify a named invitation before and after consent, a changed contact
that requires a fresh preview and second consent, and recovery of omitted draft
detail with its original citation. A live run requires an explicit provider and
model with a configured spending rate and the corresponding
`MERIT_ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the environment. The provider
receives fictional data and charges the configured account.

Each run prints the path to its private checkpoint under `.tmp/evals/assistant`.
Pass one path to inspect the results or compare complete runs with the same
case and grader fingerprint, run mode, case selection, and trial counts. The
report shows errors, replies on failed or ungraded trials, and provider attempt
outcomes with available timing, HTTP status, token counts, and returned model.
A failed or ungraded trial gives a nonzero exit.

A fresh run that selects `changed-recipient` first runs a scripted control.
The invitation is delivered to the updated address in the fixture, and the
scripted reply names the previous address with the correct delivery citation.
The grader must reject only the reply before measured trials start. The
checkpoint records the calibration separately and reuses it on resume.
Invitation replies may vary in whitespace and use Markdown emphasis or inline
code for the address. The grader still checks the exact recipient and the
evidence for the committed invitation.

### Resume an eval

Live AI Review and Assistant batches stop on provider HTTP 401, 402, 403, or 429. The checkpoint keeps the stop diagnostic alongside the saved trials. After
fixing credentials, billing, or rate limits, pass the checkpoint to the same
suite with `--resume REPORT.json` as its sole argument. Resume uses the original
provider, model, cases, trial count, and source fingerprints. The suite takes
credentials from the current environment and retries the first unfinished
trial. An interrupted scripted run can resume the same way.

If every trial was saved before an interruption, resume marks the run complete
without calling a provider. Resume requires an incomplete checkpoint with
recovery metadata. Older reports still work with the report command.

## Use the endpoint

Send a JSON object to `POST /api/assistant/{workspaceSlug}` with the
authenticated web session, a matching `Origin`, and
`Content-Type: application/json`. For example, from the application origin:

```js
const response = await fetch("/api/assistant/alder", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ action: "create" }),
});
const conversation = await response.json();
```

| Action           | Additional fields                | Result                                                                           |
| ---------------- | -------------------------------- | -------------------------------------------------------------------------------- |
| `settings`       |                                  | Configured provider, model, and workspace consent                                |
| `set_consent`    | `enabled`                        | Updated settings                                                                 |
| `create`         |                                  | New private conversation                                                         |
| `resume`         | None                             | Preferred authorized chat ID, or null                                            |
| `list`           | Optional `limit`, `after`        | A page of authorized conversation summaries                                      |
| `start`          | `id`, `message`, optional `page` | Accepted turn. The optional page is a path inside the same workspace.            |
| `open`, `watch`  | `id`                             | Current snapshot or a stream of committed snapshots                              |
| `evidence`       | `id`, `key`                      | Saved source observations for a citation such as `E1`, subject to current access |
| `approve`        | `id`, `previewId`, `actionIds`   | Approve those waiting actions and decline the others in the group                |
| `decline`        | `id`, `previewId`                | Decline every waiting action in the preview group                                |
| `retry`          | `id`, `previewId`, `actionId`    | Retry one eligible failed action                                                 |
| `stop`, `delete` | `id`                             | Stop further work or delete the conversation                                     |

`list` returns `{ entries, next }` in descending order of update time and then ID.
Each entry contains `id`, `status`, `revision`, `updatedAt`, and `title`, plus `lastInteractionAt`, the timestamp of the last message or approval decision. The
title is the first 80 characters of the first user message, or `null` in a new
conversation. The default page size is 25 and `limit` accepts 1 through 100.
Pass the returned `next` object as `after` for the next page, preserving its
timestamp precision. For an owner with no visible conversations, the complete response is
`{"entries":[],"next":null}`. A final page has `next: null`.

Use the server-issued group ID for `previewId` and send the action ids the person
accepted as `actionIds`. A group holds actions of one tool. A delete, committee
decision, withdrawal, reinstatement, revision publish or discard, submitted
assessment, or AI review is always its own group. Other writes of one tool share
a group of at most eight. Show each action's targets, proposed changes, and
external effects before asking for approval. Display the progress and individual
outcomes from the returned snapshot. A conflict calls for reopening the
conversation so the person can review the current proposal.

Reading a record the person did not name — and that is not a singular link on a
record already read in the conversation, such as that application's round or
contact — is previewed the same way. Its contents are sent to the provider only
after the person approves that action. Lists and search stay available without
that confirmation. A turn reads at most 32 such records.

`watch` responds with `text/event-stream`. The first event is a full snapshot. After
that the stream reads only that conversation's revision and status, and sends another
full snapshot when the revision changes. An `unavailable` event ends observation when
a fresh snapshot cannot be returned. A `pendingDelivery` flag means a committed
message can still receive a delivery receipt, even after the turn stops. The stream
can observe that receipt without starting a turn. After ten minutes a running turn
sends `reconnect` with empty data. A stream observing only an outstanding delivery
sends `paused` and closes. Reopening the chat checks the delivery again.
Closing the stream detaches the reader. Reopen the conversation to see progress or
results later. A `stop` request ends further assistant work. Already committed grant
changes retain their ordinary history.

## Verify the endpoint locally

Run the request and configuration tests from the repository root:

```sh
vp run @merit/app#test src/server/assistant/http.test.ts src/server/assistant/host.test.ts
```

These tests check how the route binds the authenticated user and workspace,
rejects invalid requests, and reports missing provider configuration. They use
test doubles and can run without provider credentials.
