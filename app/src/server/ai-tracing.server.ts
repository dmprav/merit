import { createHash } from "node:crypto";

import { setSpanAttributes, SpanStatusCode } from "@merit/telemetry";
import { startGeneration } from "@merit/telemetry/server";

import type { AiProviderStart, AiProviderObservation } from "./ai-provider-attempt.server.ts";

const modelId = (value?: string) =>
  value && /^[A-Za-z0-9._:-]{1,200}$/u.test(value) ? value : undefined;

export const observeAiGeneration = (start: AiProviderStart) => {
  // Durable run and conversation IDs belong to one workspace. Only derived IDs leave this process.
  const opaqueId = (kind: string, ...parts: (string | number | undefined)[]) =>
    createHash("sha256")
      .update(JSON.stringify([kind, start.workspaceKey, ...parts]))
      .digest("hex")
      .slice(0, 32);

  const sessionId = start.conversationId
    ? opaqueId("conversation", start.conversationId)
    : undefined;
  const traceId =
    start.feature === "assistant"
      ? opaqueId("turn", start.conversationId, start.turnNumber)
      : opaqueId("review", start.runId);
  const span = startGeneration(traceId, start.startedAt);
  setSpanAttributes(span, {
    "gen_ai.provider.name": start.provider.toLowerCase(),
    "gen_ai.request.model": modelId(start.requestedModel),
    "gen_ai.conversation.id": sessionId,
    "merit.ai.feature": start.feature,
    "merit.ai.attempt_id": opaqueId("attempt", start.attemptId),
  });
  return (event: AiProviderObservation) => {
    const providerFailed = [
      "http_error",
      "network_error",
      "timeout",
      "cancelled",
      "invalid_response",
    ].includes(event.outcome);
    setSpanAttributes(span, {
      "gen_ai.response.model": modelId(event.returnedModel),
      "gen_ai.usage.input_tokens": event.inputTokens,
      "gen_ai.usage.output_tokens": event.outputTokens,
      "gen_ai.usage.cache_read.input_tokens": event.cachedInputTokens,
      "http.response.status_code": event.httpStatus,
      "merit.ai.outcome": event.outcome,
      "merit.ai.retry_after_ms": event.retryAfterMs,
      "error.type": providerFailed ? event.outcome : undefined,
    });
    span.setStatus({ code: providerFailed ? SpanStatusCode.ERROR : SpanStatusCode.OK });
    span.end(start.startedAt.getTime() + event.elapsedMs);
  };
};
