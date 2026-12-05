import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useState, type SetStateAction, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { createQueryClient } from "@merit/query";
import { reviewRevisionSchema } from "@merit/reviews/domain";
import { makeAssessment } from "@merit/reviews/testing/fixtures";
import { waitForWithTimers } from "@merit/test-support/ui/timers";

import type { ReviewData, ReviewProps } from "../../contracts/reviews";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { DraftContext, type ReviewDraft } from "./drafts";
import { useReview } from "./use-review";

const setup = (
  overrides: Partial<Pick<ReviewProps, "application" | "availableApplicationVersions">> = {},
) => {
  const round = makeRound();
  const application = makeApplication({
    version: 2,
    reviews: { revision: 3, requests: [], assessments: [] },
  });
  const data = {
    draftKey: "application",
    workspaceSlug: "alder",
    save: vi.fn<ReviewData["save"]>(),
    refresh: vi.fn<ReviewData["refresh"]>(),
  };
  const props = { application, round, data, ...overrides };
  const client = createQueryClient();
  const hook = renderHook((current) => useReview(current), {
    initialProps: props,
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <DraftContext value={{ ready: true, drafts: {}, setDraft: vi.fn() }}>
          {children}
        </DraftContext>
      </QueryClientProvider>
    ),
  });
  return { ...hook, data, props };
};

const assessmentWithVersions = (applicationVersions: (number | null)[]) => {
  const original = makeAssessment().versions[0]!;
  return makeAssessment({
    id: crypto.randomUUID(),
    versions: applicationVersions.map((applicationVersion) => ({
      ...original,
      content: { ...original.content, applicationVersion },
    })),
  });
};

it("offers the current application version when no history or assessments are available", () => {
  const { result } = setup();

  expect([...result.current.versions]).toEqual([2]);
});

it("includes earlier assessment bases and deduplicates versions across all sources", () => {
  const { result } = setup({
    application: makeApplication({
      version: 7,
      reviews: {
        revision: 3,
        requests: [],
        assessments: [assessmentWithVersions([2, 4, 3]), assessmentWithVersions([null, 1, 2, 7])],
      },
    }),
    availableApplicationVersions: [4, 6, 4, 7].map((version) =>
      materialVersionSchema.parse(version),
    ),
  });

  expect([...result.current.versions]).toEqual([7, 4, 6, 2, 3, 1]);
});

it("does not invent application versions for assessments with unknown bases", () => {
  const { result } = setup({
    application: makeApplication({
      version: 2,
      reviews: {
        revision: 3,
        requests: [],
        assessments: [assessmentWithVersions([null, null])],
      },
    }),
  });

  expect([...result.current.versions]).toEqual([2]);
});

it("updates selectable versions when history and application assessments arrive", () => {
  const { result, rerender, props } = setup();
  const initialVersions = result.current.versions;
  const loadedHistory = {
    ...props,
    availableApplicationVersions: [1, 4].map((version) => materialVersionSchema.parse(version)),
  };

  rerender(loadedHistory);

  expect([...result.current.versions]).toEqual([2, 1, 4]);

  rerender({
    ...loadedHistory,
    application: makeApplication({
      version: 5,
      reviews: {
        revision: 4,
        requests: [],
        assessments: [assessmentWithVersions([3, 2])],
      },
    }),
  });

  expect([...result.current.versions]).toEqual([5, 1, 4, 3, 2]);
  expect([...initialVersions]).toEqual([2]);
});

it("retains invalid-review details and authentication outcomes without translating them", async () => {
  const { result, data } = setup();
  const invalid = { status: "invalid", error: "contact_unavailable" } as const;
  data.save.mockResolvedValueOnce(invalid).mockResolvedValueOnce({ status: "signed_out" });
  const originalId = crypto.randomUUID();
  const replacementId = crypto.randomUUID();
  const request = result.current.beginRequest(originalId);

  await act(async () => expect(await request("sam", replacementId)).toEqual(invalid));
  expect(data.save).toHaveBeenLastCalledWith(
    { action: "request", id: replacementId, contactId: "sam", replacesId: originalId },
    {
      revision: 3,
      applicationVersion: 2,
      criteriaVersion: 1,
    },
  );
  await act(async () =>
    expect(await request("sam", replacementId)).toEqual({ status: "signed_out" }),
  );
  expect(data.refresh).not.toHaveBeenCalled();
  expect(result.current.saved).toBe(0);
});

afterEach(() => vi.useRealTimers());

it("keeps request and assessment conflicts distinct when loading current work also fails", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { result, data } = setup();
  data.save.mockResolvedValue({ status: "conflict" });
  data.refresh.mockRejectedValue(new Error("Offline"));

  const requestId = crypto.randomUUID();
  await act(async () =>
    expect(await result.current.beginRequest()("sam", requestId)).toEqual({
      status: "request_conflict",
    }),
  );
  await waitForWithTimers(() => expect(result.current.refreshError).toBe("read"));
  await act(() => result.current.cancelRequest(requestId));
  expect(data.save).toHaveBeenCalledOnce();
  expect(result.current.error).toEqual({ status: "conflict" });
  expect(result.current.saved).toBe(0);
});

it("preserves a committed request through a failed refresh and retries only the read", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { result, data } = setup();
  data.save.mockResolvedValue({ status: "ok", revision: reviewRevisionSchema.parse(4) });
  let failRefresh!: (error: Error) => void;
  data.refresh.mockImplementation(
    () =>
      new Promise((_, reject) => {
        failRefresh = reject;
      }),
  );
  let save!: Promise<unknown>;
  act(() => {
    save = result.current.beginRequest()("sam", crypto.randomUUID());
  });
  await waitFor(() => expect(result.current.saved).toBe(1));
  expect(result.current.saving).toBe(true);
  data.refresh.mockRejectedValue(new Error("Offline"));
  await act(async () => {
    failRefresh(new Error("Offline"));
    expect(await save).toBeNull();
  });
  expect(result.current.saving).toBe(false);
  expect(result.current.refreshError).toBeNull();

  await waitForWithTimers(() => expect(result.current.refreshError).toBe("saved"));

  data.refresh.mockResolvedValue(undefined);
  await act(() => result.current.refresh());
  expect(result.current.refreshError).toBeNull();
  expect(result.current.saved).toBe(1);
  expect(data.save).toHaveBeenCalledOnce();
});

const statefulWrapper =
  (
    client: ReturnType<typeof createQueryClient>,
    initialEdits: Record<string, ReviewDraft | undefined>,
  ) =>
  ({ children }: { children: ReactNode }) => {
    const [reviewEdits, setEdits] = useState(initialEdits);

    const setReviewEdit = (key: string, next: SetStateAction<ReviewDraft | undefined>) => {
      setEdits((current) => ({
        ...current,
        [key]: typeof next === "function" ? next(current[key]) : next,
      }));
    };

    return (
      <QueryClientProvider client={client}>
        <DraftContext value={{ ready: true, drafts: reviewEdits, setDraft: setReviewEdit }}>
          {children}
        </DraftContext>
      </QueryClientProvider>
    );
  };

const makeRecordDraft = (
  round: ReturnType<typeof makeRound>,
  overrides: Partial<ReviewDraft> = {},
): ReviewDraft => ({
  mode: "record",
  id: crypto.randomUUID(),
  revision: reviewRevisionSchema.parse(1),
  applicationVersion: materialVersionSchema.parse(2),
  criteriaVersion: round.criteriaVersion,
  requestId: null,
  previousId: null,
  values: {
    contactId: "sam",
    applicationVersion: "2",
    criteriaVersion: String(round.criteriaVersion),
    date: "",
    position: "Fund",
    amount: "100",
    reasoning: "Local notes",
    observations: [],
    note: "",
  },
  ...overrides,
});

it.each(["request", "assessment"])(
  "flags only a picked contact's new %s as a conflict",
  (change) => {
    const round = makeRound();
    const baseApp = makeApplication({
      version: 2,
      reviews: { revision: 1, requests: [], assessments: [] },
    });
    const { result, rerender } = renderHook(
      (app: ReviewProps["application"]) =>
        useReview({
          application: app,
          round,
          data: {
            draftKey: "application",
            workspaceSlug: "alder",
            save: vi.fn(),
            refresh: vi.fn(),
          },
        }),
      {
        initialProps: baseApp,
        wrapper: statefulWrapper(createQueryClient(), {}),
      },
    );

    act(() => result.current.start("record"));
    act(() => result.current.updateValues(makeRecordDraft(round).values));

    const unrelated = makeAssessment({ id: crypto.randomUUID(), contactId: "alex" });
    rerender(
      makeApplication({
        version: 2,
        reviews: { revision: 2, requests: [], assessments: [unrelated] },
      }),
    );
    expect(result.current.conflict).toBe(false);

    const withConflict = makeApplication({
      version: 2,
      reviews: {
        revision: 3,
        requests:
          change === "request"
            ? [
                {
                  id: crypto.randomUUID(),
                  contactId: "sam",
                  reviewer: "Sam",
                  applicationVersion: materialVersionSchema.parse(2),
                  criteriaVersion: round.criteriaVersion,
                  criteria: round.criteria,
                  status: "outstanding",
                  recorder: null,
                  closedBy: null,
                },
              ]
            : [],
        assessments:
          change === "assessment"
            ? [unrelated, makeAssessment({ id: crypto.randomUUID(), contactId: "sam" })]
            : [unrelated],
      },
    });
    rerender(withConflict);
    expect(result.current.conflict).toBe(true);
  },
);

it("retains an edit draft for copying when its target was authored directly by a reviewer", () => {
  const round = makeRound();
  const authoredAssessment = makeAssessment({
    id: crypto.randomUUID(),
    contactId: "sam",
    authorUserId: "sam-user",
  });
  const baseApp = makeApplication({
    version: 2,
    reviews: { revision: 3, requests: [], assessments: [authoredAssessment] },
  });
  const { result } = renderHook(
    () =>
      useReview({
        application: baseApp,
        round,
        data: { draftKey: "application", workspaceSlug: "alder", save: vi.fn(), refresh: vi.fn() },
      }),
    {
      wrapper: statefulWrapper(createQueryClient(), {
        application: makeRecordDraft(round, { mode: "edit", id: authoredAssessment.id }),
      }),
    },
  );

  expect(result.current.draft).toBeDefined();
  expect(result.current.missingTarget).toBe(true);
});

it("recovers a committed assessment creation after its response was lost", async () => {
  const round = makeRound();
  const draft = makeRecordDraft(round);
  const current = makeApplication({
    version: 2,
    reviews: { revision: 1, requests: [], assessments: [] },
  });
  const data = {
    draftKey: "application",
    workspaceSlug: "alder",
    save: vi.fn<ReviewData["save"]>().mockRejectedValueOnce(new Error("Response lost")),
    refresh: vi.fn<ReviewData["refresh"]>(),
  };
  const { result, rerender } = renderHook(
    (application: ReviewProps["application"]) => useReview({ application, round, data }),
    {
      initialProps: current,
      wrapper: statefulWrapper(createQueryClient(), { application: draft }),
    },
  );
  await act(async () =>
    expect(await result.current.saveDraft(draft.values)).toEqual({ status: "unavailable" }),
  );
  const change = data.save.mock.calls[0]![0];
  if (change.action !== "record") {
    throw new Error("Expected the initial record command");
  }
  const assessment = makeAssessment({
    id: change.id,
    contactId: change.contactId,
    versions: [{ content: change.content, criteria: [], recorder: null, note: "" }],
  });
  rerender(
    makeApplication({
      version: 2,
      reviews: { revision: 2, requests: [], assessments: [assessment] },
    }),
  );
  expect(result.current.draft?.mode).toBe("edit");
  expect(result.current.draft?.values).toEqual(draft.values);
  const values = { ...draft.values, reasoning: "Retained correction." };
  act(() => result.current.updateValues(values));
  data.save.mockResolvedValueOnce({ status: "ok", revision: reviewRevisionSchema.parse(3) });
  await act(async () => expect(await result.current.saveDraft(values)).toBeNull());
  expect(data.save.mock.calls[1]![0]).toEqual({
    action: "edit",
    id: change.id,
    expectedAssessmentVersion: 1,
    content: { ...change.content, reasoning: values.reasoning },
    note: "",
  });
  expect(result.current.draft).toBeUndefined();
});
