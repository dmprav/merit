import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { ContactsSource } from "@merit/contacts-web/contracts";
import { ContactDrafts } from "@merit/contacts-web/drafts";
import { ContactsProvider } from "@merit/contacts-web/provider";
import { createQueryClient } from "@merit/query";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { makeAssessment } from "@merit/reviews/testing/fixtures";
import { Toasts } from "@merit/ui/toast";

import type { ManagerReviewerData } from "../../contracts/reviewer";
import type { ReviewData, ReviewProps } from "../../contracts/reviews";
import { useReviewDrafts } from "../../controllers/reviews/drafts";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { GrantmakingDrafts } from "../../testing/providers";
import { reviewerPage } from "../reviewer/reviewer.story-fixtures";
import { ReviewWork } from "./review-work";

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

const DraftRestoration = () => {
  const { ready } = useReviewDrafts();
  return <output aria-label="Draft restoration">{ready ? "ready" : "restoring"}</output>;
};

const renderReview = (
  overrides: Partial<ReviewProps> = {},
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
  const props: ReviewProps = { application, round, data, ...overrides };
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

it("offers no manual follow-up recording for a reviewer invited to the outstanding request", async () => {
  const invited = { ...request, contactId: assessment.contactId, reviewer: assessment.reviewer };
  const participation: ManagerReviewerData = {
    read: vi.fn<ManagerReviewerData["read"]>().mockResolvedValue({
      status: "ok",
      value: [{ ...reviewerPage().assignment, requestId: invited.id }],
    }),
    invite: vi.fn(),
    manage: vi.fn(),
    refresh: vi.fn(),
  };
  const { user } = renderReview({
    application: { ...application, reviews: { ...application.reviews, requests: [invited] } },
    data: { draftKey, workspaceSlug: "alder", participation, save: vi.fn(), refresh: vi.fn() },
  });
  const requestActions = screen.getByRole("button", {
    name: `Request actions for ${invited.reviewer}`,
  });
  await waitFor(() => expect(requestActions).toBeEnabled());
  await user.click(requestActions);
  // The request already refuses manual recording because the invited reviewer records their own.
  expect(
    within(await screen.findByRole("menu")).queryByRole("menuitem", { name: "Record assessment" }),
  ).not.toBeInTheDocument();
  await user.keyboard("{Escape}");

  await user.click(
    screen.getByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  );

  // Recording a follow-up would fulfil the invited request, which the server refuses.
  expect(
    within(await screen.findByRole("menu")).queryByRole("menuitem", {
      name: "Record follow-up assessment",
    }),
  ).not.toBeInTheDocument();
});
