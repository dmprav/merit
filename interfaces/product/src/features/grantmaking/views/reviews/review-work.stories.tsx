import type { Meta, StoryObj } from "@storybook/react-vite";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { expect, mocked, waitFor, within } from "storybook/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { ApplicationView } from "@merit/grantmaking-web/applications";
import { GrantmakingDrafts } from "@merit/grantmaking-web/drafts";
import { ApplicationContainedPreview } from "@merit/grantmaking-web/testing";
import { roundView } from "@merit/grantmaking/api";
import { getExampleRound } from "@merit/grantmaking/examples";
import { formatTimestamp } from "@merit/i18n/format";
import { encodeMoney, fromMinorUnits } from "@merit/money";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { type ReviewState } from "@merit/reviews/domain";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import { StoryEnvironment } from "../../../../../tests/storybook";
import { configureContacts } from "../../../contacts/contacts.story-fixtures";
import { readContacts } from "../../../contacts/data/server/contacts.functions";
import { workspaceReviewData } from "../../data/reviews/workspace-data";
import { saveReview } from "../../data/server/reviews/reviews.functions";

const round = getExampleRound();
const sam = "60000000-0000-4000-8000-000000000001";
const jules = "60000000-0000-4000-8000-000000000002";
const recorder = { userId: "dana", name: "Dana Reed", recordedAt: "2027-01-16T10:00:00Z" };
const originalVersion: ReviewState["assessments"][number]["versions"][number] = {
  content: {
    applicationVersion: materialVersionSchema.parse(1),
    criteriaVersion: criteriaVersionSchema.parse(1),
    date: "2027-01-16",
    position: "Fund",
    amount: encodeMoney(fromMinorUnits(1800000n)),
    reasoning:
      "The activities fit the round and there is initial interest. The free venue makes the budget credible.",
    observations: [],
  },
  criteria: round.criteria,
  recorder,
  note: "",
};
const correctedReasoning = "The revised venue costs are supported by a written quote.";
const correctedVersion = {
  ...originalVersion,
  content: { ...originalVersion.content, reasoning: correctedReasoning },
};

const makeReviews = (withCorrection: boolean): ReviewState => ({
  revision: reviewRevisionSchema.parse(withCorrection ? 3 : 2),
  assessments: [
    {
      id: "9e1d976a-d388-54dc-9be1-a5f56aaf137c",
      contactId: sam,
      reviewer: "Sam Morgan",
      requestId: null,
      previousId: null,
      versions: withCorrection ? [originalVersion, correctedVersion] : [originalVersion],
    },
  ],
  requests: [
    {
      id: "5ea76169-e813-551f-b684-ea008fc5f03a",
      contactId: jules,
      reviewer: "Jules Patel",
      applicationVersion: materialVersionSchema.parse(1),
      criteriaVersion: criteriaVersionSchema.parse(1),
      criteria: round.criteria,
      status: "outstanding",
      recorder,
      closedBy: null,
    },
  ],
});

/** Two reviewers' assessments, one corrected twice, so the history lists several entries. */
const makeManyVersions = (): ReviewState => {
  const base = makeReviews(true);
  const secondCorrection = {
    ...correctedVersion,
    content: {
      ...correctedVersion.content,
      reasoning: "A second correction after the site visit.",
    },
  };
  return {
    ...base,
    assessments: [
      {
        ...base.assessments[0]!,
        versions: [originalVersion, correctedVersion, secondCorrection],
      },
      {
        id: "9e1d976a-d388-54dc-9be1-a5f56aaf137d",
        contactId: jules,
        reviewer: "Jules Patel",
        requestId: null,
        previousId: null,
        versions: [originalVersion],
      },
    ],
    requests: [],
  };
};

const submittedReviews = makeReviews(false);
const correctedReviews = makeReviews(true);

const ReviewsPreview = ({
  initialReviews = submittedReviews,
  refreshFailure = false,
  concurrentChange = false,
  concurrentCancellation = false,
}: {
  initialReviews?: ReviewState;
  refreshFailure?: boolean;
  concurrentChange?: boolean;
  concurrentCancellation?: boolean;
}) => {
  const client = useQueryClient();
  const [state, setState] = useState(initialReviews);
  const transport = workspaceReviewData(client, "alder", "workshop-saturdays", false);
  const application = roundView({
    ...round,
    applications: [{ ...round.applications[2]!, reviews: state }],
  }).applications[0]!;

  return (
    <ApplicationContainedPreview locationKey={application.title}>
      <ApplicationView
        application={application}
        round={round}
        tab="reviews"
        reviewData={{
          ...transport,
          save: async (change, baseline) => {
            const result = await transport.save(change, baseline);
            if (result.status !== "ok") {
              return result;
            }
            const contacts = await readContacts({ data: { workspaceSlug: "alder" } });
            // Reflect successful mock writes so the preview remains usable after saving.
            setState((current) => {
              const next = structuredClone(current);
              next.revision = result.revision;
              const contact =
                "contactId" in change && contacts.status === "ok"
                  ? contacts.contacts.find((item) => item.id === change.contactId)
                  : undefined;
              if (change.action === "request") {
                const replaced = next.requests.find((item) => item.id === change.replacesId);
                if (replaced) {
                  replaced.status = "cancelled";
                  replaced.closedBy = recorder;
                }
                next.requests.push({
                  id: change.id,
                  contactId: change.contactId,
                  reviewer: contact?.name ?? "Reviewer",
                  applicationVersion: application.version,
                  criteriaVersion: round.criteriaVersion,
                  criteria: round.criteria,
                  status: "outstanding",
                  recorder,
                  closedBy: null,
                });
              } else if (change.action === "cancel") {
                const request = next.requests.find((item) => item.id === change.id);
                if (request) {
                  request.status = "cancelled";
                  request.closedBy = recorder;
                }
              } else {
                const version = {
                  content: change.content,
                  criteria:
                    round.criteriaHistory.find(
                      (item) => item.version === change.content.criteriaVersion,
                    )?.criteria ?? null,
                  recorder,
                  note: change.action === "edit" ? change.note : "",
                };
                if (change.action === "edit") {
                  next.assessments.find((item) => item.id === change.id)?.versions.push(version);
                } else {
                  next.assessments.push({
                    id: change.id,
                    contactId: change.contactId,
                    reviewer: contact?.name ?? "Reviewer",
                    requestId: change.requestId,
                    previousId: change.previousId,
                    versions: [version],
                  });
                  const request = next.requests.find((item) => item.id === change.requestId);
                  if (request) {
                    request.status = "received";
                    request.closedBy = recorder;
                  }
                }
              }
              return next;
            });
            return result;
          },
          refresh: async () => {
            if (refreshFailure) {
              throw new Error("Preview refresh failure");
            }
            if (concurrentChange) {
              setState((current) => {
                if (current.revision !== initialReviews.revision) {
                  return current;
                }
                const target = current.assessments[0];
                const latestVersion = target?.versions.at(-1);
                return {
                  ...current,
                  revision: reviewRevisionSchema.parse(current.revision + 1),
                  assessments:
                    target && latestVersion
                      ? [
                          {
                            ...target,
                            versions: [
                              ...target.versions,
                              {
                                ...latestVersion,
                                content: {
                                  ...latestVersion.content,
                                  reasoning:
                                    "Concurrent update recorded by another colleague while you were editing.",
                                },
                              },
                            ],
                          },
                          ...current.assessments.slice(1),
                        ]
                      : current.assessments,
                };
              });
            }
            if (concurrentCancellation) {
              setState((current) => ({
                ...current,
                revision: reviewRevisionSchema.parse(current.revision + 1),
                requests: current.requests.map((request) =>
                  request.contactId === jules && request.status === "outstanding"
                    ? { ...request, status: "cancelled", closedBy: recorder }
                    : request,
                ),
              }));
            }
            await transport.refresh();
          },
        }}
        intakeState={{ revision: 0, workingRevision: null, history: [] }}
      />
    </ApplicationContainedPreview>
  );
};

const meta = {
  title: "Features/Applications/Manage reviews",
  tags: ["!autodocs"],
  component: ReviewsPreview,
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
  beforeEach: () => {
    mocked(saveReview).mockImplementation(async ({ data }) => ({
      status: "ok",
      revision: reviewRevisionSchema.parse(data.expectedRevision + 1),
    }));
    configureContacts([
      {
        id: sam,
        publicId: "d5p8r3x6y2ce",
        name: "Sam Morgan",
        email: "sam@example.test",
        affiliation: "",
        archived: false,
        revision: 0,
        applicationTitles: [],
      },
      {
        id: jules,
        publicId: "g8s3v6a9b5fh",
        name: "Jules Patel",
        email: "jules@example.test",
        affiliation: "",
        archived: false,
        revision: 0,
        applicationTitles: [],
      },
    ]);
  },
} satisfies Meta<typeof ReviewsPreview>;

export default meta;

type Story = StoryObj<typeof meta>;

type Context = Parameters<NonNullable<Story["play"]>>[0];

/** Records an assessment from the review section's Add menu. */
const recordAssessment = async ({
  canvas,
  canvasElement,
  userEvent,
}: Pick<Context, "canvas" | "canvasElement" | "userEvent">) => {
  await userEvent.click(canvas.getByRole("button", { name: "Add" }));
  await userEvent.click(
    await within(canvasElement.ownerDocument.body).findByRole("menuitem", {
      name: "Record assessment",
    }),
  );
};

export const ChangedApplication: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("article", { name: "Assessment by Sam Morgan" })).toBeVisible();
    await expect(
      within(canvas.getByRole("article", { name: "Assessment by Sam Morgan" })).getByText(
        "Based on an earlier submission",
      ),
    ).toBeVisible();
    await expect(canvas.getByRole("heading", { name: /Awaiting assessments/ })).toBeVisible();
  },
};

/** Requests with no assessment yet show only the awaiting section; no empty assessments section. */
export const AwaitingFirstAssessment: Story = {
  args: { initialReviews: { ...submittedReviews, assessments: [] } },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { level: 2, name: /Awaiting assessments/ }),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("heading", { name: /Reviewer assessments/ }),
    ).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: /Request history/ })).toBeVisible();
  },
};

/** Lets browser checks release the contact response after the search has taken focus. */
export const LoadingReviewContacts: Story = {
  beforeEach: () => {
    const read = mocked(readContacts).getMockImplementation()!;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = () => resolve();
    });

    window.addEventListener("story:release-review-contacts", release, { once: true });
    mocked(readContacts).mockImplementation(async (options) => {
      await ready;
      return read(options);
    });
    return () => {
      window.removeEventListener("story:release-review-contacts", release);
      release();
    };
  },
};

/** Another manager has cancelled the same request by the time the save responds. */
export const CancellationConflict: Story = {
  args: { concurrentCancellation: true },
  beforeEach: () => {
    const save = mocked(saveReview).getMockImplementation()!;
    let resolve!: () => void;
    const promise = new Promise<void>((complete) => {
      resolve = complete;
    });
    window.addEventListener("story:resolve-cancellation-conflict", resolve, { once: true });
    mocked(saveReview).mockImplementation(async (options) => {
      if (options.data.change.action !== "cancel") {
        return save(options);
      }
      await promise;
      return { status: "conflict" };
    });
    return () => {
      window.removeEventListener("story:resolve-cancellation-conflict", resolve);
      resolve();
    };
  },
};

export const RecordingAssessment: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await recordAssessment({ canvas, canvasElement, userEvent });
    const dialog = within(canvasElement.ownerDocument.body).getByRole("form", {
      name: "Record assessment",
    });

    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "Assessment text" })).toBeVisible(),
    );
    await expect(within(dialog).getByRole("button", { name: "Save assessment" })).toBeVisible();
  },
};

export const DraftRecovery: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    await recordAssessment({ canvas, canvasElement, userEvent });
    await userEvent.type(
      within(page.getByRole("form")).getByRole("textbox", { name: "Assessment text" }),
      "The venue costs need clarification.",
    );
    await userEvent.click(
      within(page.getByRole("form", { name: "Record assessment" })).getByRole("button", {
        name: "Close",
      }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Resume editing" }));

    await expect(
      within(page.getByRole("form")).getByRole("textbox", { name: "Assessment text" }),
    ).toHaveValue("The venue costs need clarification.");
  },
};

export const AddingRequest: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add" }));
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole("menuitem", {
        name: "Request review",
      }),
    );
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: "Request review",
    });

    await waitFor(() =>
      expect(
        within(dialog).getByText("Choose a reviewer to record a request. No message is sent."),
      ).toBeVisible(),
    );
    await expect(within(dialog).getByRole("textbox", { name: "Find a contact" })).toBeVisible();
    await expect(within(dialog).getByRole("option", { name: /Jules Patel/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

export const RequestHistory: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /Request history/ }));
    const details = within(
      within(canvasElement.ownerDocument.body).getByRole("region", { name: "Request history" }),
    );

    await waitFor(() => expect(details.getByText("Added by Dana Reed")).toBeVisible());
    await expect(details.getByText(formatTimestamp(recorder.recordedAt, "en-GB"))).toHaveAttribute(
      "datetime",
      recorder.recordedAt,
    );
  },
};

export const CreateReviewer: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await recordAssessment({ canvas, canvasElement, userEvent });
    const page = within(canvasElement.ownerDocument.body);
    const form = within(page.getByRole("form", { name: "Record assessment" }));

    await expect(form.queryByRole("button", { name: "Add contact" })).not.toBeInTheDocument();

    await userEvent.click(form.getByRole("button", { name: /Reviewer/ }));
    await userEvent.click(page.getByRole("button", { name: "Add contact" }));
    const contactDialog = page.getByRole("dialog", { name: "Add contact" });
    const contact = within(contactDialog);

    await waitFor(() => expect(contact.getByRole("textbox", { name: "Name" })).toBeVisible());
  },
};

export const CriterionNotes: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const pending = within(canvas.getByRole("article", { name: "Jules Patel" }));
    await userEvent.click(pending.getByRole("button", { name: "Request actions for Jules Patel" }));
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole("menuitem", {
        name: "Record assessment",
      }),
    );
    const dialog = within(within(canvasElement.ownerDocument.body).getByRole("form"));
    await userEvent.click(dialog.getByRole("button", { name: "Add criterion notes" }));
    await userEvent.type(
      dialog.getByRole("textbox", { name: round.criteria![0]!.title }),
      "The proposal connects people through regular shared activities.",
    );

    await expect(dialog.getByRole("group", { name: "Notes by criterion" })).toBeVisible();

    const note = dialog.getByRole("textbox", { name: round.criteria![0]!.title });

    await expect(note).toHaveFocus();
    await expect(note.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      dialog.getByRole("button", { name: "Save assessment" }).getBoundingClientRect().top,
    );
  },
};

export const ReplacingReviewer: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Request actions for Jules Patel" }));
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(page.getByRole("menuitem", { name: "Replace reviewer" }));
    const picker = within(page.getByRole("dialog", { name: "Replace reviewer" }));

    await waitFor(() =>
      expect(picker.getByRole("textbox", { name: "Find a contact" })).toBeVisible(),
    );
    await expect(picker.getByRole("option", { name: /Jules Patel/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

const correctAssessment = async ({ canvas, canvasElement, userEvent }: Context) => {
  const page = within(canvasElement.ownerDocument.body);
  await userEvent.click(canvas.getByRole("button", { name: "Assessment actions for Sam Morgan" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Edit recorded assessment" }));
  const dialog = within(await page.findByRole("complementary", { name: "Application workspace" }));
  await userEvent.clear(dialog.getByRole("textbox", { name: "Assessment text" }));
  await userEvent.paste(correctedReasoning);
  return dialog;
};

const saveCorrection = async (context: Context) => {
  const dialog = await correctAssessment(context);
  await context.userEvent.click(dialog.getByRole("button", { name: "Save assessment" }));
  return dialog;
};

export const CorrectingAssessment: Story = {
  play: async (context) => {
    await correctAssessment(context);
  },
};
export const AssessmentHistory: Story = { args: { initialReviews: correctedReviews } };
export const ManyRecordedVersions: Story = {
  args: { initialReviews: makeManyVersions() },
};
export const Saving: Story = {
  beforeEach: () => {
    mocked(saveReview).mockImplementation(() => new Promise(() => {}));
  },
  play: async (context) => {
    const dialog = await saveCorrection(context);
    await expect(dialog.getByRole("button", { name: "Save assessment" })).toBeDisabled();
  },
};
export const SaveFailure: Story = {
  beforeEach: () => {
    mocked(saveReview).mockResolvedValueOnce({ status: "unavailable" });
  },
  play: async (context) => {
    const dialog = await saveCorrection(context);
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Your changes are preserved");
    await expect(dialog.getByRole("textbox", { name: "Assessment text" })).toHaveValue(
      "The revised venue costs are supported by a written quote.",
    );
  },
};
export const ConcurrentChanges: Story = {
  args: { concurrentChange: true },
  beforeEach: () => {
    mocked(saveReview).mockResolvedValueOnce({ status: "conflict" });
  },
  play: async (context) => {
    const dialog = await saveCorrection(context);
    await waitFor(async () =>
      expect(await dialog.findByRole("button", { name: "Save my assessment" })).toBeVisible(),
    );
    await expect(
      await within(context.canvasElement.ownerDocument.body).findByRole("alertdialog", {
        name: "The review changed before your assessment could be saved. Your draft is still here.",
      }),
    ).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: "Assessment text" })).toHaveValue(
      "The revised venue costs are supported by a written quote.",
    );
    await expect(dialog.getByRole("button", { name: "Save my assessment" })).toBeEnabled();
  },
};
export const SavedButRefreshFailed: Story = {
  args: { refreshFailure: true },
  play: async (context) => {
    const form = await correctAssessment(context);
    await context.userEvent.click(
      context.canvas.getByRole("button", { name: /^Reference material:/ }),
    );
    await context.userEvent.click(
      within(context.canvasElement.ownerDocument.body).getByRole("menuitem", {
        name: "Applicant submission",
      }),
    );
    await context.userEvent.click(form.getByRole("button", { name: "Save assessment" }));
    await waitFor(() =>
      expect(
        within(context.canvasElement.ownerDocument.body).queryByRole("form"),
      ).not.toBeInTheDocument(),
    );
    // The failed read retries quietly for about four seconds before it is reported.
    const toast = await within(context.canvasElement.ownerDocument.body).findByRole(
      "alertdialog",
      { name: "Saved, but the latest reviews could not be loaded." },
      { timeout: 8000 },
    );
    await expect(within(toast).getByRole("button", { name: "Refresh" })).toBeEnabled();
  },
};
