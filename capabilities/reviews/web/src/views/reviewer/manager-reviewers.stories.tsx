import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, waitFor, within } from "storybook/test";

import type { ReviewerSummary } from "@merit/reviews/api";
import { Stack } from "@merit/ui/layout";
import { PageHeader } from "@merit/ui/page-header";

import { useManagerReviewers } from "../../controllers/reviewer/use-manager-reviewers";
import { ManagerReviewers } from "./manager-reviewers";
import {
  ReviewPreviewFrame,
  managerReviews,
  managerTransport,
  reviewerPage,
} from "./reviewer.story-fixtures.tsx";

const ManagerPreview = ({
  assignment,
  scenario,
}: {
  assignment: ReviewerSummary | null;
  scenario: "ordinary" | "pending" | "failure" | "membership";
}) => {
  const [data] = useState(() =>
    managerTransport(
      {
        status: "ok",
        value: assignment
          ? [
              {
                ...assignment,
                history: [
                  {
                    action: "review_assignment.invited",
                    actor: "Dana Reed",
                    note: "",
                    at: "2027-01-15T10:00:00Z",
                  },
                ],
              },
            ]
          : [],
      },
      scenario,
    ),
  );
  const reviews = managerReviews();
  const work = useManagerReviewers(data, reviews.revision)!;
  return (
    <ReviewPreviewFrame manager>
      <Stack gap={5}>
        <PageHeader title="Neighbour Table" />
        <ManagerReviewers reviews={reviews} work={work} />
      </Stack>
    </ReviewPreviewFrame>
  );
};

const meta = {
  title: "Features/Applications/Manage reviewer invitations",
  component: ManagerPreview,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", controls: { disable: true } },
  args: {
    assignment: { ...reviewerPage().assignment, status: "invited" },
    scenario: "ordinary",
  },
} satisfies Meta<typeof ManagerPreview>;

export default meta;

type Story = StoryObj<typeof meta>;

export const AwaitingAcceptance: Story = {};

export const Invite: Story = {
  args: { assignment: null },
  play: async ({ canvas, userEvent, canvasElement }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Invite reviewer" }));
    await waitFor(() =>
      expect(
        within(canvasElement.ownerDocument.body).getByRole("dialog", { name: "Invite reviewer" }),
      ).toBeVisible(),
    );
  },
};

export const Sending: Story = {
  args: { assignment: null, scenario: "pending" },
  play: async (context) => {
    await Invite.play!(context);
    const dialog = within(
      within(context.canvasElement.ownerDocument.body).getByRole("dialog", {
        name: "Invite reviewer",
      }),
    );
    await context.userEvent.click(dialog.getByRole("button", { name: "Invite reviewer" }));
    await expect(dialog.getByRole("button", { name: "Sending invitation…" })).toBeDisabled();
  },
};

export const SendingFailure: Story = {
  args: { assignment: null, scenario: "failure" },
  play: async (context) => {
    await Invite.play!(context);
    const dialog = within(
      within(context.canvasElement.ownerDocument.body).getByRole("dialog", {
        name: "Invite reviewer",
      }),
    );
    await context.userEvent.click(dialog.getByRole("button", { name: "Invite reviewer" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent(
      "The request could not be confirmed",
    );
  },
};

export const WorkspaceMembershipRequired: Story = {
  args: { assignment: null, scenario: "membership" },
  play: async (context) => {
    await Invite.play!(context);
    const dialog = within(
      within(context.canvasElement.ownerDocument.body).getByRole("dialog", {
        name: "Invite reviewer",
      }),
    );
    await context.userEvent.click(dialog.getByRole("button", { name: "Invite reviewer" }));
    await expect(await dialog.findByRole("alert")).toHaveTextContent(
      "This contact must first join the workspace as a reviewer or program manager",
    );
    await expect(dialog.getByRole("button", { name: "Invite reviewer" })).toBeEnabled();
  },
};

export const ConflictResolution: Story = {
  args: {
    assignment: {
      ...reviewerPage().assignment,
      status: "conflict",
      conflict: "I advised the applicant on another project.",
    },
  },
  play: async ({ canvas, userEvent, canvasElement }) => {
    const name = "Clear conflict";
    await userEvent.click(await canvas.findByRole("button", { name }, { timeout: 3000 }));
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole(
        "dialog",
        { name },
        { timeout: 3000 },
      ),
    );
    await waitFor(
      () => expect(dialog.getByText("I advised the applicant on another project.")).toBeVisible(),
      { timeout: 3000 },
    );
    await expect(
      dialog.getByText("Sam Morgan must accept the review again before continuing."),
    ).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name }));
    const resolution = dialog.getByRole("textbox", { name: "Explain why the review can proceed" });
    await waitFor(() => expect(resolution).toHaveFocus(), { timeout: 3000 });
    await expect(resolution).toHaveAccessibleDescription(
      "Explain why the review can proceed before clearing the conflict.",
    );
    await userEvent.type(
      resolution,
      "The advice concerned an unrelated project and ended two years ago.",
    );
    await waitFor(() => expect(resolution).not.toHaveAttribute("aria-invalid", "true"), {
      timeout: 3000,
    });
  },
};

export const EndAccess: Story = {
  args: { assignment: reviewerPage().assignment },
  play: async ({ canvas, userEvent, canvasElement }) => {
    await userEvent.click(
      await canvas.findByRole("button", { name: "More actions for Sam Morgan" }),
    );
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole("menuitem", { name: "End access" }),
    );
    await waitFor(() =>
      expect(
        within(canvasElement.ownerDocument.body).getByRole("dialog", {
          name: "End Sam Morgan’s access?",
        }),
      ).toBeVisible(),
    );
  },
};

export const UndeliveredInvitation: Story = {
  args: { assignment: { ...reviewerPage().assignment, status: "invited", delivery: "failed" } },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvas.getByText("Email sending failed")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "More actions for Sam Morgan" }));
    await waitFor(() =>
      expect(
        within(canvasElement.ownerDocument.body).getByRole("menuitem", {
          name: "Resend invitation",
        }),
      ).toBeVisible(),
    );
    await userEvent.keyboard("{Escape}");
  },
};

export const NotificationFailure: Story = {
  args: {
    assignment: {
      ...reviewerPage().assignment,
      status: "submitted",
      hasSubmitted: true,
      notification: "failed",
    },
  },
};

export const ExpiredInvitation: Story = {
  args: {
    assignment: {
      ...reviewerPage().assignment,
      status: "invited",
      expiresAt: "2020-01-01T00:00:00Z",
      reviewer: "Sam Alexandra Morgan, Community Access and Participation",
      email: "sam.alexandra.morgan.community.participation@example.test",
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Invitation expired")).toBeVisible();
    // The due date reads as a labelled, localized date rather than an ISO value.
    await expect(canvas.getByText(/February .*2027|10 February 2027/)).toBeVisible();
    await expect(canvas.queryByText(/2027-02-10/)).toBeNull();
  },
};
