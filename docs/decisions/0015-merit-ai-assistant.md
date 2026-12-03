# Build a workspace-scoped Merit AI assistant

Accepted 23 November 2026.

Run each private assistant conversation inside one workspace under its owner’s
current authority. Let the model investigate and propose actions through the same
capability tools as other clients. The assistant owns evidence and approvals so
the person can inspect what informed an answer and what a proposed action will do.

## Investigate grant work

A person can ask an open-ended question in a private conversation within one
workspace. The model chooses tools, follows up on what it learns, and asks for
clarification when needed. An attached page gives the model a starting point.
It can follow relevant evidence across applications, reviews, rounds, and
contacts within the person's authority in that workspace.

An organization administrator must opt in before Merit sends workspace material
to the configured provider. Merit supplies the provider account. At acceptance,
the plan was to start with one model integration, with provider and model
selection still open.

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

A single confirmation can cover independent actions of one tool when the person
can review each target and effect up front. Consequential actions such as a
committee decision need their own preview. If an action depends on an earlier
result, wait for that result before presenting it. Apply the same approval
boundary before sending an unnamed record to the provider unless it is identified
by a singular link from a record the conversation has already read. The
[client contract](../guides/merit-ai.md#use-the-endpoint) defines grouping,
selection, and which reads require approval.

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

## Related decisions

[Temporal](0016-temporal-background-work.md) keeps work recoverable across
requests. [AI reviews](0018-ai-review.md) bind a separate provider action to the
material the manager approved. [Provider admission](0019-provider-admission.md)
bounds the work a conversation and review can share. The
[client guide](../guides/merit-ai.md) covers configuration and observable outcomes. The
[public demo](../workflows/public-demo-and-access.md#try-merit-ai-beside-a-page)
uses the same live chat.
