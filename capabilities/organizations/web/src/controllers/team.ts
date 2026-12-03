import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useWorkflowRefresh } from "@merit/query/refresh";

import type { TeamData, TeamSection, MutationResult, Member, Invitation } from "../contracts/team";
import { useTeamEditors, memberRequest } from "./editors";

export const useTeam = ({
  data,
  draftScope,
  onClose,
  onCommitted,
}: {
  data: TeamData;
  draftScope?: string;
  onClose: () => void;
  /** Receives the committed outcome's confirmation and the section that shows it, if it moved. */
  onCommitted: (message: string, nextSection?: TeamSection) => void;
}) => {
  const { t } = useTranslation("team");
  const { act, ...mutations } = useTeamMutations(data, onCommitted);

  const editors = useTeamEditors({
    team: data.team,
    draftScope,
    onClose,
    onInvite: (input) => act(() => data.invite(input), t("invitationSaved"), "invitations"),
    onChangeMember: (input) =>
      act(
        () => data.changeMember(input),
        (value) =>
          value && typeof value === "object" && "unchanged" in value && value.unchanged === true
            ? t("memberUnchanged")
            : t("memberSaved"),
      ),
  });

  return {
    editors,
    ...mutations,
    remove: (member: Member) =>
      act(() => data.removeMember(memberRequest(data.team, member)), t("memberRemoved"), "members"),
    resend: (invitation: Invitation) =>
      act(
        () =>
          data.resend({ workspaceSlug: data.team.organization.slug, invitationId: invitation.id }),
        t("invitationSaved"),
      ),
    revoke: (invitation: Invitation) =>
      act(
        () =>
          data.revoke({ workspaceSlug: data.team.organization.slug, invitationId: invitation.id }),
        t("invitationRevoked"),
        "invitations",
      ),
  };
};

const useTeamMutations = (
  data: TeamData,
  onCommitted: (message: string, nextSection?: TeamSection) => void,
) => {
  const { t } = useTranslation("team");
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<Exclude<MutationResult, { status: "ok" }>["status"] | null>(
    null,
  );
  const [stale, setStale] = useState(false);
  const { refresh, refreshError } = useWorkflowRefresh(async (context) => {
    await (context === "saved" ? data.refreshAfterSave() : data.refresh());
    setStale(false);
  });

  const act = async (
    operation: () => Promise<MutationResult>,
    message: string | ((value: unknown) => string),
    nextSection?: TeamSection,
  ) => {
    if (stale || inFlight.current) {
      return t("errors.unavailable");
    }

    inFlight.current = true;
    setPending(true);
    setError(null);
    let problem: string | null = null;
    try {
      const result = await operation();
      if (result.status !== "ok") {
        setError(result.status);
        if (
          ["conflict", "forbidden", "not_found", "already_joined", "revoked"].includes(
            result.status,
          )
        ) {
          setStale(true);
          await refresh("read");
        }
        problem = t(`errors.${result.status}`);
      } else {
        onCommitted(typeof message === "string" ? message : message(result.value), nextSection);
        await refresh("saved");
      }
    } catch {
      setError("unavailable");
      problem = t("errors.unavailable");
    }

    inFlight.current = false;
    setPending(false);
    return problem;
  };

  return {
    act,
    error,
    refreshError,
    stale,
    busy: pending || data.fetching,
    clearError: () => setError(null),
    refresh: () => refresh(refreshError ?? "read"),
  };
};
