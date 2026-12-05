# Record workspace activity

`@merit/audit` owns the append-only `audit_events` store. Organizations, Applications,
Rounds, Reviews, Recommendations, and Decisions own the meaning of their events
and the authorization for their commands and history views. Business versions and
command receipts remain separate: evidence and judgment versions describe what was
considered; receipts make retries safe; events explain what happened.

## Record an accepted action

Call the owning capability's typed recorder with the command's existing transaction
after authorization and validation. Only
`capabilities/*/business/src/server/persistence/commands/audit-events.ts` may import
`@merit/audit/server/record`. Keep the business locks until commit and propagate
recording errors so the state change, receipt, and event roll back together. The
recording entry validates the envelope and snapshots the actor's name when the
caller does not supply one. The owning command remains responsible for authorization
and the transaction.

The envelope contains the workspace, action, actor identity and recorded name,
the originating interface (web, Merit AI, or a verified MCP client), target type and ID, target revision, recorded target
name, historical round/application/assignment context, time, and payload format
version. Context IDs and names are historical facts and have no live-record foreign
keys. Deleting or renaming a subject does not erase or rewrite them. Unknown seed
provenance stays null; it is never invented as web activity.

Capabilities construct typed details from their validated domain values and own
reading those payloads. Intake additionally uses its independent
[frozen snapshot codec](../../applications/business/src/server/persistence/history-encoding.ts).
The envelope's `formatVersion` starts at 1 and is independent of concurrency and
business version numbers. Changing a stored payload after deployment requires an
explicit reader strategy; never reinterpret old facts using new live state.

| Owner           | Events                                                                                                                                                                                                                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Organizations   | `assistant_consent.granted`, `.revoked`; `organization.created`, `organization.renamed`; `team_invitation.issued`, `.replaced`, `.revoked`, `.accepted`; `membership.access_changed`, `.removed`                                                                                                   |
| Applications    | `application.created`, `.material_changed`, `.marked_ready`, `.summary_changed`, `.contact_changed`, `.revision_recorded`, `.correction_recorded`, `.deleted`, `.withdraw`, `.reinstate`; `application_working_revision.started`, `.updated`, `.discarded`                                         |
| Rounds          | `round.created`, `.details_changed`, `.budget_changed`, `.criteria_changed`, `.manager_changed`, `.deleted`                                                                                                                                                                                        |
| Reviews         | `review_request.created`, `.cancelled`; `review_assignment.invited`, `.invitation_renewed`, `.accepted`, `.declined`, `.withdrawn`, `.conflict_reported`, `.conflict_cleared`, `.access_ended`, `.reinstated`; `assessment.recorded`, `.corrected`, `.submitted`, `.amended`; `ai_review.recorded` |
| Recommendations | `recommendation.recorded`                                                                                                                                                                                                                                                                          |
| Decisions       | `decision.recorded`, `.amended`                                                                                                                                                                                                                                                                    |

Each owner exports these names as constants and a type from its `domain` entry, and
records its events through its own recorder typed to those names, so its commands record
only those names. Stored events keep their names, so a released name never changes.
Grantmaking's activity feed labels every name the grant-work owners export, and the
application and reviewer-assignment histories label every name recorded on their
subject, so a new action fails the build until it has a label; a name a view does not
know, such as one recorded by a later release, reads as a generic change.

Record each accepted fact once. One command may change several facts, such as
cancelling a review request and ending its assignment. A reviewer submission is a
single assessment event visible in both assignment history and workspace activity.
Rejected writes, command replays, and unchanged saves append nothing. Recommendation
identity includes the author and application basis as well as its content. Private
reviewer drafts and email delivery attempts are operational state, not audit events.
Shared application working revisions are persisted collaborative work and are audited.

Owning commands record receipts explicitly alongside their business writes; event
builders only describe and append facts.

## Read workspace activity

`readWorkspaceActivity` from `@merit/audit/server/read` is a trusted storage entry.
Its caller must authorize the workspace and supply the permitted target types.
It returns at most 50 compact envelopes, newest first by `(recorded_at, id)`, with
a keyset cursor and recorded-person and historical-round filters. Details are not
selected for this feed, except the recorded reason of the actions the caller names in
`reasonActions` (grantmaking names withdrawals, reinstatements, and decision amendments).

[Grantmaking's reader](../../grantmaking/business/src/server/queries/activity.ts)
checks current grant-work access and limits events to grant subjects. Team history
checks team administration and selects only organization, invitation, and membership
subjects. Reviewer history checks access to the assignment.
There is no universal client-facing endpoint that grants access to every event.

`readAuditHistory` from `@merit/audit/server/read` supplies bounded subject history
with the same newest-first cursor. Call it inside the capability's authorized read
transaction, specifying permitted target types and the subject or assignment.
`auditPageInput` from `@merit/audit/api` validates cursors and limits (20 by default,
at most 50). Event payload interpretation remains with the owning capability.

Authorized capability readers may still use `@merit/audit/schema` for compact
projections and individual event content with an organization and subject scope.
For newest-first projections, `@merit/audit/scope` provides the shared ordering,
cursor predicate, and page construction.
Unknown action names within a permitted subject type remain readable.

## Protect and retain events

The runtime needs `INSERT` and `SELECT` on `audit_events`. Database triggers reject
updates and deletion except for expired demo cleanup. These protect ordinary
runtime operations, not a database owner disabling triggers or truncating tables.
Ordinary workspace history has no automatic expiry or external export service.

`removeDemoAudit` from `@merit/audit/server/demo` checks demo kind and expiry and
runs before deleting the workspace in the lifecycle transaction. Cleanup requires
separate delete privileges; see [deployment privileges](../../../docs/guides/deployment.md#check-runtime-privileges).
Audit depends only on Auth and DB in production. The baseline SQL installs the
organization foreign key without introducing a reverse Organizations dependency.

## Verify the contract

Package tests cover the envelope and activity cursor at the shared coverage
thresholds. [Database tests](tests/events.integration.ts) cover attribution,
transaction rollback, immutability, scopes, ordering, and paging. Capability tests
cover authorization and domain payloads. The
[intake recording tests](../../applications/business/tests/audit-recording.integration.ts),
[round recording tests](../../rounds/business/tests/audit-recording.integration.ts),
and [workspace activity tests](../../grantmaking/business/tests/workspace-activity.integration.ts)
verify atomic writes, no-op and retry behavior, and retained historical context.
