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
  vi.mocked(readFundingRounds).mockReset().mockResolvedValue({ status: "not_found" });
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
      return error;
    }
    throw error;
  }
  return undefined;
};

const grantListings = [
  ["activity", activityRoute],
  ["applications", applicationsRoute],
  ["rounds", roundsRoute],
] as const;

describe("grant listing redirects", () => {
  it.each(grantListings)("sends a reviewer opening %s to My work", async (_, route) => {
    const redirect = await loaderRedirect(route.options.loader);

    expect(redirect?.options).toMatchObject({
      to: "/app/$workspaceSlug/work",
      params: { workspaceSlug: "alder" },
      replace: true,
    });
    expect(redirect?.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it.each(grantListings)(
    "sends a team administrator opening %s to Members & access",
    async (_, route) => {
      vi.mocked(readWorkspace).mockResolvedValue({
        status: "ok",
        workspace: {
          ...reviewerWorkspace,
          role: "member",
          administration: "administrator",
          canViewTeam: true,
          canAssessGrants: false,
        },
      });

      const redirect = await loaderRedirect(route.options.loader);

      expect(redirect?.options).toMatchObject({
        to: "/app/$workspaceSlug/settings/members",
        params: { workspaceSlug: "alder" },
        replace: true,
      });
    },
  );
});
