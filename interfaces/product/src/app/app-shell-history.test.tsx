import { QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";

import { GrantmakingDrafts } from "@merit/grantmaking-web/drafts";
import { createQueryClient } from "@merit/query";

import { renderWithRouter } from "../../tests/render-with-router";
import { WorkspaceNavigationContext } from "../features/workspace/workspace-navigation";
import { AppShell, type ShellWorkspace } from "./app-shell";

const alder: ShellWorkspace = {
  id: "alder",
  name: "Alder Foundation",
  slug: "alder",
  kind: "standard",
  canWorkOnGrants: true,
  canViewTeam: true,
};
const birch: ShellWorkspace = { ...alder, id: "birch", name: "Birch Trust", slug: "birch" };

const compact = (matches: boolean) =>
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: matches && query === "(max-width: 600px)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  });

afterEach(() => compact(false));

const show = async () => {
  const result = await renderWithRouter(
    <QueryClientProvider client={createQueryClient()}>
      <GrantmakingDrafts>
        <WorkspaceNavigationContext value={{ workspaces: [alder, birch], canAdminister: false }}>
          <AppShell current={{ kind: "workspace", workspace: alder }}>
            <main id="main" tabIndex={-1}>
              <h1>Page</h1>
            </main>
          </AppShell>
        </WorkspaceNavigationContext>
      </GrantmakingDrafts>
    </QueryClientProvider>,
    "/app/alder/rounds",
  );
  await act(() => result.router.navigate({ to: "/app/alder/activity" } as never));
  return result;
};

it("closes the mobile navigation drawer on browser Back", async () => {
  compact(true);
  const { user, router } = await show();
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  expect(screen.getByRole("dialog", { name: "Main navigation" })).toBeVisible();

  await act(async () => router.history.back());

  await waitFor(() => expect(router.state.location.pathname).toBe("/app/alder/rounds"));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Main navigation" })).not.toBeInTheDocument(),
  );
});

it("closes the workspace switcher on browser Back", async () => {
  const { user, router } = await show();
  await user.click(screen.getByRole("button", { name: /^Alder Foundation: / }));
  expect(screen.getByRole("dialog")).toBeVisible();

  await act(async () => router.history.back());

  await waitFor(() => expect(router.state.location.pathname).toBe("/app/alder/rounds"));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});
