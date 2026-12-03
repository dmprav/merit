import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import { materialVersionSchema } from "@merit/applications/domain";
import { encodeMoney, fromMinorUnits } from "@merit/money";
import type { ReviewerPage } from "@merit/reviews/api";
import { criteriaVersionSchema } from "@merit/rounds/domain";

import type { ReviewerData } from "../../contracts/reviewer";
import { useReviewer } from "./use-reviewer";

// The test chooses when this request settles so it can exercise edits or reads in flight.
const deferNext = <T,>(request: { mockReturnValueOnce: (value: Promise<T>) => unknown }) => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  request.mockReturnValueOnce(
    new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    }),
  );
  return { resolve, reject };
};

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
  const { resolve } = deferNext(data.save);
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
  const { resolve: finish } = deferNext(data.save);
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
  await act(async () => {
    await result.current.saveMyDraft();
  });
  expect(data.save).toHaveBeenCalledTimes(2);
  expect(data.save.mock.lastCall?.[0]).toMatchObject({
    expectedDraftRevision: 2,
    draft: { reasoning: "Mine" },
  });
});

it("keeps autosave paused when the competing draft cannot be read and retries only the read", async () => {
  const { result, data, page } = setup();
  act(() => result.current.update({ ...result.current.draft!, reasoning: "Mine" }));
  data.save.mockResolvedValueOnce({ status: "conflict" });
  data.read.mockRejectedValueOnce(new Error("Offline"));
  await act(() => result.current.save());
  expect(result.current.autosavePaused).toBe(true);
  expect(result.current.error).toBe("unavailable");
  expect(await act(() => result.current.save())).toBeNull();
  expect(result.current.canRespond("decline")).toBe(false);
  expect(result.current.canRespond("report_conflict")).toBe(false);
  expect(await act(() => result.current.respond("decline", "Withdrawing"))).toBe(false);
  expect(data.respond).not.toHaveBeenCalled();
  expect(result.current.error).toBe("unavailable");

  data.read.mockResolvedValue({
    status: "ok",
    value: {
      ...page,
      draft: { revision: 2, content: { ...page.draft!.content, reasoning: "Other device" } },
    },
  });
  await act(() => result.current.refresh());
  expect(data.save).toHaveBeenCalledOnce();
  expect(result.current.draft?.reasoning).toBe("Mine");
  await act(() => result.current.restoreSavedDraft());
  expect(result.current.autosavePaused).toBe(false);
  expect(result.current.draft?.reasoning).toBe("Other device");
  expect(data.save).toHaveBeenCalledOnce();
});

it("does not submit a stale snapshot if the reviewer types during the final save", async () => {
  const { result, data } = setup();
  const { resolve } = deferNext(data.save);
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

it.each([
  {
    operation: "submits",
    run: (result: ReturnType<typeof setup>["result"]) => result.current.submit(),
    sent: (data: ReturnType<typeof setup>["data"]) => data.submit,
  },
  {
    operation: "declines",
    run: (result: ReturnType<typeof setup>["result"]) => result.current.respond("decline", ""),
    sent: (data: ReturnType<typeof setup>["data"]) => data.respond,
  },
])("$operation with the latest writing after an unconfirmed autosave", async ({ run, sent }) => {
  const { result, data, page } = setup();
  data.submit.mockResolvedValue({ status: "ok", value: { revision: 2 } });
  data.respond.mockResolvedValue({ status: "ok", value: page.assignment });
  data.save
    .mockResolvedValueOnce({ status: "unavailable" })
    .mockResolvedValueOnce({ status: "ok", value: { revision: 5 } })
    .mockResolvedValueOnce({ status: "ok", value: { revision: 6 } });
  act(() => result.current.update({ ...result.current.draft!, reasoning: "A" }));
  await act(() => result.current.save());
  expect(result.current.error).toBe("unavailable");

  act(() => result.current.update({ ...result.current.draft!, reasoning: "AB" }));
  await act(async () => {
    await run(result);
  });

  const [unconfirmed, replay, latest] = data.save.mock.calls.map(([command]) => command);
  expect(replay).toEqual(unconfirmed);
  expect(latest).toMatchObject({ draft: { reasoning: "AB" }, expectedDraftRevision: 5 });
  expect(latest!.commandId).not.toBe(unconfirmed!.commandId);
  expect(sent(data)).toHaveBeenCalledOnce();
  if (sent(data) === data.submit) {
    expect(data.submit.mock.lastCall?.[0]).toMatchObject({ expectedDraftRevision: 6 });
  }
});

it("replays an uncertain submission after a refresh and only reads once it is confirmed", async () => {
  const { result, data, page } = setup();
  data.submit
    .mockRejectedValueOnce(new Error("Lost response"))
    .mockResolvedValue({ status: "ok", value: { revision: 1 } });
  await act(() => result.current.submit());
  const first = data.submit.mock.calls[0]![0];
  expect(result.current.submissionPending).toBe(true);
  data.read.mockResolvedValueOnce({
    status: "ok",
    value: {
      ...page,
      assessment: submittedAssessment(page, { amount: encodeMoney(fromMinorUnits(4000n)) }),
    },
  });
  await act(() => result.current.refresh());
  data.read.mockRejectedValueOnce(new Error("Read offline"));
  await act(() => result.current.submit());
  expect(data.submit.mock.lastCall?.[0]).toEqual(first);
  expect(result.current.error).toBe("submissionSaved");
  data.read.mockResolvedValueOnce({ status: "unavailable" });
  await act(() => result.current.refresh());
  expect(result.current.error).toBe("submissionSaved");
  expect(result.current.submissionPending).toBe(true);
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

it("acknowledges a recorded conflict report while its follow-up read is unavailable", async () => {
  const { result, data, page } = setup();
  const assignment = {
    ...page.assignment,
    status: "conflict" as const,
    conflict: "My explanation.",
  };
  data.respond.mockResolvedValue({ status: "ok", value: assignment });
  data.read.mockRejectedValueOnce(new Error("Offline"));
  const recorded = await act(() => result.current.respond("report_conflict", "My explanation."));
  expect(recorded).toBe(true);
  expect(result.current.needsAssignmentRead).toBe(true);
  expect(result.current.error).toBe("participationSavedRefreshError");
  data.read.mockRejectedValueOnce(new Error("Still offline"));
  await act(() => result.current.refresh());
  expect(result.current.error).toBe("participationSavedRefreshError");
  expect(result.current.page.assignment).toEqual(assignment);
  expect(result.current.canWrite).toBe(false);

  data.read.mockResolvedValueOnce({ status: "ok", value: result.current.page });
  await act(() => result.current.respond("report_conflict", "My explanation."));
  expect(data.respond).toHaveBeenCalledOnce();
  expect(result.current.needsAssignmentRead).toBe(false);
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
  await act(async () => {
    await result.current.saveMyDraft();
  });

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

it("reloads a stale assignment before retrying a participation action against its current revision", async () => {
  const { result, data, page } = setup((initial) => {
    initial.assignment.status = "invited";
  });
  data.respond.mockResolvedValueOnce({ status: "conflict" });
  data.read.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({
    status: "ok",
    value: { ...page, assignment: { ...page.assignment, revision: 3 } },
  });
  await act(() => result.current.respond("accept", ""));
  expect(result.current.error).toBe("unavailable");
  await act(() => result.current.respond("accept", ""));
  expect(data.respond).toHaveBeenCalledOnce();
  data.respond.mockResolvedValue({ status: "ok", value: page.assignment });
  await act(() => result.current.respond("accept", ""));
  expect(data.respond.mock.lastCall?.[0]).toMatchObject({ expectedRevision: 3 });
});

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

it.each(["refresh", "response"] as const)(
  "keeps writing entered while the %s reads assignment details",
  async (operation) => {
    const { result, data, page } = setup();
    if (operation === "refresh") {
      data.respond.mockResolvedValueOnce({ status: "conflict" });
      data.read.mockRejectedValueOnce(new Error("Offline"));
      await act(() => result.current.respond("decline", ""));
      expect(result.current.error).toBe("unavailable");
    } else {
      data.respond.mockResolvedValueOnce({ status: "ok", value: page.assignment });
    }

    const { resolve: finish } = deferNext(data.read);
    let pending!: Promise<unknown>;
    await act(async () => {
      pending =
        operation === "refresh" ? result.current.refresh() : result.current.respond("decline", "");
    });
    const draft = { ...page.draft!.content, reasoning: "Written while loading" };
    act(() => result.current.update(draft));
    await act(async () => {
      finish({
        status: "ok",
        value:
          operation === "refresh"
            ? { ...page, draft: { content: page.draft!.content, revision: 3 } }
            : {
                ...page,
                assignment: { ...page.assignment, status: "declined" },
                work: { available: false, reason: "action_unavailable" },
                assessment: null,
                draft: null,
                criteria: null,
                material: null,
              },
      });
      await pending;
    });

    expect(result.current.draft).toEqual(draft);
    expect(result.current.dirty).toBe(true);
    await act(() => result.current.save());
    if (operation === "refresh") {
      expect(data.save.mock.lastCall?.[0]).toMatchObject({ expectedDraftRevision: 0, draft });
    } else {
      expect(result.current.page.assignment.status).toBe("declined");
      expect(result.current.canWrite).toBe(false);
      expect(data.save).not.toHaveBeenCalled();
    }
  },
);

it.each(["ordinary refresh", "conflict refresh"] as const)(
  "keeps the ended assignment when an older %s finishes last",
  async (kind) => {
    const { result, data, page } = setup();
    if (kind === "conflict refresh") {
      act(() => result.current.update({ ...page.draft!.content, reasoning: "My writing" }));
      data.save.mockResolvedValueOnce({ status: "conflict" });
      await act(() => result.current.save());
    }

    const { resolve: finish } = deferNext(data.read);
    let earlier!: Promise<void>;
    act(() => {
      earlier = result.current.refresh();
    });
    const ended = { ...page, assignment: { ...page.assignment, endedAt: "2026-11-30T12:00:00Z" } };
    data.read.mockResolvedValueOnce({ status: "ok", value: ended });
    await act(() => result.current.refresh());
    await act(async () => {
      finish({ status: "ok", value: page });
      await earlier;
    });

    expect(result.current.page).toEqual(ended);
    expect(result.current.canWrite).toBe(false);
    if (kind === "conflict refresh") {
      expect(result.current.conflict).toEqual(ended);
      expect(result.current.draft?.reasoning).toBe("My writing");
    }
  },
);

it("preserves a command's refusal when an older refresh fails later", async () => {
  const { result, data } = setup();
  const { reject } = deferNext(data.read);
  let earlier!: Promise<void>;
  act(() => {
    earlier = result.current.refresh();
  });
  data.respond.mockResolvedValueOnce({ status: "invalid", error: "round_ended" });
  await act(() => result.current.respond("decline", ""));
  await act(async () => {
    reject(new Error("Read failed"));
    await earlier;
  });
  expect(result.current.error).toBe("roundEnded");
  expect(result.current.canWrite).toBe(false);
});

it("opens the saved draft when another device accepts the invitation first", async () => {
  const { result, data, page } = setup((initial) => {
    initial.assignment.status = "invited";
    initial.draft = null;
    initial.work = { available: false, reason: "action_unavailable" };
  });
  const content = {
    position: "Fund" as const,
    amount: "25",
    reasoning: "Other device",
    observations: [],
    note: "",
  };
  data.respond.mockResolvedValueOnce({ status: "conflict" });
  data.read.mockResolvedValueOnce({
    status: "ok",
    value: {
      ...page,
      assignment: { ...page.assignment, status: "accepted", revision: 2 },
      work: { available: true },
      draft: { content, revision: 4 },
    },
  });
  await act(() => result.current.respond("accept", ""));
  expect(result.current.draft).toEqual(content);
  expect(result.current.dirty).toBe(false);
  expect(data.save).not.toHaveBeenCalled();

  act(() => result.current.update({ ...content, reasoning: "Further writing" }));
  await act(() => result.current.save());
  expect(data.save.mock.lastCall?.[0]).toMatchObject({ expectedDraftRevision: 4 });
});

it("keeps revoked access closed through failed refreshes and discards local writing without saving", async () => {
  const { result, data, page } = setup();
  act(() => result.current.update({ ...page.draft!.content, reasoning: "Unsaved" }));
  data.save.mockResolvedValueOnce({ status: "not_found" });
  await act(() => result.current.save());
  data.read.mockRejectedValueOnce(new Error("Offline"));
  await act(() => result.current.refresh());
  expect(result.current.error).toBe("accessLost");
  expect(result.current.canWrite).toBe(false);
  act(() => result.current.discardRetainedDraft());
  expect(result.current.dirty).toBe(false);
  expect(data.save).toHaveBeenCalledOnce();
  await act(() => result.current.refresh());
  expect(result.current.canWrite).toBe(true);
});

it("requires a fresh assignment after a participation conflict before submitting", async () => {
  const { result, data, page } = setup();
  data.respond.mockResolvedValueOnce({ status: "conflict" });
  data.read.mockRejectedValueOnce(new Error("Offline"));
  await act(() => result.current.respond("decline", ""));
  expect(result.current.needsAssignmentRead).toBe(true);
  const remoteDraft = {
    content: { ...page.draft!.content, reasoning: "A newer draft" },
    revision: 3,
  };
  data.read.mockResolvedValue({ status: "ok", value: { ...page, draft: remoteDraft } });
  await act(() => result.current.submit());
  expect(data.submit).not.toHaveBeenCalled();
  expect(result.current.draft).toEqual(remoteDraft.content);
  expect(result.current.needsAssignmentRead).toBe(false);
  data.submit.mockResolvedValueOnce({ status: "ok", value: { revision: 4 } });
  await act(() => result.current.submit());
  expect(data.submit.mock.lastCall?.[0]).toMatchObject({ expectedDraftRevision: 3 });
});

it("reconciles an unconfirmed save before choosing the saved draft", async () => {
  const { result, data, page } = setup();
  const draft = { ...page.draft!.content, reasoning: "My version" };
  act(() => result.current.update(draft));
  data.save.mockResolvedValueOnce({ status: "conflict" });
  await act(() => result.current.save());
  data.save.mockRejectedValueOnce(new Error("Lost response"));
  await act(async () => {
    await result.current.saveMyDraft();
  });
  data.read.mockResolvedValueOnce({ status: "unavailable" });
  await act(() => result.current.restoreSavedDraft());
  expect(result.current.autosavePaused).toBe(true);
  expect(result.current.draft).toEqual(draft);
  data.read.mockResolvedValueOnce({
    status: "ok",
    value: { ...page, draft: { revision: 3, content: draft } },
  });
  await act(() => result.current.restoreSavedDraft());
  expect(result.current.autosavePaused).toBe(false);
  expect(result.current.dirty).toBe(false);
  expect(result.current.draft).toEqual(draft);
});

it("keeps a discarded read-only draft cleared when a conflict read finishes", async () => {
  const { result, data, page } = setup();
  const ended = { ...page, assignment: { ...page.assignment, endedAt: "2026-11-30T12:00:00Z" } };
  act(() => result.current.update({ ...page.draft!.content, reasoning: "Unsaved" }));
  data.save.mockResolvedValueOnce({ status: "conflict" });
  data.read.mockResolvedValueOnce({ status: "ok", value: ended });
  await act(() => result.current.save());

  const { resolve: finish } = deferNext(data.read);
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.refresh();
  });
  act(() => result.current.discardRetainedDraft());
  await act(async () => {
    finish({ status: "ok", value: ended });
    await pending;
  });

  expect(result.current.dirty).toBe(false);
  expect(result.current.autosavePaused).toBe(false);
});

it("clears a required assignment read when the competing draft loads", async () => {
  const { result, data } = setup();
  data.submit.mockResolvedValueOnce({ status: "conflict" });
  await act(() => result.current.submit());
  data.respond.mockResolvedValueOnce({ status: "conflict" });
  data.read.mockResolvedValueOnce({ status: "unavailable" });
  await act(() => result.current.respond("decline", ""));
  expect(result.current.needsAssignmentRead).toBe(true);
  await act(() => result.current.restoreSavedDraft());
  expect(result.current.autosavePaused).toBe(true);
  await act(() => result.current.refresh());
  expect(result.current.needsAssignmentRead).toBe(false);
  expect(result.current.autosavePaused).toBe(true);
  await act(async () => {
    await result.current.saveMyDraft();
  });
  expect(data.save).toHaveBeenCalledOnce();
});

it("uses the current competing draft after a participation read", async () => {
  const { result, data, page } = setup();
  data.submit.mockResolvedValueOnce({ status: "conflict" });
  await act(() => result.current.submit());
  const latest = {
    revision: 3,
    content: { ...page.draft!.content, reasoning: "Newer saved text" },
  };
  data.respond.mockResolvedValueOnce({ status: "conflict" });
  data.read.mockResolvedValueOnce({ status: "ok", value: { ...page, draft: latest } });
  await act(() => result.current.respond("decline", ""));
  expect(result.current.draft).toEqual(page.draft!.content);
  expect(result.current.conflict?.draft).toEqual(latest);
  const newer = {
    revision: 4,
    content: { ...latest.content, reasoning: "Saved since the last read" },
  };
  data.read.mockResolvedValueOnce({ status: "ok", value: { ...page, draft: newer } });
  await act(() => result.current.restoreSavedDraft());
  expect(result.current.draft).toEqual(newer.content);
});

it("uses a new command when saving against a newer reviewed revision", async () => {
  const { result, data, page } = setup();
  act(() => result.current.update({ ...page.draft!.content, reasoning: "My writing" }));
  data.save.mockResolvedValueOnce({ status: "conflict" });
  await act(() => result.current.save());
  data.save.mockResolvedValueOnce({ status: "unavailable" });
  await act(async () => {
    await result.current.saveMyDraft();
  });
  const uncertain = data.save.mock.lastCall![0];
  data.read.mockResolvedValueOnce({
    status: "ok",
    value: { ...page, draft: { ...page.draft!, revision: 3 } },
  });
  await act(() => result.current.refresh());
  await act(async () => {
    await result.current.saveMyDraft();
  });
  expect(data.save.mock.lastCall![0]).toMatchObject({
    expectedDraftRevision: 3,
    draft: uncertain.draft,
  });
  expect(data.save.mock.lastCall![0].commandId).not.toBe(uncertain.commandId);
});

it("accepts a revised conflict report after a successful explicit conflict refresh", async () => {
  const { result, data } = setup();
  data.submit.mockResolvedValueOnce({ status: "conflict" });
  await act(() => result.current.submit());
  data.respond.mockResolvedValue({ status: "unavailable" });
  await act(() => result.current.respond("report_conflict", "Initial explanation"));
  await act(() => result.current.refresh());
  await act(() => result.current.respond("report_conflict", "Revised explanation"));
  expect(data.respond.mock.lastCall?.[0].note).toBe("Revised explanation");
});
