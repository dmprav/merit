import type { AiReviewer } from "@merit/reviews/domain";

import type { createProviderTransport } from "./provider-request.server";

const reviewOutputTokens = 16_384;

type ReviewRequest = Parameters<AiReviewer["review"]>[0];

const reviewPrompt = ({ instructions, input }: ReviewRequest) => ({
  system: `${instructions}\n\nTrusted funding-round criteria, as JSON:\n${JSON.stringify(input.criteria)}`,
  user: { role: "user", content: JSON.stringify(input.application) },
});

const readReviewJson = async (attempt: ReviewRequest["attempt"], readText: () => string) => {
  try {
    return JSON.parse(readText()) as unknown;
  } catch (error) {
    await attempt?.finish("invalid_response");
    throw error;
  }
};

export const createProviderReview =
  (
    request: ReturnType<typeof createProviderTransport>,
    encodeBody: (
      prompt: ReturnType<typeof reviewPrompt>,
      outputSchema: ReviewRequest["outputSchema"],
    ) => Record<string, unknown>,
    readText: (reply: unknown) => string,
  ): AiReviewer["review"] =>
  async (input) => {
    const { outputSchema, signal, attempt } = input;
    const body = encodeBody(reviewPrompt(input), outputSchema);
    const reply = await request(body, signal, attempt, reviewOutputTokens);
    return readReviewJson(attempt, () => readText(reply));
  };
