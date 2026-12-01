import { fn } from "storybook/test";

import type * as actual from "../ai-reviews.functions";

type Callable<F extends (...args: never[]) => unknown> = (...args: Parameters<F>) => ReturnType<F>;

export const startAiReviewRun = fn<Callable<typeof actual.startAiReviewRun>>(async () => {
  throw new Error("Configure startAiReviewRun in the story");
});
export const getAiReviewRun = fn<Callable<typeof actual.getAiReviewRun>>(async () => {
  throw new Error("Configure getAiReviewRun in the story");
});
export const cancelAiReviewRun = fn<Callable<typeof actual.cancelAiReviewRun>>(async () => {
  throw new Error("Configure cancelAiReviewRun in the story");
});
