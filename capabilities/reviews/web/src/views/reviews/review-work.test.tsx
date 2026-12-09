import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import type { ContactsSource } from "@merit/contacts-web/contracts";
import { ContactDrafts } from "@merit/contacts-web/drafts";
import { ContactsProvider } from "@merit/contacts-web/provider";
import { readDraftStorage, seedDraftStorage } from "@merit/drafts/testing";
import { createQueryClient } from "@merit/query";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { makeAssessment } from "@merit/reviews/testing/fixtures";
import { criteriaVersionSchema } from "@merit/rounds/domain";
import { waitForWithTimers } from "@merit/test-support/ui/timers";
import { Toasts } from "@merit/ui/toast";

import type { ManagerReviewerData } from "../../contracts/reviewer";
import type { ReviewData } from "../../contracts/reviews";
import { reviewDraftSchema, useReviewDrafts } from "../../controllers/reviews/drafts";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { GrantmakingDrafts } from "../../testing/providers";
import { reviewerPage } from "../reviewer/reviewer.story-fixtures";
import { ReviewWork, type ReviewWorkProps } from "./review-work";

// jsdom cannot scroll a newly revealed writing field into view.

const criteria = [
  {
    id: "7bb21220-ecc6-5a1b-9eec-1a47e5e66bc4",
    title: "Local benefit",
    description: "Who benefits from the project?",
  },
];
const assessment = makeAssessment({
  versions: [
    {
      content: {
        applicationVersion: 1,
        criteriaVersion: 1,
        date: null,
        position: null,
        amount: null,
        reasoning: "Local participation.",
        observations: [],
      },
      criteria,
      recorder: null,
      note: "",
    },
  ],
});
const application = makeApplication({
  version: 2,
  reviews: { revision: 3, requests: [], assessments: [assessment] },
});
const round = makeRound({ criteria, criteriaHistory: [{ version: 1, criteria }] });
const request = {
  id: "c0c0979c-33f6-591a-b26b-495748f4d457",
  contactId: "another-reviewer",
  reviewer: "Pat Reviewer",
  applicationVersion: application.version,
  criteriaVersion: round.criteriaVersion,
  criteria: round.criteria,
  status: "outstanding" as const,
  recorder: null,
  closedBy: null,
};
const draftKey = "alder/b8q3w5j7c2df";
afterEach(() => {
  sessionStorage.clear();
  vi.useRealTimers();
});

const savedRefreshFailure = "Saved, but the latest reviews could not be loaded.";

const DraftRestoration = () => {
  const { ready } = useReviewDrafts();
  return <output aria-label="Draft restoration">{ready ? "ready" : "restoring"}</output>;
};

const renderReview = (
  overrides: Partial<ReviewWorkProps> = {},
  scope = "dana",
  contactsSource?: ContactsSource,
) => {
  const data: ReviewData = {
    draftKey,
    workspaceSlug: "alder",
    save: vi
      .fn<ReviewData["save"]>()
      .mockResolvedValue({ status: "ok", revision: reviewRevisionSchema.parse(1) }),
    refresh: vi.fn<ReviewData["refresh"]>().mockResolvedValue(undefined),
  };
  const props: ReviewWorkProps = { application, round, data, ...overrides };
  const client = createQueryClient();
  const view = render(<ReviewWork {...props} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <GrantmakingMessagesProvider>
          <GrantmakingDrafts storageScope={scope}>
            <DraftRestoration />
            {contactsSource ? (
              <ContactDrafts>
                <ContactsProvider source={contactsSource}>{children}</ContactsProvider>
              </ContactDrafts>
            ) : (
              children
            )}
          </GrantmakingDrafts>
          <Toasts />
        </GrantmakingMessagesProvider>
      </QueryClientProvider>
    ),
  });

  return { ...view, props, data, user: userEvent.setup() };
};

const openCorrection = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(
    await screen.findByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Edit recorded assessment" }));
  return within(await screen.findByRole("form", { name: "Edit recorded assessment" }));
};

it("shows an assessment and its basis with only review facts and no draft or query provider", () => {
  render(<ReviewWork application={application} round={round} />, {
    wrapper: GrantmakingMessagesProvider,
  });

  expect(
    screen.getByRole("article", { name: `Assessment by ${assessment.reviewer}` }),
  ).toBeVisible();
  expect(screen.getByText("Based on an earlier submission")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Assessment actions/ })).not.toBeInTheDocument();
});

it("offers distinct current and historical application bases and saves the selected version", async () => {
  const { user, data } = renderReview({
    application: { ...application, version: materialVersionSchema.parse(4) },
    availableApplicationVersions: [3, 4, 3].map((version) => materialVersionSchema.parse(version)),
  });
  const form = await openCorrection(user);
  await user.click(form.getByRole("button", { name: /Application material reviewed/ }));

  const options = screen.getAllByRole("option");
  const labels = ["Not known", "Version 4 (current)", "Version 3", "Version 1"];
  expect(options).toHaveLength(labels.length);
  options.forEach((option, index) => expect(option).toHaveAccessibleName(labels[index]));
  expect(screen.getByRole("option", { name: "Version 1" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await user.click(screen.getByRole("option", { name: "Version 3" }));
  await user.click(form.getByRole("button", { name: "Save assessment" }));

  const expectedContent: unknown = expect.objectContaining({ applicationVersion: 3 });
  expect(data.save).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "edit",
      content: expectedContent,
    }),
    expect.objectContaining({ applicationVersion: 4 }),
  );
});

it("closes an untouched assessment without leaving a resumable draft", async () => {
  const { user, data } = renderReview();
  const form = await openCorrection(user);
  await user.click(form.getByRole("button", { name: "Close" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "Resume editing" })).not.toBeInTheDocument();
  expect(data.save).not.toHaveBeenCalled();
});

it.each([
  { authoredBy: "manager", authorUserId: undefined, canRecord: true },
  { authoredBy: "reviewer", authorUserId: "sam", canRecord: false },
])(
  "offers the appropriate follow-up actions on a $authoredBy assessment and its request",
  async ({ authorUserId, canRecord }) => {
    const { user, data, props, rerender } = renderReview(
      {
        application: {
          ...application,
          reviews: { ...application.reviews, assessments: [{ ...assessment, authorUserId }] },
        },
      },
      "dana",
      followUpContacts,
    );
    vi.mocked(data.refresh).mockImplementation(async () => {
      rerender(
        <ReviewWork
          {...props}
          application={{
            ...props.application,
            reviews: {
              ...props.application.reviews,
              revision: reviewRevisionSchema.parse(application.reviews.revision + 1),
              requests: [
                { ...request, contactId: assessment.contactId, reviewer: assessment.reviewer },
              ],
            },
          }}
        />,
      );
    });
    await user.click(
      await screen.findByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
    );
    const menu = within(await screen.findByRole("menu"));
    expect(Boolean(menu.queryByRole("menuitem", { name: "Record follow-up assessment" }))).toBe(
      canRecord,
    );
    expect(Boolean(menu.queryByRole("menuitem", { name: "Edit recorded assessment" }))).toBe(
      canRecord,
    );
    await user.click(menu.getByRole("menuitem", { name: "Request follow-up" }));
    expect(data.save).toHaveBeenCalledWith(
      expect.objectContaining({ action: "request", contactId: assessment.contactId }),
      expect.anything(),
    );

    await user.click(
      await screen.findByRole("button", { name: `Request actions for ${assessment.reviewer}` }),
    );
    const requestMenu = within(await screen.findByRole("menu"));
    expect(requestMenu.getByRole("menuitem", { name: "Replace reviewer" })).toBeVisible();
    expect(requestMenu.getByRole("menuitem", { name: "Cancel request" })).toBeVisible();
    expect(Boolean(requestMenu.queryByRole("menuitem", { name: "Record assessment" }))).toBe(
      canRecord,
    );
    if (canRecord) {
      await user.keyboard("{Escape}");
      await user.click(
        screen.getByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "Record follow-up assessment" }),
      );
      const form = within(await screen.findByRole("form", { name: "Record assessment" }));
      await user.type(
        form.getByRole("textbox", { name: "Assessment text" }),
        "Follow-up judgment.",
      );
      await user.click(form.getByRole("button", { name: "Save assessment" }));
      expect(data.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: "record", requestId: request.id }),
        expect.anything(),
      );
    }
  },
);

const followUpContacts: ContactsSource = {
  scope: (workspace) => [workspace],
  readContact: vi.fn(),
  read: vi.fn().mockResolvedValue({
    status: "ok",
    workspaceName: "Alder",
    contacts: [assessment, request].map(({ contactId, reviewer }) => ({
      id: contactId,
      name: reviewer,
      email: `${contactId}@example.test`,
      affiliation: "",
      archived: false,
      revision: 0,
      applicationTitles: [],
    })),
  }),
  save: vi.fn(),
};

const addAssessment = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "Add" }));
  await user.click(await screen.findByRole("menuitem", { name: "Record assessment" }));
  return within(await screen.findByRole("form", { name: "Record assessment" }));
};

it.each([
  { authoredBy: "manager", earlierAuthor: "sam", latestAuthor: undefined },
  { authoredBy: "reviewer", earlierAuthor: undefined, latestAuthor: "sam" },
])(
  "uses the latest $authoredBy assessment to decide reviewer eligibility when recording",
  async ({ earlierAuthor, latestAuthor }) => {
    const latest = makeAssessment({
      ...assessment,
      id: "c0919f1f-09a3-4ee2-b61b-cd5882adb5e5",
      previousId: assessment.id,
      authorUserId: latestAuthor,
    });
    const { user } = renderReview(
      {
        application: {
          ...application,
          reviews: {
            ...application.reviews,
            assessments: [{ ...assessment, authorUserId: earlierAuthor }, latest],
          },
        },
      },
      "dana",
      followUpContacts,
    );

    const form = await addAssessment(user);
    await user.click(form.getByRole("button", { name: /Select a reviewer/i }));
    const previousReviewer = await screen.findByRole("option", { name: /^Sam/ });
    if (latestAuthor) {
      expect(previousReviewer).toHaveAttribute("aria-disabled", "true");
      await user.click(previousReviewer);
      expect(previousReviewer).toHaveAttribute("aria-selected", "false");
    } else {
      await user.click(previousReviewer);
      expect(form.getByRole("button", { name: /Sam/ })).toBeVisible();
      await user.click(form.getByRole("button", { name: /Sam/ }));
    }
    await user.click(await screen.findByRole("option", { name: /Pat Reviewer/ }));
    expect(form.getByRole("button", { name: /Pat Reviewer/ })).toBeVisible();
  },
);

it("preserves a record draft when its reviewer becomes ineligible", async () => {
  const first = renderReview({}, "dana", followUpContacts);
  const form = await addAssessment(first.user);
  await first.user.click(form.getByRole("button", { name: /Select a reviewer/i }));
  await first.user.click(await screen.findByRole("option", { name: /^Sam/ }));
  const reasoning = "An unfinished judgment.";
  await first.user.type(form.getByRole("textbox", { name: "Assessment text" }), reasoning);
  await first.user.click(form.getByRole("button", { name: "Close" }));
  await waitFor(async () =>
    expect(await readDraftStorage("dana", "reviews")).toMatchObject({
      [draftKey]: { values: { contactId: assessment.contactId, reasoning } },
    }),
  );
  first.unmount();

  const { user, data } = renderReview(
    {
      application: {
        ...application,
        reviews: {
          ...application.reviews,
          revision: reviewRevisionSchema.parse(application.reviews.revision + 1),
          assessments: [
            assessment,
            makeAssessment({
              ...assessment,
              id: "c0919f1f-09a3-4ee2-b61b-cd5882adb5e5",
              previousId: assessment.id,
              authorUserId: "sam",
            }),
          ],
        },
      },
    },
    "dana",
    followUpContacts,
  );
  await user.click(await screen.findByRole("button", { name: "Resume editing" }));
  const resumed = within(await screen.findByRole("form", { name: "Record assessment" }));
  expect(resumed.getByRole("textbox", { name: "Assessment text" })).toHaveValue(reasoning);
  expect(resumed.getByRole("alert")).toHaveTextContent(
    "Choose a different reviewer to save this draft.",
  );
  expect(resumed.queryByText(/This records a new judgment from this reviewer/)).toBeNull();
  expect(resumed.getByRole("button", { name: "Save my assessment" })).toBeDisabled();
  await user.click(await resumed.findByRole("button", { name: /Sam/ }));
  await user.click(await screen.findByRole("option", { name: /Pat Reviewer/ }));
  expect(resumed.getByRole("textbox", { name: "Assessment text" })).toHaveValue(reasoning);
  await user.click(resumed.getByRole("button", { name: "Save assessment" }));
  const expectedContent: unknown = expect.objectContaining({ reasoning });
  expect(data.save).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "record",
      contactId: request.contactId,
      content: expectedContent,
    }),
    expect.anything(),
  );
});

it("keeps focus in the reviews when requesting a follow-up removes the assessment menu", async () => {
  const { user, data, props, rerender } = renderReview({
    application: {
      ...application,
      reviews: {
        ...application.reviews,
        assessments: [{ ...assessment, authorUserId: "sam" }],
      },
    },
  });
  vi.mocked(data.refresh).mockImplementation(async () => {
    rerender(
      <ReviewWork
        {...props}
        application={{
          ...props.application,
          reviews: {
            ...props.application.reviews,
            revision: reviewRevisionSchema.parse(application.reviews.revision + 1),
            requests: [
              { ...request, contactId: assessment.contactId, reviewer: assessment.reviewer },
            ],
          },
        }}
      />,
    );
  });

  const trigger = await screen.findByRole("button", {
    name: `Assessment actions for ${assessment.reviewer}`,
  });
  trigger.focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("menuitem", { name: "Request follow-up" })).toHaveFocus();
  await user.keyboard("{Enter}");

  expect(
    await screen.findByRole("button", { name: `Request actions for ${assessment.reviewer}` }),
  ).toBeVisible();
  expect(trigger).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: /^Reviewer assessments/ })).toHaveFocus(),
  );
});

const openRequestedAssessment = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(
    await screen.findByRole("button", { name: `Request actions for ${request.reviewer}` }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Record assessment" }));
  return within(await screen.findByRole("form", { name: "Record assessment" }));
};

it.each([
  { mode: "edit", open: openCorrection },
  { mode: "record", open: openRequestedAssessment },
])("keeps an untouched $mode draft out of recovery after reload", async ({ mode, open }) => {
  const applicationWithRequest = {
    ...application,
    reviews: { ...application.reviews, requests: [request] },
  };
  const source: ContactsSource = {
    scope: (workspace) => [workspace],
    readContact: vi.fn(),
    read: vi.fn().mockResolvedValue({ status: "ok", workspaceName: "Alder", contacts: [] }),
    save: vi.fn(),
  };
  const first = renderReview({ application: applicationWithRequest }, "dana", source);
  await open(first.user);
  await waitFor(async () =>
    expect(await readDraftStorage("dana", "reviews")).toMatchObject({
      [draftKey]: {
        mode,
        values: { contactId: mode === "edit" ? assessment.contactId : request.contactId },
      },
    }),
  );
  first.unmount();

  const reopened = renderReview({ application: applicationWithRequest }, "dana", source);
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Draft restoration" })).toHaveTextContent("ready"),
  );
  expect(screen.queryByRole("button", { name: "Resume editing" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  expect(
    screen.getByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  ).toBeEnabled();
  expect(
    screen.getByRole("button", { name: `Request actions for ${request.reviewer}` }),
  ).toBeEnabled();

  const form = await open(reopened.user);
  await reopened.user.click(form.getByRole("button", { name: "Close" }));
  await waitFor(async () =>
    expect(await readDraftStorage("dana", "reviews")).not.toHaveProperty(draftKey),
  );
  expect(reopened.data.save).not.toHaveBeenCalled();
});

it.each(["current", "legacy"] as const)(
  "recovers a manually chosen reviewer after close and reload with a %s draft",
  async (format) => {
    const source: ContactsSource = {
      scope: (workspace) => [workspace],
      readContact: vi.fn(),
      read: vi.fn().mockResolvedValue({
        status: "ok",
        workspaceName: "Alder",
        contacts: [
          {
            id: "another-reviewer",
            name: "Pat Reviewer",
            email: "pat@example.test",
            affiliation: "",
            archived: false,
            revision: 0,
            applicationTitles: [],
          },
        ],
      }),
      save: vi.fn(),
    };
    const first = renderReview({}, "dana", source);
    const { user } = first;
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.click(await screen.findByRole("menuitem", { name: "Record assessment" }));
    const form = within(await screen.findByRole("form", { name: "Record assessment" }));
    await user.click(form.getByRole("button", { name: /reviewer/i }));
    await user.click(await screen.findByRole("option", { name: /Pat Reviewer/ }));
    await waitFor(async () =>
      expect(await readDraftStorage("dana", "reviews")).toMatchObject({
        [draftKey]: { values: { contactId: "another-reviewer" } },
      }),
    );
    await user.click(form.getByRole("button", { name: "Close" }));
    await waitFor(async () =>
      expect(await readDraftStorage("dana", "reviews")).toHaveProperty(draftKey),
    );
    expect(await screen.findByRole("button", { name: "Resume editing" })).toBeVisible();
    first.unmount();
    if (format === "legacy") {
      const saved = await readDraftStorage("dana", "reviews");
      const legacy = reviewDraftSchema.omit({ openingContactId: true }).parse(saved[draftKey]);
      await seedDraftStorage("dana", "reviews", { [draftKey]: legacy });
    }

    const reopened = renderReview({}, "dana", source);
    await reopened.user.click(await screen.findByRole("button", { name: "Resume editing" }));
    const resumed = within(await screen.findByRole("form", { name: "Record assessment" }));
    expect(resumed.getByRole("button", { name: /Pat Reviewer/ })).toBeVisible();
  },
);

it("recovers an untouched correction when its assessment basis changed before reload", async () => {
  const first = renderReview();
  await openCorrection(first.user);
  await waitFor(async () =>
    expect(await readDraftStorage("dana", "reviews")).toHaveProperty(draftKey),
  );
  first.unmount();

  const { user } = renderReview({
    application: {
      ...application,
      reviews: {
        ...application.reviews,
        revision: reviewRevisionSchema.parse(4),
        assessments: [
          { ...assessment, versions: [...assessment.versions, assessment.versions[0]!] },
        ],
      },
    },
  });
  await user.click(await screen.findByRole("button", { name: "Resume editing" }));
  expect(
    await screen.findByRole("alertdialog", {
      name: "The review changed. Your draft is still here.",
    }),
  ).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Assessment text" })).toHaveValue(
    "Local participation.",
  );
});

it("keeps the assessment editor open while its save is pending", async () => {
  const { user, data } = renderReview();
  vi.mocked(data.save).mockImplementation(() => new Promise(() => {}));
  const form = await openCorrection(user);
  await user.click(form.getByRole("button", { name: "Save assessment" }));

  expect(form.getByRole("button", { name: "Save assessment" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("form", { name: "Edit recorded assessment" })).toBeVisible();
});

it("keeps request and assessment actions disabled until a retained draft is discarded", async () => {
  const { user, data } = renderReview({
    application: { ...application, reviews: { ...application.reviews, requests: [request] } },
  });
  const pending = within(await screen.findByRole("article", { name: request.reviewer }));
  const form = await openCorrection(user);
  await user.clear(form.getByRole("textbox", { name: "Assessment text" }));
  await user.type(
    form.getByRole("textbox", { name: "Assessment text" }),
    "An unfinished judgment.",
  );
  await user.click(form.getByRole("button", { name: "Close" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "Add" })).not.toBeInTheDocument();
  expect(
    pending.getByRole("button", { name: `Request actions for ${request.reviewer}` }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  ).toBeDisabled();
  const resume = screen.getByRole("button", { name: "Resume editing" });
  expect(resume).toHaveAttribute("data-draft", "true");
  await user.click(resume);

  const resumed = within(screen.getByRole("form", { name: "Edit recorded assessment" }));
  expect(resumed.getByRole("textbox", { name: "Assessment text" })).toHaveValue(
    "An unfinished judgment.",
  );
  await user.click(resumed.getByRole("button", { name: "Discard draft" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "Resume editing" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  expect(
    pending.getByRole("button", { name: `Request actions for ${request.reviewer}` }),
  ).toBeEnabled();
  expect(
    screen.getByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  ).toBeEnabled();
  expect(data.save).not.toHaveBeenCalled();
});

it("focuses the reading heading after discarding a draft in an ended round", async () => {
  const { user, props, rerender } = renderReview();
  const form = await openCorrection(user);
  await user.type(
    form.getByRole("textbox", { name: "Assessment text" }),
    " Some unfinished writing.",
  );

  rerender(<ReviewWork {...props} readOnly />);
  const retained = within(screen.getByRole("region", { name: "Unsaved assessment" }));
  await user.click(retained.getByRole("button", { name: "Discard draft" }));

  expect(screen.queryByRole("region", { name: "Unsaved assessment" })).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: /^Reviewer assessments/ })).toHaveFocus(),
  );
});

it.each([
  { status: "ok", moved: false },
  { status: "ok", moved: true },
  { status: "conflict", moved: false },
  { status: "conflict", moved: true },
] as const)(
  "restores reviews focus when cancellation returns $status and its row disappears (moved: $moved)",
  async ({ status, moved }) => {
    const { user, data, props, rerender } = renderReview({
      application: { ...application, reviews: { ...application.reviews, requests: [request] } },
    });
    let finish!: (result: Awaited<ReturnType<ReviewData["save"]>>) => void;
    vi.mocked(data.save).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const refreshed = new Promise<void>((resolve) => {
      vi.mocked(data.refresh).mockImplementation(async () => {
        rerender(<ReviewWork {...props} application={application} />);
        resolve();
      });
    });
    const trigger = await screen.findByRole("button", { name: "Request actions for Pat Reviewer" });
    trigger.focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("menuitem", { name: "Cancel request" }));

    const details = screen.getByRole("button", { name: "Review details" });
    if (moved) {
      details.focus();
    }
    await act(async () => {
      finish(status === "ok" ? { status, revision: reviewRevisionSchema.parse(4) } : { status });
      await refreshed;
    });

    await waitFor(() => expect(trigger).not.toBeInTheDocument());
    if (status === "conflict") {
      expect(await screen.findByRole("alert")).toHaveTextContent("The review changed.");
    }
    if (moved) {
      await waitFor(() => expect(screen.getByRole("button", { name: "Add" })).toBeEnabled());
      await act(() => new Promise(requestAnimationFrame));
      expect(details).toHaveFocus();
    } else {
      await waitFor(() =>
        expect(screen.getByRole("heading", { name: /^Reviewer assessments/ })).toHaveFocus(),
      );
    }
  },
);

it("returns to the reviews heading after replacing an outstanding reviewer", async () => {
  const source: ContactsSource = {
    scope: (workspace) => [workspace],
    readContact: vi.fn(),
    read: vi.fn<ContactsSource["read"]>().mockResolvedValue({
      status: "ok",
      workspaceName: "Alder",
      contacts: [
        {
          id: "sam",
          publicId: "d5p8r3x6y2ce",
          name: "Sam Morgan",
          email: "sam@example.test",
          affiliation: "",
          archived: false,
          revision: 0,
          applicationTitles: [],
        },
      ],
    }),
    save: vi.fn(),
  };
  const { user, data, props, rerender } = renderReview(
    {
      application: { ...application, reviews: { ...application.reviews, requests: [request] } },
    },
    "dana",
    source,
  );
  vi.mocked(data.refresh).mockImplementation(async () => {
    const next = { ...request, id: "new-request", contactId: "sam", reviewer: "Sam Morgan" };
    rerender(
      <ReviewWork
        {...props}
        application={{ ...application, reviews: { ...application.reviews, requests: [next] } }}
      />,
    );
  });
  const trigger = await screen.findByRole("button", { name: "Request actions for Pat Reviewer" });
  trigger.focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("menuitem", { name: "Replace reviewer" }));
  const picker = within(await screen.findByRole("dialog", { name: "Replace reviewer" }));
  await user.click(await picker.findByRole("option", { name: /Sam Morgan/ }));

  await waitFor(() => expect(trigger).not.toBeInTheDocument());
  expect(
    await screen.findByRole("button", { name: "Request actions for Sam Morgan" }),
  ).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: /^Reviewer assessments/ })).toHaveFocus(),
  );
});

it("disables all review actions during a request cancellation and restores them after failure", async () => {
  const { user, data } = renderReview({
    application: { ...application, reviews: { ...application.reviews, requests: [request] } },
  });
  let finishSave!: (result: Awaited<ReturnType<ReviewData["save"]>>) => void;
  vi.mocked(data.save).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishSave = resolve;
      }),
  );
  const trigger = await screen.findByRole("button", {
    name: `Request actions for ${request.reviewer}`,
  });
  trigger.focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("menuitem", { name: "Cancel request" }));

  expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  expect(trigger).toBeDisabled();
  // Let React Aria finish closing the menu before reproducing Chromium's disabled-trigger blur.
  await act(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  trigger.blur();
  expect(document.body).toHaveFocus();
  expect(
    screen.getByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  ).toBeDisabled();

  await act(async () => finishSave({ status: "unavailable" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save");
  expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  expect(trigger).toBeEnabled();
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(
    screen.getByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  ).toBeEnabled();
  expect(data.save).toHaveBeenCalledExactlyOnceWith(
    { action: "cancel", id: request.id },
    {
      revision: application.reviews.revision,
      applicationVersion: application.version,
      criteriaVersion: round.criteriaVersion,
    },
  );
  expect(data.refresh).not.toHaveBeenCalled();
});

it("recovers existing account-scoped review drafts and clears them only after a successful correction", async () => {
  await seedDraftStorage("dana", "reviews", {
    [draftKey]: {
      mode: "edit",
      id: assessment.id,
      revision: application.reviews.revision,
      applicationVersion: application.version,
      criteriaVersion: round.criteriaVersion,
      values: {
        contactId: assessment.contactId,
        applicationVersion: "1",
        criteriaVersion: "1",
        date: "",
        position: "unknown",
        amount: "",
        reasoning: "Recovered correction",
        observations: [],
        note: "Corrected transcription",
      },
    },
  });

  const other = renderReview({}, "leah");

  expect(screen.queryByRole("button", { name: "Resume editing" })).not.toBeInTheDocument();

  other.unmount();

  const { user, data } = renderReview();

  await user.click(await screen.findByRole("button", { name: "Resume editing" }));

  const form = within(screen.getByRole("form", { name: "Edit recorded assessment" }));
  expect(form.getByRole("textbox", { name: "Assessment text" })).toHaveValue(
    "Recovered correction",
  );

  vi.mocked(data.save).mockResolvedValueOnce({ status: "unavailable" });
  await user.click(form.getByRole("button", { name: "Save assessment" }));

  expect(form.getByRole("alert")).toHaveTextContent("Could not save");
  expect(await readDraftStorage("dana", "reviews")).toMatchObject({
    [draftKey]: { values: { reasoning: "Recovered correction" } },
  });

  await user.click(form.getByRole("button", { name: "Save assessment" }));

  await waitFor(() => expect(screen.queryByRole("form")).not.toBeInTheDocument());
  const expectedContent: unknown = expect.objectContaining({
    reasoning: "Recovered correction",
    applicationVersion: 1,
    criteriaVersion: 1,
  });
  expect(data.save).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "edit",
      id: assessment.id,
      note: "Corrected transcription",
      content: expectedContent,
    }),
    expect.objectContaining({
      revision: application.reviews.revision,
      applicationVersion: application.version,
      criteriaVersion: round.criteriaVersion,
    }),
  );
  await waitFor(async () =>
    expect(await readDraftStorage("dana", "reviews")).not.toHaveProperty(draftKey),
  );
});

it.each(["review", "application", "criteria"] as const)(
  "saves a recorded assessment edit cleanly when unrelated %s state advances without modifying this assessment",
  async (changed) => {
    const { user, data, props, rerender } = renderReview({
      availableApplicationVersions: [1, 2, 3].map((version) =>
        materialVersionSchema.parse(version),
      ),
    });
    const form = await openCorrection(user);

    await user.clear(form.getByRole("textbox", { name: "Assessment text" }));
    await user.type(form.getByRole("textbox", { name: "Assessment text" }), "My correction");

    const currentApplication = {
      ...application,
      version: materialVersionSchema.parse(application.version + Number(changed === "application")),
      reviews: {
        ...application.reviews,
        requests: [request],
        revision: reviewRevisionSchema.parse(
          application.reviews.revision + Number(changed === "review"),
        ),
      },
    };
    const currentRound = {
      ...round,
      criteriaVersion: criteriaVersionSchema.parse(
        round.criteriaVersion + Number(changed === "criteria"),
      ),
    };
    rerender(<ReviewWork {...props} application={currentApplication} round={currentRound} />);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "Save assessment" }));

    expect(data.save).toHaveBeenCalledOnce();
    expect(vi.mocked(data.save).mock.lastCall?.[0]).toMatchObject({
      action: "edit",
      expectedAssessmentVersion: 1,
      content: { reasoning: "My correction" },
    });
    expect(vi.mocked(data.save).mock.lastCall?.[1]).toMatchObject({
      revision: currentApplication.reviews.revision,
      applicationVersion: currentApplication.version,
      criteriaVersion: currentRound.criteriaVersion,
    });
  },
);

it("keeps the editor mounted with a conflict notice when the target assessment itself changes", async () => {
  const { user, data, props, rerender } = renderReview();
  const form = await openCorrection(user);

  await user.clear(form.getByRole("textbox", { name: "Assessment text" }));
  await user.type(form.getByRole("textbox", { name: "Assessment text" }), "My correction");
  await user.type(form.getByRole("textbox", { name: "Proposed amount" }), "18000");

  const updatedAssessment = {
    ...assessment,
    versions: [
      ...assessment.versions,
      {
        ...assessment.versions[0]!,
        content: {
          ...assessment.versions[0]!.content,
          reasoning: "Colleague updated assessment.",
        },
      },
    ],
  };
  const currentApplication = {
    ...application,
    reviews: {
      ...application.reviews,
      revision: reviewRevisionSchema.parse(application.reviews.revision + 1),
      assessments: [updatedAssessment],
    },
  };
  rerender(<ReviewWork {...props} application={currentApplication} />);

  const task = within(screen.getByRole("complementary", { name: "Review task" }));
  expect(task.getByRole("textbox", { name: "Assessment text" })).toHaveValue("My correction");
  expect(task.getByRole("textbox", { name: "Proposed amount" })).toHaveValue("18000");
  expect(
    await screen.findByRole("alertdialog", {
      name: "The review changed. Your draft is still here.",
    }),
  ).toBeVisible();
  expect(data.save).not.toHaveBeenCalled();
  await user.click(task.getByRole("button", { name: "Save my assessment" }));

  expect(data.save).toHaveBeenCalledOnce();
  expect(vi.mocked(data.save).mock.lastCall?.[0]).toMatchObject({
    action: "edit",
    expectedAssessmentVersion: 2,
    content: { reasoning: "My correction" },
  });
  expect(vi.mocked(data.save).mock.lastCall?.[1]).toMatchObject({
    revision: currentApplication.reviews.revision,
  });
});

it("reports a refused save when the assessment did not change and retries on the current revision", async () => {
  const { user, data, props, rerender } = renderReview();
  const revision = reviewRevisionSchema.parse(application.reviews.revision + 1);
  const current = {
    ...application,
    reviews: {
      ...application.reviews,
      revision,
      assessments: [
        assessment,
        makeAssessment({ id: crypto.randomUUID(), contactId: "another-reviewer" }),
      ],
    },
  };
  vi.mocked(data.save).mockResolvedValueOnce({ status: "conflict" });
  vi.mocked(data.refresh).mockImplementationOnce(async () => {
    rerender(<ReviewWork {...props} application={current} />);
  });
  const form = await openCorrection(user);
  const reasoning = form.getByRole("textbox", { name: "Assessment text" });
  await user.clear(reasoning);
  await user.type(reasoning, "My correction.");
  await user.click(form.getByRole("button", { name: "Save assessment" }));

  expect(
    await screen.findByRole("alertdialog", {
      name: "The assessment wasn’t saved. Your draft is still here.",
    }),
  ).toBeVisible();
  expect(reasoning).toHaveValue("My correction.");
  expect(data.save).toHaveBeenCalledOnce();
  await user.click(form.getByRole("button", { name: "Save assessment" }));

  expect(data.save).toHaveBeenCalledTimes(2);
  expect(vi.mocked(data.save).mock.lastCall?.[1]).toMatchObject({ revision });
  expect(await screen.findByRole("alertdialog", { name: "Saved" })).toBeVisible();
});

it("preserves incomplete assessment dates and commits calendar selection with the assessment", async () => {
  const { user, data } = renderReview();
  let form = await openCorrection(user);
  await user.type(form.getByRole("textbox", { name: "Assessment date" }), "2027-02-");
  await user.click(form.getByRole("button", { name: "Close" }));
  await user.click(await screen.findByRole("button", { name: "Resume editing" }));
  form = within(screen.getByRole("form", { name: "Edit recorded assessment" }));
  const date = form.getByRole("textbox", { name: "Assessment date" });

  expect(date).toHaveValue("2027-02-");

  await user.click(form.getByRole("button", { name: "Save assessment" }));

  expect(data.save).not.toHaveBeenCalled();
  await waitFor(() => expect(date).toHaveFocus());
  expect(date).toHaveAccessibleDescription(
    "Enter a valid date in YYYY-MM-DD format, within 10 years of the current year.",
  );

  await user.clear(date);
  await user.type(date, "2027-01-21");
  await user.click(form.getByRole("button", { name: "Choose date for Assessment date" }));
  await user.click(await screen.findByRole("button", { name: "Friday, 22 January 2027" }));

  expect(date).toHaveValue("2027-01-22");
  expect(data.save).not.toHaveBeenCalled();

  await user.click(form.getByRole("button", { name: "Save assessment" }));

  const expectedDate: unknown = expect.objectContaining({ date: "2027-01-22" });
  expect(data.save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ content: expectedDate }),
    expect.objectContaining({ revision: application.reviews.revision }),
  );
});

it.each(["0001-01-01", "9999-12-31"])(
  "preserves an out-of-range assessment date %s and blocks saving",
  async (value) => {
    const { user, data } = renderReview();
    const form = await openCorrection(user);
    const date = form.getByRole("textbox", { name: "Assessment date" });
    await user.type(date, value);
    await user.click(form.getByRole("button", { name: "Save assessment" }));

    expect(data.save).not.toHaveBeenCalled();
    expect(date).toHaveValue(value);
    expect(date).toHaveAccessibleDescription(
      "Enter a valid date in YYYY-MM-DD format, within 10 years of the current year.",
    );
    await waitFor(() => expect(date).toHaveFocus());
  },
);

it("keeps a committed correction distinct from a failed refresh", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { user, data } = renderReview();
  vi.mocked(data.refresh).mockRejectedValue(new Error("Offline"));
  const form = await openCorrection(user);
  await user.click(form.getByRole("button", { name: "Save assessment" }));

  await waitFor(() => expect(screen.queryByRole("form")).not.toBeInTheDocument());
  expect(
    await waitForWithTimers(() => screen.getByRole("alertdialog", { name: savedRefreshFailure })),
  ).toBeVisible();
  await waitFor(async () =>
    expect(await readDraftStorage("dana", "reviews")).not.toHaveProperty(draftKey),
  );
  expect(data.save).toHaveBeenCalledTimes(1);
});

it.each(["cancel", "follow_up"] as const)(
  "retains the refresh warning after %s and retries only the read",
  async (action) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user, data, props, rerender } = renderReview({
      application: { ...application, reviews: { ...application.reviews, requests: [request] } },
    });
    vi.mocked(data.refresh).mockRejectedValue(new Error("Offline"));

    await user.click(
      await screen.findByRole("button", {
        name:
          action === "cancel"
            ? `Request actions for ${request.reviewer}`
            : `Assessment actions for ${assessment.reviewer}`,
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", {
        name: action === "cancel" ? "Cancel request" : "Request follow-up",
      }),
    );

    await waitFor(() => expect(data.save).toHaveBeenCalledTimes(1));
    const failure = await waitForWithTimers(() =>
      screen.getByRole("alertdialog", { name: savedRefreshFailure }),
    );

    // An explicit retry reports its failure at once.
    await user.click(within(failure).getByRole("button", { name: "Refresh" }));

    const repeated = await screen.findByRole("alertdialog", { name: savedRefreshFailure });
    vi.mocked(data.refresh).mockImplementation(async () => {
      rerender(
        <ReviewWork
          {...props}
          application={{
            ...props.application,
            reviews: {
              ...props.application.reviews,
              revision: reviewRevisionSchema.parse(application.reviews.revision + 1),
              requests:
                action === "cancel"
                  ? [{ ...request, status: "cancelled" }]
                  : [
                      request,
                      {
                        ...request,
                        id: "eb1f1f75-08ef-5c3e-b184-70a054766f39",
                        contactId: assessment.contactId,
                        reviewer: assessment.reviewer,
                      },
                    ],
            },
          }}
        />,
      );
    });
    await user.click(within(repeated).getByRole("button", { name: "Refresh" }));

    await waitFor(() =>
      expect(
        screen.queryByRole("alertdialog", { name: savedRefreshFailure }),
      ).not.toBeInTheDocument(),
    );
    if (action === "cancel") {
      expect(
        screen.queryByRole("button", { name: `Request actions for ${request.reviewer}` }),
      ).not.toBeInTheDocument();
    } else {
      expect(
        screen.getByRole("button", { name: `Request actions for ${assessment.reviewer}` }),
      ).toBeVisible();
    }
    expect(data.save).toHaveBeenCalledTimes(1);
  },
);

it("reports a failed conflict refresh without claiming the correction was saved", async () => {
  // Draft storage settles through other timer queues, so only timeouts are faked.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  const { user, data } = renderReview();
  vi.mocked(data.save).mockResolvedValue({ status: "conflict" });
  vi.mocked(data.refresh).mockRejectedValue(new Error("Offline"));
  const form = await openCorrection(user);

  await user.type(form.getByRole("textbox", { name: "Assessment text" }), " My correction.");
  await user.click(form.getByRole("button", { name: "Save assessment" }));

  expect(form.getByRole("button", { name: "Save assessment" })).toBeDisabled();
  const warning = await waitForWithTimers(() =>
    screen.getByRole("alertdialog", { name: "The latest reviews could not be loaded." }),
  );
  await user.click(within(warning).getByRole("button", { name: "Close" }));
  expect(warning).not.toBeInTheDocument();
  vi.mocked(data.refresh).mockResolvedValue(undefined);
  await user.click(form.getByRole("button", { name: "Refresh" }));
  expect(form.getByRole("button", { name: "Save assessment" })).toBeEnabled();
  expect(data.save).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Saved, but/)).not.toBeInTheDocument();
  expect(await readDraftStorage("dana", "reviews")).toHaveProperty(draftKey);
});

it("adds criterion notes without losing them when the criteria basis changes or the draft is reopened", async () => {
  const { user, data } = renderReview();
  let form = await openCorrection(user);
  await user.click(form.getByRole("button", { name: "Add criterion notes" }));
  const criterion = round.criteria![0]!.title;
  const notes = form.getByRole("group", { name: "Notes by criterion" });
  expect(within(notes).getByRole("textbox", { name: criterion })).toBeVisible();
  await user.type(form.getByRole("textbox", { name: criterion }), "Strong local participation.");
  await user.click(form.getByRole("button", { name: /Criteria used/ }));
  await user.click(await screen.findByRole("option", { name: "Not known" }));

  expect(form.getByRole("textbox", { name: criterion })).toHaveValue("Strong local participation.");

  await user.click(form.getByRole("button", { name: "Close" }));
  await user.click(await screen.findByRole("button", { name: "Resume editing" }));
  form = within(screen.getByRole("form", { name: "Edit recorded assessment" }));

  expect(form.getByRole("textbox", { name: criterion })).toHaveValue("Strong local participation.");

  await user.click(form.getByRole("button", { name: "Save assessment" }));

  const expectedContent: unknown = expect.objectContaining({
    criteriaVersion: null,
    observations: [
      { criterionId: round.criteria[0]!.id, criterion, text: "Strong local participation." },
    ],
  });
  expect(data.save).toHaveBeenCalledWith(
    expect.objectContaining({ content: expectedContent }),
    expect.anything(),
  );
});

it("rejects excess typed and pasted precision without rounding a recorded assessment amount", async () => {
  const { user } = renderReview();
  const form = await openCorrection(user);
  const amount = form.getByRole("textbox", { name: "Proposed amount" });
  await user.type(amount, "123.456");
  expect(amount).toHaveValue("123.45");
  expect(amount).toHaveAccessibleDescription(/Use numbers with up to two decimal places/);
  await user.clear(amount);
  await user.paste("99.999");
  expect(amount).toHaveValue("");
  expect(amount).toHaveAccessibleDescription(/Use numbers with up to two decimal places/);
  await user.paste("12,50");
  await user.tab();
  expect(amount).toHaveValue("12.50");
});

it("preserves invalid restored assessment amounts and blocks saving without rounding", async () => {
  await seedDraftStorage("dana", "reviews", {
    [draftKey]: {
      mode: "edit",
      id: assessment.id,
      revision: application.reviews.revision,
      applicationVersion: application.version,
      criteriaVersion: round.criteriaVersion,
      values: {
        contactId: assessment.contactId,
        applicationVersion: "1",
        criteriaVersion: "1",
        date: "",
        position: "Fund",
        amount: "123.456",
        reasoning: "Recovered correction",
        observations: [],
        note: "",
      },
    },
  });
  const { user, data } = renderReview();
  await user.click(await screen.findByRole("button", { name: "Resume editing" }));
  const form = within(screen.getByRole("form", { name: "Edit recorded assessment" }));
  const amount = form.getByRole("textbox", { name: "Proposed amount" });
  await user.click(amount);
  await user.tab();
  await user.click(form.getByRole("button", { name: "Save assessment" }));
  expect(amount).toHaveValue("123.456");
  expect(amount).toHaveAttribute("aria-invalid", "true");
  expect(data.save).not.toHaveBeenCalled();
});

const seedConflictingReview = (mode: "record" | "edit", contactId: string, date = "") =>
  seedDraftStorage("dana", "reviews", {
    [draftKey]: {
      mode,
      id: mode === "edit" ? assessment.id : crypto.randomUUID(),
      revision: application.reviews.revision - 1,
      applicationVersion: application.version,
      criteriaVersion: round.criteriaVersion,
      values: {
        contactId,
        applicationVersion: "1",
        criteriaVersion: "1",
        date,
        position: "Fund",
        amount: "18000",
        reasoning: "Preserved judgment.",
        observations: [],
        note: "Preserved change note.",
      },
    },
  });

it.each([
  { mode: "record", date: "2027-01-20", expected: "2027-01-20" },
  { mode: "edit", date: "", expected: "" },
  { mode: "record", date: "invalid restored date", expected: "invalid restored date" },
] as const)(
  "identifies a conflicting $mode draft and preserves its date ($date)",
  async ({ mode, date, expected }) => {
    await seedConflictingReview(mode, assessment.contactId, date);
    const source: ContactsSource = {
      scope: (workspace) => [workspace],
      readContact: vi.fn(),
      read: vi.fn().mockResolvedValue({ status: "ok", workspaceName: "Alder", contacts: [] }),
      save: vi.fn(),
    };
    const { user, data } = renderReview({}, "dana", source);
    await user.click(await screen.findByRole("button", { name: "Resume editing" }));
    expect(
      await screen.findByRole("alertdialog", {
        name: "The review changed. Your draft is still here.",
      }),
    ).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Assessment date" })).toHaveValue(expected);
    expect(screen.getByRole("textbox", { name: "Assessment text" })).toHaveValue(
      "Preserved judgment.",
    );
    if (mode === "edit") {
      expect(screen.getByRole("textbox", { name: "Change note" })).toHaveValue(
        "Preserved change note.",
      );
    }
    expect(screen.getByRole("button", { name: "Save my assessment" })).toBeEnabled();
    expect(data.save).not.toHaveBeenCalled();
  },
);

it("keeps a conflicting record draft editable while resolving reviewer details", async () => {
  await seedConflictingReview("record", "new-reviewer");
  const source: ContactsSource = {
    scope: (workspace) => [workspace],
    readContact: vi.fn(),
    read: vi.fn<ContactsSource["read"]>().mockResolvedValue({
      status: "ok",
      workspaceName: "Alder",
      contacts: [
        {
          id: "new-reviewer",
          publicId: "k7m2p9x4n6rt",
          name: "New Reviewer",
          email: "new@example.test",
          affiliation: "",
          archived: false,
          revision: 0,
          applicationTitles: [],
        },
      ],
    }),
    save: vi.fn(),
  };
  const { user, data } = renderReview({}, "dana", source);
  await user.click(await screen.findByRole("button", { name: "Resume editing" }));
  expect(
    await screen.findByRole("alertdialog", {
      name: "The review changed. Your draft is still here.",
    }),
  ).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Proposed amount" })).toHaveValue("18000");
  await waitFor(() => expect(screen.getByRole("button", { name: /New Reviewer/ })).toBeVisible());
  expect(data.save).not.toHaveBeenCalled();
});

it("requests a review from the Add menu and returns focus to Add when the picker closes", async () => {
  const source: ContactsSource = {
    scope: (workspace) => [workspace],
    readContact: vi.fn(),
    read: vi.fn().mockResolvedValue({ status: "ok", workspaceName: "Alder", contacts: [] }),
    save: vi.fn(),
  };
  const { user } = renderReview({}, "dana", source);
  const add = await screen.findByRole("button", { name: "Add" });
  await user.click(add);
  await user.click(await screen.findByRole("menuitem", { name: "Request review" }));

  const picker = within(await screen.findByRole("dialog", { name: "Request review" }));
  expect(
    picker.getByText("Choose a reviewer to record a request. No message is sent."),
  ).toBeVisible();
  await user.keyboard("{Escape}");

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("button", { name: "Add" })).toHaveFocus());
});

it("returns focus to Add after a reviewer is chosen and the request is saved", async () => {
  const source: ContactsSource = {
    scope: (workspace) => [workspace],
    readContact: vi.fn(),
    read: vi.fn().mockResolvedValue({
      status: "ok",
      workspaceName: "Alder",
      contacts: [
        {
          id: "sam",
          name: "Sam Morgan",
          email: "sam@example.test",
          affiliation: "",
          archived: false,
          revision: 0,
          applicationTitles: [],
        },
      ],
    }),
    save: vi.fn(),
  };
  const { user, data } = renderReview({}, "dana", source);
  await user.click(await screen.findByRole("button", { name: "Add" }));
  await user.click(await screen.findByRole("menuitem", { name: "Request review" }));
  const option = await screen.findByRole("option", { name: /Sam Morgan/ });
  // A frame may run before React commits the menu trigger that replaces the picker's.
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    callback(0);
    return 0;
  });
  try {
    await user.click(option);
    await waitFor(() => expect(data.save).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  } finally {
    frame.mockRestore();
  }

  await waitFor(() => expect(screen.getByRole("button", { name: "Add" })).toHaveFocus());
});

it("keeps reference focus when delayed assessment save completes", async () => {
  const { user, data } = renderReview();
  let finish!: (result: Awaited<ReturnType<ReviewData["save"]>>) => void;
  vi.mocked(data.save).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const form = await openCorrection(user);
  await user.click(form.getByRole("button", { name: "Save assessment" }));
  const details = screen.getByRole("button", { name: "Review details" });
  details.focus();
  await act(async () => finish({ status: "ok", revision: reviewRevisionSchema.parse(4) }));
  await waitFor(() =>
    expect(
      screen.queryByRole("form", { name: "Edit recorded assessment" }),
    ).not.toBeInTheDocument(),
  );
  await act(async () => {
    await new Promise(requestAnimationFrame);
  });
  expect(details).toHaveFocus();
});

it.each([
  { canManage: true, role: "button", name: "Reviewer assignments" },
  { canManage: false, role: "heading", name: /Reviewer assessments/ },
])(
  "returns focus to $name when an open editor becomes read-only",
  async ({ canManage, role, name }) => {
    const participation: ManagerReviewerData = {
      read: vi.fn<ManagerReviewerData["read"]>().mockResolvedValue({ status: "ok", value: [] }),
      invite: vi.fn(),
      manage: vi.fn(),
      refresh: vi.fn(),
    };
    const { user, props, rerender } = renderReview({
      data: {
        draftKey,
        workspaceSlug: "alder",
        participation: canManage ? participation : undefined,
        save: vi.fn(),
        refresh: vi.fn(),
      },
    });
    const form = await openCorrection(user);
    await user.click(form.getByRole("textbox", { name: "Assessment text" }));
    rerender(<ReviewWork {...props} readOnly />);
    await waitFor(() => expect(screen.getByRole(role, { name })).toHaveFocus());
  },
);

it("focuses the retained draft when the open correction loses its assessment", async () => {
  const { user, props, rerender } = renderReview();
  const form = await openCorrection(user);
  const editor = form.getByRole("textbox", { name: "Assessment text" });
  await user.type(editor, " Preserved writing.");
  expect(editor).toHaveFocus();

  rerender(
    <ReviewWork
      {...props}
      application={{
        ...application,
        reviews: {
          ...application.reviews,
          revision: reviewRevisionSchema.parse(4),
          assessments: [],
        },
      }}
    />,
  );

  const copy = await screen.findByRole("button", { name: "Copy draft" });
  expect(copy.closest("section")).toHaveFocus();
  await user.tab();
  expect(copy).toHaveFocus();
});

it("keeps page-load focus when a retained correction opens in an ended round", async () => {
  await seedConflictingReview("edit", assessment.contactId);
  renderReview({ readOnly: true });

  expect(await screen.findByRole("region", { name: "Unsaved assessment" })).toBeVisible();
  expect(document.body).toHaveFocus();
});

it("keeps reference focus when the target assessment changes under open writing", async () => {
  const { user, props, rerender } = renderReview();
  const form = await openCorrection(user);
  await user.type(form.getByRole("textbox", { name: "Assessment text" }), "Preserved writing");
  const reference = screen.getByRole("button", { name: "Review details" });
  reference.focus();
  rerender(
    <ReviewWork
      {...props}
      application={{
        ...application,
        reviews: {
          ...application.reviews,
          revision: reviewRevisionSchema.parse(4),
          assessments: [
            {
              ...assessment,
              versions: [...assessment.versions, assessment.versions[0]!],
            },
          ],
        },
      }}
    />,
  );
  expect(
    await screen.findByRole("alertdialog", {
      name: "The review changed. Your draft is still here.",
    }),
  ).toBeVisible();
  expect(reference).toHaveFocus();
});

it("loads assignments independently of the management view before allowing manual recording", async () => {
  let finish!: (value: Awaited<ReturnType<ManagerReviewerData["read"]>>) => void;
  const participation: ManagerReviewerData = {
    read: vi.fn<ManagerReviewerData["read"]>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    ),
    invite: vi.fn(),
    manage: vi.fn(),
    refresh: vi.fn(),
  };
  const invited = { ...request, contactId: assessment.contactId, reviewer: assessment.reviewer };
  const { user } = renderReview({
    application: { ...application, reviews: { ...application.reviews, requests: [invited] } },
    data: { draftKey, workspaceSlug: "alder", participation, save: vi.fn(), refresh: vi.fn() },
  });
  const requestActions = screen.getByRole("button", {
    name: `Request actions for ${invited.reviewer}`,
  });
  const assessmentActions = screen.getByRole("button", {
    name: `Assessment actions for ${invited.reviewer}`,
  });
  expect(requestActions).toBeDisabled();
  expect(assessmentActions).toBeDisabled();
  expect(screen.queryByRole("region", { name: "Reviewer access" })).not.toBeInTheDocument();
  await act(async () =>
    finish({ status: "ok", value: [{ ...reviewerPage().assignment, requestId: request.id }] }),
  );
  // An invited reviewer records their own assessment, so the request offers no manual recording.
  await waitFor(() => expect(requestActions).toBeEnabled());
  await user.click(requestActions);
  const menu = within(await screen.findByRole("menu"));
  expect(menu.queryByRole("menuitem", { name: "Record assessment" })).not.toBeInTheDocument();
  await user.keyboard("{Escape}");
  await user.click(assessmentActions);
  const assessmentMenu = within(await screen.findByRole("menu"));
  expect(assessmentMenu.getByRole("menuitem", { name: "Edit recorded assessment" })).toBeVisible();
  expect(
    assessmentMenu.queryByRole("menuitem", { name: "Record follow-up assessment" }),
  ).not.toBeInTheDocument();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Manage reviews" }));
  expect(await screen.findByText("sam@example.test")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Close review task" }));
  await user.click(screen.getByRole("button", { name: "Manage reviews" }));
  expect(participation.read).toHaveBeenCalledTimes(1);
});

it("keeps independent correction available when participation reads fail", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  const participation: ManagerReviewerData = {
    read: vi.fn<ManagerReviewerData["read"]>().mockRejectedValue(new Error("Offline")),
    invite: vi.fn(),
    manage: vi.fn(),
    refresh: vi.fn(),
  };
  const pending = { ...request, contactId: assessment.contactId, reviewer: assessment.reviewer };
  const { user } = renderReview({
    application: { ...application, reviews: { ...application.reviews, requests: [pending] } },
    data: { draftKey, workspaceSlug: "alder", participation, save: vi.fn(), refresh: vi.fn() },
  });

  await user.click(screen.getByRole("button", { name: "Manage reviews" }));
  await waitForWithTimers(() =>
    expect(
      screen.getByRole("alertdialog", {
        name: "The latest reviewer participation could not be loaded.",
      }),
    ).toBeVisible(),
  );
  await user.click(screen.getByRole("button", { name: "Close review task" }));

  expect(
    screen.getByRole("button", { name: `Request actions for ${pending.reviewer}` }),
  ).toBeDisabled();
  const assessmentActions = screen.getByRole("button", {
    name: `Assessment actions for ${assessment.reviewer}`,
  });
  expect(assessmentActions).toBeEnabled();
  await user.click(assessmentActions);
  const menu = within(await screen.findByRole("menu"));
  expect(
    menu.queryByRole("menuitem", { name: "Record follow-up assessment" }),
  ).not.toBeInTheDocument();
  await user.click(menu.getByRole("menuitem", { name: "Edit recorded assessment" }));
  expect(await screen.findByRole("form", { name: "Edit recorded assessment" })).toBeVisible();
});

it("disables an invited reviewer in the record picker", async () => {
  const invited = { ...request, contactId: assessment.contactId, reviewer: assessment.reviewer };
  let finish!: (value: Awaited<ReturnType<ManagerReviewerData["read"]>>) => void;
  const participation: ManagerReviewerData = {
    read: vi.fn<ManagerReviewerData["read"]>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    ),
    invite: vi.fn(),
    manage: vi.fn(),
    refresh: vi.fn(),
  };
  const { user } = renderReview(
    {
      application: { ...application, reviews: { ...application.reviews, requests: [invited] } },
      data: { draftKey, workspaceSlug: "alder", participation, save: vi.fn(), refresh: vi.fn() },
    },
    "dana",
    followUpContacts,
  );
  const form = await addAssessment(user);
  await user.click(form.getByRole("button", { name: /Select a reviewer/i }));
  const reviewer = await screen.findByRole("option", { name: /^Sam/ });
  expect(reviewer).toHaveAttribute("aria-disabled", "true");
  await act(async () =>
    finish({ status: "ok", value: [{ ...reviewerPage().assignment, requestId: invited.id }] }),
  );
  expect(reviewer).toHaveAttribute("aria-disabled", "true");
  await user.click(await screen.findByRole("option", { name: /Pat Reviewer/ }));
  expect(form.getByRole("button", { name: /Pat Reviewer/ })).toBeVisible();
});
