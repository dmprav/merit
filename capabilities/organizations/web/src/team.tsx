import type { ReactNode } from "react";

import type { Team, TeamTransport } from "./contracts/team";
import { useWorkspaceTeam } from "./data/workspace-data";
import { TeamView } from "./views/team-view";

export const TeamWork = ({
  initial,
  draftScope,
  transport,
  revalidateAccess,
  settings,
}: {
  initial: Team;
  draftScope?: string;
  transport: TeamTransport;
  revalidateAccess: () => Promise<void>;
  /** Workspace settings shown first under the page title, such as Merit AI. */
  settings?: ReactNode;
}) => {
  const data = useWorkspaceTeam(initial, transport, revalidateAccess);
  return <TeamView data={data} draftScope={draftScope} settings={settings} />;
};
