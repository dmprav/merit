# Recommend funding

Program managers propose an application's treatment and allocation through web and
MCP, including in the demo. Saving a recommendation does not commit funding; a manager
records the committee's [decision](record-decisions.md) separately, and only that
decision commits funds.

Managers can compare their recommendation with reviewer judgments, including
authors, roles, proposed amounts, and reasoning. Assessment details retain
provenance and basis, with access to corrections and follow-ups.

Each assessment and recommendation retains its recorded date and source application
version when known. Earlier material remains identifiable and full recording
provenance stays available. A save records and preserves that provenance;
unknown dates or versions remain explicitly unknown.

## Interpret the recommendation and budget

Reviewers provide independent judgments; the manager draws on those
judgments to propose the application’s treatment in the round. The recommendation
may be unwritten while reviews are underway. Its absence is distinct from a
deferral or a recorded zero allocation and reserves no funding. Reviewer and manager
judgments can be compared by their funding position and proposed amount.
Review progress and version freshness are separate from the funding position;
only manager recommendations count toward the round’s proposed allocations.
A funding recommendation requires [ready application material](record-applications.md#save-preparation-and-mark-it-ready);
an explained deferral is possible during preparation.

The budget summary shows the proposed total and what would remain if approved,
or how far proposals exceed the budget. Proposals can exceed the budget.
Conditional recommendations count in full and deferrals reserve nothing.
While editing, the manager can preview the draft alongside other saved
recommendations. [Recorded committee decisions](record-decisions.md#committed-funding-and-the-round-budget)
determine committed and available funding independently.

A [withdrawn application](record-applications.md#withdraw-or-reinstate-an-application)
keeps its recommendation for reading. While it is withdrawn, the manager cannot
edit that recommendation and its allocation is excluded from totals and previews.
The manager can see how many applications were excluded. Reinstatement counts the
saved allocation again.

## Save and recover

While writing a recommendation, the manager can consult submitted material,
assessments, version history, and application details without losing the draft
or their place in the reference material.

Recommended amounts in EUR accept at most two decimal places. Preserve the amount
the manager intends: reject excess precision with corrective feedback, without silent
rounding or truncation. See the [money decision](../decisions/0008-money.md).

Saved recommendations persist on the server. The
[demo's progress rules](public-demo-and-access.md#keep-the-visitors-progress)
define the lifetime and reset behavior of its isolated workspace.

Tabs signed into the same account in one browser share the unfinished recommendation. Editing
the amount in one tab and the reasoning in another preserves both changes. When both edit
the same field, the last local write to that field wins. Saving from either tab commits the
recommendation. Discarding the shared draft closes it across tabs.

A workspace save checks current manager access and the recommendation revision and
application version on which the draft was started. If either has changed, the
editor keeps the draft and shows a notification. **Replace saved recommendation**
saves the whole draft against the displayed revision. When application material
changed, **Save for application vN** records the recommendation against that version.
Another intervening change requires a fresh explicit save. If the latest record
could not be loaded, **Retry loading latest** repeats the read. On a readable withdrawn
application, a manager can recover unfinished local writing to copy or discard it.

A manager can ask an MCP client to use a reviewer’s proposal only if the
assessment still uses current evidence. To request this check, the client sends
the assessment ID and version in `expectedCurrentAssessment`. When that field is
present, Merit checks for corrections or a replacement
assessment and compares the recorded material version and criteria content with
the current evidence. If the check fails, the manager can inspect the updated
assessment before deciding whether to proceed.

A save that changes the recommendation's content, author, or application basis records the actor,
timestamp, and before/after recommendation together, along with a compact workspace
audit event referencing the saved recommendation revision. A save that changes none
of these keeps the current revision and records nothing. Its actor name and web, assistant or MCP provenance are captured
at the time of the save. Both records commit together; a history or audit failure
leaves the recommendation unchanged. Managers read these events in
[Activity](review-and-decide.md#catch-up-on-shared-changes).

The [recommendation presentation guide](../../capabilities/recommendations/web/src/views/recommendations/README.md)
explains the connection to the editor. The
[design examples](../../capabilities/grantmaking/web/src/views/recommendations/recommendation-editor.mdx)
show how a manager sees the judgment’s basis and the budget effect of an edit.

Next: [record the committee’s decision](record-decisions.md). See the
[grantmaking overview](review-and-decide.md) for the full sequence.
