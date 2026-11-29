import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import type { ReviewerPage } from "@merit/reviews/api";

import type { ReviewerData } from "../../contracts/reviewer";
import { useReviewer } from "./use-reviewer";

const invitedPage = (): ReviewerPage => ({
  assignment: {
    id: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    revision: 1,
    status: "invited",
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

it.each(["not_found", "signed_out"] as const)(
  "reports lost access, like saving and submitting do, when a participation response is %s",
  async (status) => {
    const page = invitedPage();
    const data = {
      read: vi.fn<ReviewerData["read"]>().mockResolvedValue({ status: "ok", value: page }),
      save: vi.fn<ReviewerData["save"]>(),
      submit: vi.fn<ReviewerData["submit"]>(),
      respond: vi.fn<ReviewerData["respond"]>().mockResolvedValue({ status }),
    };
    const { result } = renderHook(() => useReviewer(page, data));

    await act(() => result.current.respond("accept", ""));

    // "unavailable" tells the reviewer to try again; a lost assignment cannot succeed on retry.
    expect(result.current.error).toBe("accessLost");
  },
);
