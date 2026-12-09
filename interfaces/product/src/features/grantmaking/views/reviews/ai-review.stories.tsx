import type { Meta, StoryObj } from "@storybook/react-vite";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { expect, mocked, within } from "storybook/test";

import { ApplicationView } from "@merit/grantmaking-web/applications";
import { GrantmakingDrafts } from "@merit/grantmaking-web/drafts";
import { ApplicationContainedPreview } from "@merit/grantmaking-web/testing";
import { roundView } from "@merit/grantmaking/api";
import { getExampleRound } from "@merit/grantmaking/examples";
import { aiReviewFixture } from "@merit/reviews-web/testing";
import { reviewRevisionSchema, type AiReviewPageAvailability } from "@merit/reviews/domain";

import { StoryEnvironment } from "../../../../../tests/storybook";
import { workspaceAiReviewData } from "../../data/reviews/ai-review-data";
import { getAiReviewRun, startAiReviewRun } from "../../data/server/reviews/ai-reviews.functions";

const round = getExampleRound();
const provider = { provider: "OpenAI", model: "gpt-5.1" };

const AiReviewPreview = ({
  refreshFailure = false,
  prepared = false,
  reloaded,
}: {
  refreshFailure?: boolean;
  /** Whether a saved review already stands beside the run. */
  prepared?: boolean;
  /** What the page says once it has been read again, as the server's would after a change. */
  reloaded?: AiReviewPageAvailability;
}) => {
  const client = useQueryClient();
  const [availability, setAvailability] = useState<AiReviewPageAvailability>("available");
  // Without assessments the section sits within the first screen, beside the recommendation.
  const application = roundView({
    ...round,
    applications: [
      {
        ...round.applications[0]!,
        summary: "",
        reviews: { revision: reviewRevisionSchema.parse(0), requests: [], assessments: [] },
      },
    ],
  }).applications[0]!;
  const data = workspaceAiReviewData(client, "alder", "workshop-saturdays", {
    activeRuns: [],
    latestReviewOutcome: null,
    reviews: prepared ? [aiReviewFixture()] : [],
    availability,
    provider,
  });

  return (
    <ApplicationContainedPreview locationKey={application.title}>
      <ApplicationView
        application={application}
        round={round}
        tab="reviews"
        aiReviewData={{
          ...data,
          refresh: async () => {
            if (refreshFailure) {
              throw new Error("Preview refresh failure");
            }
            if (reloaded) {
              setAvailability(reloaded);
            }
          },
        }}
      />
    </ApplicationContainedPreview>
  );
};

const meta = {
  title: "Features/Applications/AI review",
  tags: ["!autodocs"],
  component: AiReviewPreview,
  parameters: { layout: "fullscreen", controls: { disable: true } },
  decorators: [
    (Story) => (
      <StoryEnvironment>
        <GrantmakingDrafts>
          <Story />
        </GrantmakingDrafts>
      </StoryEnvironment>
    ),
  ],
} satisfies Meta<typeof AiReviewPreview>;

export default meta;

type Story = StoryObj<typeof meta>;

type Context = Parameters<NonNullable<Story["play"]>>[0];

const startRun = async ({ canvas, userEvent }: Context) => {
  const section = within(canvas.getByRole("region", { name: "AI review" }));
  await expect(
    section.getByText(
      "Sends this application's entered fields and the round's criteria to OpenAI (gpt-5.1). Attached PDFs and their filenames stay in Merit. Takes up to about two minutes.",
    ),
  ).toBeVisible();
  await userEvent.click(section.getByRole("button", { name: /^Run (AI review|again)$/ }));
  return section;
};

export const Running: Story = {
  beforeEach: () => {
    const active = async ({ data: { runId } }: { data: { runId: string } }) =>
      ({ status: "ok", run: { runId, state: "running" } }) as const;

    mocked(startAiReviewRun).mockImplementation(active);
    mocked(getAiReviewRun).mockImplementation(active);
  },
  play: async (context) => {
    const section = await startRun(context);
    await expect(await section.findByRole("button", { name: "Cancel review" })).toBeEnabled();
    await expect(section.getByRole("status")).toHaveTextContent("Running the AI review.");
    await expect(section.getByRole("button", { name: "Running AI review…" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

export const Failed: Story = {
  beforeEach: () => {
    mocked(startAiReviewRun).mockImplementationOnce(async ({ data: { runId } }) => ({
      status: "ok",
      run: { runId, state: "failed" },
    }));
  },
  play: async (context) => {
    const section = await startRun(context);
    await expect(await section.findByRole("alert")).toHaveTextContent(
      "The AI review couldn't be completed. Nothing was saved.",
    );
    await expect(section.getByRole("button", { name: "Try again" })).toBeEnabled();
  },
};

export const RateLimitedDuringRun: Story = {
  beforeEach: () => {
    mocked(startAiReviewRun).mockResolvedValue({
      status: "not_available",
      availability: "rate_limited",
      retryAt: "2027-01-19T02:30:00Z",
    });
  },
  play: async (context) => {
    const section = await startRun(context);
    const explanation = await section.findByRole("status");
    await expect(explanation).toHaveTextContent(
      /Merit AI has reached its shared limit\. Live reviews can resume from .* onward\./,
    );
    await expect(explanation).not.toHaveTextContent(/prepared review/);
    await expect(explanation).toHaveFocus();
    await expect(section.queryByRole("button", { name: /Run/ })).not.toBeInTheDocument();
    await expect(section.getByRole("button", { name: "Refresh" })).toBeEnabled();
  },
};

export const RateLimitedWithPreparedReview: Story = {
  args: { prepared: true },
  beforeEach: RateLimitedDuringRun.beforeEach,
  play: async (context) => {
    const section = await startRun(context);
    const explanation = await section.findByRole("status");
    await expect(explanation).toHaveTextContent(
      /Merit AI has reached its shared limit\. Live reviews can resume from .* onward\. The prepared review above is unchanged\./,
    );
    await expect(section.getByRole("button", { name: /Merit AI/ })).toBeVisible();
    await expect(section.getByRole("button", { name: "Refresh" })).toBeEnabled();
  },
};

export const TooLargeDuringRun: Story = {
  beforeEach: () => {
    mocked(startAiReviewRun).mockResolvedValue({
      status: "not_available",
      availability: "too_large",
    });
  },
  play: async (context) => {
    const section = await startRun(context);
    const explanation = await section.findByRole("status");
    await expect(explanation).toHaveTextContent(/too long to review in one pass/);
    await expect(explanation).toHaveTextContent(/Nothing was sent/);
    await expect(explanation).toHaveFocus();
    await expect(section.queryByRole("button", { name: /Run/ })).not.toBeInTheDocument();

    await context.userEvent.tab();
    await expect(section.getByRole("button", { name: "Refresh" })).toHaveFocus();
    await context.userEvent.keyboard("{Enter}");
    await expect(await section.findByRole("button", { name: "Run AI review" })).toHaveFocus();

    await context.userEvent.keyboard("{Enter}");
    await expect(await section.findByRole("status")).toHaveTextContent(/too long to review/);
    await expect(section.getByRole("button", { name: "Refresh" })).toBeEnabled();
  },
};

export const ConsentWithdrawnDuringRun: Story = {
  args: { reloaded: "consent_required" },
  beforeEach: () => {
    mocked(startAiReviewRun).mockResolvedValueOnce({
      status: "not_available",
      availability: "consent_required",
    });
  },
  play: async (context) => {
    const section = await startRun(context);
    const explanation = await section.findByRole("status");
    await expect(explanation).toHaveTextContent(/must turn on Merit AI for this workspace/);
    // The Run button that had focus is gone: focus moves to the explanation.
    await expect(explanation).toHaveFocus();
    await expect(section.queryByRole("button", { name: /Run/ })).not.toBeInTheDocument();
  },
};

export const SavedButRefreshFailed: Story = {
  args: { refreshFailure: true },
  beforeEach: () => {
    mocked(startAiReviewRun).mockImplementationOnce(async ({ data: { runId } }) => ({
      status: "ok",
      run: { runId, state: "saved", review: aiReviewFixture() },
    }));
  },
  play: async (context) => {
    await startRun(context);
    // The failed read retries quietly for about four seconds before it is reported.
    const toast = await within(context.canvasElement.ownerDocument.body).findByRole(
      "alertdialog",
      { name: "Saved, but the latest AI reviews could not be loaded." },
      { timeout: 8000 },
    );
    await expect(within(toast).getByRole("button", { name: "Refresh" })).toBeEnabled();
  },
};
