import type { TFunction } from "i18next";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { memberActions, permits } from "@merit/access";
import { FormDialog } from "@merit/forms";
import { revokesReviewAccess } from "@merit/organizations/domain";
import { Button } from "@merit/ui/button";
import { ConfirmationDialog } from "@merit/ui/confirmation-dialog";
import { DialogContent } from "@merit/ui/dialog";
import { EditorLoading } from "@merit/ui/editor-loading";
import { Icon } from "@merit/ui/icon";
import { Stack } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { PageHeader } from "@merit/ui/page-header";
import { showToast, useToastWhile } from "@merit/ui/toast";

import type { Team, TeamData, TeamSection, Member, Invitation } from "../contracts/team";
import { useTeam } from "../controllers/team";
import { TeamDirectories } from "./team-directories";
import { InviteForm, EditForm } from "./team-editors";

type TeamDialog =
  | { kind: "invite" }
  | { kind: "edit"; member: Member }
  | { kind: "remove"; member: Member }
  | { kind: "revoke"; invitation: Invitation }
  | null;

type TeamWorkflow = ReturnType<typeof useTeam>;

type TeamViewProps = { data: TeamData; draftScope?: string };

export const TeamView = ({ data, draftScope }: TeamViewProps) => {
  const team = data.team;

  const [dialog, setDialog] = useState<TeamDialog>(null);
  const recoveryButton = useRef<HTMLButtonElement>(null);
  const directory = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<TeamSection>("members");
  const trigger = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const workflow = useTeam({
    data,
    draftScope,
    onClose: () => close(),
    onCommitted: (message, nextSection) => {
      showToast({ tone: "success", message });
      if (nextSection) {
        setSection(nextSection);
        trigger.current = null;
      }
      close();
    },
  });
  const { editors, busy, stale, refresh } = workflow;

  useTeamFocus({ busy, dialog, restoreFocus, trigger, recoveryButton, directory });

  const canManage = permits(team.subject, "manage_members", team.subject);
  const actionsDisabled = busy || stale;

  const close = () => {
    restoreFocus.current = true;
    if (dialog?.kind === "invite") {
      editors.closeInvitation();
    }
    setDialog(null);
    workflow.clearError();
  };

  const open = (next: NonNullable<typeof dialog>, source?: HTMLElement | null) => {
    trigger.current =
      source !== undefined
        ? source
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    workflow.clearError();
    setDialog(next);
  };

  return (
    <DraftRecovery editors={editors}>
      <TeamHeader
        canInvite={canManage}
        resume={editors.invitationChanged}
        isDisabled={actionsDisabled}
        onInvite={() => {
          editors.openInvitation();
          open({ kind: "invite" });
        }}
      />
      <Stack gap={5}>
        <TeamFeedback
          workflow={workflow}
          dialogOpen={dialog !== null}
          recoveryRef={recoveryButton}
          onRefresh={async () => {
            trigger.current = recoveryButton.current;
            restoreFocus.current = true;
            await refresh();
          }}
        />
        <div ref={directory} tabIndex={-1}>
          <TeamDirectories
            team={team}
            hasDraft={editors.hasMemberDraft}
            section={section}
            onSectionChange={setSection}
            isDisabled={actionsDisabled}
            onEdit={(member, source) => open({ kind: "edit", member }, source)}
            onRemove={(member, source) => open({ kind: "remove", member }, source)}
            onResend={(invitation, source) => {
              trigger.current = source;
              restoreFocus.current = true;
              return workflow.resend(invitation);
            }}
            onRevoke={(invitation, source) => open({ kind: "revoke", invitation }, source)}
          />
        </div>
        <TeamDialogs dialog={dialog} team={team} workflow={workflow} onClose={close} />
      </Stack>
    </DraftRecovery>
  );
};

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

const TeamDialogs = ({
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

const TeamHeader = ({
  canInvite,
  resume,
  isDisabled,
  onInvite,
}: {
  canInvite: boolean;
  resume: boolean;
  isDisabled: boolean;
  onInvite: () => void;
}) => {
  const { t } = useTranslation("team");

  return (
    <PageHeader
      title={t("title")}
      actions={
        canInvite && (
          <Button variant="secondary" isDisabled={isDisabled} onPress={onInvite}>
            <Icon name="add" />
            {t(resume ? "resumeInvite" : "invite")}
          </Button>
        )
      }
    />
  );
};

const TeamFeedback = ({
  workflow: { busy, error, refreshError, stale },
  dialogOpen,
  recoveryRef,
  onRefresh,
}: {
  workflow: Pick<TeamWorkflow, "busy" | "error" | "refreshError" | "stale">;
  dialogOpen: boolean;
  recoveryRef: Ref<HTMLButtonElement>;
  onRefresh: () => Promise<void>;
}) => {
  const { t } = useTranslation("team");
  useToastWhile(
    refreshError && !stale
      ? {
          tone: "warning",
          message: t(refreshError === "saved" ? "refreshFailedAfterSave" : "refreshFailed"),
          action: { label: t("refresh"), onPress: () => void onRefresh() },
        }
      : null,
  );

  return (
    <>
      {stale && !dialogOpen && (
        <Notice
          tone="warning"
          role="alert"
          title={t("teamChangedTitle")}
          actions={
            <Button ref={recoveryRef} variant="quiet" isDisabled={busy} onPress={onRefresh}>
              {t("refresh")}
            </Button>
          }
        >
          {t(refreshError ? "refreshFailedWhileStale" : "teamChanged")}
        </Notice>
      )}
      {error && !dialogOpen && !stale && (
        <Notice tone="danger" role="alert">
          {t(`errors.${error}`)}
        </Notice>
      )}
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

const DraftRecovery = ({
  editors,
  children,
}: {
  editors: TeamWorkflow["editors"];
  children: ReactNode;
}) => {
  const { t } = useTranslation("team");
  return (
    <>
      {editors.storageError && (
        <Notice tone="warning">
          {t(editors.storageConflict ? "draftRecoveryConflict" : "draftStorageUnavailable")}
        </Notice>
      )}
      {children}
    </>
  );
};

const useTeamFocus = ({
  busy,
  dialog,
  restoreFocus,
  trigger,
  recoveryButton,
  directory,
}: {
  busy: boolean;
  dialog: TeamDialog;
  restoreFocus: { current: boolean };
  trigger: { current: HTMLElement | null };
  recoveryButton: { current: HTMLButtonElement | null };
  directory: { current: HTMLDivElement | null };
}) => {
  // Directory and recovery updates can remove the return target without changing busy or dialog state.
  useEffect(() => {
    if (busy || dialog || !restoreFocus.current) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      restoreFocus.current = false;
      // A quick retry may already have reopened the menu; do not move focus out of it.
      if (
        trigger.current?.isConnected &&
        trigger.current.getAttribute("aria-expanded") === "true"
      ) {
        return;
      }

      (trigger.current?.isConnected && !trigger.current.matches(":disabled")
        ? trigger.current
        : (recoveryButton.current ??
          directory.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
          directory.current)
      )?.focus();
    });

    return () => cancelAnimationFrame(frame);
  });
};
