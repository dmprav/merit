import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { memberActions, permits } from "@merit/access";
import { FormDialog } from "@merit/forms";
import { revokesReviewAccess } from "@merit/organizations/domain";
import { Button } from "@merit/ui/button";
import { ConfirmationDialog } from "@merit/ui/confirmation-dialog";
import { DialogContent } from "@merit/ui/dialog";
import { EditorLoading } from "@merit/ui/editor-loading";
import { Notice } from "@merit/ui/notice";

import type { Team, Member, Invitation } from "../contracts/team";
import type { useTeam } from "../controllers/team";
import { InviteForm, EditForm } from "./team-editors";

export type TeamDialog =
  | { kind: "invite" }
  | { kind: "edit"; member: Member }
  | { kind: "remove"; member: Member }
  | { kind: "revoke"; invitation: Invitation }
  | null;

export type TeamWorkflow = ReturnType<typeof useTeam>;

/** A refreshed confirmation can act only on the person or invitation originally opened. */
const currentTeamDialog = (dialog: TeamDialog, team: Team): TeamDialog => {
  if (!dialog) {
    return null;
  }
  if (dialog.kind === "edit" || dialog.kind === "remove") {
    const member = team.members.find((item) => item.membershipId === dialog.member.membershipId);
    if (
      !member ||
      !memberActions(team.subject, member)[dialog.kind === "edit" ? "canEdit" : "canRemove"]
    ) {
      return null;
    }
    return { ...dialog, member };
  }
  if (!permits(team.subject, "manage_members", team.subject)) {
    return null;
  }
  if (dialog.kind === "invite") {
    return dialog;
  }
  const invitation = team.invitations.find((item) => item.id === dialog.invitation.id);
  return invitation &&
    permits(team.subject, "manage_invitation", {
      organizationId: team.organization.id,
      administration: invitation.administration,
    })
    ? { ...dialog, invitation }
    : null;
};

export const TeamDialogs = ({
  dialog,
  team,
  workflow,
  onClose,
}: {
  dialog: TeamDialog;
  team: Team;
  workflow: TeamWorkflow;
  onClose: () => void;
}) => {
  const { t } = useTranslation("team");
  const current = currentTeamDialog(dialog, team);
  const readFailed = workflow.stale && workflow.refreshError === "read";
  if (dialog && (!current || readFailed)) {
    return (
      <FormDialog
        title={t("teamChangedTitle")}
        trigger={null}
        isOpen
        onOpenChange={(open) => !open && onClose()}
      >
        <DialogContent>
          {readFailed ? (
            <Notice
              tone="warning"
              actions={
                <Button variant="quiet" onPress={() => void workflow.refresh()}>
                  {t("refresh")}
                </Button>
              }
            >
              {t("refreshFailedWhileStale")}
            </Notice>
          ) : (
            <p>
              {t(
                workflow.error === "already_joined" || workflow.error === "revoked"
                  ? `errors.${workflow.error}`
                  : "actionUnavailable",
              )}
            </p>
          )}
        </DialogContent>
      </FormDialog>
    );
  }
  return (
    <>
      <TeamEditorDialog
        dialog={current}
        editors={workflow.editors}
        busy={workflow.busy}
        onClose={onClose}
      />
      <TeamConfirmationDialog
        dialog={current}
        organizationName={team.organization.name}
        invitations={team.invitations}
        workflow={workflow}
        onClose={onClose}
      />
    </>
  );
};

const TeamEditorDialog = ({
  dialog,
  editors,
  busy,
  onClose,
}: {
  dialog: TeamDialog;
  editors: TeamWorkflow["editors"];
  busy: boolean;
  onClose: () => void;
}) => {
  const { t } = useTranslation("team");
  const title =
    dialog?.kind === "edit"
      ? t("editPerson", {
          person: dialog.member.name || dialog.member.email || t("unknownName"),
        })
      : t("invite");

  return (
    <FormDialog
      title={title}
      trigger={null}
      isOpen={dialog?.kind === "invite" || dialog?.kind === "edit"}
      onOpenChange={(isOpen) => {
        if (!isOpen && !busy) {
          onClose();
        }
      }}
      isDismissDisabled={busy}
    >
      {(dialog?.kind === "invite" && (!editors.invitationReady || !editors.invitation)) ||
      (dialog?.kind === "edit" && !editors.memberReady) ? (
        <DialogContent label={title}>
          <EditorLoading />
        </DialogContent>
      ) : (
        <>
          {dialog?.kind === "invite" && editors.invitation && (
            <InviteForm {...editors.invitation} />
          )}
          {dialog?.kind === "edit" && <EditForm {...editors.memberEditor(dialog.member)} />}
        </>
      )}
    </FormDialog>
  );
};

const TeamConfirmationDialog = ({
  dialog,
  organizationName,
  invitations,
  workflow,
  onClose,
}: {
  dialog: TeamDialog;
  organizationName: string;
  invitations: Invitation[];
  workflow: Pick<TeamWorkflow, "busy" | "error" | "remove" | "revoke">;
  onClose: () => void;
}) => {
  const { t } = useTranslation("team");
  if (dialog?.kind !== "remove" && dialog?.kind !== "revoke") {
    return null;
  }

  const removing = dialog.kind === "remove";
  const endsReviews = removing && revokesReviewAccess(dialog.member.role, null);
  const title = removing
    ? t("removePerson", {
        person: dialog.member.name || dialog.member.email || t("unknownName"),
        organization: organizationName,
      })
    : t("revokeTitle");

  const failureMessage = removing ? "removalFailed" : "revocationFailed";
  const error =
    workflow.error &&
    t(workflow.error === "unavailable" ? failureMessage : `errors.${workflow.error}`);

  const description = removing
    ? memberRemovalDescription(dialog.member, invitations, t)
    : t("revokeHelp", { email: dialog.invitation.email });

  return (
    <ConfirmationDialog
      title={title}
      description={description}
      cancelLabel={t("cancel")}
      confirmLabel={t(removing ? "remove" : "revoke")}
      pendingLabel={t(removing ? "removing" : "revoking")}
      intent="destructive"
      isOpen
      isPending={workflow.busy}
      error={error}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
      onConfirm={() =>
        removing ? workflow.remove(dialog.member) : workflow.revoke(dialog.invitation)
      }
    >
      {removing && (
        <>
          <p>{t(endsReviews ? "retainedReviewWorkDescription" : "retainedWorkDescription")}</p>
          <p>{t("handoverDescription")}</p>
        </>
      )}
    </ConfirmationDialog>
  );
};

const memberRemovalDescription = (
  member: Member,
  invitations: Invitation[],
  t: TFunction<"team">,
) => {
  const count = invitations.filter((invitation) => invitation.invitedBy === member.userId).length;
  const access = t(count ? "removeAccessWithInvitations" : "removeAccess", { count });
  return revokesReviewAccess(member.role, null)
    ? `${access} ${t("removalEndsReviewAssignments")}`
    : access;
};
