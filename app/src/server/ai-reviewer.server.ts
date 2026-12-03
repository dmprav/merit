import { providerDisplayName } from "@merit/organizations/domain/provider-attempt";
import type { AiReviewer } from "@merit/reviews/domain";

import { createProviderAdapter } from "./ai-providers/adapter.server";
import type { AiProviderConfig } from "./runtime-config.server";

/** The caller verifies the returned review against the pinned application and criteria. */
export const createAiReviewer = (config: AiProviderConfig): AiReviewer | undefined => {
  if (!config.apiKey || !config.model) {
    return undefined;
  }
  return {
    provider: providerDisplayName[config.provider],
    model: config.model,
    review: createProviderAdapter(config).review,
  };
};
