# Try Merit and request access

Visitors can explore Merit in a workspace with fictional data, without signing
up, then request an invited workspace for deeper access. This page defines the
current demo lifecycle, access requests, and entry into invited workspaces.

## Enter and explore the demo

The public website leads with **Try the demo**, with **Request an invitation**
for deeper access. It tells the same story as the guide: grant decisions traced
back to the evidence, and covering for a program manager on leave to take a
fictional round to committee. Beside the invitation it says reviewers join by
invitation and AI assistants can work in Merit through MCP, linking the reviewer
and MCP guides. Before creating a workspace, a short introduction, _Before the
committee meets_, explains the visitor’s program-manager role, the fictional
foundation, what Dana Reed left to be taken to committee, and the seven-day
lifetime. **Start with what changed** opens the Workshop Saturdays guided journey;
**Browse the workspace** starts with funding rounds. Both choices explicitly
create the visitor’s workspace using the product's navigation, layouts, and
interactions. Active copies resume directly without repeating the introduction.
Make the visitor's program-manager role and fictional identity clear.

Make the demo identifiable and its guidance easy to find and reopen, including
the role and starting situation from the introduction. Keep exit
and reset actions discoverable, with confirmation before resetting progress.
Successful saves and resets receive unobtrusive confirmation while the visitor
continues working. Save failures remain actionable in the editor.

## Follow an optional guided task

Guided journeys introduce a task, the person's role, a fictional starting situation,
and a meaningful outcome.

Each journey has a stable link, a short introduction, and optional next steps.
It opens the relevant work within the application and uses the product's components
and business rules. The guide opens on entry to a guided scenario; ordinary demo
exploration starts with it closed. It offers relevant next actions without forced
steps or inferred completion. Dismissing it keeps it closed while navigating within
that scenario, and visitors can reopen it when needed.

The guide, **Before the committee meets**, explains that Dana Reed prepared the round
and the visitor takes it to the committee on its meeting date. Five chapters follow,
each a link and one sentence:

- **What changed** opens Workshop Saturdays' reviews, where the request rose after
  the free venue fell through and one review still assesses the first version.
- **A cited AI reading** opens Ride Together's reviews, where the prepared AI review
  quotes the application and two reviewers disagree.
- **Commit within budget** opens Harbour Choir's reviews, beside the recommendation form.
  Harbour Choir asks for €30,000 and both reviewers suggest €18,000, while Neighbour Table
  already commits €24,000; recommending €18,000 shows the budget preview €10,000 over.
- **See the trail** opens the workspace's Activity page, where every prepared change
  keeps its author and date, and the amended decision keeps its reason.
- **How last round closed** opens last year's ended round, whose overview shows how it
  closed: €26,000 committed of its €40,000 budget, and a deferred application funded
  once its signed lease arrived.

The amounts in the sentences come from the same example data as the seed, and a
test fails if the seed stops supporting a sentence. Chapters open directly, including
from another application, without restarting the demo or reopening the guide.
**Start with what changed** opens Workshop Saturdays' reviews, the **What changed**
chapter, with the guide open. The guide tracks no progress. If the visitor has
removed an example record, its chapter keeps its label as text and its sentence, but
no link, and the guide offers a route to explore their workspace. **See the trail**
needs no example record: it loses its link only when the visitor can no longer read the
workspace.
**Browse the workspace** provides an unguided starting point. The
[guide stories](../../interfaces/product/src/features/demo/demo-tools.stories.tsx)
show its chapters, workspace actions, and recovery states.

## Try Merit AI beside a page

**Ask Merit AI** opens beside the current page in demos and signed-in workspaces.
A visitor's first chat message or AI review request asks them to enable both
features for this demo. The disclosure names Anthropic and OpenAI and explains
what Merit may send. Dismissing it leaves the request unsent.

Ask a free-form question or select a suggested question. The assistant uses
the visitor's current fictional records, including edits. Follow a citation to
inspect its evidence, or approve or decline a proposed action. An invitation
preview in a demo shows the recipient and explains that delivery is simulated.

Navigating to another application keeps the chat open and updates the removable
application chip. Reopening the panel resumes unfinished work first, then a chat
with a message or approval in the last hour. **Recent chats** opens an older
conversation. When the shared Merit AI allowance is used up, whether by the
hourly or daily call limits or by the spending limit, the conversation stays
readable and Merit says when live requests can resume. A demo also says the
prepared AI reviews on each application are still available. The same time
appears on an application's AI review beside its prepared review, which is
unchanged. Workspaces with no provider keep the not-configured message.

## Keep the visitor's progress

Each account or anonymous browser gets one isolated demo workspace. Guided journeys
and free exploration open the same workspace; public demo links never grant access
to another visitor's copy. Signed-in people act as themselves and can return from
another browser. Anonymous visitors work as **Demo visitor**, a temporary fictional
identity separate from the authors of prepared work. Signing in
opens the account's separate demo and retires that browser's anonymous session.
Anonymous progress is not transferred, and signing out leaves a signed-out visitor.

Demo work uses the application's ordinary operations, database records, permissions,
and draft recovery. Visitors can prepare rounds, add and revise applications, maintain
contacts, attach sample PDFs, withdraw or reinstate an application, record assessments
received elsewhere, edit recommendations,
and record or amend a committee decision. Neighbour Table starts with €24,000 committed
by the committee chair under delegated authority. Harbour Choir has reviews but no
recommendation and no decision, so the visitor makes the budget call. The round arrives with a history to read
before any change: Dana Reed cut its budget from €70,000 to €60,000 with a reason, then
revised the Community connection criterion, so Sam Morgan's Neighbour Table assessment is
the one review that rests on the earlier criteria. Neighbour Table's decision was amended
the next day: the chair kept the €24,000 and added a condition, with the reason recorded, so
its decision history shows both versions and the committed total is unchanged. Workshop
Saturdays' two versions each attach two sample PDFs, and the version comparison shows the
budget PDF changing from the original to the revised budget. Dana Reed and a second fictional
program manager, Tomás Byrne, share the prepared work. Tomás entered the applications and
Workshop Saturdays' revision; Dana made the recommendations, decision and round changes. Prepared dates move with each copy:
the prepared work happened in the days before it was created, and the committee meets
on the day the copy expires. The round title and project periods name the year the funded
work starts, after that meeting.
Beside it is last year's round, which Dana Reed ran under the first version of the criteria
and ended two weeks after its committee met, seven months before this year's meeting. Its
title names the year before this year's round. The committee funded Walking Football with a
condition, confirmed met before the round ended; declined Film Nights; and deferred Shared
Allotment until its lease arrived, funding it ten days later with the reason recorded. The
round committed €26,000 of its €40,000 budget. It appears under **Ended**, in search and in
Activity, and the guide's round stays this year's.
Search finds records and Activity shows the prepared history, credited to its authors and dated, and changes made in this copy:
the round's budget and criteria changes, Tomás's Workshop Saturdays revision, each recommendation, and the Neighbour Table decision and its amendment. Applications include
[prepared AI reviews](review-applications.md#ask-merit-ai-for-another-perspective);
live runs and [chat](../guides/merit-ai.md) require a configured provider and workspace consent. Guidance describes the authored
starting situation and does not restrict or repair the visitor's changes. Prepared
history remains attributed to fictional authors or explicitly unknown sources;
visitor changes record the current user and interface.

A demo expires seven days after creation. Explain that lifetime when starting and
show its expiry in the guide. Expired copies are inaccessible even before cleanup.
Returning to a known expired copy offers **Start fresh**. When no copy remains,
choosing **Start with what changed** or **Browse the workspace** explicitly creates a
new one; visiting or prefetching an entry link never creates data.

**Reset demo** requires confirmation and replaces the entire demo with the latest
example and a new seven-day lifetime. It leaves other workspaces and their drafts
alone. Old record addresses cannot write into the replacement. Improving the example
affects new and reset copies; ordinary application migrations preserve existing
copies until they expire. A demo cannot become a standard workspace.

## Experiment within clear limits

Demo visitors have ordinary program-manager access without team-administration
privileges. Invitations into demo workspaces are forbidden on the server.
Operators do not list, read, or rename them. Existing
grant operations retain their normal validation and history; review requests do
not send notifications. Workspace type does not grant access.

Anonymous provisioning is limited by the request's network address, stored only as
a short-lived hashed bucket. At a limit, existing work remains accessible and the
visitor can retry later. External effects must remain subject to the owning
capability's policy when introduced.

## Request an invited workspace

**Request an invitation** opens an email form explaining that Merit is a portfolio
project, not a live grant-management service. Visitors can ask to explore an
invited workspace with sample data. A **Privacy notice** link opens `/privacy`
in a new tab, preserving the form and any entered email. The notice explains
who is responsible for invitation requests, what Merit stores and why, who can
access it, how long it is retained, and what privacy choices visitors have.

Submission saves a real request without creating an account, granting access, or
sending email. Only Merit operators can read requests in **Administration → Access
requests**. Addresses remain unverified until the ordinary invitation acceptance
flow verifies them. Operators can mark a request reviewed; that action sends no
message and grants no access. Repeated submissions retain the original request
and review status. Failures keep the entered email for retry.

Public submissions are limited to ten attempts per network address per hour using
short-lived hashed buckets. Expired buckets are removed on subsequent submissions.

Accepting an invitation grants membership in a specific organization. Newly provisioned
workspaces start empty; invitations to an existing organization give access
according to the offered responsibilities. Keep the organization and those
responsibilities clear before acceptance. The public demo remains available for
exploring prepared fictional grant work.

Accounts, invitations, and permissions follow the product's access rules;
organization access requires membership.

Sign-in stays within Merit, with authentication forms styled to the product and
an optional **Try the demo** link. Signing in opens the account’s workspace, or a workspace chooser for multiple
memberships. [Organization provisioning](provision-organizations.md) describes
how operators create workspaces and invite their first owners.
If no workspace is available, explain that sign-in succeeded and ask the person
to contact whoever invited them to arrange access. Offer the demo as a way to
continue exploring without sending them back to the same unavailable workspace.

## Connect through MCP

The browser demo is the public starting point. MCP requires an authenticated
account connection; there is no anonymous example tool. The
[MCP guide](../guides/mcp.md) explains discovery, client grants, tools, and recovery.

Web and MCP operate on the same workspace data under the same permissions and
business rules. Clients can carry out requested grant edits, including budget
changes, without browser confirmation. Owners and administrators manage workspace
membership on the website. History identifies the person and interface, including the verified
client for MCP actions. Signed-in users can start or resume their own demo through MCP and use its
returned workspace and round identifiers to explore fictional grant work. Anonymous browser sessions do not authorize MCP.
