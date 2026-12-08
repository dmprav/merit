import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { expect, fn, waitFor, within } from "storybook/test";

import { MessagesProvider } from "@merit/i18n";

import { Button } from "../../components/button/button";
import { Count } from "../../components/count/count";
import {
  DescriptionList,
  DescriptionListItem,
} from "../../components/description-list/description-list";
import { DialogContent, ModalDialog } from "../../components/dialog/dialog";
import { Icon } from "../../components/icon/icon";
import { Reading, Stack } from "../../components/layout/layout";
import { Text } from "../../components/text/text";
import { ApplicationPage, ApplicationStage } from "../application-shell/application-shell";
import { JudgmentChoice } from "../judgment/judgment";
import { PageHeader } from "../page-header/page-header";
import { PersonIdentity } from "../person-identity/person-identity";
import {
  ReferencePane as ReferencePaneFrame,
  ReferenceSwitcher,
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

/** The summaries beside an application, as the work pane shows them. */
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

const Workspace = ({
  reference,
  work,
  toolbar,
}: {
  reference: ReactNode;
  work: ReactNode;
  toolbar?: ReactNode;
}) => (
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
        <ReferencePaneFrame label="Submission" toolbar={toolbar}>
          {reference}
        </ReferencePaneFrame>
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
      <Stack gap={3}>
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

/** Assessments beside an application: ruled entries inside sections set wider apart. */
const Assessments = () => (
  <Sections
    footer={
      <Button variant="quiet" alignment="start">
        Request history <Count>1</Count>
      </Button>
    }
  >
    <Section title="Reviewer assessments" count={2}>
      <Stack gap={3} divided="between">
        {["Sam Morgan", "Jules Patel"].map((reviewer) => (
          <article key={reviewer} aria-label={`Assessment by ${reviewer}`}>
            <PersonIdentity name={reviewer} nameAs="outline" />
            <Reading as="p" prose={false}>
              The activities fit the round and the free venue makes the budget credible.
            </Reading>
          </article>
        ))}
      </Stack>
    </Section>
    <Section title="Awaiting assessments" count={1}>
      <PersonIdentity name="Dana Reed" nameAs="outline" description="Awaiting assessment" />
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
      <PageHeader title="Applicant guidance" />
      <Sections>
        <Section title="Purpose">
          <Reading as="p">Support projects that bring neighbours together.</Reading>
        </Section>
        <Section title="Eligibility">
          <Sections>
            <Section title="Applicant organisations">
              <Stack gap={3}>
                <Reading as="p">Who may apply for funding in this round.</Reading>
                <Sections>
                  <Section title="Registered charities">
                    <Reading as="p">Registration number and latest accounts.</Reading>
                  </Section>
                  <Section title="A long section title that wraps onto a second line in a narrow column">
                    <Text as="p" variant="missing">
                      No guidance yet
                    </Text>
                  </Section>
                </Sections>
              </Stack>
            </Section>
            <Section title="Eligible activities">
              <Reading as="p">Work the funding may and may not pay for.</Reading>
            </Section>
          </Sections>
        </Section>
      </Sections>
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 2, name: "Eligibility" })).toBeVisible();
    await expect(
      canvas.getByRole("heading", { level: 3, name: "Applicant organisations" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("heading", { level: 4, name: "Registered charities" }),
    ).toBeVisible();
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

/**
 * A reference pane beside an application keeps the scale of the material it shows. Its bar holds
 * a toolbar, so its sections start at h2 and are set 48px apart without a rule: the ruled entries
 * inside a section read as closer than the sections.
 */
export const ReferencePane: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <Workspace
      reference={<Assessments />}
      work={<ApplicationSummaries />}
      toolbar={
        <ReferenceSwitcher
          label="Reference"
          triggerLabel={(name) => `Reference material: ${name}`}
          options={{ assessments: "Reviewer assessments" }}
          selected="assessments"
          onChange={fn()}
        />
      }
    />
  ),
  play: async ({ canvas }) => {
    const reference = canvas.getByRole("group", { name: "Submission" });
    await expect(
      within(reference).getByRole("heading", { level: 2, name: "Reviewer assessments 2" }),
    ).toBeVisible();
    await expect(
      within(reference).getByRole("heading", { level: 3, name: "Sam Morgan" }),
    ).toBeVisible();
  },
};

/**
 * Parallel sections read against each other, such as two versions of a record, sit side by side
 * where the set has room. In a narrow pane they stack, set apart by the frame's boundary.
 */
export const Columns: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <Workspace
      reference={
        <Sections layout="columns">
          {[
            ["Version 1", "€24,000", "Weekly shared meals for 60 residents."],
            ["Version 2 (current)", "€28,000", "Weekly shared meals, with accessible transport."],
          ].map(([version, requested, summary]) => (
            <Section key={version} title={version}>
              <Stack gap={3}>
                <DescriptionList layout="rows">
                  <DescriptionListItem label="Requested amount">{requested}</DescriptionListItem>
                </DescriptionList>
                <Section title="Community need">
                  <Reading as="p">{summary}</Reading>
                </Section>
              </Stack>
            </Section>
          ))}
        </Sections>
      }
      work={<ApplicationSummaries />}
    />
  ),
  play: async ({ canvas }) => {
    const reference = canvas.getByRole("group", { name: "Submission" });
    const before = within(reference).getByRole("region", { name: "Version 1" });
    const after = within(reference).getByRole("region", { name: "Version 2 (current)" });
    await expect(before).toBeVisible();
    await expect(after).toBeVisible();
    // Each version repeats its sections, which stay unnamed groups so no landmark is listed twice.
    await expect(
      within(reference).queryByRole("region", { name: "Community need" }),
    ).not.toBeInTheDocument();
    await expect(within(before).getByRole("heading", { name: "Community need" })).toBeVisible();
    // Side by side where the set is at least 36rem wide; stacked below the first otherwise.
    const set = before.closest("[data-sections]")!;
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const wide = set.getBoundingClientRect().width >= 36 * rem;
    const [first, second] = [before.getBoundingClientRect(), after.getBoundingClientRect()];
    if (wide) {
      await expect(second.left, "the versions sit side by side").toBeGreaterThanOrEqual(
        first.right,
      );
      await expect(second.top, "side-by-side versions share a top edge").toBe(first.top);
    } else {
      await expect(second.top, "the versions stack").toBeGreaterThanOrEqual(first.bottom);
    }
  },
};

/** A reference pane titled in its own bar starts its sections one level lower, at h3. */
export const TitledReferencePane: Story = {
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

/** A dialog's sections are compact and ruled, like a work pane's. */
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
