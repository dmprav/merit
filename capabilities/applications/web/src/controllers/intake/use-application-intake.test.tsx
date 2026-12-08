import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { intakeContent } from "@merit/applications/domain";
import { makeApplication } from "@merit/applications/testing/fixtures";
import { createQueryClient } from "@merit/query";
import { WorkflowRefreshRetryDelays } from "@merit/query/refresh";

import type { CurrentIntake, IntakeData } from "../../contracts/intake";
import { GrantmakingMessagesProvider } from "../../testing/providers";
import { GrantmakingDrafts } from "../../testing/providers";
import { useIntakeDrafts } from "./drafts";
import { intakeSnapshot, newIntakeDraft } from "./intake-state";
import { useApplicationIntake } from "./use-application-intake";

it("reports a failed conflict read and resumes non-editor actions after Refresh", async () => {
  const application = makeApplication({ intakeStatus: "ready" });
  const state = { revision: 1, history: [], workingRevision: null };
  const save = vi
    .fn<IntakeData["save"]>()
    .mockResolvedValueOnce({ status: "conflict" })
    .mockResolvedValueOnce({ status: "ok", revision: 3 });
  const refreshCurrent = vi
    .fn<IntakeData["refreshCurrent"]>()
    .mockRejectedValue(new Error("Offline"));
  const data: IntakeData = {
    draftKey: "application",
    workspaceSlug: "alder",
    publicId: application.id,
    state,
    save,
    refresh: vi.fn().mockResolvedValue(undefined),
    refreshCurrent,
  };
  const client = createQueryClient();
  const { result, rerender } = renderHook(
    ({ revision }) =>
      useApplicationIntake({
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        application,
        data: { ...data, state: { ...state, revision } },
        onDeleted: vi.fn(),
      }),
    {
      initialProps: { revision: 1 },
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <GrantmakingMessagesProvider>
            <GrantmakingDrafts>
              <WorkflowRefreshRetryDelays value={[0, 0]}>{children}</WorkflowRefreshRetryDelays>
            </GrantmakingDrafts>
          </GrantmakingMessagesProvider>
        </QueryClientProvider>
      ),
    },
  );

  await act(() => result.current.startRevision());
  await waitFor(() => expect(result.current.refreshError).toBe("read"));
  expect(result.current.needsRefresh).toBe(true);
  expect(save).toHaveBeenCalledOnce();

  refreshCurrent.mockImplementationOnce(async () => {
    rerender({ revision: 2 });
    return { application, state: { ...state, revision: 2 } };
  });
  await act(() => result.current.refresh());
  expect(result.current.refreshError).toBeNull();
  expect(result.current.needsRefresh).toBe(false);
  expect(save).toHaveBeenCalledOnce();

  await act(() => result.current.startRevision());
  expect(save).toHaveBeenLastCalledWith({ action: "start_revision", kind: "revision" }, 2);
  expect(result.current.saved).toBe(1);
});

it.each(["delete", "discard_revision"] as const)(
  "refreshes %s in place and requires another confirmation",
  async (action) => {
    const application = makeApplication({
      intakeStatus: action === "delete" ? "in_preparation" : "ready",
    });
    const refreshedRevision = action === "delete" ? 3 : 2;
    const refreshCurrent = vi.fn<IntakeData["refreshCurrent"]>().mockResolvedValue(undefined);
    const data: IntakeData = {
      draftKey: "application",
      workspaceSlug: "alder",
      publicId: application.id,
      state: {
        revision: 1,
        history: [],
        workingRevisionStart: 1,
        workingRevision:
          action === "discard_revision"
            ? { kind: "revision", reason: "", content: intakeSnapshot(application, null).content }
            : null,
      },
      save: vi
        .fn<IntakeData["save"]>()
        .mockImplementation(async (_, revision) =>
          revision === refreshedRevision
            ? { status: "ok", revision: revision + 1 }
            : { status: "conflict" },
        ),
      refresh: vi.fn().mockResolvedValue(undefined),
      refreshCurrent,
    };
    if (action === "delete") {
      refreshCurrent.mockResolvedValue({
        application,
        state: { ...data.state, revision: refreshedRevision },
      });
    }
    const onDeleted = vi.fn().mockResolvedValue(undefined);
    const client = createQueryClient();
    const { result, rerender } = renderHook(
      ({ revision }) =>
        useApplicationIntake({
          activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
          application,
          data: { ...data, state: { ...data.state, revision } },
          onDeleted,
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

    act(() => result.current.setConfirmation(action));
    const opening = result.current.confirmationKey;
    if (action === "delete") {
      // The background read has already loaded a newer revision when Confirm is clicked.
      rerender({ revision: 2 });
    }
    await act(() => result.current.confirm());
    expect(data.save).toHaveBeenLastCalledWith({ action }, 1);
    expect(result.current.error).toEqual({ status: "conflict" });
    expect(result.current.needsRefresh).toBe(true);
    expect(result.current.confirmation).toBe(action);
    expect(onDeleted).not.toHaveBeenCalled();

    if (action === "delete") {
      refreshCurrent.mockRejectedValueOnce(new Error("Could not load the application"));
      await act(() => result.current.confirm());
      expect(result.current.needsRefresh).toBe(true);
      expect(result.current.error).toEqual({ status: "conflict" });

      let resolveRead!: (current: CurrentIntake) => void;
      const read = new Promise<CurrentIntake>((resolve) => {
        resolveRead = resolve;
      });
      refreshCurrent.mockReturnValueOnce(read);
      let refreshing!: Promise<void>;
      act(() => {
        refreshing = result.current.confirm();
      });
      rerender({ revision: refreshedRevision });
      await act(async () => {
        resolveRead({ application, state: { ...data.state, revision: 2 } });
        await refreshing;
      });
      expect(result.current.needsRefresh).toBe(true);
      expect(result.current.error).toEqual({ status: "conflict" });
    }
    await act(() => result.current.confirm());
    expect(data.save).toHaveBeenCalledOnce();
    if (action === "discard_revision") {
      // A void refresh publishes the updated intake through the parent render.
      expect(result.current.needsRefresh).toBe(true);
      rerender({ revision: 2 });
    }
    expect(result.current.needsRefresh).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.confirmation).toBe(action);
    expect(result.current.confirmationKey).toBe(opening);
    await act(() => result.current.confirm());
    expect(data.save).toHaveBeenLastCalledWith({ action }, refreshedRevision);
    expect(result.current.confirmation).toBeNull();
    expect(result.current.saved).toBe(1);
    expect(onDeleted).toHaveBeenCalledTimes(action === "delete" ? 1 : 0);
  },
);

it.each(["delete", "discard_revision", "withdraw", "reinstate"] as const)(
  "retires %s after its target or eligibility changes",
  async (action) => {
    const application = makeApplication({ intakeStatus: "in_preparation" });
    const withdrawal = {
      withdrawnOn: "2026-11-16",
      reason: "Withdrawn",
      recorder: { userId: "d", name: "Dana", recordedAt: "2026-11-16T12:30:00Z" },
    };
    const save = vi.fn<IntakeData["save"]>();
    const client = createQueryClient();
    const { result, rerender } = renderHook(
      ({ changed }) =>
        useApplicationIntake({
          application: (action === "reinstate" ? !changed : action === "withdraw" && changed)
            ? { ...application, withdrawal }
            : application,
          activity: { hasReviews: changed, hasRecommendation: false, outstandingReviews: 0 },
          data: {
            draftKey: "app",
            publicId: application.id,
            workspaceSlug: "alder",
            state: {
              history: [],
              revision: changed ? 3 : 1,
              workingRevisionStart: changed ? 3 : 1,
              workingRevision: {
                kind: "revision",
                reason: "",
                content: intakeSnapshot(application, null).content,
              },
            },
            save,
            refresh: vi.fn(),
            refreshCurrent: vi.fn(),
          },
          onDeleted: vi.fn(),
        }),
      {
        initialProps: { changed: false },
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>
            <GrantmakingDrafts>{children}</GrantmakingDrafts>
          </QueryClientProvider>
        ),
      },
    );
    act(() => result.current.setConfirmation(action));
    expect(result.current.confirmation).toBe(action);
    rerender({ changed: true });
    expect(result.current.confirmation).toBeNull();
    await act(() => result.current.confirm({ reason: "Withdrawn", withdrawnOn: "2026-11-16" }));
    expect(save).not.toHaveBeenCalled();
  },
);

it("hides an open editor after a withdrawal saved elsewhere and restores it with its draft on reinstatement", () => {
  const application = makeApplication();
  const withdrawn = {
    ...application,
    withdrawal: {
      withdrawnOn: "2027-02-03",
      reason: "The applicant secured funding elsewhere.",
      recorder: { userId: "manager", name: "Dana Reed", recordedAt: "2027-02-04T09:30:00Z" },
    },
  };
  const data: IntakeData = {
    draftKey: "application",
    workspaceSlug: "alder",
    publicId: application.id,
    state: { revision: 1, history: [], workingRevision: null },
    save: vi.fn<IntakeData["save"]>(),
    refresh: vi.fn().mockResolvedValue(undefined),
    refreshCurrent: vi.fn().mockResolvedValue(undefined),
  };
  const client = createQueryClient();
  const { result, rerender } = renderHook(
    ({ current }) =>
      useApplicationIntake({
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        application: current,
        data,
        onDeleted: vi.fn(),
      }),
    {
      initialProps: { current: application },
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <GrantmakingMessagesProvider>
            <GrantmakingDrafts>{children}</GrantmakingDrafts>
          </GrantmakingMessagesProvider>
        </QueryClientProvider>
      ),
    },
  );

  act(() => result.current.open("details"));
  expect(result.current.section).toBe("details");
  const draft = result.current.editor.draft;
  expect(draft).toBeDefined();

  rerender({ current: withdrawn });
  expect(result.current.section).toBeNull();
  expect(result.current.editor.section).toBeNull();
  expect(result.current.canOpen("details")).toBe(false);

  rerender({ current: application });
  expect(result.current.section).toBe("details");
  expect(result.current.editor.draft).toEqual(draft);
});

it("rechecks the original draft after a racing write and retries only once", async () => {
  const application = makeApplication({ intakeStatus: "in_preparation" });
  const state = { revision: 1, history: [], workingRevision: null };
  const save = vi.fn<IntakeData["save"]>().mockResolvedValue({ status: "conflict" });
  const data: IntakeData = {
    draftKey: "application",
    workspaceSlug: "alder",
    publicId: application.id,
    state,
    save,
    refresh: vi.fn(),
    refreshCurrent: vi.fn().mockResolvedValue({
      application: { ...application, summary: "Changed while saving" },
      state: { ...state, revision: 2 },
    }),
  };
  const client = createQueryClient();
  const { result } = renderHook(
    () =>
      useApplicationIntake({
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        application,
        data,
        onDeleted: vi.fn(),
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <GrantmakingMessagesProvider>
            <GrantmakingDrafts>{children}</GrantmakingDrafts>
          </GrantmakingMessagesProvider>
        </QueryClientProvider>
      ),
    },
  );
  const draft = newIntakeDraft("metadata", intakeSnapshot(application, null), 1);
  draft.value.requested = "28000";
  await act(async () => {
    expect(await result.current.editor.saveDraft(draft)).toEqual({ status: "conflict" });
  });
  expect(save.mock.calls.map(([, revision]) => revision)).toEqual([1, 2]);
  expect(result.current.saved).toBe(0);
});

const readyApplication = makeApplication({ intakeStatus: "ready" });
const retainedWorking = {
  kind: "revision" as const,
  reason: "",
  content: intakeContent(readyApplication),
};

const renderReadyIntake = () => {
  const data: IntakeData = {
    draftKey: "application",
    workspaceSlug: "alder",
    publicId: readyApplication.id,
    state: { revision: 1, history: [], workingRevision: retainedWorking, workingRevisionStart: 1 },
    save: vi.fn<IntakeData["save"]>(),
    refresh: vi.fn().mockResolvedValue(undefined),
    refreshCurrent: vi.fn().mockResolvedValue(undefined),
  };
  const client = createQueryClient();
  return renderHook(
    ({ state }) => ({
      ...useApplicationIntake({
        activity: { hasReviews: false, hasRecommendation: false, outstandingReviews: 0 },
        application: readyApplication,
        data: { ...data, state },
        onDeleted: vi.fn(),
      }),
      storedDrafts: useIntakeDrafts(),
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

it.each(["metadata", "content", "title"] as const)(
  "resumes a reason-only draft from the %s editor",
  (section) => {
    const { result } = renderReadyIntake();
    const explanation = "The applicant revised the budget.";

    act(() => result.current.open(section));
    act(() => result.current.editor.changeReason(explanation));
    act(() => result.current.close());

    expect(result.current.unsavedContent).toBe(true);
    expect((["metadata", "content", "title"] as const).filter(result.current.changed)).toEqual([
      section,
    ]);

    act(() => result.current.open(section));
    expect(result.current.editor.reason).toBe(explanation);
    if (section === "title") {
      expect(result.current.menuActions).toContain("title");
    }

    act(() => result.current.editor.changeReason(retainedWorking.reason));
    act(() => result.current.close());

    expect(result.current.unsavedContent).toBe(false);
    expect(Object.values(result.current.storedDrafts.drafts).filter(Boolean)).toEqual([]);
  },
);

it("keeps revision explanation drafts independent when switching and discarding sections", () => {
  const { result } = renderReadyIntake();
  act(() => result.current.open("metadata"));
  act(() => result.current.editor.changeReason("The budget changed."));
  act(() => result.current.close());

  act(() => result.current.open("content"));
  expect(result.current.editor.reason).toBe(retainedWorking.reason);
  act(() => result.current.editor.changeReason("The project scope changed."));
  act(() => result.current.editor.discard());

  expect(result.current.changed("content")).toBe(false);
  expect(result.current.changed("metadata")).toBe(true);
  act(() => result.current.open("metadata"));
  expect(result.current.editor.reason).toBe("The budget changed.");
});

it("recovers a revision explanation saved before reason drafts had an editor", () => {
  const { result } = renderReadyIntake();
  const baseline = intakeSnapshot(readyApplication, retainedWorking);
  act(() =>
    result.current.storedDrafts.setDraft("application:reason", {
      ...newIntakeDraft("reason", baseline, 1),
      value: { reason: "An earlier explanation." },
    }),
  );
  expect(result.current.changed("metadata")).toBe(true);
  act(() => result.current.open("content"));
  expect(result.current.editor.reason).toBe("An earlier explanation.");
  act(() => result.current.editor.changeReason("Continuing the earlier explanation."));
  act(() => result.current.close());

  expect(result.current.changed("metadata")).toBe(false);
  expect(result.current.changed("content")).toBe(true);
  act(() => result.current.open("content"));
  expect(result.current.editor.reason).toBe("Continuing the earlier explanation.");
});

it("keeps a closed revision draft reachable after the revision is recorded elsewhere", () => {
  const { result, rerender } = renderReadyIntake();

  act(() => result.current.open("metadata"));
  const draft = result.current.editor.draft;
  if (draft?.section !== "metadata") {
    throw new Error("Expected a metadata draft.");
  }
  act(() =>
    result.current.editor.updateDraft({
      ...draft,
      value: { ...draft.value, applicant: "Changed applicant" },
    }),
  );
  act(() => result.current.close());
  expect(result.current.unsavedContent).toBe(true);

  // A colleague records the working revision: no working revision remains.
  rerender({ state: { revision: 2, history: [], workingRevision: null } });

  // The retained-draft notice renders only inside an open editor, so the author needs a way back.
  expect(result.current.canOpen("metadata")).toBe(true);
  expect(result.current.canOpen("content")).toBe(false);
});

it("keeps a closed applicant-submission draft reachable after the revision is recorded elsewhere", () => {
  const { result, rerender } = renderReadyIntake();

  act(() => result.current.open("content"));
  const draft = result.current.editor.draft;
  if (draft?.section !== "content") {
    throw new Error("Expected a content draft.");
  }
  act(() =>
    result.current.editor.updateDraft({
      ...draft,
      value: {
        ...draft.value,
        answers: [
          ...draft.value.answers,
          { questionId: crypto.randomUUID(), question: "Added", response: "Changed response" },
        ],
      },
    }),
  );
  act(() => result.current.close());
  expect(result.current.unsavedContent).toBe(true);

  rerender({ state: { revision: 2, history: [], workingRevision: null } });

  expect(result.current.canOpen("content")).toBe(true);
  expect(result.current.canOpen("metadata")).toBe(false);
});
