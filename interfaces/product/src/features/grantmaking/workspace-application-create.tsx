import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { CreateAction } from "@merit/grantmaking-web/creation";

import { RoutedLink } from "../../shared/routed-link";
import type { ApplicationsSearch } from "./contracts/applications-location";
import { workspaceCreationData } from "./data/creation/workspace-data";

export const WorkspaceApplicationCreate = ({
  workspaceSlug,
  rounds,
  workspaceKind,
  search,
}: {
  workspaceSlug: string;
  workspaceKind?: "demo" | "standard";
  rounds: readonly { id: string; title: string }[];
  search: ApplicationsSearch;
}) => {
  const { t } = useTranslation("fundingRounds");
  const client = useQueryClient();
  const navigate = useNavigate();
  const returnSearch = { ...search, from: "applications" as const };
  if (!rounds.length) {
    return (
      <div>
        <p>{t("overview.createRoundFirst")}</p>
        <RoutedLink to="/app/$workspaceSlug/rounds" params={{ workspaceSlug }}>
          {t("overview.roundsLink")}
        </RoutedLink>
      </div>
    );
  }
  // A filter round that is not in the list cannot be chosen, and one round needs no choosing.
  const filtered = rounds.find((round) => round.id === search.round);
  const defaultRound = filtered ?? (rounds.length === 1 ? rounds[0] : undefined);

  return (
    <CreateAction
      data={workspaceCreationData(
        client,
        {
          kind: "workspaceApplication",
          workspaceSlug,
          rounds,
          defaultRoundId: defaultRound?.id ?? null,
        },
        (location) => navigate({ ...location, search: returnSearch }),
        workspaceKind,
      )}
    />
  );
};
