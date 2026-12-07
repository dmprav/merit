import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { makeApplication } from "@merit/applications/testing/fixtures";
import { createQueryClient } from "@merit/query";

import type { IntakeData } from "../../contracts/intake";
import { GrantmakingDrafts, GrantmakingMessagesProvider } from "../../testing/providers";
import { useApplicationIntake } from "./use-application-intake";

const renderConfirmation = (save: IntakeData["save"]) => {
  const application = makeApplication({ intakeStatus: "in_preparation" });
  const data: IntakeData = {
    draftKey: "application",
    workspaceSlug: "alder",
    publicId: application.id,
    state: { revision: 1, history: [], workingRevision: null },
    save,
    refresh: vi.fn().mockResolvedValue(undefined),
    refreshCurrent: vi.fn().mockResolvedValue(undefined),
  };
  const client = createQueryClient();

  const hook = renderHook(
    ({ revision }) =>
      useApplicationIntake({
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        application,
        data: { ...data, state: { ...data.state, revision } },
        onDeleted: vi.fn().mockResolvedValue(undefined),
      }),
    {
      initialProps: { revision: 1 },
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <GrantmakingMessagesProvider>
            <GrantmakingDrafts>{children}</GrantmakingDrafts>
          </GrantmakingMessagesProvider>
        </QueryClientProvider>
      ),
    },
  );

  return { data, ...hook };
};

it("sends the opened confirmation revision instead of an unreviewed background revision", async () => {
  const save = vi
    .fn<IntakeData["save"]>()
    .mockImplementation(async (_, revision) =>
      revision === 1 ? { status: "conflict" } : { status: "ok", revision: 3 },
    );
  const { result, rerender, data } = renderConfirmation(save);

  act(() => result.current.setConfirmation("delete"));
  // A background refetch updates revision after the dialog opens; Confirm must check the opened revision.
  rerender({ revision: 2 });
  await act(() => result.current.confirm());

  expect(data.save).toHaveBeenCalledWith({ action: "delete" }, 1);
});

it("clears the confirmation conflict error after Refresh loads the newer revision", async () => {
  const save = vi
    .fn<IntakeData["save"]>()
    .mockImplementation(async (_, revision) =>
      revision === 2 ? { status: "ok", revision: 3 } : { status: "conflict" },
    );
  const { result, rerender } = renderConfirmation(save);

  act(() => result.current.setConfirmation("delete"));
  await act(() => result.current.confirm());
  expect(result.current.needsRefresh).toBe(true);
  expect(result.current.error).toEqual({ status: "conflict" });

  await act(() => result.current.confirm());
  rerender({ revision: 2 });

  expect(result.current.needsRefresh).toBe(false);
  expect(result.current.error).toBeNull();
});
