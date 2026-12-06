# Contacts business capability

Contacts owns current workspace profiles, including archival and restoration. The [contact workflow](../../../docs/workflows/manage-contacts.md)
defines the behavior shared by web and MCP.

## Source ownership

| Source                         | Responsibility                                                          |
| ------------------------------ | ----------------------------------------------------------------------- |
| `domain/`                      | Profile validation and related-application listing, independent of I/O. |
| `api/commands.ts`              | Create, update, archive, and restore inputs and their results.          |
| `api/queries.ts`               | Directory, summary, detail, and profile inputs and results.             |
| `api/records.ts`               | Current profile fields shared by commands and queries.                  |
| `api/service.ts`               | The browser-safe service interface used by web and MCP.                 |
| `server/commands/`             | Authorization, revision checks, transaction ownership, and changes.     |
| `server/queries/`              | Authorized reads and public result assembly.                            |
| `server/persistence/commands/` | Writes using the transaction supplied by their caller.                  |
| `server/persistence/queries/`  | Directory, detail, and pagination SQL.                                  |
| `server/persistence/`          | Private schema and authorized contact lookup shared with grant work.    |
| `server/service.ts`            | Binds the database and grant-work dependency to the service interface.  |

The [architecture checks](../../../docs/guides/architecture-checks.md) enforce
the dependency directions between these roles.

## Identify contacts

Each contact keeps the UUID its creator supplied, which makes creation idempotent and
which grant work and drafts refer to. The database also assigns a public ID for the
contact's page; a trigger rejects any change to it, and saves never write it. The
page reads a contact by public ID within the authorized workspace. MCP inputs and
outputs keep using the UUID as `contactId`.

## Coordinate grant work

Application assembly supplies the [grant-work interface](src/server/grant-work.ts).
Contacts owns the profile change and lists each related application once, in round
position order ([rule](src/domain/linked-applications.ts)). Applications reports
applicant-contact links; Reviews reports request and assessment links and outstanding
review requests. Archival checks run in the contact command's
transaction under the organization-owned grant-work lock imported from
`@merit/organizations/locks`. Profile edits take a shared workspace lock and lock
the contact row before updating its details. Grant commands that copy a name or email
hold a shared lock on that contact through commit. A changed profile advances its
revision for archive and restore checks. An unchanged edit keeps its revision.

Every independent query uses a read-only, repeatable-read transaction. Directory
profiles and related application titles come from the same snapshot.
Queries invoked inside a caller-owned transaction use a savepoint and preserve
its mode and rollback behavior, as the [query transaction checks](tests/query-access.integration.ts)
exercise.

`@merit/contacts/schema` supports cross-capability joins. `@merit/contacts/scope`
provides an organization-scoped lookup whose caller must first authorize grant
work. Neither entry transfers ownership of contact writes. The trusted
`@merit/contacts/server/demo` entry seeds and removes fictional contacts using its
caller's transaction. Ordinary command and query code cannot invoke that entry.
