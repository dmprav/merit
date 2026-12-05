import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { expect, fn, waitFor, within } from "storybook/test";

import { MessagesProvider } from "@merit/i18n";

import { Button } from "../../components/button/button";
import {
  DescriptionList,
  DescriptionListItem,
} from "../../components/description-list/description-list";
import {
  DialogContent,
  ModalDialog,
  SidePanel as SidePanelFrame,
} from "../../components/dialog/dialog";
import { Icon } from "../../components/icon/icon";
import { Reading, Stack } from "../../components/layout/layout";
import { Text } from "../../components/text/text";
import { ApplicationPage, ApplicationStage } from "../application-shell/application-shell";
import { JudgmentChoice } from "../judgment/judgment";
import { PageHeader } from "../page-header/page-header";
import { PersonIdentity } from "../person-identity/person-identity";
import {
  ReferencePane as ReferencePaneFrame,
  ReferenceWorkspace,
  WorkPane as WorkPaneFrame,
} from "../reference-workspace/reference-workspace";
import { Section, Sections } from "./sections";
import styles from "./sections.stories.module.css";

const meta = {
  title: "Patterns/Sections",
  component: Section,
  subcomponents: { Sections },
  tags: ["!autodocs"],
  parameters: { controls: { disable: true } },
  args: { title: "Application details" },
  decorators: [
    (Story) => (
      <MessagesProvider messages={{}}>
        <Story />
      </MessagesProvider>
    ),
  ],
} satisfies Meta<typeof Section>;

export default meta;

type Story = StoryObj<typeof meta>;

const onChooseJudgment = fn();

const longTitle =
  "Manager recommendation for the Local Connections 2027 community partnerships round";

/** The summaries beside an application, as the work pane and side panels show them. */
const ApplicationSummaries = ({ footer }: { footer?: ReactNode }) => (
  <Sections footer={footer}>
    <Section
      title="Application details"
      actions={
        <Button variant="quiet" iconOnly aria-label="Edit application details">
          <Icon name="edit" />
        </Button>
      }
    >
      <DescriptionList layout="rows">
        <DescriptionListItem label="Applicant">Saturday Repair Collective</DescriptionListItem>
        <DescriptionListItem label="Applicant contact">
          <PersonIdentity name="Maya Thompson" />
        </DescriptionListItem>
        <DescriptionListItem label="Requested amount">€22,000</DescriptionListItem>
      </DescriptionList>
    </Section>
    <Section title="Staff summary">
      <Text as="p" variant="missing">
        No staff summary yet
      </Text>
    </Section>
    <Section
      title="Review"
      count={2}
      meta="1 outdated review, 1 awaiting review"
      actions={
        <>
          <Button variant="quiet">
            <Icon name="add" />
            Add
          </Button>
          <Button variant="quiet">All assessments</Button>
        </>
      }
    >
      <JudgmentChoice
        author="Sam Morgan"
        onPress={onChooseJudgment}
        summary={
          <>
            <strong>Fund</strong>
            <span>Proposed amount: €18,000</span>
          </>
        }
        basis={<span>Based on an earlier submission</span>}
      />
    </Section>
    <Section title={longTitle}>
      <Reading as="p" prose={false}>
        Fund at €18,000: the venue quote covers twelve workshops, and the reduced amount keeps the
        round within its budget while the applicant confirms the second venue.
      </Reading>
    </Section>
  </Sections>
);

const Workspace = ({ reference, work }: { reference: ReactNode; work: ReactNode }) => (
  <ApplicationStage>
    <ApplicationPage
      contained
      locationKey="sections"
      breadcrumb={null}
      breadcrumbLabel="Breadcrumb"
    >
      <ReferenceWorkspace
        header={
          <PageHeader
            density="compact"
            title="Saturday Repair Collective"
            description="Version 3 submitted 4 March"
          />
        }
      >
        <ReferencePaneFrame label="Submission">{reference}</ReferencePaneFrame>
        <WorkPaneFrame label="Application work">{work}</WorkPaneFrame>
      </ReferenceWorkspace>
    </ApplicationPage>
  </ApplicationStage>
);

const submission = (
  <Reading as="p">
    We run free repair workshops on Saturdays, where neighbours bring broken household items and
    learn to fix them with volunteer repairers.
  </Reading>
);

/** The submission's questions and answers, as a reference pane or reading dialog shows them. */
const Answers = () => (
  <Sections>
    <Section title="Project summary">
      <p>
        Twelve monthly repair workshops in the community centre, open to anyone, with tools, parts
        and volunteer repairers provided.
      </p>
    </Section>
    <Section title="Who will benefit, and how will you reach people who have not taken part in community activities before?">
      <Stack>
        <p>
          Households on low incomes in the estate around the centre. We will leaflet every door and
          partner with the food bank, which already sees many of the families we want to reach.
        </p>
        <Section title="Evidence of need">
          <p>27 expressions of interest after a pilot session in October.</p>
        </Section>
      </Stack>
    </Section>
    <Section title="Budget notes">
      <Text as="p" variant="missing">
        No answer given
      </Text>
    </Section>
  </Sections>
);

/** A page's sections are separated by space; their headings outrank the text under them. */
export const Page: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <ApplicationPage locationKey="sections" breadcrumb={null} breadcrumbLabel="Breadcrumb">
      <PageHeader
        title="Local Connections"
        description="Prepare the evidence and recommendations for committee."
      />
      <Sections footer={<Button variant="secondary">Open the round overview</Button>}>
        <Section title="Purpose">
          <Reading as="p">
            Support local projects that bring neighbours together and make community spaces more
            accessible.
          </Reading>
        </Section>
        <Section title="Applications" count={0}>
          <Text as="p" variant="missing">
            No applications yet
          </Text>
        </Section>
        <Section
          title={longTitle}
          actions={<Button variant="secondary">Edit recommendation</Button>}
        >
          <Reading as="p">Long headings and their actions wrap within the page.</Reading>
        </Section>
      </Sections>
    </ApplicationPage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: "Purpose" })).toBeVisible();
    await expect(canvas.getByRole("heading", { level: 2, name: "Applications 0" })).toBeVisible();
  },
};

/** Sections nest down the outline: each one level below the section it sits in. */
export const Nesting: Story = {
  render: () => (
    <div className={styles.page}>
      <PageHeader title="Assessment guidance" />
      <Sections>
        <Section title="Purpose">
          <Reading as="p">Support projects that bring neighbours together.</Reading>
        </Section>
        <Section title="Assessment criteria">
          <Sections>
            <Section title="Community need">
              <Stack>
                <Reading as="p">How clearly the proposal shows who it serves.</Reading>
                <Sections>
                  <Section title="Evidence">
                    <Reading as="p">Survey results and letters of support.</Reading>
                  </Section>
                  <Section title="A long criterion title that wraps onto a second line in a narrow column">
                    <Text as="p" variant="missing">
                      No guidance yet
                    </Text>
                  </Section>
                </Sections>
              </Stack>
            </Section>
            <Section title="Deliverability">
              <Reading as="p">Whether the plan, people and budget can deliver the work.</Reading>
            </Section>
          </Sections>
        </Section>
      </Sections>
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { level: 2, name: "Assessment criteria" }),
    ).toBeVisible();
    await expect(canvas.getByRole("heading", { level: 3, name: "Community need" })).toBeVisible();
    await expect(canvas.getByRole("heading", { level: 4, name: "Evidence" })).toBeVisible();
  },
};

/**
 * In the work pane beside an application, quiet headings share the size of the entries under
 * them, so a subtle rule marks each boundary. The footer's action follows the last section.
 */
export const WorkPane: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <Workspace
      reference={submission}
      work={
        <ApplicationSummaries footer={<Button variant="secondary">Start recommendation</Button>} />
      }
    />
  ),
  play: async ({ canvas }) => {
    const details = canvas.getByRole("region", { name: "Application details" });
    await expect(within(details).getByRole("heading", { level: 3 })).toBeVisible();
    await expect(canvas.getByRole("region", { name: /Review/ })).toHaveTextContent(
      "1 outdated review, 1 awaiting review",
    );
    // Headings line up at the start of the pane, whether or not their section has actions.
    const label = canvas.getByRole("heading", { name: "Application details" });
    const value = canvas.getByText("Applicant");
    await expect(label.getBoundingClientRect().left).toBe(value.getBoundingClientRect().left);
    // Header rows keep one height, so the space between sections stays equal.
    const summary = canvas.getByRole("heading", { name: "Staff summary" });
    await expect(summary.parentElement!.getBoundingClientRect().height).toBe(
      label.parentElement!.getBoundingClientRect().height,
    );
  },
};

/** A reference pane keeps the scale of the material it shows, with space between sections. */
export const ReferencePane: Story = {
  parameters: { layout: "fullscreen" },
  render: () => <Workspace reference={<Answers />} work={<ApplicationSummaries />} />,
  play: async ({ canvas }) => {
    const reference = canvas.getByRole("group", { name: "Submission" });
    await expect(within(reference).getByRole("region", { name: "Project summary" })).toBeVisible();
    await expect(
      within(reference).getByRole("heading", { level: 4, name: "Evidence of need" }),
    ).toBeVisible();
  },
};

/** Related records in a side panel: compact, ruled sections that are groups, not landmarks. */
export const SidePanel: Story = {
  render: () => (
    <SidePanelFrame title="Application summary" trigger={null} isOpen>
      <DialogContent>
        <ApplicationSummaries />
      </DialogContent>
    </SidePanelFrame>
  ),
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement.ownerDocument.body).getByRole("dialog", {
      name: "Application summary",
    });
    // The panel fades in; wait for it before checking what the reader sees.
    await waitFor(() =>
      expect(within(panel).getByRole("heading", { level: 3, name: "Staff summary" })).toBeVisible(),
    );
    await expect(within(panel).queryByRole("region", { name: "Staff summary" })).toBeNull();
  },
};

/** A dialog's sections are compact and ruled, like a side panel's. */
export const Dialog: Story = {
  render: () => (
    <ModalDialog title="Application summary" trigger={null} isOpen>
      <DialogContent>
        <ApplicationSummaries />
      </DialogContent>
    </ModalDialog>
  ),
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog", {
      name: "Application summary",
    });
    await waitFor(() =>
      expect(within(dialog).getByRole("heading", { level: 3, name: "Review 2" })).toBeVisible(),
    );
  },
};

/**
 * A reading dialog keeps section headings at least as large as the reading text and separates
 * sections by space, like a page.
 */
export const ReadingDialog: Story = {
  render: () => (
    <ModalDialog title="Current submission" trigger={null} isOpen>
      <DialogContent reading>
        <Answers />
      </DialogContent>
    </ModalDialog>
  ),
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog", {
      name: "Current submission",
    });
    await waitFor(() =>
      expect(
        within(dialog).getByRole("heading", { level: 4, name: "Evidence of need" }),
      ).toBeVisible(),
    );
  },
};
