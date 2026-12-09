import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { makeAssessment } from "@merit/reviews/testing/fixtures";

import type { ReviewData, ReviewProps } from "../../contracts/reviews";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { GrantmakingDrafts, GrantmakingMessagesProvider } from "../../testing/providers";
import { ReviewWork } from "./review-work";

const assessment = makeAssessment();
const round = makeRound();
const request = {
  id: "c0c0979c-33f6-591a-b26b-495748f4d457",
  contactId: "another-reviewer",
  reviewer: "Pat Reviewer",
  applicationVersion: 2,
  criteriaVersion: round.criteriaVersion,
  criteria: round.criteria,
  status: "outstanding" as const,
  recorder: null,
  closedBy: null,
};
const application = makeApplication({
  version: 2,
  reviews: { revision: 3, requests: [request], assessments: [assessment] },
});

it("keeps focus in the reviews when cancelling a request removes its menu", async () => {
  const data: ReviewData = {
    draftKey: "alder/b8q3w5j7c2df",
    workspaceSlug: "alder",
    save: vi.fn<ReviewData["save"]>().mockResolvedValue({
      status: "ok",
      revision: reviewRevisionSchema.parse(4),
    }),
    refresh: vi.fn<ReviewData["refresh"]>(),
  };
  const props: ReviewProps = { application, round, data };
  const client = createQueryClient();
  const { rerender } = render(<ReviewWork {...props} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <GrantmakingMessagesProvider>
          <GrantmakingDrafts storageScope="dana">{children}</GrantmakingDrafts>
        </GrantmakingMessagesProvider>
      </QueryClientProvider>
    ),
  });
  vi.mocked(data.refresh).mockImplementation(async () => {
    rerender(
      <ReviewWork
        {...props}
        application={{
          ...application,
          reviews: {
            ...application.reviews,
            revision: reviewRevisionSchema.parse(4),
            requests: [],
          },
        }}
      />,
    );
  });
  const user = userEvent.setup();

  const trigger = await screen.findByRole("button", {
    name: `Request actions for ${request.reviewer}`,
  });
  trigger.focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("menuitem", { name: "Cancel request" }));

  await waitFor(() => expect(trigger).not.toBeInTheDocument());
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: /^Reviewer assessments/ })).toHaveFocus(),
  );
});
