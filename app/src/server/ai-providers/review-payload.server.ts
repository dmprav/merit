import type { AiReviewer } from "@merit/reviews/domain";

export const reviewOutputTokens = 16_384;

type ReviewRequest = Parameters<AiReviewer["review"]>[0];

export const reviewPrompt = ({ instructions, input }: ReviewRequest) => ({
  system: `${instructions}\n\nTrusted funding-round criteria, as JSON:\n${JSON.stringify(input.criteria)}`,
  user: { role: "user", content: JSON.stringify(input.application) },
});

export const readReviewJson = async (attempt: ReviewRequest["attempt"], readText: () => string) => {
  try {
    return JSON.parse(readText()) as unknown;
  } catch (error) {
    await attempt?.finish("invalid_response");
    throw error;
  }
};
