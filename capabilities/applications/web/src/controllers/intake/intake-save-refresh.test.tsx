import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vite-plus/test";

import { makeApplication } from "@merit/applications/testing/fixtures";
import { createQueryClient } from "@merit/query";

import type { IntakeData } from "../../contracts/intake";
import { GrantmakingDrafts, GrantmakingMessagesProvider } from "../../testing/providers";
import { ApplicationIntake } from "../../views/intake/intake-content";
import { useApplicationIntake } from "./use-application-intake";

it("records refreshError when post-conflict refreshCurrent fails on a non-editor action", async () => {
  const application = makeApplication({
    intakeStatus: "in_preparation",
    submission: {
      version: 1,
      organization: "Repair Collective",
      answers: [
        {
          questionId: "10000000-0000-4000-8000-000000000001",
          question: "Project",
          response: "Neighborhood tool library",
        },
      ],
    },
  });
  const data: IntakeData = {
    draftKey: "save-refresh-failure",
    workspaceSlug: "alder",
    publicId: application.id,
    state: { revision: 1, history: [], workingRevision: null },
    save: vi.fn<IntakeData["save"]>().mockResolvedValueOnce({ status: "conflict" }),
    refresh: vi.fn().mockResolvedValue(undefined),
    refreshCurrent: vi.fn().mockRejectedValueOnce(new Error("offline")),
  };
  const client = createQueryClient();
  const { result } = renderHook(
    () =>
      useApplicationIntake({
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        application,
        data,
        onDeleted: async () => {},
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <GrantmakingMessagesProvider>
            <GrantmakingDrafts storageScope="save-refresh-failure">{children}</GrantmakingDrafts>
          </GrantmakingMessagesProvider>
        </QueryClientProvider>
      ),
    },
  );

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await act(() => result.current.startRevision());

  expect(data.save).toHaveBeenCalledOnce();
  expect(result.current.needsRefresh).toBe(true);
  expect(result.current.refreshError).toBe("read");
});

it("keeps the title correction editor open instead of RetainedIntakeNotice while refresh is pending", async () => {
  const user = userEvent.setup();
  const application = makeApplication({ title: "Lanterns", intakeStatus: "ready" });
  const data: IntakeData = {
    draftKey: "rename-pending-refresh",
    workspaceSlug: "alder",
    publicId: application.id,
    state: { revision: 1, history: [], workingRevision: null },
    save: vi.fn<IntakeData["save"]>().mockResolvedValue({ status: "ok", revision: 2 }),
    refresh: vi.fn(() => new Promise<void>(() => {})),
    refreshCurrent: vi.fn(),
  };
  const client = createQueryClient();

  render(
    <QueryClientProvider client={client}>
      <GrantmakingMessagesProvider>
        <GrantmakingDrafts storageScope="rename-pending-refresh">
          <ApplicationIntake
            application={application}
            session={{
              activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
              data,
              onDeleted: async () => {},
            }}
            onReveal={vi.fn()}
          >
            {(content) => (
              <>
                <h1>{content.title}</h1>
                {content.evidence}
              </>
            )}
          </ApplicationIntake>
        </GrantmakingDrafts>
      </GrantmakingMessagesProvider>
    </QueryClientProvider>,
  );

  await user.click(await screen.findByRole("button", { name: "Lanterns" }));
  const input = await screen.findByRole("textbox", { name: "Correct application title" });
  await user.clear(input);
  await user.type(input, "Harbor Lanterns{Enter}");

  await waitFor(() =>
    expect(data.save).toHaveBeenCalledWith({ action: "start_revision", kind: "correction" }, 1),
  );
  expect(
    screen.queryByRole("region", { name: "Working revision no longer available" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Project title" })).toBeVisible();
});
