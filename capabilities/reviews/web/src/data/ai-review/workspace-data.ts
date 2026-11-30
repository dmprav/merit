import type { QueryClient, QueryKey } from "@tanstack/react-query";

import type { AiReviewData } from "../../contracts/ai-review";

type AiReviewSource = Pick<AiReviewData, "run" | "read" | "cancel"> & {
  grantWorkScope: QueryKey;
};

/** Runs an AI review of one application and refreshes the page that lists its reviews. */
export const createAiReviewData = (
  client: QueryClient,
  source: AiReviewSource,
  page: Pick<
    AiReviewData,
    "reviews" | "activeRuns" | "latestReviewOutcome" | "availability" | "provider"
  >,
): AiReviewData => ({
  ...page,
  run: source.run,
  read: source.read,
  cancel: source.cancel,
  refresh: () =>
    client.invalidateQueries({ queryKey: source.grantWorkScope }, { throwOnError: true }),
});
