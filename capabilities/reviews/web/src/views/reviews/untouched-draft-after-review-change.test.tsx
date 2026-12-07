import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { readDraftStorage } from "@merit/drafts/testing";
import { createQueryClient } from "@merit/query";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { makeAssessment } from "@merit/reviews/testing/fixtures";
import { Toasts } from "@merit/ui/toast";

import type { ReviewData, ReviewProps } from "../../contracts/reviews";
import { useReviewDrafts } from "../../controllers/reviews/drafts";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { GrantmakingDrafts, GrantmakingMessagesProvider } from "../../testing/providers";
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
// Another manager's unrelated review change: the reviews revision moves on, this assessment does not.
const changedElsewhere = {
  ...application,
  reviews: { ...application.reviews, revision: reviewRevisionSchema.parse(4) },
};
const draftKey = "alder/b8q3w5j7c2df";

const DraftRestoration = () => {
  const { ready } = useReviewDrafts();
  return <output aria-label="Draft restoration">{ready ? "ready" : "restoring"}</output>;
};

const renderReview = (overrides: Partial<ReviewProps>) => {
  const data: ReviewData = {
    draftKey,
    workspaceSlug: "alder",
    save: vi
      .fn<ReviewData["save"]>()
      .mockResolvedValue({ status: "ok", revision: reviewRevisionSchema.parse(1) }),
    refresh: vi.fn<ReviewData["refresh"]>().mockResolvedValue(undefined),
  };
  const client = createQueryClient();
  const view = render(
    <ReviewWork application={application} round={round} data={data} {...overrides} />,
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <GrantmakingMessagesProvider>
            <GrantmakingDrafts storageScope="dana">
              <DraftRestoration />
              {children}
            </GrantmakingDrafts>
            <Toasts />
          </GrantmakingMessagesProvider>
        </QueryClientProvider>
      ),
    },
  );
  return { ...view, data, user: userEvent.setup() };
};

const openCorrection = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(
    await screen.findByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Edit recorded assessment" }));
  return within(await screen.findByRole("form", { name: "Edit recorded assessment" }));
};

it("keeps an untouched draft out of recovery after another review change and reload", async () => {
  const first = renderReview({});
  await openCorrection(first.user);
  await waitFor(async () =>
    expect(await readDraftStorage("dana", "reviews")).toHaveProperty(draftKey),
  );
  first.unmount();

  renderReview({ application: changedElsewhere });
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Draft restoration" })).toHaveTextContent("ready"),
  );
  expect(screen.queryByRole("button", { name: "Resume editing" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  expect(
    screen.getByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  ).toBeEnabled();
});

it("clears an untouched draft on Close after the reviews refresh underneath it", async () => {
  const view = renderReview({});
  const form = await openCorrection(view.user);
  await waitFor(async () =>
    expect(await readDraftStorage("dana", "reviews")).toHaveProperty(draftKey),
  );
  view.rerender(<ReviewWork application={changedElsewhere} round={round} data={view.data} />);
  await view.user.click(form.getByRole("button", { name: "Close" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(async () =>
    expect(await readDraftStorage("dana", "reviews")).not.toHaveProperty(draftKey),
  );
  expect(screen.queryByRole("button", { name: "Resume editing" })).not.toBeInTheDocument();
});
