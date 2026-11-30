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
Set `OPENAI_API_KEY` on the server and set `MERIT_AI_MODEL` to a model available
to that account that supports function calling through Chat Completions. Restart
the app server and the worker. Keep the [worker process](../../app/src/worker/main.ts) running
beside the server to process queued work: each conversation with work to do runs as a Temporal
workflow, `assistant-conversation:<id>`, and each worker process runs its turns, at most four at once; a second worker process adds its own four, and
there is no shared cap. A
`start`, `approve`, `decline`, `retry`, or `watch` of a running conversation wakes that workflow. A
wake lost between commit and Temporal is recovered on the next reconciliation sweep, which runs
hourly by default and wakes every running conversation. The worker reads `OPENAI_API_KEY` and
`MERIT_AI_MODEL` like the server; with no model configured nothing runs. A worker that stops
mid-turn leaves the turn running in PostgreSQL, and another worker resumes it once the stopped
step's lease expires. Closing a request or browser tab never stops a turn; `stop` does. `stop`,
`delete`, and withdrawn workspace consent also signal the conversation's workflow, which cancels
the step in flight: the turn activity heartbeats several times per heartbeat timeout, receives the cancellation
with the next heartbeat, and aborts the model request, so a stopped turn stops spending tokens
and frees its slot within about ten seconds instead of at the provider timeout.

An approved reviewer invitation uses the same `reviewer-message:<id>` workflow as the manager's
own invitation. The conversation action stays `delivering`, and each step only asks where the
message stands without waiting for it, so a slow email never holds one of the four turn slots.
It records `succeeded` or `failed` once the message settles, up to about fifteen minutes after
the first send fails. A message already recorded as failed is never sent again behind the
assistant's own `retry` action, which resets that message to pending in its own transaction before
its workflow delivers it again. `stop` ends all other work at once, but the email is already
committed and still sends, so a stopped conversation keeps asking where the message stands, with
no model call and no new action, and records `succeeded` or `failed` when it settles; a failed
message can then be retried from the chat. A new turn after `stop` does not strand it: the
conversation keeps recording how that email settles, without resuming the stopped action or
changing the new turn, even after the new turn completes. A step that cannot read the message ten
times in a row records the delivery as failed, and the action can be retried; one successful read
resets that count. Withdrawing consent reports the
workspace's running conversations to the administrator's own change, so only an authorized
administrator learns which conversations to cancel. A retry of an invitation that has since
expired or been revoked revives nothing; the action reports it as unavailable.

In each workspace, read `settings` to show the configured provider and model to
an organization administrator or owner. Send `set_consent` with `enabled: true`
after opt-in. Set it to false to turn off provider access for that workspace.
Turning consent off blocks new conversation turns and new
[AI reviews](#run-ai-reviews) only. Saved AI reviews stay readable, because
the material was shared while consent was on. The product has no consent settings
screen yet, so `set_consent` is how an owner or administrator changes it.
The public demo panel continues to use recorded conversations.

## Run AI reviews

The same server settings, `OPENAI_API_KEY` and `MERIT_AI_MODEL`, and the same
workspace consent enable an
[AI review](../workflows/review-applications.md#ask-merit-ai-for-another-perspective)
of an application. It is a single request rather than a conversation: the server
asks Chat Completions for a strict JSON schema reply (`response_format` with
`json_schema` and `strict: true`), with provider storage disabled and a 90 second
limit. The request carries only the entered fields (title, applicant, requested amount, project
period, submitted date and answers) and the criteria; attached PDFs and their filenames are
not sent, so a review never reads or cites them. The business package validates the reply with Zod, and every cited quote
must appear in the field it names, before anything is saved. Any provider error,
timeout, malformed reply or unverifiable citation saves nothing.

The request asks for at most 16,384 completion tokens (`max_completion_tokens`, about
65,000 characters), so besides the per-list limits (20 items per list, 10 citations
per claim) a review holds at most 400 items (claims, gaps, strengths, weaknesses and
concerns together) and 600 citations in all. Those whole-review caps keep the save
to a bounded number of rows; they sit above what a useful reply carries, because
each claim with a citation costs tens of tokens (a question ID alone is about 20).
A reply over either cap is invalid and saves nothing. The instructions and the
provider schema state both caps.

The assistant offers `run_ai_review` as a write. Its preview names the application
and criteria versions, the provider and model, the effect "Sends this application's current
material and the round's criteria to the provider", and "Saves a new AI review".
Results of `read_ai_reviews` are cited with the evidence kind `ai_review`, never
as application material. Reviewer members do not receive either tool.

### Slow tools run outside the conversation lock

An approved `run_ai_review` can take about two minutes, so the assistant does not
run it inside the conversation's locked transaction, as it does every other tool.
A tool declares a slow external call in the MCP publication table
(`slow: true`), and an approved action of it goes through three steps:

1. **Claim.** A short lock records `executing` on the action, a claim that lapses
   after the provider timeout plus a margin. A worker leaves another worker's live
   claim alone.
2. **Execute.** With no conversation lock and no surrounding transaction, the tool
   runs its own short transactions around the provider call. The conversation
   stays readable, and other writes to the application commit.
3. **Apply.** A short lock records the outcome if the claim still stands, reports it
   for this action alone, continues independent actions and stops dependent ones.

Stop aborts the provider request, through the workflow that cancels the worker's
step. The run checks that it has not been stopped after the provider answers and
again inside the save transaction, after it has the application lock and immediately
before it inserts the review, so a provider that answers after Stop, or a save that
waited for the lock while Stop arrived, saves nothing and the action shows as
stopped. Stop is recorded at once but reaches the running worker asynchronously: a
save whose last check ran before the cancellation arrived may still commit. Then the
review remains and the action shows as succeeded, so it offers no retry. The approved material is
what is sent: the preview binds the application and criteria versions it showed, and a
run that finds either changed sends nothing and reports the action as stale, with a
fresh preview to approve. A claim that lapses without an outcome, because the
worker died or the run timed out, first looks for a review saved under the action's
run identity. If one exists the action is recorded as succeeded with it and nothing
is asked of the provider. A stopped action whose claim lapses is settled the same
way: a review under its run identity makes it succeeded, and without one it stays
stopped. Otherwise a running action is reported as a failed action and never run
again automatically. Its retry asks for a fresh approval and never repeats an action
that succeeded.

Recovery looks for the saved run under the application's case lock, as saving does, and
reads only that run. Both orders of a stopped action's claim settling and its review
committing end the same way: if the review exists the action is succeeded, even when its
claim was settled first, as stopped or as failed on expiry while its retry was still on offer. Background reconciliation also wakes a stopped
conversation whose stopped action still holds a claim, so a claim that lapses after the
workflow gave up (for example during a database outage) is still settled by looking for
the review; the provider is never run again.

A model reply must cite the evidence its request carried. A receipt recorded while the
model worked, such as a stopped review's outcome, is not demanded of a reply that could
not cite it; the reply is appended after that receipt, which stays.

Each approved `run_ai_review` carries a run identity (`runId`) that the server
assigns when it previews a new run; the model does not choose it. It is not hidden
from the model: the identity of an earlier action can appear in later model history.
Retrying the action
repeats the identity. If the review had committed before the claim lapsed, because
the worker died after saving and before recording the outcome, the approved retry
returns that review without calling the provider, and exactly one review exists.

Two authorized requests that carry the same run identity at the same time result in
one provider call. The first holds a lease for that identity; the second is told the
run is in progress and sends nothing further. A lease lasts 150 seconds. When it
expires, a retry may call the provider again. A retry that finds the saved review
returns it and does not call the provider.

Assistant model steps and AI reviews share one workspace budget: 2 calls in flight,
60 admitted in the last hour, and 300 in the last 24 hours. A call counts as soon as
it is admitted, whether it later succeeds, fails, or is stopped. An unfinished call
older than 150 seconds no longer holds an in-flight slot. A person may have one
running assistant conversation across every workspace. `awaiting_approval` does not
count. Starting another while one is running, or starting when the hourly or daily
budget is spent, is refused before that conversation is marked running. An assistant
step that cannot get an in-flight slot waits and retries. An assistant step refused
for the hourly or daily budget fails the turn with no model call. One assistant-driven
review spends one `ai_review` admission inside the review, not a second assistant step.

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

| Action               | Additional fields                | Result                                                                            |
| -------------------- | -------------------------------- | --------------------------------------------------------------------------------- |
| `settings`           |                                  | Configured provider, model, and workspace consent                                 |
| `set_consent`        | `enabled`                        | Updated settings                                                                  |
| `create`, `list`     |                                  | New private conversation, or summaries: id, status, revision, updated time, title |
| `start`              | `id`, `message`, optional `page` | Accepted turn. The optional page is a path inside the same workspace.             |
| `open`, `watch`      | `id`                             | Current snapshot or a stream of committed snapshots                               |
| `evidence`           | `id`, `key`                      | Saved source observations for a citation such as `E1`, subject to current access  |
| `approve`, `decline` | `id`, `previewId`                | Decision about the exact preview group                                            |
| `retry`              | `id`, `previewId`, `actionId`    | Retry one eligible failed action                                                  |
| `stop`, `delete`     | `id`                             | Stop further work or delete the conversation                                      |

Use the server-issued group ID for `previewId`. Show each action's targets,
proposed changes, and external effects before asking for approval. Display the
progress and individual outcomes from the returned snapshot. A conflict calls
for reopening the conversation so the person can review the current proposal.

`watch` responds with `text/event-stream`. The first event is a full snapshot. After
that the stream reads only that conversation's revision and status, and sends another
full snapshot when the revision changes. An `unavailable` event ends observation when
a fresh snapshot cannot be returned. Ten minutes after the stream starts it sends
`reconnect` with empty data and closes, even if the conversation is still running.
Closing the stream detaches the reader. Reopen the conversation to see progress or
results later. A `stop` request ends further assistant work. Already committed grant
changes retain their ordinary history.
