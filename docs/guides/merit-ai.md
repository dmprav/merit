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
so the worker can reserve its request cost before dispatch. Restart
the app server and the worker. Keep the [worker process](../../app/src/worker/main.ts) running
beside the server to process queued work: each conversation with work to do runs as a Temporal
workflow, `assistant-conversation:<id>`. Each worker process has four slots shared by
conversation turns and AI review execution. A
`start`, `approve`, `decline`, `retry`, or `watch` of a running conversation wakes that workflow. A
wake lost between commit and Temporal is recovered on the next reconciliation sweep, which runs
hourly by default and wakes running conversations and authorized chats with outstanding receipts. A worker that stops
mid-turn leaves the turn running in PostgreSQL, and another worker resumes it once the stopped
step's lease expires. Closing a request or browser tab never stops a turn; `stop` does.
During a model request the worker checks its exact attempt, the owner's permissions and
workspace consent every three seconds. Stop, deletion, consent withdrawal or permission loss
invalidates that claim and aborts the request even when nobody reopens the chat.
Stop, deletion and consent withdrawal also wake an existing workflow to read the committed state.
A delayed wake leaves a later turn's authorized request running.
A check that fails or takes longer than one interval also aborts the request.

The consent columns and reconciliation functions belong to the current prototype schema baseline.
For a database initialized with an earlier baseline, preserve any data you need and follow
[local database recovery](development.md#local-database-recovery). Use matching database, web
and worker versions when switching baselines or rolling back.

Within a compatible database version, finish rolling out workers that check the
active attempt before deploying web servers that send wake signals for Stop. The updated workers
also accept the previous web server's `cancelTurn` notification.

An approved reviewer invitation uses the same `reviewer-message:<id>` workflow as the manager's
own invitation. The conversation action stays `delivering`, and each step only asks where the
message stands without waiting for it, so a slow email never holds one of the four AI activity slots.
It records `succeeded` or `failed` once the message settles, up to about fifteen minutes after
the first send fails. A message already recorded as failed is never sent again behind the
assistant's own `retry` action, which resets that message to pending in its own transaction before
its workflow delivers it again. `stop` ends all other work at once, but the email is already
committed and still sends, so a stopped conversation keeps asking where the message stands, with
no model call and no new action, and records `succeeded` or `failed` when it settles; a failed
message can then be retried from the chat. Retrying it from a stopped chat resends only that
email, keeps the chat stopped, and makes no model call; the outcome is recorded like any delivery
Stop left unconfirmed. A new turn after `stop` does not strand it: the
conversation keeps recording how that email settles, without resuming the stopped action or
changing the new turn, even after the new turn completes. A step that cannot read the message ten
times in a row records the delivery as failed, and the action can be retried; one successful read
resets that count. Withdrawing consent stops every running conversation in the
workspace the way Stop does, in the administrator's own change, and reports their
ids so only an authorized administrator can cancel the work in flight. A later
opt-in does not resume those turns. An email already handed to delivery is settled after consent returns. A stopped
conversation can read the outcome of an accepted review as soon as its owner reopens it. A retry of an invitation that has since
expired or been revoked revives nothing; the action reports it as unavailable.

In each workspace, read `settings` to show the configured provider and model to
an organization administrator or owner. Send `set_consent` with `enabled: true`
after opt-in. Set it to false to turn off provider access for that workspace.
Turning consent off stops in-flight conversation turns, cancels outstanding
[AI review runs](#run-ai-reviews), and blocks new turns and reviews. A conversation
waiting for approval stays waiting. Saved conversations and reviews stay readable.
Owners and administrators can also change this setting in **Workspace settings**. The first live chat or review request in a demo asks its visitor to opt in to both features. The chat panel uses the same backend in both environments.

## Provider accounting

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
process. Compare `merit.watch.unchanged_polls` and stream duration with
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
[`ai-review.ts`](../../capabilities/reviews/business/src/domain/ai-review.ts).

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
before acceptance, the action is `stale` and a fresh preview under the same run ID
awaits approval.

Stop cancels outstanding review work. If saving won the race, the assistant reports
the saved review. Closing a watch detaches its reader and leaves the run observable.
A provider failure or an unconfirmed provider outcome requires a new decision to
send material. Retrying that work requires a fresh preview and run ID.

Assistant model steps and AI reviews share one workspace budget: 2 calls in flight,
60 admitted in the last hour, and 300 in the last 24 hours. A person may have one
running assistant conversation across every workspace.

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
timestamp precision. A final page has `next: null`.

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
