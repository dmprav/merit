import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, spyOn, waitFor, within } from "storybook/test";

import type { Conversation } from "@merit/assistant/conversation";
import { PageHeader } from "@merit/ui/page-header";

import {
  answeredConversation,
  assistantFixture,
  assistantQuestion,
  offeredConversation,
  applicationCitation,
} from "../../../tests/assistant-fixture";
import { StoryEnvironment } from "../../../tests/storybook";
import { AppPage, AppShell } from "../../app/app-shell";
import { WorkspaceNavigationContext } from "../workspace/workspace-navigation";
import { MeritAiSetup } from "./merit-ai";

const workspace = {
  id: "example",
  slug: "demo-example",
  name: "Alder Foundation",
  kind: "demo" as const,
  canWorkOnGrants: true,
  canViewTeam: true,
};
const paragraphs = Array.from(
  { length: 12 },
  (_, i) =>
    `Paragraph ${i + 1}. The recorded review covers the first submission. The current version increases the request to cover the cost of a new venue, so the review's judgment of the budget and venue needs to be revisited.`,
);

const streamingFixture = (initial?: Conversation) => {
  let count = 0;
  return assistantFixture(initial, async (_id, signal, publish) => {
    while (count < paragraphs.length) {
      await new Promise((resolve) => setTimeout(resolve, 220));
      if (signal.aborted) {
        return;
      }
      count += 1;
      publish({
        ...answeredConversation(),
        status: count === paragraphs.length ? "completed" : "running",
        revision: 2 + count,
        progress: [],
        messages: [
          { role: "user", text: assistantQuestion },
          { role: "assistant", text: paragraphs.slice(0, count).join("\n\n"), citations: [] },
        ],
      });
    }
  });
};

const Preview = ({
  initial,
  opened = true,
  long = false,
}: {
  initial?: Conversation;
  opened?: boolean;
  long?: boolean;
}) => (
  <MeritAiSetup
    value={{
      isInitiallyOpen: opened,
      connect: () => (long ? streamingFixture(initial) : assistantFixture(initial)),
    }}
  >
    <StoryEnvironment
      path="/app/demo-example/applications/workshop-saturdays-k3m9p2x7t4wq"
      routePath="/app/$workspaceSlug/applications/$applicationRef"
      loaderData={{ title: "Workshop Saturdays" }}
    >
      <WorkspaceNavigationContext value={{ workspaces: [workspace], canAdminister: false }}>
        <AppShell current={{ kind: "workspace", workspace }}>
          <AppPage breadcrumb={null}>
            <PageHeader title="Workshop Saturdays" />
          </AppPage>
        </AppShell>
      </WorkspaceNavigationContext>
    </StoryEnvironment>
  </MeritAiSetup>
);

const meta = {
  title: "Features/Merit AI/Conversation",
  tags: ["!autodocs"],
  component: Preview,
  parameters: { layout: "fullscreen", controls: { disable: true } },
  beforeEach: () => {
    const original = globalThis.fetch;
    const mock = spyOn(globalThis, "fetch").mockImplementation(async (...args) =>
      typeof args[0] === "string" && args[0].startsWith("/api/assistant/")
        ? Response.json({
            configured: true,
            enabled: true,
            provider: "Anthropic",
            model: "claude-haiku-5-5",
          })
        : original(...args),
    );
    return () => mock.mockRestore();
  },
} satisfies Meta<typeof Preview>;

export default meta;

type Story = StoryObj<typeof meta>;

const page = (canvas: HTMLElement) => within(canvas.ownerDocument.body);

export const EmptyWithSuggestions: Story = {
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    await waitFor(async () =>
      expect(await body.findByRole("button", { name: assistantQuestion })).toBeVisible(),
    );
    await waitFor(async () =>
      expect(
        await body.findByRole("button", { name: "Remove Workshop Saturdays from the question" }),
      ).toBeVisible(),
    );
  },
};
export const AnswerWithEvidence: Story = {
  args: { initial: answeredConversation() },
  play: async ({ canvasElement }) => {
    await waitFor(async () =>
      expect(
        await page(canvasElement).findByRole("button", { name: "E1 · Workshop Saturdays" }),
      ).toBeVisible(),
    );
  },
};
export const ProposalAwaiting: Story = {
  args: {
    initial: offeredConversation({
      deliveryMode: "simulated",
      effects: ["Simulate an invitation email to maya@example.test. No email will be sent."],
    }),
  },
  play: async ({ canvasElement }) => {
    await waitFor(async () =>
      expect(
        await page(canvasElement).findByRole("button", { name: "Approve selected" }),
      ).toBeVisible(),
    );
    await expect(page(canvasElement).getByText("Demo email delivery is simulated.")).toBeVisible();
  },
};
export const Working: Story = {
  args: { initial: { ...answeredConversation(), status: "running" } },
  play: async ({ canvasElement }) => {
    await waitFor(async () =>
      expect(await page(canvasElement).findByText("Working…")).toBeVisible(),
    );
  },
};
export const BudgetReached: Story = {
  args: {
    initial: {
      ...answeredConversation(),
      status: "failed",
      error: "The shared AI spending limit has been reached.",
      failure: { kind: "limit", retryAt: "2026-12-03T08:30:00Z" },
    },
  },
  play: async ({ canvasElement }) => {
    await expect(await page(canvasElement).findByRole("alert")).toHaveTextContent(
      /Merit AI has reached its shared limit\. Live requests can resume from .* onward\. The prepared AI reviews on each application are still available\./,
    );
  },
};
export const LongStreamingAnswer: Story = {
  args: { initial: { ...answeredConversation(), status: "running" }, long: true },
  play: async ({ canvasElement }) => {
    await page(canvasElement).findByText(/Paragraph 1\./);
  },
};
export const MultiTurnWithEvidence: Story = {
  args: {
    initial: {
      ...answeredConversation(),
      messages: [
        ...answeredConversation().messages,
        { role: "user", text: "Explain the changes in detail." },
        { role: "assistant", text: paragraphs.join("\n\n"), citations: [applicationCitation] },
      ],
      progress: [],
    },
  },
  play: async ({ canvasElement }) => {
    await waitFor(async () =>
      expect(await page(canvasElement).findByText(/Paragraph 12\./)).toBeVisible(),
    );
  },
};
export const Closed: Story = {
  args: { opened: false },
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    await expect(await body.findByRole("heading", { name: "Workshop Saturdays" })).toBeVisible();
    await expect(body.queryByRole("region", { name: "Merit AI" })).not.toBeInTheDocument();
    await expect(
      body.queryByRole("button", { name: "Ask Merit AI" }) ??
        body.getByRole("button", { name: "Open navigation" }),
    ).toBeVisible();
  },
};
