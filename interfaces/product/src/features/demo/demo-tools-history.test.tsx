import { QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";

import { renderWithRouter } from "../../../tests/render-with-router";
import { WorkspaceNavigationContext } from "../workspace/workspace-navigation";
import { readDemo, startDemo } from "./data/server/demo.functions";
import { DemoGuidance, DemoTools } from "./demo-tools";

vi.mock("./data/server/demo.functions", () => ({ readDemo: vi.fn(), startDemo: vi.fn() }));

const workspace = {
  id: "example",
  slug: "demo-example",
  name: "Alder Foundation",
  kind: "demo" as const,
  demoExpiresAt: "2027-01-25T12:00:00.000Z",
  canWorkOnGrants: true,
  canViewTeam: true,
};
const ready = {
  status: "ready" as const,
  workspaceSlug: workspace.slug,
  expiresAt: workspace.demoExpiresAt,
  applicationRef: "workshop-example",
  roundRef: "local-connections-example",
};
beforeEach(() => {
  vi.mocked(readDemo).mockReset().mockResolvedValue(ready);
  vi.mocked(startDemo).mockReset().mockResolvedValue(ready);
});

it("closes the demo guide on browser Back", async () => {
  const { user, router } = await renderWithRouter(
    <QueryClientProvider client={createQueryClient()}>
      <WorkspaceNavigationContext value={{ workspaces: [workspace], canAdminister: false }}>
        <DemoGuidance>
          <DemoTools workspace={workspace} />
          <main id="main" tabIndex={-1} />
        </DemoGuidance>
      </WorkspaceNavigationContext>
    </QueryClientProvider>,
    "/app/demo-example/rounds",
  );
  await act(() => router.navigate({ to: "/app/demo-example/activity" } as never));
  await user.click(await screen.findByRole("button", { name: "Demo guide" }));
  await screen.findByRole("dialog", { name: "Demo guide" });

  await act(async () => router.history.back());

  await waitFor(() => expect(router.state.location.pathname).toBe("/app/demo-example/rounds"));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("main")).toHaveFocus());
});
