import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { useState, type ReactNode, type SetStateAction } from "react";
import { expect, it, vi } from "vite-plus/test";

import { createQueryClient } from "@merit/query";
import { makeAssessment } from "@merit/reviews/testing/fixtures";

import type { ReviewProps } from "../../contracts/reviews";
import { makeApplication, makeRound } from "../../testing/fixtures";
import { DraftContext, type ReviewDraft } from "./drafts";
import { useReview } from "./use-review";

const wrapper =
  (client: ReturnType<typeof createQueryClient>) =>
  ({ children }: { children: ReactNode }) => {
    const [drafts, setDrafts] = useState<Record<string, ReviewDraft | undefined>>({});

    const setDraft = (key: string, next: SetStateAction<ReviewDraft | undefined>) =>
      setDrafts((current) => ({
        ...current,
        [key]: typeof next === "function" ? next(current[key]) : next,
      }));

    return (
      <QueryClientProvider client={client}>
        <DraftContext value={{ ready: true, drafts, setDraft }}>{children}</DraftContext>
      </QueryClientProvider>
    );
  };

it("does not flag a conflict on a picked-contact record draft when another reviewer's work changes", () => {
  const round = makeRound();
  const { result, rerender } = renderHook(
    (application: ReviewProps["application"]) =>
      useReview({
        application,
        round,
        data: { draftKey: "application", workspaceSlug: "alder", save: vi.fn(), refresh: vi.fn() },
      }),
    {
      initialProps: makeApplication({
        version: 2,
        reviews: { revision: 1, requests: [], assessments: [] },
      }),
      wrapper: wrapper(createQueryClient()),
    },
  );

  // Add -> Record assessment opens without a contact; the manager then picks Sam in the form.
  act(() => result.current.start("record"));
  act(() => result.current.updateValues({ ...result.current.draft!.values, contactId: "sam" }));
  expect(result.current.conflict).toBe(false);

  // Another manager records an assessment for a different reviewer.
  rerender(
    makeApplication({
      version: 2,
      reviews: {
        revision: 2,
        requests: [],
        assessments: [makeAssessment({ id: crypto.randomUUID(), contactId: "alex" })],
      },
    }),
  );

  expect(result.current.conflict).toBe(false);
});
