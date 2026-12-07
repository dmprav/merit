import { screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { readyDemo } from "../../../tests/demo-guide";
import { renderWithRouter } from "../../../tests/render-with-router";
import { WorkspaceNavigationContext } from "../workspace/workspace-navigation";
import { readDemo, startDemo } from "./data/server/demo.functions";
import { DemoGuidance, DemoTools } from "./demo-tools";

vi.mock("./data/server/demo.functions", () => ({
  readDemo: vi.fn(),
  startDemo: vi.fn(),
}));

// A demo started at 19:00 on 18 January in Los Angeles ends seven days later, at 19:00 on
// 25 January there; in UTC that instant is already 26 January.
const workspace = {
  id: "example",
  slug: "demo-example",
  name: "Alder Foundation",
  kind: "demo" as const,
  demoExpiresAt: "2027-01-26T03:00:00.000Z",
  canWorkOnGrants: true,
  canViewTeam: true,
};

beforeEach(() => {
  const ready = readyDemo(workspace.slug);
  vi.mocked(readDemo).mockReset().mockResolvedValue(ready);
  vi.mocked(startDemo).mockReset().mockResolvedValue(ready);
});

it("states when the demo expires on the viewer's own calendar day", async () => {
  const resolved = new Intl.DateTimeFormat().resolvedOptions();
  using zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
  zone.mockReturnValue({ ...resolved, timeZone: "America/Los_Angeles" });

  const { user } = await renderWithRouter(
    <WorkspaceNavigationContext value={{ workspaces: [workspace], canAdminister: false }}>
      <DemoGuidance>
        <DemoTools workspace={workspace} />
      </DemoGuidance>
    </WorkspaceNavigationContext>,
    "/app/demo-example/rounds",
  );
  await user.click(await screen.findByRole("button", { name: "Demo guide" }));
  const dialog = await screen.findByRole("dialog", { name: "Demo guide" });

  expect(dialog.textContent).toContain("Demo expires 25 Jan");
});
