import { act, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { fromMinorUnits } from "@merit/money";

import type { DecisionData, DecisionDraft, DecisionFailure } from "../../contracts/decisions";
import { DraftContext } from "./decision-drafts";
import { useDecision } from "./use-decision";

const draft: DecisionDraft = {
  outcome: "Fund",
  amount: "100",
  conditions: "",
  reason: "My draft",
  decidedBy: "Funding committee",
  decisionDate: "2026-01-18",
  changeExplanation: "",
};
const baseline = { expectedRevision: 2 };
const decision = {
  outcome: "Fund" as const,
  amount: fromMinorUnits(10000n),
  conditions: "",
  reason: "My draft",
  decidedBy: "Funding committee",
  decisionDate: "2026-01-18",
};

const setup = ({
  drafts = { application: { value: draft, baseline } },
  revision = 2,
}: {
  drafts?: Record<string, { value: DecisionDraft; baseline: typeof baseline; mixedBasis?: true }>;
  revision?: number;
} = {}) => {
  const save = vi.fn<DecisionData["save"]>();
  const setDraft = vi.fn();

  // Applying draft changes lets a test assert the draft, conflict, and baseline that result.
  const Provider = ({ children }: { children: ReactNode }) => {
    const [stored, setStored] = useState(drafts);
    return (
      <DraftContext
        value={{
          ready: true,
          drafts: stored,
          setDraft: (
            key: string,
            value: DecisionDraft | undefined,
            nextBaseline: typeof baseline,
            replaceBaseline = false,
          ) => {
            setDraft(key, value, nextBaseline, replaceBaseline);
            // Like the keyed store, keep the original baseline unless asked to replace it.
            setStored((current) => {
              const { [key]: previous, ...rest } = current;
              return value === undefined
                ? rest
                : {
                    ...rest,
                    [key]: {
                      value,
                      baseline: replaceBaseline
                        ? nextBaseline
                        : (previous?.baseline ?? nextBaseline),
                    },
                  };
            });
          },
          clearDrafts: vi.fn(),
        }}
      >
        {children}
      </DraftContext>
    );
  };

  const hook = renderHook(() => useDecision("application", { revision, versions: [], save }), {
    wrapper: Provider,
  });
  return { ...hook, save, setDraft };
};

it.each<DecisionFailure>([
  { status: "conflict" },
  { status: "invalid", error: "application_not_ready" },
  { status: "not_found" },
  { status: "signed_out" },
  { status: "unavailable" },
])("preserves a $status outcome and the original draft baseline", async (failure) => {
  const { result, save, setDraft } = setup();
  save.mockResolvedValue(failure);

  await act(async () => expect(await result.current.save(decision)).toEqual(failure));

  expect(save).toHaveBeenCalledExactlyOnceWith(decision, baseline);
  expect(result.current.draft).toEqual(draft);
  expect(result.current.saved).toBe(0);
  expect(setDraft).not.toHaveBeenCalled();
});

it("keeps a thrown save retryable and records success only after commitment", async () => {
  const { result, save } = setup();
  save
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ status: "ok", recorded: true });

  await act(async () =>
    expect(await result.current.save(decision)).toEqual({ status: "unavailable" }),
  );
  expect(result.current.saved).toBe(0);
  await act(async () => expect(await result.current.save(decision)).toBeNull());
  expect(result.current.saved).toBe(1);
});

it("reports a save that changed nothing apart from a recorded decision", async () => {
  const { result, save } = setup();
  save.mockResolvedValue({ status: "ok", recorded: false });

  await act(async () => expect(await result.current.save(decision)).toBeNull());

  expect(result.current.saved).toBe(0);
  expect(result.current.unchanged).toBe(1);
});

it("saves without a retained draft against the current revision", async () => {
  const { result, save } = setup({ drafts: {}, revision: 4 });
  save.mockResolvedValue({ status: "ok", recorded: true });

  await act(async () => expect(await result.current.save(decision)).toBeNull());

  expect(save).toHaveBeenCalledExactlyOnceWith(decision, { expectedRevision: 4 });
  expect(result.current.conflict).toBeNull();
});

it("reports a conflict when the saved decision moved past the draft's baseline", () => {
  const { result } = setup({ revision: 3 });
  expect(result.current.conflict).toBe("record_changed");
});

it("lets a person reaffirm the draft against the latest decision", async () => {
  const { result, save } = setup({ revision: 3 });
  save.mockResolvedValue({ status: "ok", recorded: true });
  expect(result.current.conflict).toBe("record_changed");

  act(() => result.current.keepDraft());

  expect(result.current.conflict).toBeNull();
  expect(result.current.draft).toEqual(draft);
  await act(async () => result.current.save(decision));
  expect(save).toHaveBeenCalledExactlyOnceWith(decision, { expectedRevision: 3 });
});

it("replaces the draft with the displayed decision and its current revision", async () => {
  const { result, save } = setup({ revision: 3 });
  save.mockResolvedValue({ status: "ok", recorded: true });

  const latest = { ...draft, amount: "275" };
  act(() => result.current.loadLatest(latest));

  expect(result.current.draft).toEqual(latest);
  expect(result.current.conflict).toBeNull();
  await act(async () => result.current.save(decision));
  expect(save).toHaveBeenCalledExactlyOnceWith(decision, { expectedRevision: 3 });
});

it("does nothing to keep a draft that no longer exists", () => {
  const { result, setDraft } = setup({ drafts: {} });
  act(() => result.current.keepDraft());
  expect(setDraft).not.toHaveBeenCalled();
});

it("updates the draft against the current revision", () => {
  const { result, setDraft } = setup({ drafts: {}, revision: 6 });
  act(() => result.current.updateDraft(draft));
  expect(setDraft).toHaveBeenCalledExactlyOnceWith(
    "application",
    draft,
    { expectedRevision: 6 },
    false,
  );
});

it("requires reaffirmation when current decision fields came from different revisions", async () => {
  const { result, save } = setup({
    drafts: { application: { value: draft, baseline, mixedBasis: true } },
  });
  expect(result.current.conflict).toBe("record_changed");
  await act(async () =>
    expect(await result.current.save(decision)).toEqual({ status: "conflict" }),
  );
  expect(save).not.toHaveBeenCalled();
  act(() => result.current.keepDraft());
  expect(result.current.conflict).toBeNull();
});
