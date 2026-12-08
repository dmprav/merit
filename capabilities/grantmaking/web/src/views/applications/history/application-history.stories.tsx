import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { encodeApplicationDetail } from "@merit/grantmaking/api";
import { getExampleRound } from "@merit/grantmaking/examples";
import { fromMinorUnits } from "@merit/money";
import { PageHeader } from "@merit/ui/page-header";
import { ReferencePane, ReferenceWorkspace, WorkPane } from "@merit/ui/reference-workspace";
import { SectionHeader } from "@merit/ui/section-header";

import { GrantmakingMessagesProvider } from "../../../messages";
import { ApplicationContainedPreview } from "../../../testing/application-preview";
import { ApplicationAuditHistory } from "./application-audit-history";
import { ApplicationHistory } from "./application-history";
import type { ApplicationHistoryEntry } from "./application-history-model";

const round = getExampleRound();
const first = round.applications[0];
if (!first) {
  throw new Error("The history story requires the first example application");
}
const second = {
  ...first,
  version: materialVersionSchema.parse(2),
  requested: fromMinorUnits(2800000n),
  submission: { ...first.submission!, version: materialVersionSchema.parse(2) },
};
const third = {
  ...second,
  version: materialVersionSchema.parse(3),
  submission: {
    ...second.submission,
    version: materialVersionSchema.parse(3),
    answers: second.submission.answers.map((answer, index) =>
      index === 0
        ? {
            ...answer,
            question: "Project purpose and access",
            response: `${answer.response}\n\nResidents can also book by phone. We will ask about access needs when taking bookings.`,
          }
        : answer,
    ),
  },
};
const longQuestion =
  "Project_purpose_and_access_arrangements_for_residents_with_limited_mobility_and_their_carers_2027";
const longLabelled = {
  ...third,
  submission: {
    ...third.submission,
    answers: third.submission.answers.map((answer, index) =>
      index === 0 ? { ...answer, question: longQuestion } : answer,
    ),
  },
};
const history = [
  {
    revision: 2,
    action: "application.revision_recorded",
    actor: "Dana Reed",
    provenance: { interface: "web" },
    reason: "The applicant added accessible transport to the requested budget.",
    recordedAt: "2027-01-15T10:00:00Z",
    before: encodeApplicationDetail({ round, application: first }).application,
    after: encodeApplicationDetail({ round, application: second }).application,
  },
  {
    revision: 3,
    action: "application.revision_recorded",
    actor: "Dana Reed",
    provenance: { interface: "web" },
    reason: "The applicant clarified booking and access arrangements.",
    recordedAt: "2027-01-17T10:00:00Z",
    before: encodeApplicationDetail({ round, application: second }).application,
    after: encodeApplicationDetail({ round, application: third }).application,
  },
] satisfies [ApplicationHistoryEntry, ApplicationHistoryEntry];

const HistoryPreview = ({
  scenario,
}: {
  scenario: "versions" | "missing" | "empty" | "audit" | "missingEvent" | "longLabel";
}) => (
  <GrantmakingMessagesProvider>
    <ApplicationContainedPreview locationKey="history">
      <ReferenceWorkspace
        header={
          <PageHeader
            density="compact"
            title="Saturday Repair Collective"
            description="Version 3 submitted 4 March"
          />
        }
      >
        <ReferencePane label="Reference">
          {scenario === "audit" || scenario === "missingEvent" ? (
            <ApplicationAuditHistory
              history={scenario === "missingEvent" ? [{ ...history[0], before: null }] : history}
            />
          ) : (
            <ApplicationHistory
              application={scenario === "longLabel" ? longLabelled : third}
              history={
                scenario === "empty"
                  ? []
                  : scenario === "missing"
                    ? history.slice(1)
                    : scenario === "longLabel"
                      ? [
                          {
                            ...history[1],
                            after: encodeApplicationDetail({ round, application: longLabelled })
                              .application,
                          },
                        ]
                      : history
              }
              initialFromVersion={
                scenario === "empty" ? undefined : scenario === "longLabel" ? 2 : 1
              }
            />
          )}
        </ReferencePane>
        <WorkPane label="Application work">
          <SectionHeader title="Application work" />
        </WorkPane>
      </ReferenceWorkspace>
    </ApplicationContainedPreview>
  </GrantmakingMessagesProvider>
);

const meta = {
  title: "Features/Applications/Version history",
  tags: ["!autodocs"],
  component: HistoryPreview,
  parameters: { layout: "fullscreen", controls: { disable: true } },
  args: { scenario: "versions" },
} satisfies Meta<typeof HistoryPreview>;

export default meta;

type Story = StoryObj<typeof meta>;

export const AcrossThreeVersions: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText(history[0].reason)).toBeVisible();
    await expect(canvas.getByText(history[1].reason)).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Project purpose and access" })).toBeVisible();
    await expect(canvas.getByText("Project overview", { exact: true })).toBeVisible();
  },
};
export const LongRenamedQuestion: Story = {
  args: { scenario: "longLabel" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: longQuestion })).toBeVisible();
    await expect(canvas.getByText("Project overview", { exact: true })).toBeVisible();
  },
};
export const MissingReviewedVersion: Story = { args: { scenario: "missing" } };
export const NoEarlierSnapshot: Story = { args: { scenario: "empty" } };

export const RecordedEvents: Story = {
  args: { scenario: "audit" },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("listitem")).toHaveLength(2);
    await expect(canvas.getAllByRole("button", { name: "View recorded change" })).toHaveLength(2);
  },
};

export const RecordedChange: Story = {
  args: { scenario: "audit" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getAllByRole("button", { name: "View recorded change" })[0]!);
    await expect(canvas.getByRole("heading", { name: "Project purpose and access" })).toBeVisible();
    // The activity stays mounted, hidden, while the change is open in its place.
    const change = within(canvas.getByRole("region", { name: "Application history" }));
    await expect(change.getByText(history[1].reason)).toBeVisible();
    await expect(canvas.getByRole("tab", { name: "Full record" })).toBeVisible();
    await expect(
      canvas.queryByRole("region", { name: /^Previous material/ }),
    ).not.toBeInTheDocument();
  },
};

export const RecordedChangeFullRecord: Story = {
  args: { scenario: "audit" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getAllByRole("button", { name: "View recorded change" })[0]!);
    await userEvent.click(canvas.getByRole("tab", { name: "Full record" }));
    await expect(canvas.getByRole("region", { name: /^Previous material/ })).toBeVisible();
    await expect(canvas.getByRole("region", { name: /^Recorded material/ })).toBeVisible();
    await expect(canvas.queryByRole("list")).not.toBeInTheDocument();
  },
};

export const FullVersionRecords: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("tab", { name: "Full record" }));
    await expect(canvas.getByRole("region", { name: "Version 1" })).toBeVisible();
    await expect(canvas.getByRole("region", { name: "Version 3 (current)" })).toBeVisible();
    await expect(canvas.queryByRole("tabpanel", { name: "Changes" })).not.toBeInTheDocument();
  },
};

export const MissingEventSnapshot: Story = {
  args: { scenario: "missingEvent" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "View recorded change" }));
    await expect(canvas.getByRole("region", { name: /^Recorded material/ })).toBeVisible();
    await expect(canvas.queryByRole("tab", { name: "Changes" })).not.toBeInTheDocument();
  },
};
