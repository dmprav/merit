import "@merit/test-support/ui/start-request-cookies";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { defaultLocale } from "@merit/i18n";
import { workspaceSlugSchema } from "@merit/organizations/api";
import { createQueryClient } from "@merit/query";

import { productRoute } from "../../tests/product-route";
import { WebMessagesProvider } from "../app/messages";
import { readWorkspaces } from "../features/workspace/data/server/organization.functions";
import { readWorkspace } from "../features/workspace/data/server/workspace.functions";
import { Route as workspaceRoute } from "../routes/app/$workspaceSlug/route";

vi.mock("../features/workspace/data/server/organization.functions", () => ({
  readWorkspaces: vi.fn(),
}));
vi.mock("../features/workspace/data/server/workspace.functions", () => ({
  readWorkspace: vi.fn(),
}));

beforeEach(() => {
  vi.stubEnv("MERIT_LOCAL_WORKSPACE", "true");
  vi.mocked(readWorkspaces).mockResolvedValue({
    status: "ok",
    value: [],
    draftScope: "test-account",
    canAdminister: false,
  });
  // Mirrors the server function: its validator rejects the slug before the handler can answer.
  vi.mocked(readWorkspace).mockImplementation(async (request) => {
    workspaceSlugSchema.optional().parse(request?.data);
    return { status: "workspace_not_found" };
  });
});
afterEach(() => vi.unstubAllEnvs());

it.each(["/app/Alder/rounds", "/app/alder_/rounds", "/app/alder-/rounds"])(
  "presents %s as a workspace that is not available, not as a retryable failure",
  async (path) => {
    const root = createRootRoute({ component: Outlet });
    const product = productRoute(root);
    workspaceRoute.update({
      getParentRoute: () => product,
      path: "/app/$workspaceSlug",
    } as Parameters<typeof workspaceRoute.update>[0]);
    const rounds = createRoute({
      getParentRoute: () => workspaceRoute,
      path: "rounds",
      component: () => null,
    });
    const queryClient = createQueryClient();
    const router = createRouter({
      context: { queryClient, locale: defaultLocale },
      routeTree: root.addChildren([product.addChildren([workspaceRoute.addChildren([rounds])])]),
      history: createMemoryHistory({ initialEntries: [path] }),
      defaultPendingMinMs: 0,
    });
    await router.load();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
      { wrapper: WebMessagesProvider },
    );

    expect(await screen.findByRole("heading", { name: "Workspace not available" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  },
);
