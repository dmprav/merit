import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, mocked, waitFor, within } from "storybook/test";

import { formatTimestamp } from "@merit/i18n/format";
import { PageHeader } from "@merit/ui/page-header";

import { demoGuide, readyDemo } from "../../../tests/demo-guide";
import { StoryEnvironment } from "../../../tests/storybook";
import { AppPage, AppShell } from "../../app/app-shell";
import { WorkspaceNavigationContext } from "../workspace/workspace-navigation";
import { readDemo, startDemo } from "./data/server/demo.functions";
import { DemoGuidance } from "./demo-tools";

const workspace = {
  id: "example",
  slug: "demo-example",
  name: "Alder Foundation",
  kind: "demo" as const,
  demoExpiresAt: "2027-01-26T03:00:00.000Z",
  canWorkOnGrants: true,
  canViewTeam: true,
};

const ready = readyDemo(workspace.slug);

const Preview = () => (
  <StoryEnvironment path="/app/demo-example/rounds" routePath="/app/$workspaceSlug/rounds">
    <WorkspaceNavigationContext value={{ workspaces: [workspace], canAdminister: false }}>
      <DemoGuidance>
        <AppShell current={{ kind: "workspace", workspace }}>
          <AppPage breadcrumb={null}>
            <PageHeader title="Funding rounds" />
          </AppPage>
        </AppShell>
      </DemoGuidance>
    </WorkspaceNavigationContext>
  </StoryEnvironment>
);

const meta = {
  title: "Features/Demo/Guidance",
  tags: ["!autodocs"],
  component: Preview,
  parameters: { layout: "fullscreen", controls: { disable: true } },
  beforeEach: () => {
    mocked(readDemo).mockReset().mockResolvedValue(ready);
    mocked(startDemo).mockReset().mockResolvedValue(ready);
  },
} satisfies Meta<typeof Preview>;

export default meta;

export const Open: StoryObj<typeof meta> = {
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body);
    const guide = await body.findByRole("button", { name: "Demo guide" });

    await waitFor(() => expect(guide).toBeEnabled());
    await userEvent.click(guide);

    const dialog = await body.findByRole("dialog", { name: "Demo guide" });
    await waitFor(() => expect(within(dialog).getByRole("list")).toBeVisible());
    await expect(within(dialog).getByText(/committed €26,000 of €40,000/)).toBeVisible();
    await expect(
      within(dialog).getByText(`Demo expires ${formatTimestamp(workspace.demoExpiresAt, "en-GB")}`),
    ).toBeVisible();
  },
};

export const TasksUnavailable: StoryObj<typeof meta> = {
  beforeEach: () => {
    mocked(readDemo).mockResolvedValueOnce({ status: "unavailable" });
  },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body);
    const trigger = await body.findByRole("button", { name: "Demo guide" });
    await waitFor(() => expect(trigger).toBeEnabled());
    await userEvent.click(trigger);
    const dialog = await body.findByRole("dialog", { name: "Demo guide" });

    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Try again" })).toBeVisible(),
    );
  },
};

export const MissingExample: StoryObj<typeof meta> = {
  beforeEach: () => {
    mocked(readDemo).mockResolvedValue(
      readyDemo(workspace.slug, demoGuide({ missing: ["citedAiReading"] })),
    );
  },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body);
    const trigger = await body.findByRole("button", { name: "Demo guide" });
    await waitFor(() => expect(trigger).toBeEnabled());
    await userEvent.click(trigger);
    const dialog = await body.findByRole("dialog", { name: "Demo guide" });

    await waitFor(() =>
      expect(within(dialog).getByRole("link", { name: "Explore funding rounds" })).toBeVisible(),
    );
  },
};

export const ResetFailure: StoryObj<typeof meta> = {
  beforeEach: () => {
    mocked(startDemo).mockResolvedValueOnce({ status: "unavailable" });
  },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body);
    const guide = await body.findByRole("button", { name: "Demo guide" });

    await waitFor(() => expect(guide).toBeEnabled());

    await userEvent.click(guide);
    await userEvent.click(await body.findByRole("button", { name: "Reset demo" }));
    const dialog = await body.findByRole("dialog", { name: "Reset the demo?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Reset demo" }));

    await expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "We couldn’t reset the demo",
    );
    await expect(within(dialog).getByRole("button", { name: "Keep my changes" })).toBeEnabled();
  },
};
