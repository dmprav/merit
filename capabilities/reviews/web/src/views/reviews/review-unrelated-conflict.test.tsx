import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { makeAssessment } from "@merit/reviews/testing/fixtures";
import { Toasts } from "@merit/ui/toast";

import type { ReviewData, ReviewProps } from "../../contracts/reviews";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { GrantmakingDrafts, GrantmakingMessagesProvider } from "../../testing/providers";
import { ReviewWork } from "./review-work";

afterEach(() => sessionStorage.clear());

it("tells the manager a save did not happen when an unrelated review change caused its conflict", async () => {
  const assessment = makeAssessment();
  const application = makeApplication({
    version: 2,
    reviews: { revision: 3, requests: [], assessments: [assessment] },
  });
  const round = makeRound();
  // Another manager recorded an assessment for a different reviewer; Sam's assessment is unchanged.
  const current = {
    ...application,
    reviews: {
      ...application.reviews,
      revision: reviewRevisionSchema.parse(4),
      assessments: [assessment, makeAssessment({ id: crypto.randomUUID(), contactId: "alex" })],
    },
  };
  const data: ReviewData = {
    draftKey: "alder/b8q3w5j7c2df",
    workspaceSlug: "alder",
    save: vi.fn<ReviewData["save"]>().mockResolvedValueOnce({ status: "conflict" }),
    refresh: vi.fn<ReviewData["refresh"]>(async () => {
      view.rerender(<ReviewWork {...props} application={current} />);
    }),
  };
  const props: ReviewProps = { application, round, data };
  const client = createQueryClient();
  const view = render(<ReviewWork {...props} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <GrantmakingMessagesProvider>
          <GrantmakingDrafts storageScope="dana">{children}</GrantmakingDrafts>
          <Toasts />
        </GrantmakingMessagesProvider>
      </QueryClientProvider>
    ),
  });
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: `Assessment actions for ${assessment.reviewer}` }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Edit recorded assessment" }));
  const form = within(await screen.findByRole("form", { name: "Edit recorded assessment" }));
  await user.type(form.getByRole("textbox", { name: "Assessment text" }), " My correction.");

  await user.click(form.getByRole("button", { name: "Save assessment" }));
  await waitFor(() => expect(data.refresh).toHaveBeenCalledOnce());
  await waitFor(() => expect(form.getByRole("button", { name: /Save/ })).toBeEnabled());

  // Nothing was saved, so the manager must learn that before closing the editor.
  expect(data.save).toHaveBeenCalledOnce();
  expect([...screen.queryAllByRole("alertdialog"), ...screen.queryAllByRole("alert")]).not.toEqual(
    [],
  );
});
