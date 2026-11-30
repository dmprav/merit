import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { encodeMoney, fromMinorUnits } from "@merit/money";
import type { ReviewerPage } from "@merit/reviews/api";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import type { ReviewerData } from "../../contracts/reviewer";
import { useReviewer } from "./use-reviewer";

const setup = (adjust?: (page: ReviewerPage) => void) => {
  const page: ReviewerPage = {
    assignment: {
      id: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
      revision: 1,
      status: "accepted",
      reviewer: "Sam",
      hasSubmitted: false,
      email: "sam@example.test",
      applicationTitle: "Community review",
      applicant: "Community group",
      organization: "Alder",
      workspaceSlug: "alder",
      dueDate: null,
      managerName: "Dana",
      managerEmail: "dana@example.test",
      applicationVersion: 1,
      criteriaVersion: 1,
      basisComparison: {
        applicationVersion: "same",
        criteriaVersion: "same",
        criteriaContent: "same",
      },
      materialChanged: false,
      criteriaChanged: false,
      conflict: "",
      delivery: "sent",
      notification: null,
      expiresAt: "2099-01-01T00:00:00Z",
    },
    material: null,
    criteria: [],
    assessment: null,
    draft: {
      revision: 0,
      content: {
        position: "Fund",
        amount: "40",
        reasoning: "Original",
        observations: [],
        note: "",
      },
    },
    work: { available: true },
  };
  adjust?.(page);
  const data = {
    read: vi.fn<ReviewerData["read"]>(),
    save: vi.fn<ReviewerData["save"]>(),
    submit: vi.fn<ReviewerData["submit"]>(),
    respond: vi.fn<ReviewerData["respond"]>(),
  };
  data.save.mockResolvedValue({ status: "ok", value: { revision: 1 } });
  data.read.mockResolvedValue({ status: "ok", value: page });
  return { ...renderHook(() => useReviewer(page, data)), data, page };
};

it("autosaves and retains newer typing while an earlier save completes", async () => {
  const { result, data } = setup();
  let resolve!: (result: Awaited<ReturnType<ReviewerData["save"]>>) => void;
  data.save.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  act(() => result.current.update({ ...result.current.draft!, reasoning: "First edit" }));
  await waitFor(() => expect(data.save).toHaveBeenCalledOnce());
  act(() => result.current.update({ ...result.current.draft!, reasoning: "Newer typing" }));
  await act(async () => resolve({ status: "ok", value: { revision: 1 } }));
  expect(result.current.draft?.reasoning).toBe("Newer typing");
  expect(result.current.dirty).toBe(true);
  await act(() => result.current.save());
  expect(data.save.mock.lastCall?.[0]).toMatchObject({
    expectedDraftRevision: 1,
    draft: { reasoning: "Newer typing" },
  });
  expect(result.current.dirty).toBe(false);
});

it("autosaves a corrected legacy amount and submits the saved revision", async () => {
  const { result, data } = setup((page) => {
    page.draft!.content.amount = "123.456";
  });
  act(() => result.current.update({ ...result.current.draft!, reasoning: "Keep my edits" }));
  await act(() => result.current.save());
  expect(result.current.error).toBe("draftInvalid");
  expect(data.save).not.toHaveBeenCalled();

  act(() => result.current.update({ ...result.current.draft!, amount: "123.45" }));
  await waitFor(() => expect(result.current.dirty).toBe(false));
  expect(data.save.mock.lastCall?.[0]).toMatchObject({
    expectedDraftRevision: 0,
    draft: { amount: "123.45", reasoning: "Keep my edits" },
  });
  data.submit.mockResolvedValueOnce({ status: "ok", value: { revision: 2 } });
  await act(() => result.current.submit());
  expect(data.submit.mock.lastCall?.[0]).toMatchObject({ expectedDraftRevision: 1 });
});

it("saves newer edits when the server rejects an in-flight draft", async () => {
  const { result, data } = setup();
  let finish!: (value: Awaited<ReturnType<ReviewerData["save"]>>) => void;
  data.save.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() => result.current.update({ ...result.current.draft!, amount: "42" }));
  let saving!: ReturnType<typeof result.current.save>;
  act(() => {
    saving = result.current.save();
  });
  const rejected = data.save.mock.calls[0]![0];
  act(() => result.current.update({ ...result.current.draft!, amount: "43" }));
  await act(async () => {
    finish({ status: "invalid", error: "invalid_input" });
    await saving;
  });
  await waitFor(() => expect(result.current.dirty).toBe(false));
  expect(data.save.mock.lastCall?.[0]).toMatchObject({
    expectedDraftRevision: 0,
    draft: { amount: "43" },
  });
  expect(data.save.mock.lastCall?.[0].commandId).not.toBe(rejected.commandId);
});

it("keeps local and remote drafts until the reviewer explicitly reconciles", async () => {
  const { result, data, page } = setup();
  act(() => result.current.update({ ...result.current.draft!, reasoning: "Mine" }));
  data.save.mockResolvedValueOnce({ status: "conflict" });
  data.read.mockResolvedValue({
    status: "ok",
    value: {
      ...page,
      draft: { revision: 2, content: { ...page.draft!.content, reasoning: "Other device" } },
    },
  });
  await act(() => result.current.save());
  expect(result.current.draft?.reasoning).toBe("Mine");
  expect(result.current.conflict?.draft?.content.reasoning).toBe("Other device");
  act(() => result.current.reconcile(false));
  await act(() => result.current.save());
  expect(data.save.mock.lastCall?.[0]).toMatchObject({
    expectedDraftRevision: 2,
    draft: { reasoning: "Mine" },
  });
});

it("does not submit a stale snapshot if the reviewer types during the final save", async () => {
  const { result, data } = setup();
  let resolve!: (result: Awaited<ReturnType<ReviewerData["save"]>>) => void;
  data.save.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  act(() => result.current.update({ ...result.current.draft!, reasoning: "Ready" }));
  let submission!: Promise<unknown>;
  act(() => {
    submission = result.current.submit();
  });
  act(() => result.current.update({ ...result.current.draft!, reasoning: "One more detail" }));
  await act(async () => {
    resolve({ status: "ok", value: { revision: 1 } });
    await submission;
  });
  expect(data.submit).not.toHaveBeenCalled();
  expect(result.current.draft?.reasoning).toBe("One more detail");
});

it("retries a lost submission response with the same receipt and only reloads after confirmation", async () => {
  const { result, data, page } = setup();
  data.submit
    .mockRejectedValueOnce(new Error("Lost response"))
    .mockResolvedValue({ status: "ok", value: { revision: 1 } });
  await act(() => result.current.submit());
  const first = data.submit.mock.calls[0]![0];
  expect(result.current.submissionPending).toBe(true);
  data.read.mockRejectedValueOnce(new Error("Read offline"));
  await act(() => result.current.submit());
  expect(data.submit.mock.lastCall?.[0]).toEqual(first);
  expect(result.current.error).toBe("submissionSaved");
  data.read.mockResolvedValue({
    status: "ok",
    value: {
      ...page,
      assignment: { ...page.assignment, status: "submitted" },
      draft: { ...page.draft!, revision: 1 },
    },
  });
  await act(() => result.current.submit());
  expect(data.submit).toHaveBeenCalledTimes(2);
  expect(result.current.page.assignment.status).toBe("submitted");
  expect(result.current.submissionPending).toBe(false);
});

it("retries acceptance with the original command after its follow-up read fails", async () => {
  const { result, data, page } = setup();
  data.respond.mockResolvedValue({ status: "ok", value: page.assignment });
  data.read.mockRejectedValueOnce(new Error("Offline"));
  await act(() => result.current.respond("accept", ""));
  const first = data.respond.mock.calls[0]![0];
  await act(() => result.current.respond("decline", ""));
  expect(data.respond).toHaveBeenCalledOnce();
  expect(result.current.error).toBe("stale");
  await act(() => result.current.respond("accept", ""));
  expect(data.respond.mock.lastCall?.[0]).toEqual(first);
});

const withdrawn = { status: "invalid", error: "application_withdrawn" } as const;

it.each([
  {
    operation: "a draft save",
    run: async ({ result, data }: ReturnType<typeof setup>) => {
      data.save.mockResolvedValue(withdrawn);
      act(() => result.current.update({ ...result.current.draft!, reasoning: "Unsaved" }));
      await act(() => result.current.save());
    },
  },
  {
    operation: "a submission",
    run: async ({ result, data }: ReturnType<typeof setup>) => {
      data.submit.mockResolvedValue(withdrawn);
      await act(() => result.current.submit());
    },
  },
  {
    operation: "a participation response",
    run: async ({ result, data }: ReturnType<typeof setup>) => {
      data.respond.mockResolvedValue(withdrawn);
      await act(() => result.current.respond("decline", ""));
    },
  },
])("explains $operation rejected because the application was withdrawn", async ({ run }) => {
  const reviewer = setup();

  await run(reviewer);

  expect(reviewer.result.current.error).toBe("applicationWithdrawn");
});

it("keeps an incomplete judgment local and reports each problem beside its field", async () => {
  const { result, data } = setup();
  act(() => result.current.update({ ...result.current.draft!, position: null, reasoning: " " }));
  expect(result.current.problems).toEqual([]);
  await act(async () => {
    expect(await result.current.submit()).toBe("invalid");
  });
  expect(data.submit).not.toHaveBeenCalled();
  expect(result.current.problems).toEqual(["position", "reasoning"]);
  act(() => result.current.update({ ...result.current.draft!, position: "Defer", amount: null }));
  expect(result.current.problems).toEqual(["reasoning"]);
});

type Assessment = NonNullable<ReviewerPage["assessment"]>;

const submittedAssessment = (
  page: ReviewerPage,
  content: Pick<Assessment["versions"][number]["content"], "amount"> &
    Partial<Pick<Assessment["versions"][number]["content"], "position" | "reasoning">>,
): Assessment => ({
  id: "2c92018b-fcad-5d1e-b25c-1fa6430a57af",
  contactId: "sam",
  requestId: page.assignment.requestId,
  previousId: null,
  reviewer: "Sam",
  authorUserId: "sam",
  versions: [
    {
      content: {
        ...page.draft!.content,
        date: null,
        applicationVersion: materialVersionSchema.parse(1),
        criteriaVersion: criteriaVersionSchema.parse(1),
        ...content,
      },
      criteria: [],
      recorder: null,
      note: "",
    },
  ],
});

// A submitted judgment ("Original", €40) with an unfinished amendment saved as the draft.
const setupSubmitted = () =>
  setup((page) => {
    page.assignment.status = "submitted";
    page.assessment = submittedAssessment(page, { amount: encodeMoney(fromMinorUnits(4000n)) });
    page.draft!.content.reasoning = "Unfinished amendment";
  });

it("opens submitted work for reading while noting a retained amendment", () => {
  const { result } = setupSubmitted();

  expect(result.current.amending).toBe(false);
  expect(result.current.amendmentDraft).toBe(true);
});

it("keeps an unfinished amendment when the reviewer closes it", () => {
  const { result } = setupSubmitted();

  act(() => result.current.startAmendment());
  expect(result.current.amending).toBe(true);
  act(() => result.current.closeAmendment());

  expect(result.current.amending).toBe(false);
  expect(result.current.draft?.reasoning).toBe("Unfinished amendment");
  expect(result.current.amendmentDraft).toBe(true);
});

it("restores the submitted judgment when the reviewer discards an amendment", async () => {
  const { result } = setupSubmitted();

  act(() => result.current.startAmendment());
  act(() => result.current.discardAmendment());

  expect(result.current.amending).toBe(false);
  expect(result.current.draft).toEqual({
    position: "Fund",
    amount: "40.00",
    reasoning: "Original",
    observations: [],
    note: "",
  });
  expect(result.current.amendmentDraft).toBe(false);
  await waitFor(() => expect(result.current.dirty).toBe(false));
});

it("keeps an unsaved amendment local when Reviews reports the application withdrawn", async () => {
  const { result, data } = setupSubmitted();
  // The reviewer last opened an amendment; the application has since been withdrawn.
  const { result: withdrawn } = renderHook(() =>
    useReviewer(
      {
        ...result.current.page,
        work: { available: false, reason: "application_withdrawn" },
      },
      data,
      undefined,
      { amending: true, draft: { ...result.current.draft!, reasoning: "Typed after" } },
    ),
  );

  expect(withdrawn.current.canWrite).toBe(false);
  expect(withdrawn.current.dirty).toBe(true);
  // Autosave goes through save(), which sends nothing while work is unavailable.
  expect(await act(() => withdrawn.current.save())).toBeNull();
  expect(data.save).not.toHaveBeenCalled();
  expect(withdrawn.current.draft?.reasoning).toBe("Typed after");
});

it("treats the next submission as an amendment once a submit conflict shows another device's submission", async () => {
  const { result, data, page } = setup();
  // Another device submitted first: the reloaded page carries its assessment and newer draft.
  const submittedElsewhere: ReviewerPage = {
    ...page,
    assignment: { ...page.assignment, status: "submitted", hasSubmitted: true, revision: 2 },
    assessment: submittedAssessment(page, {
      position: "Decline",
      amount: null,
      reasoning: "Other device",
    }),
    draft: { revision: 2, content: { ...page.draft!.content, reasoning: "Other device" } },
  };
  data.read.mockResolvedValue({ status: "ok", value: submittedElsewhere });
  data.submit
    .mockResolvedValueOnce({ status: "conflict" })
    .mockResolvedValueOnce({ status: "invalid", error: "submission_incomplete" });

  await act(() => result.current.submit());
  expect(result.current.conflict?.assessment?.id).toBe(submittedElsewhere.assessment!.id);
  act(() => result.current.reconcile(false));

  // An amendment needs an explanation; the hook must ask for it before sending.
  let outcome: Awaited<ReturnType<typeof result.current.submit>> | undefined;
  await act(async () => {
    outcome = await result.current.submit();
  });
  expect(result.current.page.assessment).not.toBeNull();
  expect(outcome).toBe("invalid");
  expect(result.current.problems).toContain("note");
  expect(data.submit).toHaveBeenCalledOnce();
});

it.each([
  { outcome: "not_found", response: { status: "not_found" }, expected: "accessLost" },
  { outcome: "signed_out", response: { status: "signed_out" }, expected: "accessLost" },
  { outcome: "unavailable", response: { status: "unavailable" }, expected: "unavailable" },
  { outcome: "expired", response: { status: "expired" }, expected: "expired" },
  { outcome: "conflict", response: { status: "conflict" }, expected: "stale" },
  {
    outcome: "action_unavailable",
    response: { status: "invalid", error: "action_unavailable" },
    expected: "stale",
  },
] as const)(
  "reports $expected when a participation response is $outcome",
  async ({ response, expected }) => {
    const { result, data } = setup((page) => {
      page.assignment.status = "invited";
    });
    data.respond.mockResolvedValue(response);

    await act(() => result.current.respond("accept", ""));

    expect(result.current.error).toBe(expected);
  },
);

it("retries an unavailable participation response with the same command", async () => {
  const { result, data } = setup((page) => {
    page.assignment.status = "invited";
  });
  data.respond.mockResolvedValue({ status: "unavailable" });

  await act(() => result.current.respond("accept", ""));
  await act(() => result.current.respond("accept", ""));

  expect(data.respond).toHaveBeenCalledTimes(2);
  expect(data.respond.mock.calls[1]![0]).toEqual(data.respond.mock.calls[0]![0]);
});
