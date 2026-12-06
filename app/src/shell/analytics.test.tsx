import {
  createRootRoute,
  createRoute,
  createRouter,
  createMemoryHistory,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { sanitizeAnalyticsPath, useAnalytics } from "@merit/analytics";
import { createPostHogAnalytics } from "@merit/analytics/posthog";
import { describeHttpRoute } from "@merit/telemetry/routes";

import type { FileRouteTypes } from "../routeTree.gen";
import { createShellAnalytics, ShellAnalyticsProvider } from "./analytics";

vi.mock("@merit/analytics/posthog", () => ({
  createPostHogAnalytics: vi.fn(),
}));

const Probe = () => {
  const analytics = useAnalytics();
  return (
    <button type="button" onClick={() => analytics.track("demo_reset")}>
      Track
    </button>
  );
};

beforeEach(() => {
  vi.mocked(createPostHogAnalytics).mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

it("wires Vite PostHog environment variables into the shell client", () => {
  const client = { pageView: vi.fn(), track: vi.fn(), reset: vi.fn() };
  vi.mocked(createPostHogAnalytics).mockReturnValue(client);
  vi.stubEnv("VITE_POSTHOG_KEY", "phc_shell_key");
  vi.stubEnv("VITE_POSTHOG_HOST", "https://eu.i.posthog.com");

  expect(createShellAnalytics()).toBe(client);
  expect(createPostHogAnalytics).toHaveBeenCalledWith({
    apiKey: "phc_shell_key",
    host: "https://eu.i.posthog.com",
  });
});

it("records pageviews on navigation and exposes the analytics client to children", async () => {
  const client = { pageView: vi.fn(), track: vi.fn(), reset: vi.fn() };
  vi.mocked(createPostHogAnalytics).mockReturnValue(client);

  const root = createRootRoute({
    component: () => (
      <ShellAnalyticsProvider>
        <Probe />
      </ShellAnalyticsProvider>
    ),
  });
  const route = createRoute({ getParentRoute: () => root, path: "$" });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/demo"] }),
    routeTree: root.addChildren([route]),
  });
  await router.load();
  render(<RouterProvider router={router} />);

  expect(client.pageView).toHaveBeenCalledExactlyOnceWith("/demo");

  await act(async () => {
    await router.navigate({ href: "/demo/workshop-saturdays" });
  });

  expect(client.pageView).toHaveBeenNthCalledWith(2, "/demo/workshop-saturdays");

  screen.getByRole("button", { name: "Track" }).click();
  expect(client.track).toHaveBeenCalledExactlyOnceWith("demo_reset");
});

// Typed against the route tree, so a new page fails typechecking until its analytics pattern is chosen.
const labelsByRoute = {
  "/api/application-pdfs/$workspaceSlug": {
    page: "/*other",
    trace: "/api/application-pdfs/:workspace",
  },
  "/api/assistant/$workspaceSlug": { page: "/*other", trace: "/api/assistant/:workspace" },
  "/": "/",
  "/privacy": "/privacy",
  "/demo": "/demo",
  "/demo/workshop-saturdays": "/demo/workshop-saturdays",
  "/docs/": "/docs",
  "/docs/applications": "/docs/applications",
  "/docs/contacts": "/docs/contacts",
  "/docs/decisions": "/docs/decisions",
  "/docs/mcp": "/docs/mcp",
  "/docs/quickstart": "/docs/quickstart",
  "/docs/recommendations": "/docs/recommendations",
  "/docs/reviews": "/docs/reviews",
  "/docs/rounds": "/docs/rounds",
  "/docs/team": "/docs/team",
  "/docs/workspaces": "/docs/workspaces",
  "/invitations/$token": "/invitations/:token",
  "/app/": "/app",
  "/app/sign-in": "/app/sign-in",
  "/app/$workspaceSlug": "/app/:workspace",
  "/app/$workspaceSlug/activity": "/app/:workspace/activity",
  "/app/$workspaceSlug/applications/": "/app/:workspace/applications",
  "/app/$workspaceSlug/applications/$applicationRef": "/app/:workspace/applications/:application",
  "/app/$workspaceSlug/contacts/": "/app/:workspace/contacts",
  "/app/$workspaceSlug/contacts/$contactPublicId": "/app/:workspace/contacts/:contact",
  "/app/$workspaceSlug/rounds/": "/app/:workspace/rounds",
  "/app/$workspaceSlug/rounds/$roundRef": "/app/:workspace/rounds/:round",
  "/app/$workspaceSlug/settings/": "/app/:workspace/settings",
  "/app/$workspaceSlug/settings/members": "/app/:workspace/settings/members",
  "/app/$workspaceSlug/work/": "/app/:workspace/work",
  "/app/$workspaceSlug/work/$assignmentId": "/app/:workspace/work/:assignment",
  "/admin/": "/admin",
  "/admin/access-requests": "/admin/access-requests",
  "/admin/organizations/": "/admin/organizations",
  "/admin/organizations/$organizationId": "/admin/organizations/:organization",
} satisfies Record<FileRouteTypes["fullPaths"], string | { page: string; trace: string }>;

it.each(Object.entries(labelsByRoute))("labels analytics and traces for %s", (page, expected) => {
  const path = page.replaceAll(/\$\w+/g, "alder-1");
  expect(sanitizeAnalyticsPath(path)).toBe(typeof expected === "string" ? expected : expected.page);
  expect(describeHttpRoute(path).route).toBe(
    typeof expected === "string" ? expected : expected.trace,
  );
});
