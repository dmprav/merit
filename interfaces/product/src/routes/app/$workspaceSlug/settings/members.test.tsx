import { screen } from "@testing-library/react";
import { assert, beforeEach, expect, it, vi } from "vite-plus/test";

import { OrganizationMessagesProvider } from "@merit/organizations-web/messages";
import { teamFixture } from "@merit/organizations-web/testing";

import { renderWithRouter } from "../../../../../tests/render-with-router";
import { readTeam } from "../../../../features/team/data/server/team.functions";
import { WorkspaceNavigationContext } from "../../../../features/workspace/workspace-navigation";
import { Route } from "./members";

vi.mock("../../../../features/team/data/server/team.functions", () => ({
  readTeam: vi.fn(),
  inviteMember: vi.fn(),
  changeMember: vi.fn(),
  removeMember: vi.fn(),
  resendMemberInvitation: vi.fn(),
  revokeMemberInvitation: vi.fn(),
}));
vi.mock("../../../../features/workspace/merit-ai-settings", () => ({
  MeritAiSettings: () => <p>Merit AI settings</p>,
}));

beforeEach(() => {
  vi.spyOn(Route, "useParams").mockReturnValue({ workspaceSlug: "alder" });
});

const show = async (administration: "owner" | "administrator" | "none") => {
  vi.mocked(readTeam).mockResolvedValue({
    status: "ok",
    value: { ...teamFixture, subject: { ...teamFixture.subject, administration } },
  });
  const Page = Route.options.component;
  assert.isDefined(Page);
  await renderWithRouter(
    <OrganizationMessagesProvider>
      <WorkspaceNavigationContext value={{ workspaces: [], canAdminister: false }}>
        <Page />
      </WorkspaceNavigationContext>
    </OrganizationMessagesProvider>,
    "/app/alder/settings/members",
  );
  return screen.findByRole("heading", { level: 1 });
};

it.each(["owner", "administrator"] as const)(
  "puts workspace settings under the page title for an %s",
  async (administration) => {
    const title = await show(administration);
    const settings = screen.getByText("Merit AI settings");
    expect(title.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  },
);

it("leaves workspace settings out for members who do not administer the workspace", async () => {
  await show("none");
  expect(screen.queryByText("Merit AI settings")).toBeNull();
});
