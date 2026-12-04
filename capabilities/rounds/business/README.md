# Round preparation

Rounds owns configuration, budgets, responsibility, criteria versions, and round
change history. [Preparation rules](src/domain/preparation.ts) define accepted
transitions; [commands](src/server/commands/preparation.ts) authorize, lock, validate
revisions, and record changes atomically through [Audit](../../audit/business/README.md).
Creation receipts survive deletion in their own table. The explicit `budgetEstablished`
flag preserves budget-change rules without relying on retained history.

[History readers](src/server/persistence/queries/history.ts) project the original
budget and subsequent changes from the recorded round snapshots. They return
exact before and after amounts and the recorded reason. A round created without
a budget enters the budget timeline when its first amount is set. Grantmaking
authorizes access before composing the timeline or the full preparation history.

`@merit/rounds/api` is browser-safe. `@merit/rounds/server` supplies the service
factory and authorized operations. `/schema`, `/scope`, and `/readers`
serve approved server readers; `/locks` exposes only the round lock. `/server/demo`
is reserved for trusted composition.

Applications owns case membership in a round. Assembly supplies the
[round-usage callback](src/server/grant-work.ts) to deletion; it checks the same
transaction while the round lock is held. A round containing any application
cannot be deleted. For a budget change, Decisions supplies `RoundCommitments`
through the same contract. Rounds checks that the new budget covers the current
commitments while holding the round lock.

Ending a round passes the exclusive round lock to both closure collaborators.
Grantmaking computes the same facts and confirmation token as the preview. Reviews
checks that each application belongs to the locked round before closing its requests.
The reviews and the round closure audit event commit in the same transaction.

The [web package](../web/package.json) owns preparation controllers, draft recovery,
views and messages. Combined round screens remain in grantmaking. Run
`vp run @merit/rounds#test`, `vp run @merit/rounds-web#test`, and affected
[composition tests](../../grantmaking/business/tests/round-preparation.integration.ts).
