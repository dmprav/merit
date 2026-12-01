import type { QueryClient } from "@tanstack/react-query";

import { createAiReviewData } from "@merit/reviews-web/data/ai-review";

import { grantWorkQueryKey } from "../../../../shared/grant-work-query-key";
import {
  startAiReviewRun,
  getAiReviewRun,
  cancelAiReviewRun,
} from "../server/reviews/ai-reviews.functions";

export const workspaceAiReviewData = (
  client: QueryClient,
  workspaceSlug: string,
  publicId: string,
  page: Parameters<typeof createAiReviewData>[2],
) =>
  createAiReviewData(
    client,
    {
      grantWorkScope: grantWorkQueryKey(workspaceSlug),
      run: (runId) => startAiReviewRun({ data: { workspaceSlug, publicId, runId } }),
      read: (runId) => getAiReviewRun({ data: { workspaceSlug, publicId, runId } }),
      cancel: (runId) => cancelAiReviewRun({ data: { workspaceSlug, publicId, runId } }),
    },
    page,
  );
