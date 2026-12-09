import {
  createFileRoute,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";

import { defaultLocale } from "@merit/i18n";
import { createQueryClient } from "@merit/query";

import { workspaceHomeLocation } from "../../../../links";
import { Route as workspaceRoute } from "../route";
import { Route as assignmentRoute } from "./$assignmentId";

it("sets no-store and no-referrer on review assignment matches", async () => {
  const root = createRootRoute({
    context: () => ({
      locale: defaultLocale,
      queryClient: createQueryClient(),
      requestAccess: vi.fn(),
      workspaceHomeLocation,
    }),
  });
  const product = createRoute({ getParentRoute: () => root, id: "_product" });
  const workspaceOptions = {
    getParentRoute: () => product,
    path: "/app/$workspaceSlug",
    headers: workspaceRoute.options.headers,
  };
  const workspace = createFileRoute("/_product/app/$workspaceSlug")(workspaceOptions);
  const assignmentOptions = {
    getParentRoute: () => workspace,
    path: "/work/$assignmentId",
    headers: assignmentRoute.options.headers,
  };
  const assignment = createFileRoute("/_product/app/$workspaceSlug/work/$assignmentId")(
    assignmentOptions,
  );
  const router = createRouter({
    isServer: true,
    routeTree: root.addChildren([product.addChildren([workspace.addChildren([assignment])])]),
    history: createMemoryHistory({
      initialEntries: ["/app/alder/work/00000000-0000-4000-a000-000000000001"],
    }),
  });

  await router.load();

  const matches = router.state.matches;
  expect(matches.find(({ routeId }) => routeId === workspace.id)?.headers).toMatchObject({
    "Cache-Control": "private, no-store",
  });
  expect(matches.find(({ routeId }) => routeId === assignment.id)?.headers).toMatchObject({
    "Referrer-Policy": "no-referrer",
  });
});
