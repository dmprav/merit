import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createContext, useContext, type ReactNode } from "react";
import { beforeEach } from "vite-plus/test";

const PageContent = createContext<ReactNode>(null);

const OrganizationPage = () => useContext(PageContent);

const listPath = "/admin/organizations";

const createAdminRouter = () => {
  const root = createRootRoute();
  const list = createRoute({
    getParentRoute: () => root,
    path: listPath,
    component: OrganizationPage,
  });
  const details = createRoute({
    getParentRoute: () => root,
    path: "/admin/organizations/$organizationId",
    component: () => <p>Organization details</p>,
  });
  return createRouter({
    routeTree: root.addChildren([list, details]),
    history: createMemoryHistory({ initialEntries: [listPath] }),
  });
};

export let router: ReturnType<typeof createAdminRouter>;

beforeEach(async () => {
  router = createAdminRouter();
  await router.load();
});

export const AdminTestRouter = ({ children }: { children: ReactNode }) => (
  <PageContent value={children}>
    <RouterProvider router={router} />
  </PageContent>
);
