import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { Identity } from "@merit/identity";
import type { OrganizationService, Workspace } from "@merit/organizations/api";

import { loadOrganization, loadOrganizations } from "./organizations.server";

const alder = {
  id: "alder",
  name: "Alder",
  slug: "alder",
  hasOwner: false,
  owner: null,
  invitation: null,
};
const workspace: Workspace = {
  ...alder,
  kind: "standard",
  demoExpiresAt: null,
  role: "program_manager",
  administration: "owner",
  canWorkOnGrants: true,
  canViewTeam: true,
  canAssessGrants: true,
};

const actor = { userId: "operator" };

const context = () => ({
  currentIdentity: vi.fn(async (): Promise<Identity> => ({ status: "authenticated", actor })),
  organizations: {
    list: vi.fn<OrganizationService["list"]>(),
    read: vi.fn<OrganizationService["read"]>(),
    workspaces: vi.fn<OrganizationService["workspaces"]>(),
  },
});

afterEach(() => vi.restoreAllMocks());

describe("organization request adapters", () => {
  it("does not call the capability for a signed-out request", async () => {
    const services = context();
    services.currentIdentity.mockResolvedValue({ status: "signed_out" });

    expect(await loadOrganizations(services)).toEqual({
      status: "signed_out",
    });
    expect(services.organizations.list).not.toHaveBeenCalled();
  });

  it("resolves one actor for both detail and workspace discovery", async () => {
    const services = context();
    services.currentIdentity
      .mockResolvedValueOnce({ status: "authenticated", actor })
      .mockResolvedValue({ status: "signed_out" });
    services.organizations.read.mockImplementation(async (person, { organizationId }) =>
      person.userId === actor.userId && organizationId === alder.id
        ? { status: "ok", value: alder }
        : { status: "forbidden" },
    );
    services.organizations.workspaces.mockImplementation(async (person) => ({
      status: "ok",
      value: person.userId === actor.userId ? [workspace] : [],
    }));

    expect(await loadOrganization(services, { organizationId: "alder" })).toEqual({
      status: "ok",
      value: { ...alder, canOpenWorkspace: true },
    });
  });

  it("does not offer the workspace to an operator who is not a member of it", async () => {
    const services = context();
    services.organizations.read.mockResolvedValue({ status: "ok", value: alder });
    services.organizations.workspaces.mockResolvedValue({
      status: "ok",
      value: [{ ...workspace, id: "birch" }],
    });

    expect(await loadOrganization(services, { organizationId: "alder" })).toEqual({
      status: "ok",
      value: { ...alder, canOpenWorkspace: false },
    });
  });

  it("keeps organization details available if workspace discovery fails", async () => {
    const services = context();
    services.organizations.read.mockResolvedValue({ status: "ok", value: alder });
    services.organizations.workspaces.mockRejectedValue(new Error("private database information"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await loadOrganization(services, { organizationId: "alder" })).toEqual({
      status: "ok",
      value: { ...alder, canOpenWorkspace: false },
    });
    expect(log).toHaveBeenCalled();
    expect(inspect(log.mock.calls, { depth: null })).not.toContain("private database information");
  });

  it("returns a safe unavailable response when the capability throws", async () => {
    const services = context();
    services.organizations.list.mockRejectedValue(new Error("private database information"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await loadOrganizations(services)).toEqual({
      status: "unavailable",
    });
    expect(log).toHaveBeenCalled();
    expect(inspect(log.mock.calls, { depth: null })).not.toContain("private database information");
  });
});
