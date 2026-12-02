# Grantmaking workflows

Merit currently supports a program manager's work from round preparation through
funding recommendations, committee decisions, and ending a round. Managers record
applications, assessments, and decisions made elsewhere; applicants and external correspondents need no Merit account. These
manager workflows are available through web and authenticated MCP. Invited reviewers
can use a separate browser workspace or authenticated MCP to submit their own assessments. The browser demo runs them in
an isolated workspace with fictional starting data.

| Task                                                     | Behavior and rules                                                                  |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Prepare a round](prepare-round.md)                      | Purpose, budget, criteria, responsibility, and finding applications.                |
| [Record and revise applications](record-applications.md) | Partial intake, readiness, corrections, shared revisions, and material history.     |
| [Request and record reviews](review-applications.md)     | Review requests, received judgments, attribution, and changed evidence or criteria. |
| [Participate in a review](participate-in-review.md)      | Invitation, private drafts, independent submission, amendment, and access recovery. |
| [Recommend funding](recommend-funding.md)                | Manager judgments, proposed allocations, budget effects, and save conflicts.        |
| [Record committee decisions](record-decisions.md)        | Decisions made outside Merit, committed funding, amendments, and budget limits.     |

## Find and return to work

Funding rounds and Applications provide independent workspace overviews, and
[Search](#search-the-workspace) finds a known record without paging them. My work
lists the signed-in person's review assignments in the current workspace. Several rounds
may be active at once; navigation does not establish a single current round.

People can save personal shortcuts to rounds, applications, and their own review
assignments. Pins belong to the account and persist across devices. Round and
application pins are ordered separately within each workspace; assignment pins are
ordered under that workspace’s My work. Pinning or moving a shortcut changes no grant record,
assignment, or permission. Repeating a save or ordering request preserves its result.

Every read resolves current titles through the target's access rules. Losing access
hides the shortcut; deleting its target removes the saved pin. Application titles
come from recorded material, while review assignment titles describe the assigned
material. Contacts remain a secondary directory; membership is available through
Workspace settings → Members & access for members with directory access. The [workspace guide](../../interfaces/site/src/features/docs/workspace-guide.tsx)
explains navigation and pin controls.

## Search the workspace

**Search**, at the top of workspace navigation or with Ctrl+K (⌘K on Apple platforms),
finds a funding round or application by name or applicant, opens workspace pages,
and starts the existing funding-round creation form. Current program
managers can use it, as they can open Applications, including in a demo workspace; it is not
offered to reviewers or to members who only manage settings. MCP clients use
`search_workspace`, which returns records with the same matching, limits, and access.
Its response retains separate record groups; browser pages and actions are local choices.

A round matches on its title. An application matches on its title and its applicant, as
recorded in its **current recorded version**: unrecorded working revisions and superseded
versions never match, and recording a revision changes what matches. Case and accents are
ignored, typos are not corrected, and `%`, `_`, and `\` count as ordinary characters. Every
word typed must appear somewhere in the record's text, in any order, so "harbour trust" finds
"Trust for the Harbour". Queries are limited to 200 characters, and an empty query fetches no records.

The record response includes at most five funding rounds and ten applications, with
separate totals counting all matches. The palette communicates any truncation and asks
for more words. One mixed list ranks whole-query exact matches first, then prefixes,
then matches containing every word. Records precede local choices of equal quality;
equal-quality rounds precede applications, preserving each type's existing order.
Within applications, active records precede withdrawn records, then titles and
identifiers settle ties. Applications open as they do from a pin, with a back link to
their round.

An empty browser palette offers Funding rounds, Applications, Activity, Contacts,
My work outside demos, and Workspace settings when directory access permits it.
Typing matches these page names and the explicit **Go to** labels alongside records.
**Create funding round** opens the existing creation form and resumes its unfinished
draft, without saving a record. These choices follow current workspace access; they
add no contacts search, filters, or recent-search history. Local choices remain usable
when remote record search is pending or unavailable.

The typed text travels only in a request body, never a URL, history entry, or log. Each
application stores its current title and applicant beside the recorded version in the same
transaction that records it; renaming a round needs no extra writes. The
[web integration guide](../../capabilities/grantmaking/web/README.md#search-the-workspace)
explains the box's keyboard, loading, and failure behavior, and its
[stories](../../capabilities/grantmaking/web/src/views/search/workspace-search.stories.tsx)
show each state.

## Catch up on shared changes

Activity, after Applications in the workspace navigation, lists who changed shared
grant work, newest first, so a program manager can catch up without visiting every
record. Only current program managers can read it, through web and through MCP with
the `workspace:read` scope. Other members are sent to Members & access.

Each entry shows when in the viewer’s local time, who (the name recorded at the
time, or "Unknown person", with the web, assistant or MCP-client provenance), what changed,
and the record's current title with a link to its default page. A record that has
since been deleted shows the name recorded with the entry, without a link, or "No
longer available" when no name was recorded. Actions this page does not recognize
read "Changed". Open a withdrawal or reinstatement entry to read its reason.

| Shown                                                                                                                                                                                  | Not shown here                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Application created, material, staff summary, or contact changed, marked ready, revised, corrected, withdrawn, reinstated, or deleted; working revision started, updated, or discarded | Team changes and contact profile edits                     |
| Round created, details, budget, criteria, or manager changed, ended, or deleted                                                                                                        | Reviewer drafts and email delivery, which are not recorded |
| Review requested or cancelled; reviewer invited, renewed, accepted, declined, withdrew, reported or cleared a conflict, ended, or reinstated                                           |                                                            |
| Assessment recorded, corrected, submitted, or amended; AI review recorded                                                                                                              |                                                            |
| Recommendation saved; committee decision recorded or amended, with the amendment's explanation                                                                                         |                                                            |

Members & access shows team changes. Merit writes each Activity entry in the
same transaction as its grant-work change, so a rejected or
conflicting write leaves none and a failure to record it leaves the change unsaved.

Activity loads 50 entries at a time and loads the next page as the reader approaches
the end, with a manual loading control also available (MCP: follow `nextPage`).
A failed read keeps loaded entries visible and offers a retry. The **Round** filter matches the round and its
applications, including their review requests, reviewer responses, assessments,
recommendations, and committee decisions; **Person** matches the
recorded person. The filters belong to the page and reset when it is left. Unlike
Applications' round filter they never appear in the address, so a person's
identifier stays out of URLs, browser history, and logs. Changing a filter starts
again from the newest entry. Entries keep the round recorded when they were written,
so a deleted application's entries still match its round.

## Access and shared guarantees

All current workspace program managers can perform this work. Responsibility for
a round coordinates work without restricting other managers' access. Reviewers
and applicant contacts are [workspace contacts](manage-contacts.md); naming one
creates neither an account nor permission. [Team](manage-team.md) owns membership
and grant access.

Every write rechecks current authority and the relevant record revisions, then
commits history with the change. Web and MCP share these rules; requested grant
edits save directly without an additional browser approval step. MCP also enforces
the client's granted scopes. Provenance records the actor, interface, and verified
MCP client where present, without claiming that a human reviewed the action.

The [editing pattern](../../foundation/ui/src/patterns/editing/editing.mdx) owns shared control and
local draft behavior. Individual workflows explain their saved records, business
prerequisites, and conflict recovery. The
[business model](../../capabilities/grantmaking/business/README.md) explains record
ownership and cross-capability coordination.

## Beyond recorded decisions

Applicant-facing submission, OCR, reviewer discussions,
committee briefs, publication, voting, award terms, and payments are not implemented.
[Ending the funding round](record-decisions.md#end-a-funding-round) completes the decision cycle.
[Future committee design](committee-decisions.md) preserves the agreed direction
separately from current behavior. GitHub issues and milestones track delivery.

[All workflows](README.md)
