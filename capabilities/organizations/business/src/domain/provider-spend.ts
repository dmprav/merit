import {
  providerModelFamily,
  type ProviderAttemptIdentity,
  type ProviderAttemptResult,
  type ProviderRequestBounds,
} from "./provider-attempt";

type Model = Pick<ProviderAttemptIdentity, "provider" | "requestedModel">;

// USD per million tokens is also microdollars per token. These are standard global text
// requests, with no paid provider tools or cache writes. Unknown models cannot dispatch.
const rates = ({ provider, requestedModel }: Model, inputTokens: number) => {
  const model = providerModelFamily(requestedModel);
  if (provider === "anthropic") {
    switch (model) {
      case "claude-haiku-5-5":
        return inputTokens > 100_000 ? ([0.5, 2.5] as const) : ([0.1, 0.5] as const);
      case "claude-sonnet-5-5":
        return [2, 10] as const;
    }
  } else {
    switch (model) {
      case "gpt-4.1":
        return [2, 8] as const;
      case "gpt-4.1-mini":
        return [0.4, 1.6] as const;
      case "gpt-5.4":
        return inputTokens > 272_000 ? ([5, 22.5] as const) : ([2.5, 15] as const);
    }
  }
  throw new Error("No Merit AI spending rate is configured for this model.");
};

const costMicros = (
  model: Model,
  inputs: number,
  outputs: number,
  geography?: ProviderAttemptResult["inferenceGeo"],
) => {
  if (![inputs, outputs].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error("Invalid provider token bound.");
  }
  const [inputRate, outputRate] = rates(model, inputs);
  // Account settings may require US inference even when the caller lets the provider route it.
  const ratePercent = model.provider === "anthropic" && geography !== "global" ? 110 : 100;
  return Math.ceil(((inputs * inputRate + outputs * outputRate) * ratePercent) / 100);
};

export const reserveCostMicros = (
  model: Model,
  { inputBytes, maxOutputTokens }: ProviderRequestBounds,
) => {
  // Requests contain only text and JSON. Budget a token per UTF-8 byte in the complete
  // serialized payload, plus tool/message formatting inserted by the provider.
  return costMicros(model, inputBytes + 8192, maxOutputTokens);
};

export const settledCostMicros = (model: Model, result: ProviderAttemptResult) => {
  if (result.outcome === "not_sent") {
    return 0;
  }
  if (result.inputTokens === undefined || result.outputTokens === undefined) {
    return null;
  }
  // Cached tokens are included in total inputs. Charging them at the full input rate is conservative.
  // Invalid counters are still submitted to the receipt's database constraints.
  if (result.inputTokens < 0 || result.outputTokens < 0) {
    return null;
  }
  return costMicros(model, result.inputTokens, result.outputTokens, result.inferenceGeo);
};
