import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import type { ReviewerPage } from "@merit/reviews/api";

import type { ReviewerData } from "../../contracts/reviewer";
import { useReviewer } from "./use-reviewer";

const page = {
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
    basisComparison: { applicationVersion: "same", criteriaVersion: "same", criteriaContent: "same" },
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
    content: { position: "Fund", amount: "40", reasoning: "Original", observations: [], note: "" },
  },
  work: { available: true },
} as unknown as ReviewerPage;

it("submits the latest writing after an unconfirmed autosave instead of silently doing nothing", async () => {
  const data = {
    read: vi.fn<ReviewerData["read"]>().mockResolvedValue({ status: "ok", value: page }),
    save: vi.fn<ReviewerData["save"]>().mockResolvedValue({ status: "ok", value: { revision: 1 } }),
    submit: vi.fn<ReviewerData["submit"]>().mockResolvedValue({ status: "ok", value: { revision: 2 } }),
    respond: vi.fn<ReviewerData["respond"]>(),
  };
  const { result } = renderHook(() => useReviewer(page, data));
  data.save.mockResolvedValueOnce({ status: "unavailable" });
  act(() => result.current.update({ ...result.current.draft!, reasoning: "A" }));
  await act(() => result.current.save());
  expect(result.current.error).toBe("unavailable");

  act(() => result.current.update({ ...result.current.draft!, reasoning: "AB" }));
  await act(() => result.current.submit());

  expect(data.save.mock.lastCall?.[0]).toMatchObject({ draft: { reasoning: "AB" } });
  expect(data.submit).toHaveBeenCalledOnce();
});
