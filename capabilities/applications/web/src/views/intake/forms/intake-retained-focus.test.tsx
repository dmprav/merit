import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { makeApplication } from "@merit/applications/testing/fixtures";
import { createQueryClient } from "@merit/query";
import { Toasts } from "@merit/ui/toast";

import type { IntakeData } from "../../../contracts/intake";
import { useApplicationIntake } from "../../../controllers/intake/use-application-intake";
import { GrantmakingDrafts, GrantmakingMessagesProvider } from "../../../testing/providers";
import { IntakeForm } from "./intake-form";

const IntakeHarness = ({
  application,
  data,
}: {
  application: ReturnType<typeof makeApplication>;
  data: IntakeData;
}) => {
  const intake = useApplicationIntake({
    activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
    application,
    data,
    onDeleted: async () => {},
  });
  return (
    <>
      <button type="button" onClick={() => intake.open("details")}>
        Edit staff summary
      </button>
      {intake.section && <IntakeForm editor={intake.editor} onClose={intake.close} />}
    </>
  );
};

it("moves keyboard focus to RetainedIntakeNotice when an open intake editor becomes retained", async () => {
  const initialApplication = makeApplication({
    summary: "Initial summary",
  });
  const data: IntakeData = {
    draftKey: "alder/b8q3w5j7c2df",
    workspaceSlug: "alder",
    publicId: "b8q3w5j7c2df",
    state: { revision: 1, workingRevision: null, history: [] },
    save: vi.fn<IntakeData["save"]>().mockResolvedValue({ status: "ok", revision: 2 }),
    refresh: async () => {},
    refreshCurrent: async () => {},
  };
  const client = createQueryClient();

  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <GrantmakingDrafts>
          {children}
          <Toasts />
        </GrantmakingDrafts>
      </GrantmakingMessagesProvider>
    </QueryClientProvider>
  );

  const { rerender } = render(<IntakeHarness application={initialApplication} data={data} />, {
    wrapper: Wrapper,
  });

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Edit staff summary" }));
  const summary = await screen.findByRole("textbox", { name: "Staff summary" });
  await user.type(summary, " unsaved edit");
  expect(summary).toHaveFocus();

  const withdrawnApplication = {
    ...initialApplication,
    withdrawal: {
      withdrawnOn: "2026-11-14",
      reason: "Withdrawn",
      recorder: { name: "Dana", userId: "d", recordedAt: "2026-11-14" },
    },
  };
  rerender(<IntakeHarness application={withdrawnApplication} data={data} />);

  const notice = await screen.findByRole("region", { name: "Unsaved application edits" });
  expect(notice).toBeVisible();
  expect(document.activeElement).not.toBe(document.body);
  expect(notice).toHaveFocus();
});
