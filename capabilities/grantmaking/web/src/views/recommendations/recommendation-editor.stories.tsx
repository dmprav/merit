import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type ComponentProps } from "react";
import { expect, fn, within } from "storybook/test";

import { encodeRoundOverview, decodeRoundView } from "@merit/grantmaking/api";
import type { FundingRoundOverviewData } from "@merit/grantmaking/api";
import { updateRecommendation } from "@merit/grantmaking/api";
import { getExampleRound } from "@merit/grantmaking/examples";
import type {
  RecommendationDraft,
  RecommendationFailure,
} from "@merit/recommendations-web/contracts";
import { RecommendationEditor } from "@merit/recommendations-web/work";
import { encodeRecommendation } from "@merit/recommendations/api";
import { emptyReviews } from "@merit/reviews/domain";

import { GrantmakingMessagesProvider } from "../../messages";
import { ApplicationContainedPreview } from "../../testing/application-preview";
import { ApplicationView } from "../applications/application-view";

type PreviewProps = Omit<
  ComponentProps<typeof RecommendationEditor>,
  "round" | "application" | "onSave"
> & {
  round: FundingRoundOverviewData;
  application: { id: string };
  onSave: (
    value: ReturnType<typeof encodeRecommendation>,
  ) => RecommendationFailure | null | Promise<RecommendationFailure | null>;
};

const EditablePreview = (args: PreviewProps) => {
  const [round, setRound] = useState(() => decodeRoundView(args.round));
  const application = round.applications.find((item) => item.id === args.application.id)!;
  const [tab, setTab] = useState<"evidence" | "reviews">("reviews");
  const [draft, setDraft] = useState<RecommendationDraft | undefined>(args.draft);

  return (
    <ApplicationContainedPreview locationKey={application.title}>
      <RecommendationEditor
        {...args}
        draft={draft}
        onDraftChange={setDraft}
        application={application}
        round={round}
        onSave={async (value) => {
          const failure = await args.onSave(encodeRecommendation(value));
          const updated = updateRecommendation(round, application.id, value, "2027-01-15");
          if (!failure && updated.ok) {
            setRound(updated.round);
          }
          return failure;
        }}
      >
        {({ editor, action, closeAction }) => (
          <ApplicationView
            application={application}
            round={round}
            tab={tab}
            onTabChange={setTab}
            editorCloseAction={closeAction}
            recommendationAction={action}
            editor={editor}
          />
        )}
      </RecommendationEditor>
    </ApplicationContainedPreview>
  );
};

const meta = {
  title: "Features/Applications/Recommendation",
  tags: ["!autodocs"],
  decorators: [
    (Story) => (
      <GrantmakingMessagesProvider>
        <Story />
      </GrantmakingMessagesProvider>
    ),
  ],
  parameters: { layout: "fullscreen", controls: { disable: true } },
  component: EditablePreview,
  render: (args) => <EditablePreview {...args} />,
  argTypes: {
    round: { control: false },
    application: { control: false },
    draft: { control: false },
  },
  args: {
    application: { id: "A1" },
    round: encodeRoundOverview(getExampleRound()),
    disabled: false,
    onSave: fn<PreviewProps["onSave"]>(() => null),
    onDraftChange: fn(),
  },
} satisfies Meta<typeof EditablePreview>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const ResumeEditing: Story = {
  args: {
    draft: { position: "Fund", amount: "20000", reasoning: "Confirm the delivery dates." },
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("form")).not.toBeInTheDocument();

    await userEvent.click(
      canvas.getByRole("button", { name: /Resume editing recommendation for/ }),
    );

    await expect(canvas.getByRole("textbox", { name: "Proposed allocation" })).toHaveValue("20000");
    await expect(canvas.getByLabelText(/Reasoning/)).toHaveValue("Confirm the delivery dates.");
  },
};

/** Revising shows the saved recommendation above the draft, in the same presentation as the overview. */
export const RevisingSaved: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /Edit recommendation for/ }));

    const saved = within(canvas.getByRole("region", { name: "Saved recommendation" }));
    await expect(saved.getByText("Fund", { exact: true })).toBeVisible();
    await expect(saved.getByText(/Request simple reporting/)).toBeVisible();
    await expect(canvas.getByRole("region", { name: "Budget impact" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Compare changes" })).not.toBeInTheDocument();
  },
};

export const Saving: Story = {
  args: {
    // Keep the pending state available for inspection until the story is remounted.
    onSave: fn<PreviewProps["onSave"]>(() => new Promise(() => {})),
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /Edit recommendation for/ }));
    await userEvent.click(canvas.getByRole("button", { name: "Save recommendation" }));

    await expect(canvas.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Close" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Close recommendation" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: /Recommendation/ })).toBeDisabled();
    await expect(canvas.getByRole("textbox", { name: "Proposed allocation" })).toBeDisabled();
  },
};

export const DeferDuringPreparation: Story = {
  args: {
    round: encodeRoundOverview({
      ...getExampleRound(),
      applications: getExampleRound().applications.map((application) =>
        application.id === "A1"
          ? {
              ...application,
              intakeStatus: "in_preparation",
              managerRecommendation: null,
              assessments: [],
              reviews: emptyReviews(),
            }
          : application,
      ),
    }),
  },
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.queryByRole("region", { name: "Manager recommendation" }),
    ).not.toBeInTheDocument();

    await userEvent.click(
      canvas.getByRole("button", { name: "Defer application: Neighbour Table" }),
    );
    await userEvent.type(
      canvas.getByRole("textbox", { name: "Reasoning" }),
      "Waiting for the applicant’s budget breakdown.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Save recommendation" }));
    const recommendation = within(
      await canvas.findByRole("region", { name: "Manager recommendation" }),
    );

    await expect(recommendation.getByText("Defer", { exact: true })).toBeVisible();
  },
};
