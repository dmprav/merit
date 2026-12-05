import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { readDraftStorage } from "@merit/drafts/testing";
import { createQueryClient } from "@merit/query";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { makeAssessment } from "@merit/reviews/testing/fixtures";

import type { ReviewData, ReviewProps } from "../../contracts/reviews";
import { DraftContext, useReviewDraftStore } from "../../controllers/reviews/drafts";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { GrantmakingMessagesProvider } from "../../testing/providers";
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
const draftKey = "alder/b8q3w5j7c2df";

// Exposes restoration so the test reads recovered drafts rather than the pre-restore state.
const ReviewDrafts = ({ children }: { children: ReactNode }) => {
  const store = useReviewDraftStore("dana");
  return (
    <DraftContext value={store.value}>
      <output aria-label="Draft restoration">{store.ready ? "ready" : "restoring"}</output>
      {children}
    </DraftContext>
  );
};

const renderReview = () => {
  const data: ReviewData = {
    draftKey,
    workspaceSlug: "alder",
    save: vi
      .fn<ReviewData["save"]>()
      .mockResolvedValue({ status: "ok", revision: reviewRevisionSchema.parse(1) }),
    refresh: vi.fn<ReviewData["refresh"]>().mockResolvedValue(undefined),
  };
  const props: ReviewProps = { application, round, data };
  const client = createQueryClient();
  const view = render(<ReviewWork {...props} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <GrantmakingMessagesProvider>
          <ReviewDrafts>{children}</ReviewDrafts>
        </GrantmakingMessagesProvider>
      </QueryClientProvider>
    ),
  });
  return { ...view, user: userEvent.setup() };
};

it("treats an untouched assessment draft as untouched after the page reloads", async () => {
  const first = renderReview();
  await first.user.click(
    await screen.findByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  );
  await first.user.click(await screen.findByRole("menuitem", { name: "Edit recorded assessment" }));
  await screen.findByRole("form", { name: "Edit recorded assessment" });
  // The opening values reach browser storage before the manager reloads without typing.
  await waitFor(async () =>
    expect(await readDraftStorage("dana", "reviews")).toHaveProperty(draftKey),
  );
  first.unmount();

  renderReview();
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Draft restoration" })).toHaveTextContent("ready"),
  );

  // As in the shared draft editor, a draft equal to its opening values is not resumable writing.
  expect(screen.queryByRole("button", { name: "Resume editing" })).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  ).toBeEnabled();
});
