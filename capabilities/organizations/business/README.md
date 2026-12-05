# Organizations business capability

Organizations owns workspace provisioning, membership, invitations, access
requests, and demo workspace lifecycle. The [operator guide](../../../docs/guides/organizations.md)
and [team workflow](../../../docs/workflows/manage-team.md) explain the behavior.

## Source ownership

| Source                                                  | Responsibility                                                                |
| ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `domain/`                                               | Membership decisions and invitation eligibility, without I/O.                 |
| `api/commands.ts`                                       | Provisioning, invitation, membership, and access-request inputs and results.  |
| `api/queries.ts`                                        | Workspace, organization, team, invitation, and history read shapes.           |
| `api/identifiers.ts`, `api/records.ts`, `api/result.ts` | Definitions shared by commands and queries.                                   |
| `api/service.ts`                                        | Browser-safe contracts for public requests, operators, invitees, and members. |
| `server/commands/`                                      | Authorization, transaction ownership, changes, and invitation delivery.       |
| `server/queries/`                                       | Authorized reads and public result assembly.                                  |
| `server/persistence/commands/`                          | Locks, decision-state reads, and writes in the caller's transaction.          |
| `server/persistence/queries/`                           | Consumer reads and pagination SQL.                                            |
| `server/persistence/`                                   | Schema, shared SQL predicates and lookups, and cross-capability scopes.       |
| `server/service.ts`                                     | Binds commands and queries for application assembly.                          |
| `server/demo.ts`                                        | Trusted demo creation, reset, entry limits, and cleanup.                      |

The [architecture checks](../../../docs/guides/architecture-checks.md) enforce
the dependency directions between these roles.
Public identifiers and result shapes are independent of database tables and
inferred server return types.

## Transactions and integration entries

Every independent workspace, organization, invitation, access-request, and team
query uses a read-only, repeatable-read transaction. Team reads evaluate access
and assemble members and invitations from the same snapshot. Team history has a
separate paginated read that checks current administration access. Queries
inside a caller-owned transaction use savepoints and preserve its mode and rollback.
The [query integration tests](tests/query-access.integration.ts) exercise both
PostgreSQL's write rejection and caller-owned rollback.

Web, MCP, and the Assistant share [actor-scoped workspace and member queries](src/server/queries/service.ts).
These queries need only a database runner. Web composes them with provisioning
and invitation operations, which require account identity and delivery wiring.

Commands lock the organization and current membership before changing access.
Membership changes, invitation changes, and audit events commit together.
Commands can throw [OrganizationError](src/server/result.ts) to roll back a rejected
transaction. The [service wrapper](src/server/execution.ts) returns the problem as
a typed status after rollback and propagates unexpected exceptions.
The required `revokeReviewAccess` collaborator ends review assignments in that
transaction when qualifying responsibilities are removed. Assembly supplies Reviews’
implementation; Organizations never writes review tables.
Invitation delivery runs after the invitation transaction completes, in the
[`organization-invitation:<invitationId>` workflow](src/server/organization-invitation.workflow.ts)
that Organizations owns. Its [activities](src/server/commands/delivery.ts) reread the invitation
before every attempt and stop once it is revoked, accepted, or expired. They send through
`sendInvitation` and record the outcome with `recordDelivery` in a separate transaction. Reads and
the outcome use the invitation's token-hash scope, so they need no organization identifier and
continue while the inviter's access changes; `recordDelivery` never overwrites `sent` with `failed`. The
invitation stays `pending` during about fifteen minutes of automatic retries, then becomes `failed`.
Requests wait about five seconds, polling Postgres, for the first outcome. The raw token is the only
sensitive workflow input, protected by the payload codec. The issuance transaction stores the
verification hash and a copy of the token encrypted with AES-GCM using `INVITATION_TOKEN_KEY`.
The envelope is bound to the invitation ID and, for key lists, to its key ID. The worker can recover a lost handoff on
startup or on the next reconciliation pass. It clears the encrypted token when the send activity
starts or reconciliation confirms the workflow. After starting the workflow, the request only
reads delivery status. Reconciliation discards obsolete handoffs. Delivery, acceptance and
revocation also clear the token in their transactions. Resending issues a new invitation with
its own workflow. Retrying the same creation request keeps the existing invitation and workflow.
`/server/testing` supplies an inline stand-in for the workflow in business tests.

The worker reports each failed attempt with a fixed operation name for its failure category,
such as rendering, configuration, network, or provider rejection. It includes the provider and
HTTP status when available. Only fixed failure messages and types cross the activity boundary.
If recording the final failure exhausts its retries, the workflow fails and delivery remains
unconfirmed. The worker checks sender configuration when sending so unrelated requests can run
without email credentials.

[Invitation issuance](src/server/commands/issue-invitation.ts) checks delivery limits,
constructs a complete invitation, and stores it in the caller's transaction.
Provisioning selects owner and program-manager responsibilities; team operations
supply the requested responsibilities or retain those of the invitation being
replaced. The operation returns the issued record and its token for delivery after
commit. [Command coordination](src/server/commands/service.ts) sends that result
without reconstructing or patching it. The token stays private to issuance and
delivery. Acceptance continues to look up the token by its hash.

`@merit/organizations/schema` supports cross-capability joins.
`@merit/organizations/scope` supplies read predicates.
`@merit/organizations/locks` publishes the [grant-work lock order](src/server/persistence/commands/locks.ts)
for approved grantmaking and contacts commands. Query roles cannot import this
locking entry. These entries support coordination while organizations retains
responsibility for membership writes; import checks alone do not enforce table
write ownership.
`@merit/organizations/server/demo` is a separate trusted lifecycle entry; ordinary
commands and queries cannot call it. Demo seeds and removal callbacks execute
inside the lifecycle transaction so capability content and workspace records
commit or roll back together.

Organizations owns the workspace's Merit AI opt-in and provider admission budget.
The [Assistant capability](../../assistant/business/README.md) uses the consent
and membership integration under the workspace lock. Withdrawing consent stops
running conversations and cancels outstanding review runs in the administrator's
transaction. The host receives their identifiers so it can wake the affected
workers after commit.
