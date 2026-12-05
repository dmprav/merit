import type { Identity } from "@merit/identity";
import type {
  OperatorOrganizationService,
  WorkspaceDiscoveryService,
} from "@merit/organizations/api";

export interface AdminRequestContext {
  currentIdentity: () => Promise<Identity>;
  operatorOrganizations: OperatorOrganizationService;
  workspaceDiscovery: Pick<WorkspaceDiscoveryService, "workspaces">;
}
