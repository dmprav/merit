import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import type { RoundsData } from "@merit/grantmaking-web/contracts/pages";
import { decodeRoundSummary } from "@merit/grantmaking/api";

import { workspaceCreationData } from "./creation/workspace-data";
import { roundsOptions } from "./queries";

export const useWorkspaceRoundsData = (workspaceSlug: string, workspaceName: string) => {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { data: result } = useSuspenseQuery(roundsOptions(workspaceSlug));
  if (result.status !== "ok") {
    return result;
  }

  const data: RoundsData = {
    rounds: result.rounds.map(decodeRoundSummary),
    createRound: workspaceCreationData(
      client,
      {
        kind: "round",
        workspaceSlug,
        workspaceName,
      },
      navigate,
    ),
  };

  return { status: "ok" as const, data };
};
