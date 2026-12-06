import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { makeAssessment } from "@merit/reviews/testing/fixtures";
import { Toasts } from "@merit/ui/toast";

import type { ReviewData } from "../../contracts/reviews";
import { useReviewDrafts } from "../../controllers/reviews/drafts";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { GrantmakingDrafts, GrantmakingMessagesProvider } from "../../testing/providers";
import { ReviewerScreen } from "../reviewer/reviewer-screen";
import { reviewerPage, reviewerTransport } from "../reviewer/reviewer.story-fixtures.tsx";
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
const round = makeRound({ criteria, criteriaHistory: [{ version: 1, criteria }] });
const draftKey = "alder/b8q3w5j7c2df";

afterEach(() => {
  sessionStorage.clear();
});

const DraftRestoration = () => {
  useReviewDrafts();
  return null;
};

it("moves focus to RetainedReview rather than document.body when an open correction loses its target", async () => {
  const application = makeApplication({
    version: 2,
    reviews: { revision: 3, requests: [], assessments: [assessment] },
  });
  const data: ReviewData = {
    draftKey,
    workspaceSlug: "alder",
    save: vi
      .fn<ReviewData["save"]>()
      .mockResolvedValue({ status: "ok", revision: reviewRevisionSchema.parse(4) }),
    refresh: vi.fn<ReviewData["refresh"]>().mockResolvedValue(undefined),
  };
  const client = createQueryClient();
  const { rerender } = render(
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <GrantmakingDrafts storageScope="dana">
          <DraftRestoration />
          <ReviewWork application={application} round={round} data={data} />
        </GrantmakingDrafts>
        <Toasts />
      </GrantmakingMessagesProvider>
    </QueryClientProvider>,
  );

  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Edit recorded assessment" }));
  const form = within(await screen.findByRole("form", { name: "Edit recorded assessment" }));
  await user.type(form.getByRole("textbox", { name: "Assessment text" }), " Retained typing.");

  const nextApplication = makeApplication({
    version: 2,
    reviews: { revision: 4, requests: [], assessments: [] },
  });
  rerender(
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <GrantmakingDrafts storageScope="dana">
          <DraftRestoration />
          <ReviewWork application={nextApplication} round={round} data={data} />
        </GrantmakingDrafts>
        <Toasts />
      </GrantmakingMessagesProvider>
    </QueryClientProvider>,
  );

  const copy = await screen.findByRole("button", { name: "Copy draft" });
  const notice = copy.closest("section");
  expect(notice).toBeVisible();
  expect(document.activeElement).not.toBe(document.body);
  expect(notice).toHaveFocus();
});

it("moves focus to RetainedDraft rather than document.body when ReviewerScreen refreshes after access loss", async () => {
  const initial = reviewerPage();
  const data = reviewerTransport(initial, "revoked");
  render(
    <GrantmakingMessagesProvider>
      <ReviewerScreen initial={initial} data={data} />
      <Toasts />
    </GrantmakingMessagesProvider>,
  );

  const user = userEvent.setup();
  const reasoning = screen.getByRole("textbox", { name: "Overall reasoning" });
  await user.type(reasoning, " Retained typing.");
  expect(await screen.findByRole("alert")).toHaveTextContent("Your access has changed");
  await user.click(screen.getByRole("button", { name: "Refresh" }));

  const notice = await screen.findByRole("region", { name: "Unsaved assessment" });
  expect(notice).toBeVisible();
  expect(document.activeElement).not.toBe(document.body);
  expect(notice).toHaveFocus();
});
