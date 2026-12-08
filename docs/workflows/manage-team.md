# Manage an organization’s team

Team manages organization membership, administrative responsibility, and
grant-work roles. Program managers have access to the organization's grant work;
reviewers can assess only their assigned applications. Team grants workspace
membership; individual assignments belong to the
[reviewer workflow](participate-in-review.md).

The [Contacts workflow](manage-contacts.md) manages people involved in
applications and reviews. Naming a contact does not create membership or grant
access; Team retains those responsibilities.

The [Team design guidance](../../interfaces/product/src/features/team/team-design.mdx)
curates the accepted screen composition and live Storybook examples.

## Understand responsibilities

Team requests report a workspace as missing when it is outside the caller’s
active memberships or its demo has expired. Members who can access the workspace
receive a permission denial if their role does not allow the requested team action.

Membership has two independent attributes: organization responsibility and grant-work
role. The owner controls administrator appointments and the grant role of the owner
and of every administrator. Administrators manage ordinary membership and
invitations, and may change their own grant role. Program managers can read and
edit current grant work. Ownership and administration do not themselves grant
access to grant information. An administrator can explicitly grant program-manager
access to an ordinary member or to themselves. This is trusted access
administration, not a confidentiality boundary against administrators granting
themselves access.

An owner or administrator can grant or withdraw workspace consent for Merit AI in **Workspace settings**. One setting covers chats and saved AI reviews. The [assistant API](../guides/merit-ai.md#enable-the-model) exposes the same operation.

Every organization has one owner after initial onboarding. The first recipient
explicitly accepts both ownership and program-manager access. The owner cannot be
removed or demoted through Team, and an administrator cannot change the owner's
grant role. Ownership transfer and self-service departure or self-demotion are
not available; contact the Merit operator for ownership changes or recovery.
Administrators cannot remove fellow administrators, change their administrative
responsibility, or change their grant role; the owner can.

Members other than reviewers can see names, emails, and responsibilities in **Workspace settings → Members & access**. Reviewers see this directory only when they independently hold organization administration. Administrators
also manage invitations, with expired invitations and sending problems visible as
work needing attention. After inviting someone, make the result easy to check.
The [team examples](../../interfaces/product/src/features/team/team-view.stories.tsx)
show how members and invitations are presented. Members with grant access start on
funding rounds; administrators without grant access start on Members & access, and
reviewers start on My work. The workspace switcher respects the same
permissions. Names and contact emails are recorded during invitation acceptance;
show missing details as unknown.

## Invite and join

**Invite member** asks for an email and defaults to program-manager access. The
owner and administrators can choose Reviewer for assigned applications only. The
owner can additionally grant administration, with or without grant access. Both
the email and acceptance screen state the responsibilities. An account must verify
the invited email and explicitly accept before membership is created. Inviting an
existing member does not change their access; use **Edit access** instead.

One outstanding invitation is allowed per email and organization. Invitations
expire after seven days. An expired invitation stays in the list until it is revoked
or replaced. **Resend** revokes the previous invitation and creates a new link
in the same operation. **Revoke** asks for confirmation. Sending
failure, unconfirmed sending, expiry, and acceptance are distinct; sender acceptance
does not prove inbox delivery. After the invitation is saved, it shows as unconfirmed
while Merit [retries delivery](../guides/emails.md#ownership-and-delivery) and as
failed only after the last attempt. Merit stops trying when the
invitation is revoked, accepted, or expired. An owner or administrator can also resend an invitation whose sending never started,
subject to the limits below. Each resend starts its own delivery.

To protect recipients and shared email delivery, wait one minute between invitations
to the same email within an organization. Each organization can issue at most 20
invitations in a rolling hour and 100 in a rolling 24 hours, including owner invitations.
Failed sends and revoked invitations still count. A rejected send leaves the existing
link valid and preserves the form; wait for the stated limit to reset before retrying.
Concurrent requests share these limits across servers.

Invitation and access forms follow the shared
[editing pattern](../../foundation/ui/src/patterns/editing/editing.mdx). **Resume invitation** and
**Resume editing access** reopen unfinished work. Repeating the same invitation
submission cannot create another invitation. A resumed access draft remembers the
membership version and invitations the administrator reviewed. If either has changed,
the administrator can review the current details and confirm the retained edits.
If the person leaves and rejoins, editing their new membership starts with its current access.

## Change access and remove members

**Edit access** changes administrative responsibility and grant access separately.
An administrator edits ordinary members and their own grant access. Only the owner
edits the owner or another administrator.
A committee reader keeps that role unless the administrator chooses another; Team
cannot grant committee readership to anyone else. Keeping a draft after their role
changed elsewhere keeps its other changes with the member's current role.
The interface offers only permitted actions; server operations recheck current
membership and authority. If the same membership already has the requested access,
Merit confirms that outcome without recording a second change. A replacement
membership, different access, or changed revocation consequences require the
administrator to review current details before trying again. The dialog refreshes in place. Access edits stay available, and **Confirm access change** applies them against the membership and invitation set shown. A removal or revocation requires a fresh confirmation from the administrator. Successful changes
refresh the directory; a failed refresh preserves the confirmed outcome and offers
a way to recover.

**Remove from organization** explains access loss, preserved work and authorship,
and the fresh invitation required to return. Removing membership or administrative
responsibility also revokes outstanding invitations the person issued. Show the
revocation scope and affected count before confirmation; a change to the underlying
invitation list requires a fresh review before removal or demotion can commit. No action deletes the person’s account or their
memberships in other organizations.

Access ends on subsequent requests, including protected MCP reads. Removing a
reviewer or program-manager membership, or changing its grant-work role to an
ineligible role, also ends its review assignments. After qualifying membership is
restored, a program manager must explicitly **Reinstate assignment** to resume work in an
in-progress round. In an ended round, loss of access is permanent. The assignment’s
recorded status, submitted assessment, and participation history remain available to managers. Historical
recommendations and their author records remain. Funding rounds identify their
responsible manager and show a need for reassignment when that person loses grant
access. Another current program manager can take responsibility from the round.
Merit does not yet provide a complete list of a departing member's outstanding
grant work, so removal asks the administrator to check handover needs with the team.

Each capability that assigns work is responsible for identifying affected work
and supporting reassignment. Access revocation may proceed before handover
finishes; unresolved handover must remain visible to the people responsible.

Membership changes, invitation acceptance/revocation, and their audit events commit
together. Web and MCP grant operations enforce the same access policies. See the
[available capabilities](../../README.md#available-today) for interface coverage.

[Local setup and verification](../guides/organizations.md)
