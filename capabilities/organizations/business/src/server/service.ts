import type {
  AccessRequestService,
  InvitationAcceptanceService,
  OperatorAccessRequestService,
  OperatorOrganizationService,
  TeamService,
  WorkspaceDiscoveryService,
} from "../api/service";
import { createCommands } from "./commands/service";
import type { Dependencies } from "./dependencies";
import { createQueries } from "./queries/service";

export const createOrganizationService = (
  dependencies: Dependencies,
): AccessRequestService &
  OperatorAccessRequestService &
  OperatorOrganizationService &
  InvitationAcceptanceService &
  WorkspaceDiscoveryService &
  TeamService => ({
  ...createCommands(dependencies),
  ...createQueries(dependencies),
});
