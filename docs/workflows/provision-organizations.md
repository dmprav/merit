# Provision an organization

A Merit operator creates an empty workspace and invites its first owner.
The owner explicitly joins with a real account. Organization creation is
operator-controlled; operators do not automatically receive workspace membership
or access to grant data.

## Move between administration and workspaces

Navigation identifies the current workspace or **Administration** and offers
destinations the person can access. Administration uses the same operator policy
as its operations; it grants no membership or access to workspace data.

When a destination is inaccessible, explain what could not be opened and provide
a route to accessible work or the public home. A failed record within an accessible
workspace or administration area retains that area's navigation, so the person can
continue working.

## Find work needing attention

The organizations list shows each standard workspace's initial owner status and
invitation recipient. Demo workspaces are not listed, read, or changed here.
Email sending failures and unconfirmed sending remain visible separately from
acceptance, with sending problems leading the row's status.
Pending invitations show their expiry. The selected sort order survives navigation
within administration.

Organization details identify the current owner from the membership record;
missing details remain explicit rather than inferred from an old invitation.
Before an owner joins, show invitation status and the actions needed to continue
onboarding. Opening the workspace requires an eligible membership even for an
operator. A failed edit retains the operator’s input for correction or retry.

## Create the workspace

The operator supplies the organization’s name, a unique workspace address, and
the first owner’s email. The address stays fixed after creation. The operator
can later rename the workspace. Closing the creation or invitation form keeps
its draft across navigation, reloads and restarts in the same browser profile
and operator account. Discarding a draft leaves other unfinished work intact.
Changing accounts clears these drafts.

Creation records the organization and its invitation together. Repeating the
submission cannot create a second workspace or invitation. The operator can
then inspect the new organization and see whether the sender accepted the email
and whether the owner joined. While delivery is pending, the status remains
unconfirmed. The [email delivery guide](../guides/emails.md#ownership-and-delivery)
explains automatic retries and the distinction between sender acceptance and
inbox delivery. If delivery fails, never starts, or cannot be
confirmed, the organization remains available and the operator can resend.

The [creation stories](../../interfaces/admin/src/features/organizations/create-organization.stories.tsx)
and [organization details stories](../../interfaces/admin/src/features/organizations/organization-details.stories.tsx)
show how the operator enters, resumes, and checks this work.

Successful changes receive action-specific feedback. If an invitation change is
saved but its status cannot be refreshed, the existing details stay visible with
a recovery action. Further invitation changes wait until that status is refreshed.

## Join as owner

The recipient opens the invitation, signs in or creates an account through Clerk,
and reviews the organization and responsibility before choosing **Accept invitation**.
Their account must have the invited email verified. An existing Merit user keeps
their identity and other memberships; accepting adds access to this organization.
Disabled users cannot regain access by accepting an invitation.

The first recipient becomes the organization’s owner and receives explicit
program-manager access. The invitation describes both responsibilities; ownership
and grant-work access are independent. There are no configurable permissions during
provisioning. Existing program-manager memberships retain their access. Organization
administrators cannot use the operator administration app unless separately
designated as Merit operators.

Acceptance commits membership and invitation acceptance together. Repeated
acceptance is safe, but does not restore removed access. The new owner
opens the empty workspace. Members with one eligible workspace enter it directly.
People who belong to several workspaces can choose one and later switch. They can
always identify their current workspace. The
[workspace navigation tests](../../interfaces/product/src/app/app-shell.test.tsx)
cover the shell's navigation behavior.

## Recover unfinished onboarding

Owner invitations follow the [membership invitation expiry and sending limits](manage-team.md#invite-and-join).
Resending to the recorded recipient after a failure or expiry issues a new link
and invalidates the previous one. Before acceptance, the operator may replace the recipient or
revoke the invitation. Changing the recipient asks for confirmation with the
previous and new email addresses; revocation explains its effect before commitment.
Revocation leaves the organization visible as needing an owner. Concurrent acceptance and replacement cannot both succeed.

A failed send still counts toward the sending limit. Reaching a limit preserves
the existing invitation and any entered replacement address. The operator can
retry when the limit resets.

After acceptance, the first invitation cannot be replaced or revoked. Further
membership management takes place in [Team](manage-team.md). Creating grant data,
organization deletion, and public self-service organization creation are also
outside this capability.

[Local testing and production setup](../guides/organizations.md)
