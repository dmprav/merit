import "@merit/test-support/ui/start-request-cookies";
import { createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { defaultLocale } from "@merit/i18n";
import type { Workspace } from "@merit/organizations/api";
import { createQueryClient } from "@merit/query";

import { productRoute } from "../../../../../tests/product-route";
import { Route } from "../../../../routes/app/$workspaceSlug/applications/index";
import { Route as workspaceRoute } from "../../../../routes/app/$workspaceSlug/route";
import { readWorkspaces } from "../../../workspace/data/server/organization.functions";
import { readWorkspace } from "../../../workspace/data/server/workspace.functions";
import {
  readFundingRounds,
  readWorkspaceApplications,
} from "../../data/server/funding-round.functions";

vi.mock("../../data/server/funding-round.functions", () => ({
  readFundingApplicationPage: vi.fn(),
  readFundingRounds: vi.fn(),
  readWorkspaceApplications: vi.fn(),
}));
vi.mock("../../../workspace/data/server/organization.functions", () => ({
  readWorkspaces: vi.fn(),
}));
vi.mock("../../../workspace/data/server/workspace.functions", () => ({
  readWorkspace: vi.fn(),
}));

const workspace: Workspace = {
  id: "alder",
  name: "Alder Foundation",
  slug: "alder",
  kind: "standard",
  demoExpiresAt: null,
  role: "program_manager",
  administration: "owner",
  canWorkOnGrants: true,
  canViewTeam: true,
  canAssessGrants: true,
};
const roundId = "k7m2p9x4n6rt";

beforeEach(() => {
  vi.mocked(readWorkspace).mockReset().mockResolvedValue({ status: "ok", workspace });
  vi.mocked(readWorkspaces)
    .mockReset()
    .mockResolvedValue({
      status: "ok",
      value: [workspace],
      draftScope: "test-account",
      canAdminister: false,
    });
  vi.mocked(readWorkspaceApplications).mockReset().mockResolvedValue({
    status: "ok",
    applications: [],
    total: 0,
    matching: 0,
    offset: 0,
  });
  vi.mocked(readFundingRounds).mockReset().mockResolvedValue({ status: "ok", rounds: [] });
});

it("loads the round and sorting the URL asks for before the page renders", async () => {
  const root = createRootRoute();
  const product = productRoute(root);
  workspaceRoute.update({
    getParentRoute: () => product,
    path: "/app/$workspaceSlug",
  } as Parameters<typeof workspaceRoute.update>[0]);
  Route.update({
    getParentRoute: () => workspaceRoute,
    path: "/applications/",
  } as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    context: { queryClient: createQueryClient(), locale: defaultLocale },
    routeTree: root.addChildren([product.addChildren([workspaceRoute.addChildren([Route])])]),
    history: createMemoryHistory({
      initialEntries: [
        `/app/alder/applications/?round=${roundId}&sort=application&direction=descending`,
      ],
    }),
  });

  await router.load();

  // The page asks for this list; the server-rendered and hydrating page shows only loaded data.
  expect(vi.mocked(readWorkspaceApplications).mock.calls.map(([{ data }]) => data)).toContainEqual(
    expect.objectContaining({ roundId, sort: "application", direction: "descending" }),
  );
});
