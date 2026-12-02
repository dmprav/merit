# Application intake

Applications owns case identity, intake status, current and historical material,
shared working revisions, staff summaries, contact assignment, and intake history. Its
[IntakeApplication](src/domain/model.ts) contains only those writable facts.
Reviews and recommendations are composed for reading by grantmaking.

[Commands](src/server/commands/intake.ts) authorize the current actor and own the
transaction. [Rules](src/domain/intake.ts) decide readiness and material transitions;
[persistence](src/server/persistence/commands/intake.ts) records accepted changes.
Unchanged saves keep their revision and create no history. Creation receipts survive
eligible deletion, so retrying a creation cannot recreate a deleted application.
Creation locks the round for totals and ordering, and claims the workspace-scoped
request ID before writing a case. Independent rounds can accept applications concurrently.

Applications owns creation-receipt lookup and the intake payload recorded atomically
through [Audit](../../audit/business/README.md), including actor provenance. Assembly supplies a
[transaction-bound collaborator](src/server/grant-work.ts) for downstream work:
Reviews, Recommendations, and Decisions each check their own records. Any
review request (including a cancelled one), assessment, recommendation, or
recorded committee decision prevents deletion.

## Store submitted PDFs

A browser upload stages immutable bytes in [private storage](../../../foundation/storage/README.md).
The `application_pdfs` registry records the storage reference, filename, uploader,
workspace, and target case or creation round. The intake transaction checks each selected
file against its registry row, then binds it to the case. A manager can attach their
own staged file or reuse a file already recorded on the same case.

Recorded material versions, working revisions, and audit snapshots carry at most five
public file descriptors. Each descriptor records the document ID, original filename,
and byte length. The registry retains the immutable object key and digest so replacing
a file preserves the bytes supporting earlier assessments. The reviewer read checks
the accepted assignment and selects the PDF from its pinned material version. Deleting
the owning case or round cascades its registry rows. Include the registry in the storage
foundation’s reference scan before reclaiming unreferenced objects.

## Withdraw and reinstate

A withdrawal is an optional [`withdrawal`](src/domain/model.ts) on the case, stored in its
own columns on the case and orthogonal to readiness: the retained `intakeStatus`, working revision,
and material version are never changed or lost. `isWithdrawn` is the one predicate for
withdrawn work. [`prepareIntakeChange`](src/domain/intake.ts) rejects every change but
`reinstate` with `application_withdrawn`, and the web and MCP `withdraw` and `reinstate`
changes share its schemas. `lockApplicationCase` reports whether the locked case is
withdrawn, so reviews, recommendations, and contact selection reject writes inside
their own transactions; `readCaseWithdrawn` answers the same for a case the caller
already locked. Persistence exports the SQL form of the predicate from `/scope` (`caseWithdrawn`, `activeCase(alias)`, and `roundWithdrawnCount`); every total, list, and sibling allocation uses them rather than writing `withdrawn_on is null`.

Decisions checks the latest committee decision under the case lock. If it commits
funding, withdrawal is rejected. An accepted withdrawal calls
`reviews.closeForWithdrawal` in the same transaction. Reviews owns the closure of outstanding requests
and their assignments; applications does not know how. Reinstatement recomputes the
requested-total limit like an amount change, asks Recommendations whether counting
the case's current allocation again keeps the round's proposed total representable,
and does not reopen anything the withdrawal closed.

## Support workspace search

`application_cases` stores the current recorded title and applicant organization
(`search_title`, `search_applicant`) beside `material_version`. Every write that
advances `material_version` updates them in the same statement, so working
revisions, unrecorded drafts, and superseded versions never match a search. Demo seeding
uses the same write. `applicationSearchMatch` and `applicationSearchRank`
in the [scope projections](src/server/persistence/projections.ts) build the match and
quality SQL over those columns with the shared helpers in
[`@merit/db/search`](../../../foundation/db/src/search.ts); Grantmaking composes
them with access and the round title and never reads the columns itself. An
expression index on the folded text lets PostgreSQL search thousands of applications
without loading them.

## Preserve intake history

The [history codec](src/server/persistence/history-encoding.ts) writes
`{ formatVersion: 1, application, workingRevision }` under the caller's transaction
and case lock. Snapshots contain only intake facts, including any withdrawal; review and recommendation
histories stay with their owners. Creation and deletion use null for the missing
side. The format version is independent of material and concurrency revisions.

The [frozen schema](src/server/persistence/history-format.ts) validates stored
fields independently of live models. Question IDs are required and unique within
each collection. Renaming or reordering questions retains their identity. History
views read the validated snapshot directly, preserving the recorded minor-unit
strings. Unsupported versions and malformed payloads fail. The
[JSON fixture](tests/fixtures/application-history.json)
checks the initial contract independently of live models, including exact amounts.
Actor and interface provenance remain on the enclosing change record.

Before the first deployment, recreate disposable development databases when the
format changes. After deployment, define an explicit reading strategy that
preserves recorded facts and unknown values. Bounded MCP `intake_change` reads
expose the original stored JSON, including its format version, so fingerprints
and chunk offsets describe the same record.

## Integrate and verify

`/api` is browser-safe; `/server` exposes authorized operations and the service
factory. Approved downstream commands share `/locks`; readers use `/schema`,
`/scope` and the frozen `/history` schema. `/server/integrations` provides the
round-usage check and Contacts' applicant-contact links, and `/server/demo` exposes trusted intake and authored-history insertion and demo cleanup.

The [web package](../web/package.json) owns intake and contact-selection editing,
revisions, recovery, and messages. Run `vp run @merit/applications#test`,
`vp run @merit/applications-web#test`, and affected
[composition tests](../../grantmaking/business/tests).
