import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { intakeContent } from "@merit/applications/domain";
import { makeApplication } from "@merit/applications/testing/fixtures";
import { createQueryClient } from "@merit/query";

import type { IntakeData } from "../../contracts/intake";
import { GrantmakingDrafts, GrantmakingMessagesProvider } from "../../testing/providers";
import { useApplicationIntake } from "./use-application-intake";

const application = makeApplication({ intakeStatus: "ready" });
const working = {
  kind: "revision" as const,
  reason: "",
  content: intakeContent(application),
};

const renderIntake = () => {
  const data: IntakeData = {
    draftKey: "application",
    workspaceSlug: "alder",
    publicId: application.id,
    state: { revision: 1, history: [], workingRevision: working, workingRevisionStart: 1 },
    save: vi.fn<IntakeData["save"]>(),
    refresh: vi.fn().mockResolvedValue(undefined),
    refreshCurrent: vi.fn().mockResolvedValue(undefined),
  };
  const client = createQueryClient();
  return renderHook(
    ({ state }) =>
      useApplicationIntake({
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        application,
        data: { ...data, state },
        onDeleted: vi.fn(),
      }),
    {
      initialProps: { state: data.state },
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <GrantmakingMessagesProvider>
            <GrantmakingDrafts>{children}</GrantmakingDrafts>
          </GrantmakingMessagesProvider>
        </QueryClientProvider>
      ),
    },
  );
};

it("marks the section with a reason-only edit as unfinished after Close", () => {
  const { result } = renderIntake();

  act(() => result.current.open("metadata"));
  act(() => result.current.editor.changeReason("The applicant revised the budget."));
  act(() => result.current.close());

  expect(result.current.unsavedContent).toBe(true);
  expect(
    (["metadata", "content"] as const).some((section) => result.current.changed(section)),
  ).toBe(true);
});
