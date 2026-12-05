# Participate in a review

A program manager can invite a reviewer or program-manager member to assess one
application in a standard workspace. The reviewer signs in, accepts the assignment, writes a private draft,
and submits their own judgment. This workflow is available through the browser and authenticated MCP. It tests the prototype's
hypothesis that an occasional external reviewer can complete the work independently;
it is not evidence of validated demand. Manager-recorded external assessments
remain available through [web and MCP](review-applications.md).

After accepting, choose a filename under **Submitted PDFs** in the reference
switcher to read the file beside the assessment. The files come from the
application version assigned to the reviewer.

## Invite and accept

Create a review request with a workspace contact, then choose **Invite reviewer**.
The contact must first have accepted workspace membership with a reviewer or
program-manager role. An owner or administrator invites them through Members &
access; program managers manage assignments using their existing grant authority.
A contact email and the requesting manager's membership email are required. An
optional response date is advisory; passing it never blocks saving or submission.
Any current program manager can manage assignments. The requesting manager stays
named as the contact for questions, which continue by email outside Merit.

The invitation shows the applicant, application title, instructions, contact, and
due date. Sign in with the account that holds the invited membership; its email was
verified when the member accepted the workspace invitation. Before accepting,
the recipient can decline or report a possible conflict without opening the full
application. Creating the invitation binds the assignment to the recipient’s current
qualifying membership; acceptance binds it to that member’s account. The assignment
never creates membership. Reviewer members
receive no access to workspace membership settings, Contacts,
other applications, manager recommendations, or other reviewers' assessments.
Independent administration can grant membership settings; program managers retain
their separate staff rights. Private drafts remain private. Invitation links open the
assignment in its workspace; signed-out recipients return there after signing in.

Invitations expire after seven days. Resending extends the invitation for the same
person and assignment. A reviewer who already has it open can still accept it.
Changes to participation, including a withdrawal or reinstatement, require a fresh
review of the assignment. The assignment URL is not a bearer credential: the server
checks the signed-in member and current access on every operation. Reviewer invitations
have their own sending allowance, separate from [membership invitations](manage-team.md#invite-and-join).
Within the organization, a recipient can be invited once per minute. Across
recipients, the limit is 20 assignment invitations per hour and 100 per day.
The manager may see a pending status while Merit
[tries to deliver the invitation](../guides/emails.md#ownership-and-delivery).
If all attempts fail, the assignment remains visible and the manager can resend.
Merit stops trying when the invitation is withdrawn, accepted, or expired.
Sender acceptance does not establish inbox delivery.

## Read, draft, and submit

The application material and criteria are pinned to the request's original versions.
Changed application versions and different criteria content are flagged using the
shared [review freshness policy](review-applications.md#review-basis-and-freshness-policy),
while the reviewer can read the assigned evidence. Managers can still see changes
when reviewer access pauses or ends. A later criteria version with matching
content does not raise a content-change warning. The manager decides whether to
request a follow-up. A reviewer sees their invited, in-progress, and submitted assignments in the
workspace’s **My work**, with status and response date. Reviewers with no assignments
see an explanation of where future work will appear. They can return through the
invitation link or a workspace-scoped personal shortcut beneath My work. [Navigation pins](review-and-decide.md#find-and-return-to-work) follow
the assignment’s existing access rules. All members use the same workspace shell and switcher. Program managers can review
assignments in My work without changing persona; operators keep Administration.

Drafts autosave on the server and can be resumed on another device. Save status
shows when writing has not reached the server. Managers cannot read draft content.
If two devices edit the same revision, autosave pauses. **Save my draft** saves
the local writing against the latest revision. **Use saved draft** loads the server copy. Unconfirmed saves retain the same
command identity when retried; navigation warns about unsaved changes.

Submission requires an overall funding position and reasoning. **Fund** and
**Fund with conditions** also require a positive proposed amount; explain any
conditions in the reasoning. **Defer** and **Decline** need no allocation.
Criterion notes are optional. Submission saves the authenticated author, original
basis, and content atomically and completes the request.

Managers cannot edit authenticated reviewer submissions or fulfil their assignment
on the reviewer's behalf. The author can submit an amendment with an explanation;
earlier submitted versions and attribution remain available. Completed work and its
evidence remain readable until access is explicitly ended.

Merit emails the requesting manager about submissions and amendments while they
have permission to work on grants in the workspace. Merit checks that permission
when queuing a notice and before each delivery attempt, including retries.
It skips the email if the requesting manager has lost access. Merit queues
at most one submission email per assignment per minute and at most 100 per hour
and 500 per day across the workspace. Invitations have a separate allowance.
When a limit is reached, Merit skips that email entirely. Managers with access can
read every submitted version in the application. A manager can retry a failed notice from
the assignment once automatic attempts have finished.
A resend or manual notification retry runs under the program manager who requested it.
Each delivery attempt checks that manager’s current workspace authority.

## Handle conflicts and access changes

A reviewer may withdraw before submission. A possible conflict can be reported
before acceptance, while drafting, or after submission. Reporting pauses access and
flags the assignment; any submitted assessment remains recorded. A manager must
explain why the conflict is cleared, and the reviewer must explicitly accept again.

**End access** immediately prevents subsequent reads of evidence, saves, and
submissions. It preserves the private draft and submitted history. **Reinstate
assignment** restores the same person and basis, including the saved draft; an
unresolved conflict stays paused. A withdrawn assignment stays declined; create a
new request if the person later agrees to review. An archived contact must be restored
before their assignment can resume.

When a manager withdraws the application, a reviewer who has submitted keeps reading
the material and every submitted version, but the assignment offers no amendment or
conflict report and says the application was withdrawn. Writing that had not reached
the server stays on screen to copy. Each save and submission is still checked when it
commits, so a form left open is refused too.

Disabled accounts cannot access assignments. Removing membership or losing the
reviewer/program-manager role ends assignments too. After qualifying membership
is restored, a program manager must explicitly **Reinstate assignment** to resume
access; rejoining alone does not restore it. Reinstating is refused while the reviewer's
account is disabled or their membership does not allow assessing grants.
Revocation and submission serialize so a write cannot commit under revoked authority.
Private drafts remain with the application, with no time-based deletion policy.

Invitation, lifecycle, conflict-resolution, submission, and amendment events keep
actor and interface attribution. Only invitations and submissions/amendments send
email. Other status changes are visible in the application. Automatic reminders,
chat, shared discussion, and committee publication are outside
this implementation.

The [MCP guide](../guides/mcp.md#participate-in-and-manage-reviews) explains reviewer
and manager tools, dedicated scopes, and revision recovery.

The [reviewer screen guide](../../capabilities/reviews/web/src/views/reviewer/README.md)
shows how writing, amendments, and recovery appear to the reviewer.

[Grantmaking workflows](review-and-decide.md)
