import { z } from "zod";

import type {
  ProviderAttempt,
  ProviderAttemptResult,
} from "@merit/organizations/domain/provider-attempt";

import { readBoundedBody } from "./bounded-body.server";
import type { AiProviderConfig } from "./runtime-config.server";

const timeoutMs = 90_000;
const replyLimit = 1_048_576;
const receiptCount = z.number().int().min(0).max(2_147_483_647).optional();
const tokenCount = receiptCount.catch(undefined);
const identifier = /^[a-zA-Z0-9._:-]{1,200}$/;
const openAiMetadata = z.object({
  model: z.string().regex(identifier).optional().catch(undefined),
  usage: z
    .object({
      prompt_tokens: tokenCount,
      completion_tokens: tokenCount,
      prompt_tokens_details: z.object({ cached_tokens: tokenCount }).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});

const readReply = async (response: Response, limit = replyLimit): Promise<unknown> => {
  if (!response.body) {
    throw new Error("Provider returned no response body.");
  }
  const bytes = await readBoundedBody(response.body, limit);
  if (!bytes) {
    throw new Error("Provider response exceeded its limit.");
  }
  return JSON.parse(bytes.toString("utf8"));
};

const retryAfterMs = (header: string | null) => {
  if (!header || header.length > 64) {
    return undefined;
  }
  const date = new Date(header);
  const ms = /^\d+$/.test(header)
    ? Number(header) * 1000
    : date.toUTCString() === header
      ? date.getTime() - Date.now()
      : NaN;
  return Number.isFinite(ms) ? Math.min(86_400_000, Math.max(0, ms)) : undefined;
};

const recordHeaders = (
  attempt: ProviderAttempt,
  response: Response,
  provider: AiProviderConfig["provider"],
) => {
  const requestId = response.headers.get(provider === "Anthropic" ? "request-id" : "x-request-id");
  attempt.record({
    httpStatus: response.status,
    requestId: requestId && identifier.test(requestId) ? requestId : undefined,
    retryAfterMs: retryAfterMs(response.headers.get("retry-after")),
  });
};

const anthropicMetadata = z.object({
  model: z.string().regex(identifier).optional().catch(undefined),
  usage: z
    .object({
      input_tokens: tokenCount,
      inference_geo: z.enum(["us", "global"]).optional().catch(undefined),
      cache_creation_input_tokens: receiptCount,
      cache_read_input_tokens: receiptCount,
      output_tokens: tokenCount,
    })
    .optional()
    .catch(undefined),
});

const recordAnthropicMetadata = (attempt: ProviderAttempt, reply: unknown) => {
  const parsed = anthropicMetadata.safeParse(reply);
  if (!parsed.success) {
    return;
  }
  const { model, usage } = parsed.data;
  const total =
    usage?.input_tokens === undefined
      ? undefined
      : usage.input_tokens +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0);
  attempt.record({
    returnedModel: model,
    inputTokens: total === undefined || total > 2_147_483_647 ? undefined : total,
    cachedInputTokens: usage?.cache_read_input_tokens,
    ...(usage?.inference_geo && { inferenceGeo: usage.inference_geo }),
    outputTokens: usage?.output_tokens,
  });
};

const recordReplyMetadata = (
  attempt: ProviderAttempt,
  reply: unknown,
  provider: AiProviderConfig["provider"],
) => {
  if (provider === "Anthropic") {
    recordAnthropicMetadata(attempt, reply);
    return;
  }
  const parsed = openAiMetadata.safeParse(reply);
  if (parsed.success) {
    const { model, usage } = parsed.data;
    const cached = usage?.prompt_tokens_details?.cached_tokens;
    const cachedInputTokens =
      cached !== undefined && usage?.prompt_tokens !== undefined && cached > usage.prompt_tokens
        ? undefined
        : cached;
    attempt.record({
      returnedModel: model,
      inputTokens: usage?.prompt_tokens,
      outputTokens: usage?.completion_tokens,
      cachedInputTokens,
    });
  }
};

const recordErrorMetadata = async (
  attempt: ProviderAttempt,
  response: Response,
  provider: AiProviderConfig["provider"],
) => {
  try {
    recordReplyMetadata(attempt, await readReply(response, 16_384), provider);
  } catch {
    // A malformed or oversized error body does not replace the known HTTP outcome.
  }
};

const providerRequest = (
  config: AiProviderConfig,
  body: Record<string, unknown>,
  maxOutputTokens: number,
) => {
  const request = { ...body, model: config.model };
  if (config.provider === "Anthropic") {
    const headers: Record<string, string> = {
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    };
    if (config.anthropicWorkspaceId) {
      headers["anthropic-workspace-id"] = config.anthropicWorkspaceId;
    }
    return {
      url: "https://api.anthropic.com/v1/messages",
      headers,
      payload: JSON.stringify({
        ...request,
        max_tokens: maxOutputTokens,
        service_tier: "standard_only",
      }),
    };
  }
  return {
    url: "https://api.openai.com/v1/chat/completions",
    headers: { Authorization: `Bearer ${config.apiKey}` },
    payload: JSON.stringify({
      ...request,
      store: false,
      max_completion_tokens: maxOutputTokens,
      service_tier: "default",
    }),
  };
};

/** One call. The handle was committed before this dispatch, which still runs under the consent lock. */
export const requestAiProvider = async (
  config: AiProviderConfig,
  body: Record<string, unknown>,
  signal: AbortSignal | undefined,
  attempt: ProviderAttempt | undefined,
  maxOutputTokens = 8192,
): Promise<unknown> => {
  if (!attempt || !config.apiKey || !config.model) {
    throw new Error("Provider is unavailable.");
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const started = performance.now();
  let sent = false;
  let failure: ProviderAttemptResult["outcome"] = "network_error";
  try {
    const { url, headers, payload } = providerRequest(config, body, maxOutputTokens);
    requestSignal.throwIfAborted();
    await attempt.reserve({ inputBytes: Buffer.byteLength(payload), maxOutputTokens });
    requestSignal.throwIfAborted();
    attempt.start();
    sent = true;
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: requestSignal,
      headers: { ...headers, "Content-Type": "application/json" },
      body: payload,
    });
    recordHeaders(attempt, response, config.provider);
    if (!response.ok) {
      failure = "http_error";
      await recordErrorMetadata(attempt, response, config.provider);
      throw new Error("Provider request failed.");
    }
    failure = "invalid_response";
    const reply = await readReply(response);
    attempt.record({ elapsedMs: Math.round(performance.now() - started) });
    recordReplyMetadata(attempt, reply, config.provider);
    return reply;
  } catch (error) {
    if (failure !== "http_error" && requestSignal.aborted) {
      failure =
        timeout.aborted && requestSignal.reason === timeout.reason ? "timeout" : "cancelled";
    }
    await attempt.finish(sent ? failure : "not_sent");
    throw error;
  }
};
