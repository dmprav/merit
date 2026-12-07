# Record committee decisions

A committee decides outside Merit. A program manager records what it decided for an
application through web and MCP, so authorized commitments stay distinct from the
manager's [recommendation](recommend-funding.md) and the round's budget accounts for
the funding already committed. Recording a decision does not notify the applicant,
publish anything, or create an award agreement or payment. The isolated demo supports
the same recording task. Neighbour Table starts with a €24,000 commitment in the
€60,000 Local Connections round.

## What a decision records

Each application has one decision, kept as numbered versions that are never deleted.

| Outcome              | Amount     | Conditions                       |
| -------------------- | ---------- | -------------------------------- |
| Fund                 | Above €0   | None                             |
| Fund with conditions | Above €0   | Required, up to 5,000 characters |
| Defer                | Exactly €0 | None                             |
| Decline              | Exactly €0 | None                             |

Every version also carries:

- a **reason**, up to 5,000 characters;
- **Decided by**, the body that decided, such as "Funding committee", up to 200
  characters;
- a **decision date** that is not after today, anywhere on Earth, as for a
  [withdrawal](record-applications.md#withdraw-or-reinstate-an-application);
- from the second version on, a **change explanation**, up to 2,000 characters.

Amounts are in EUR with at most two decimal places. Excess precision is rejected beside
the field and never rounded ([money decision](../decisions/0008-money.md)).

Merit records who saved the version separately from Decided by: the signed-in person's
name at the time, whether Merit web, Merit AI or an MCP client saved it, the time, and the
application's recorded material version. Authorship supplied by a client cannot replace
it.

While the round is in progress, every outcome can change, including a final one. A correction and a later meeting's
decision after a deferral are both new versions with an explanation. Saving without
changing the outcome, amount, conditions, reason, Decided by, or date records nothing, asks
for no explanation, and closes the editor with **No changes to record**.

A manager recommendation is not required. A decision never changes the recommendation, and
the recommendation stays editable afterwards.

## When a decision can be saved

The round must be in progress. Each request must also meet these conditions.

- The actor is a current program manager. MCP clients also need the `grants:write` scope.
- The application is still participating.
- Fund and Fund with conditions require [ready application material](record-applications.md#save-preparation-and-mark-it-ready).
  A manager can defer or decline during preparation.
- The decision revision the manager reviewed is current. An intervening amendment requires review.

## Committed funding and the round budget

**Committed** is the sum of the current Fund and Fund with conditions amounts of the
round's non-withdrawn applications. Conditional awards count in full; a deferral or decline
reserves nothing. **Available** is the budget less what is committed. Neither changes the
**Proposed** total, which still comes only from recommendations.

Funding must fit the budget. A Fund or Fund with conditions save is rejected when the round
has no budget (`budget_required`) or when the committed total after the save would exceed it
(`commitment_exceeds_budget`, which reports the budget, committed total, and excess). Defer
and Decline are never blocked by budget. For a €60,000 round, a €24,000 award and a €28,000
conditional award leave €8,000 available, so a further €9,000 award is rejected.

The round's budget cannot then fall below what is committed or be removed while anything is
committed (`budget_below_commitments`, which shows the committed total). The existing reason
for a budget change still applies. See [Prepare a round](prepare-round.md#set-the-budget-and-criteria).

## Effects on other work

A current funding decision prevents withdrawal. A deferral or decline stays
readable if the applicant withdraws. Any recorded decision prevents deletion.
[Application withdrawal and reinstatement](record-applications.md#withdraw-or-reinstate-an-application)
and [deletion of unused preparation](record-applications.md#delete-unused-preparation)
explain how the manager can proceed.

## In the browser

When recording a first decision, a manager can start from the recommendation’s
position and amount, including any conditional funding position. An amendment
starts from the current decision. Before saving, the manager can compare the
recommendation, inspect decision history and see how much would be committed,
available, or over budget.

An unfinished decision stays in the browser. If another manager changes the
decision, the draft is retained. The manager must read the latest version and
explicitly amend it. Another intervening change requires another review. A failed
read can be retried. After withdrawal, the manager can still copy or discard
unfinished writing. The [decision editor guide](../../capabilities/decisions/web/src/views/decisions/README.md)
links to examples of these states.

## End a funding round

A program manager chooses **End round** from the round overview. The summary shows
the number of funded and declined applications, the amount committed, and the
applications that still need a decision. Withdrawn applications are excluded.
A missing decision or a deferral must be resolved through the existing decision
editor. For a conditional award, a manager can confirm that all conditions on
the current decision were met. Amending the decision requires checking the new
version’s conditions. The original decision and its history remain readable.

The manager reviews the final totals and how many outstanding review requests
will close. A round can end with no awards or with budget remaining. Confirming
permanently freezes the round, its applications, and their reviews and decisions.
Outstanding requests close in the same transaction, and Activity records who
ended the round and when. If the summary has changed, the manager reviews it again.
The Funding rounds list opens on **In progress**. Choose **Ended** to find and read
the completed rounds. An ended round's overview keeps **How the round closed**: who
ended it and when, the funded and declined counts, the amount committed against the
budget, and each conditional award whose conditions were confirmed, linked to its
application.

## In MCP

An MCP client can read the application’s current decision, revision, recorder,
and history. Recording or amending a decision checks the version the client
read. Round reads include committed and available funding alongside proposed
totals. The [decision tool contract](../../capabilities/decisions/ai/src/tools.ts)
defines its inputs and results.

## Audit and analytics

Each saved version and its audit entry commit together. If the entry cannot be
recorded, the decision remains unchanged. Managers can see who recorded or
amended the decision and the amendment explanation in
[Activity](review-and-decide.md#catch-up-on-shared-changes).
The [analytics catalog](../../foundation/analytics/README.md) defines the measured outcome.

Committee packs, voting, approval routing, committee readers, award terms, and payments are
not implemented. [Future committee design](committee-decisions.md) covers the rest.

[All workflows](README.md)
