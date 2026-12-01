import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { seedDraftStorage } from "@merit/drafts/testing";
import { fromMinorUnits } from "@merit/money";
import type { Recommendation } from "@merit/recommendations/domain";

import type { RecommendationData, RecommendationFailure } from "../../contracts/recommendations";
import { DraftContext, useRecommendationDraftStore } from "./recommendation-drafts";
import { useRecommendation } from "./use-recommendation";

const applicationVersion = materialVersionSchema.parse(1);
const recommendation: Recommendation = {
  position: "Fund",
  allocation: fromMinorUnits(10000n),
  reasoning: "Support the project.",
};
const baseline = { expectedRevision: 2, expectedApplicationVersion: 1 };
const draft = { position: recommendation.position, amount: "100", reasoning: "My draft" };

const setup = (
  drafts: Record<string, { value: typeof draft; baseline: typeof baseline }> = {
    application: { value: draft, baseline },
  },
) => {
  const save = vi.fn<RecommendationData["save"]>();
  const setDraft = vi.fn();
  const refresh = vi.fn().mockResolvedValue(undefined);
  const hook = renderHook(
    () => useRecommendation("application", applicationVersion, { revision: 2, save, refresh }),
    {
      wrapper: ({ children }) => (
        <DraftContext
          value={{
            ready: true,
            drafts,
            setDraft,
            clearDrafts: vi.fn(),
          }}
        >
          {children}
        </DraftContext>
      ),
    },
  );
  return { ...hook, save, setDraft, refresh };
};

it.each<RecommendationFailure>([
  { status: "conflict" },
  { status: "invalid", error: "application_not_ready" },
  { status: "not_found" },
  { status: "signed_out" },
  { status: "unavailable" },
])(
  "preserves a $status outcome and the original draft baseline without presentation dependencies",
  async (failure) => {
    const { result, save, setDraft } = setup();
    save.mockResolvedValue(failure);

    await act(async () => expect(await result.current.save(recommendation)).toEqual(failure));

    expect(save).toHaveBeenCalledExactlyOnceWith(recommendation, baseline);
    expect(result.current.draft).toEqual(draft);
    expect(result.current.saved).toBe(0);
    expect(setDraft).not.toHaveBeenCalled();
  },
);

it("keeps a thrown save retryable and records success only after commitment", async () => {
  const { result, save } = setup();
  save.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({ status: "ok" });

  await act(async () =>
    expect(await result.current.save(recommendation)).toEqual({ status: "unavailable" }),
  );
  expect(result.current.saved).toBe(0);
  await act(async () => expect(await result.current.save(recommendation)).toBeNull());
  expect(result.current.saved).toBe(1);
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
});

it("saves a recommendation without a retained draft against the current revision and version", async () => {
  const { result, save } = setup({});
  save.mockResolvedValue({ status: "ok" });

  await act(async () => expect(await result.current.save(recommendation)).toBeNull());

  expect(save).toHaveBeenCalledExactlyOnceWith(recommendation, {
    expectedRevision: 2,
    expectedApplicationVersion: applicationVersion,
  });
});

const renderStoredRecommendation = async (storageScope: string, seed = true) => {
  const save = vi.fn<RecommendationData["save"]>().mockResolvedValue({ status: "ok" });

  const refresh = vi.fn().mockResolvedValue(undefined);

  const Store = ({ children }: { children: ReactNode }) => (
    <DraftContext value={useRecommendationDraftStore(storageScope).value}>{children}</DraftContext>
  );

  const hook = renderHook(
    ({ revision, version }) =>
      useRecommendation("application", version, { revision, save, refresh }),
    { initialProps: { revision: 5, version: applicationVersion }, wrapper: Store },
  );
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  if (seed) {
    act(() => hook.result.current.updateDraft(draft));
  }
  return { ...hook, save, refresh };
};

it("reports a record change when the saved recommendation advances under a draft", async () => {
  const { result, rerender } = await renderStoredRecommendation("record-change-test");
  expect(result.current.conflict).toBeNull();

  rerender({ revision: 6, version: applicationVersion });

  expect(result.current.conflict?.kind).toBe("record_changed");
});

it("reports a basis change when the application version advances under a draft", async () => {
  const { result, rerender } = await renderStoredRecommendation("basis-change-test");

  rerender({ revision: 6, version: materialVersionSchema.parse(2) });

  expect(result.current.conflict?.kind).toBe("basis_changed");
});

it("keeps the original baseline until an explicit save, and reads without rewriting after another race", async () => {
  const { result, rerender, save, refresh } = await renderStoredRecommendation("repeat-race");
  rerender({ revision: 6, version: materialVersionSchema.parse(2) });
  act(() => result.current.updateDraft({ ...draft, reasoning: "Further edits" }));
  expect(result.current.conflict?.kind).toBe("basis_changed");
  expect(save).not.toHaveBeenCalled();

  save.mockResolvedValueOnce({ status: "conflict" });
  refresh.mockRejectedValueOnce(new Error("Offline"));
  await act(async () =>
    expect(await result.current.save(recommendation)).toEqual({ status: "conflict" }),
  );
  expect(save).toHaveBeenCalledExactlyOnceWith(recommendation, {
    expectedRevision: 6,
    expectedApplicationVersion: 2,
  });
  expect(result.current.conflict?.kind).toBe("refresh_required");
  await act(async () => {
    const blocked = result.current.conflict;
    if (blocked?.kind !== "refresh_required") {
      throw new Error("Expected read-only recovery");
    }
    await blocked.retry();
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenCalledTimes(1);

  rerender({ revision: 7, version: materialVersionSchema.parse(3) });
  expect(result.current.conflict?.kind).toBe("basis_changed");
  await act(async () => expect(await result.current.save(recommendation)).toBeNull());
  expect(save).toHaveBeenLastCalledWith(recommendation, {
    expectedRevision: 7,
    expectedApplicationVersion: 3,
  });
});

it("requires reaffirmation of a restored mixed draft even on the current revision", async () => {
  const scope = "mixed-current-recommendation";
  const current = { expectedRevision: 5, expectedApplicationVersion: 1 };
  await seedDraftStorage(scope, "recommendations", {
    application: { baseline: current, value: draft, mixedBasis: true },
  });
  const first = await renderStoredRecommendation(scope, false);
  expect(first.result.current.conflict?.kind).toBe("record_changed");
  expect(first.save).not.toHaveBeenCalled();
  first.unmount();
  const reopened = await renderStoredRecommendation(scope, false);
  expect(reopened.result.current.draft).toEqual(draft);
  expect(reopened.result.current.conflict?.kind).toBe("record_changed");
  await act(async () => expect(await reopened.result.current.save(recommendation)).toBeNull());
  expect(reopened.save).toHaveBeenCalledExactlyOnceWith(recommendation, current);
});
