import type { AssistantModel } from "@merit/assistant/model";
import type { AiProviderId } from "@merit/organizations/domain/provider-attempt";
import type { AiReviewer } from "@merit/reviews/domain";

import type { AiProviderConfig } from "../runtime-config.server";
import { createAnthropicProvider } from "./anthropic.server";
import { createOpenAiProvider } from "./openai.server";

type ProviderAdapter = {
  assistant: AssistantModel;
  review: AiReviewer["review"];
};

const providers = {
  anthropic: createAnthropicProvider,
  openai: createOpenAiProvider,
} satisfies Record<AiProviderId, (config: AiProviderConfig) => ProviderAdapter>;

export const createProviderAdapter = (config: AiProviderConfig): ProviderAdapter =>
  providers[config.provider](config);
