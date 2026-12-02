# Build a workspace-scoped Merit AI assistant

Accepted 23 November 2026. This brief describes the first backend milestone.
The [public demo](../workflows/public-demo-and-access.md#try-merit-ai-beside-a-page) now shares the live workspace chat. For a live client, the [backend guide](../guides/merit-ai.md)
covers configuration and consent. The decisions on [Temporal](0016-temporal-background-work.md),
[AI reviews](0018-ai-review.md), and [provider admission](0019-provider-admission.md)
describe how the worker runs assistant turns and reviews under a shared workspace limit.

## Investigate grant work

A person can ask an open-ended question in a private conversation within one
workspace. The model chooses tools, follows up on what it learns, and asks for
clarification when needed. An attached page gives the model a starting point.
It can follow relevant evidence across applications, reviews, rounds, and
contacts within the person's authority in that workspace.

An organization administrator must opt in before Merit sends workspace material
to the configured provider. Merit supplies the provider account. Start with one
model integration. At acceptance, provider and model selection were open.

Support the full [workspace AI tool catalog](../../capabilities/grantmaking/ai/src/workspace.ts)
by reusing the capability-owned tools with the current actor. Business
capabilities enforce permissions, revisions, and committed changes. The assistant
backend owns the turn, tool execution, evidence references, approval, and recovery.
Material claims cite the records and versions that support them. When a later
revision appears, the citation still identifies the version used for the answer.

## Preview every write

Before execution, show the affected records, exact changes, and external effects
such as sending email. This applies even when the user explicitly requested the
edit. Bind approval to the previewed action. Recheck authority and relevant
revisions at execution. When a change makes the preview stale, obtain approval
for an updated preview.

A single confirmation can cover several writes when every action can be previewed
up front. The confirmation names the action ids it covers, and any waiting action
it leaves out is declined. Actions of different tools are separate groups. A
delete, committee decision, withdrawal, reinstatement, revision publish or
discard, submitted assessment, or AI review is always its own group; other writes
of one tool share a group of at most eight. If a later action depends on
information an earlier one will produce, preview it separately once its details
are known. Report outcomes individually.

Reading a record the person did not name, and that is not a singular link on a
record already read in the conversation, is previewed the same way before its
contents are sent to the provider. Lists and search are not. A turn reads at most
32 such records.
On partial failure, continue independent actions and stop dependent ones. Retrying
failed work must preserve already completed changes and deliveries.

## Keep conversations and work recoverable

Closing the tab lets an active turn finish or wait for approval. Stop ends
further assistant work. Reopening the conversation shows saved progress,
pending previews, and outcomes.

Track the permissions used to supply information to each conversation, including
uncited tool results. If the person loses a required permission, make the whole
conversation unavailable, stop further work, and block pending approvals. A
follow-up question or pending preview can repeat confidential material from an
earlier answer. Protecting the whole conversation covers those copies, at the
cost of closing a mixed-topic conversation when one assignment becomes
inaccessible. The person can start a new conversation under current permissions.

Retain conversations until their owner deletes them or the workspace is deleted.
Deleting a chat cancels pending approvals. Completed business actions follow
their ordinary grant and audit retention rules.

## Verify the milestone

A manager asks which applications need attention before committee. Merit
investigates, follows the evidence, and cites the submissions and assessments
behind its findings. The manager then asks Merit to invite three reviewers.
Merit previews all three recipients and the email effect. After confirming,
the manager closes the tab. On return, they can see each outcome and retry a
failed delivery without resending successful invitations.

Cover permissions, approvals, cancellation, and safe retries with ordinary
contract and integration tests. Defer the model-quality evaluation harness.
