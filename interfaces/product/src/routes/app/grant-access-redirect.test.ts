import { isRedirect } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Workspace } from "@merit/organizations/api";
import { createQueryClient } from "@merit/query";

import { readFundingRounds } from "../../features/grantmaking/data/server/funding-round.functions";
import { readWorkspace } from "../../features/workspace/data/server/workspace.functions";
import { Route as activityRoute } from "./$workspaceSlug/activity";
import { Route as applicationsRoute } from "./$workspaceSlug/applications/index";
import { Route as roundsRoute } from "./$workspaceSlug/rounds/index";

vi.mock("../../features/workspace/data/server/workspace.functions", () => ({
  readWorkspace: vi.fn(),
}));
vi.mock("../../features/grantmaking/data/server/funding-round.functions", () => ({
  readFundingRounds: vi.fn(),
}));

// A reviewer can neither work on grants nor read the team (capabilities/access policies).
const reviewerWorkspace: Workspace = {
  id: "alder",
  name: "Alder Foundation",
  slug: "alder",
  kind: "standard",
  demoExpiresAt: null,
  role: "reviewer",
  administration: "none",
  canWorkOnGrants: false,
  canViewTeam: false,
  canAssessGrants: true,
};

beforeEach(() => {
  vi.mocked(readWorkspace).mockReset().mockResolvedValue({
    status: "ok",
    workspace: reviewerWorkspace,
  });
  vi.mocked(readFundingRounds)
    .mockReset()
    .mockResolvedValue({ status: "forbidden" } as never);
});

const loaderRedirect = async (loader: unknown) => {
  const load = loader as (match: unknown) => Promise<unknown>;
  try {
    await load({
      params: { workspaceSlug: "alder" },
      context: { queryClient: createQueryClient() },
      deps: {},
    });
  } catch (error) {
    if (isRedirect(error)) {
      return error.options;
    }
    throw error;
  }
  return undefined;
};

describe("grant pages opened by a reviewer", () => {
  it.each([
    ["activity", activityRoute],
    ["applications", applicationsRoute],
    ["rounds", roundsRoute],
  ])(
    "sends %s to the reviewer's workspace home, not the team page they cannot read",
    async (_, route) => {
      const redirect = await loaderRedirect(route.options.loader);

      expect(redirect).toMatchObject({
        to: "/app/$workspaceSlug/work",
        params: { workspaceSlug: "alder" },
      });
    },
  );
});
