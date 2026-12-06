import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { permits } from "@merit/access";
import { Button } from "@merit/ui/button";
import { Icon } from "@merit/ui/icon";
import { Stack } from "@merit/ui/layout";
import { Notice } from "@merit/ui/notice";
import { PageHeader } from "@merit/ui/page-header";
import { Section, Sections } from "@merit/ui/sections";
import { showToast, useToastWhile } from "@merit/ui/toast";

import type { TeamData, TeamSection } from "../contracts/team";
import { useTeam } from "../controllers/team";
import { type TeamDialog, TeamDialogs, type TeamWorkflow } from "./team-dialogs";
import { TeamDirectories } from "./team-directories";

type TeamViewProps = {
  data: TeamData;
  draftScope?: string;
  /** Workspace settings shown first under the page title, such as Merit AI. */
  settings?: ReactNode;
};

export const TeamView = ({ data, draftScope, settings }: TeamViewProps) => {
  const { t } = useTranslation("team");
  const team = data.team;
  const hasSettings = settings != null && typeof settings !== "boolean";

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

  const directoryContent = (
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
    </Stack>
  );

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
      {hasSettings ? (
        <Sections>
          {settings}
          <Section title={t("directoryTitle")}>{directoryContent}</Section>
        </Sections>
      ) : (
        directoryContent
      )}
      <TeamDialogs dialog={dialog} team={team} workflow={workflow} onClose={close} />
    </DraftRecovery>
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
