import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import type { ReviewerPage } from "@merit/reviews/api";

import type { ReviewerData } from "../../contracts/reviewer";
import { useReviewer } from "./use-reviewer";

const firstSubmission = (): ReviewerPage => ({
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
    revision: 1,
    content: {
      position: "Decline",
      amount: null,
      reasoning: "Mine",
      observations: [],
      note: "",
    },
  },
  work: { available: true },
});

it("treats the next submission as an amendment once a submit conflict shows another device's submission", async () => {
  const page = firstSubmission();
  // Another device submitted first: the reloaded page carries its assessment and newer draft.
  const submittedElsewhere: ReviewerPage = {
    ...page,
    assignment: { ...page.assignment, status: "submitted", hasSubmitted: true, revision: 2 },
    assessment: {
      versions: [
        {
          content: {
            position: "Decline",
            amount: null,
            reasoning: "Other device",
            observations: [],
          },
        },
      ],
    } as unknown as NonNullable<ReviewerPage["assessment"]>,
    draft: { revision: 2, content: { ...page.draft!.content, reasoning: "Other device" } },
  };
  const data = {
    read: vi
      .fn<ReviewerData["read"]>()
      .mockResolvedValue({ status: "ok", value: submittedElsewhere }),
    save: vi.fn<ReviewerData["save"]>(),
    submit: vi
      .fn<ReviewerData["submit"]>()
      .mockResolvedValueOnce({ status: "conflict" })
      .mockResolvedValueOnce({ status: "invalid", error: "submission_incomplete" }),
    respond: vi.fn<ReviewerData["respond"]>(),
  };
  const { result } = renderHook(() => useReviewer(page, data));

  await act(() => result.current.submit());
  expect(result.current.conflict?.assessment).not.toBeNull();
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
