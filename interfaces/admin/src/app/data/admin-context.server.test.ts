import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { Identity } from "@merit/identity";
import type {
  OperatorOrganizationService,
  Workspace,
  WorkspaceDiscoveryService,
} from "@merit/organizations/api";

import { loadAdminContext } from "./admin-context.server";

const actor = { userId: "operator" };

const context = () => ({
  currentIdentity: vi.fn(async (): Promise<Identity> => ({ status: "authenticated", actor })),
  operatorOrganizations: {
    canAdminister: vi.fn<OperatorOrganizationService["canAdminister"]>(),
  },
  workspaceDiscovery: {
    workspaces: vi.fn<WorkspaceDiscoveryService["workspaces"]>(),
  },
});

afterEach(() => vi.restoreAllMocks());

const workspace = { id: "org-1", slug: "alder" } as Workspace;

describe("administration context", () => {
  it.each([false, true])(
    "discovers workspaces and operator navigation (%s) for the signed-in person",
    async (canAdminister) => {
      const services = context();
      services.operatorOrganizations.canAdminister.mockImplementation(
        async (person) => person.userId === actor.userId && canAdminister,
      );
      services.workspaceDiscovery.workspaces.mockResolvedValue({
        status: "ok",
        value: [workspace],
      });

      expect(await loadAdminContext(services)).toEqual({
        status: "ok",
        workspaces: [workspace],
        canAdminister,
        draftScope: "operator",
      });
      expect(services.workspaceDiscovery.workspaces).toHaveBeenCalledWith(actor);
    },
  );

  it("does not consult operator access or workspaces for a signed-out request", async () => {
    const services = context();
    services.currentIdentity.mockResolvedValue({ status: "signed_out" });

    expect(await loadAdminContext(services)).toEqual({
      status: "signed_out",
    });
    expect(services.operatorOrganizations.canAdminister).not.toHaveBeenCalled();
    expect(services.workspaceDiscovery.workspaces).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "retains verified operator status when workspace discovery fails (%s)",
    async (canAdminister) => {
      const services = context();
      services.operatorOrganizations.canAdminister.mockImplementation(
        async (person) => person.userId === actor.userId && canAdminister,
      );
      services.workspaceDiscovery.workspaces.mockRejectedValue(
        new Error("private database information"),
      );
      const log = vi.spyOn(console, "error").mockImplementation(() => {});

      expect(await loadAdminContext(services)).toEqual({
        status: "ok",
        workspaces: [],
        canAdminister,
        draftScope: "operator",
      });
      expect(log).toHaveBeenCalled();
      expect(inspect(log.mock.calls, { depth: null })).not.toContain(
        "private database information",
      );
    },
  );

  it("does not infer operator access when identity resolution fails", async () => {
    const services = context();
    services.currentIdentity.mockRejectedValue(new Error("private identity information"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await loadAdminContext(services)).toEqual({
      status: "unavailable",
    });
    expect(services.operatorOrganizations.canAdminister).not.toHaveBeenCalled();
    expect(services.workspaceDiscovery.workspaces).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
    expect(inspect(log.mock.calls, { depth: null })).not.toContain("private identity information");
  });
});
