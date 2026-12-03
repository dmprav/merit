import { afterEach, expect, it, vi } from "vite-plus/test";

import { ensureServerTelemetry, shutdownServerTelemetry } from "@merit/telemetry/server";

import {
  observeProviderAttempt,
  setAiProviderObserver,
  type AiProviderStart,
} from "./ai-provider-attempt.server";
import { observeAiGeneration } from "./ai-tracing.server";
import { readTracingConfig } from "./tracing-config.server";

afterEach(shutdownServerTelemetry);

it("enables regional tracing only on explicit runtime opt-in for the project", () => {
  const env = { VITE_POSTHOG_KEY: "project-key", OTEL_SERVICE_NAME: "merit-test" };
  expect(readTracingConfig(env).postHog).toBeUndefined();
  expect(
    readTracingConfig({
      ...env,
      MERIT_POSTHOG_TRACING: "1",
      VITE_POSTHOG_HOST: "https://proxy.test",
    }).postHog,
  ).toBeUndefined();
  expect(readTracingConfig({ ...env, MERIT_POSTHOG_TRACING: "1" }, "worker")).toMatchObject({
    serviceName: "merit-test-worker",
    postHog: { host: "https://eu.i.posthog.com", projectToken: "project-key" },
  });
});

it("groups attempts by turn and session and omits unavailable usage from failed generations", async () => {
  const batches: string[] = [];
  const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
    expect(url).toBe("https://us.i.posthog.com/i/v0/ai/otel");
    batches.push(await new Request(url, init).text());
    return new Response(null, { status: 202 });
  });
  const handle = await ensureServerTelemetry(
    readTracingConfig(
      {
        MERIT_POSTHOG_TRACING: "1",
        VITE_POSTHOG_KEY: "ph_project",
        VITE_POSTHOG_HOST: "https://us.i.posthog.com",
      },
      "worker",
    ),
    { fetchFn },
  );
  const start: AiProviderStart = {
    feature: "assistant",
    workspaceKey: "test-workspace-key",
    provider: "openai",
    requestedModel: "gpt-test",
    startedAt: new Date(),
    conversationId: "private-conversation",
    turnNumber: 1,
    attemptId: "private-attempt",
  };
  for (const [index, turnNumber] of [1, 1, 2].entries()) {
    const attempt = { ...start, turnNumber, attemptId: `private-attempt-${index}` };
    observeAiGeneration(attempt)({
      ...attempt,
      outcome: "timeout",
      elapsedMs: 125,
      requestId: "private-provider-request",
      returnedModel: "private response text",
    });
  }
  await handle!.forceFlush();
  expect(batches).toHaveLength(1);
  expect(batches[0]).not.toMatch(/private|gen_ai\.usage|gen_ai\.response\.model/u);

  type WireSpan = {
    spanId: string;
    traceId: string;
    status: { code: number };
    startTimeUnixNano: string;
    endTimeUnixNano: string;
    attributes: { key: string; value: { stringValue?: string } }[];
  };

  const payload = JSON.parse(batches[0]!) as {
    resourceSpans: { scopeSpans: { spans: WireSpan[] }[] }[];
  };
  const spans = payload.resourceSpans[0]!.scopeSpans[0]!.spans;
  expect(spans).toHaveLength(3);
  const sessions = new Set<string | undefined>();
  const attempts = new Set<string | undefined>();
  for (const span of spans) {
    expect(span.status.code).toBe(2);
    expect(BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano)).toBe(125_000_000n);
    const attrs = Object.fromEntries(
      span.attributes.map(({ key, value }) => [key, value.stringValue]),
    );
    expect(attrs).toMatchObject({
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "gpt-test",
      "gen_ai.provider.name": "openai",
      "merit.ai.outcome": "timeout",
      "error.type": "timeout",
    });
    expect(attrs["gen_ai.conversation.id"]).toMatch(/^[0-9a-f]{32}$/u);
    sessions.add(attrs["gen_ai.conversation.id"]);
    attempts.add(attrs["merit.ai.attempt_id"]);
  }
  expect(sessions.size).toBe(1);
  expect(attempts.size).toBe(3);
  expect(spans[0]!.traceId).toBe(spans[1]!.traceId);
  expect(spans[0]!.traceId).not.toBe(spans[2]!.traceId);
  expect(new Set(spans.map((span) => span.spanId)).size).toBe(3);
});

it("isolates matching conversation, turn and review run IDs from other workspaces", async () => {
  const traces: string[] = [];
  const sessions: string[] = [];
  const telemetry = await ensureServerTelemetry(
    readTracingConfig({
      MERIT_POSTHOG_TRACING: "1",
      VITE_POSTHOG_KEY: "ph_project",
    }),
    {
      fetchFn: async (url, init) => {
        const body = await new Request(url, init).text();
        expect(body).not.toMatch(/private-/u);
        const payload = JSON.parse(body) as {
          resourceSpans: {
            scopeSpans: {
              spans: {
                traceId: string;
                attributes: { key: string; value: { stringValue?: string } }[];
              }[];
            }[];
          }[];
        };
        for (const resource of payload.resourceSpans) {
          for (const scope of resource.scopeSpans) {
            for (const span of scope.spans) {
              traces.push(span.traceId);
              const session = span.attributes.find(({ key }) => key === "gen_ai.conversation.id")
                ?.value.stringValue;
              if (session) {
                sessions.push(session);
              }
            }
          }
        }
        return new Response(null, { status: 202 });
      },
    },
  );
  setAiProviderObserver(observeAiGeneration);
  try {
    for (const organizationId of ["private-one", "private-two"]) {
      const common = {
        organizationId,
        attemptId: "private-receipt",
        requestedModel: "gpt-test",
        provider: "openai",
      } as const;
      for (const work of [
        { feature: "assistant", conversationId: "private-chat", turnNumber: 1 },
        { feature: "ai_review", runId: "private-run" },
      ] as const) {
        const attempt = observeProviderAttempt({ ...common, ...work }, async () => {});
        attempt.start();
        await attempt.finish("succeeded");
      }
    }
    await telemetry!.forceFlush();
    expect(traces).toHaveLength(4);
    expect(new Set(traces).size).toBe(4);
    expect(new Set(sessions).size).toBe(2);
  } finally {
    setAiProviderObserver(null);
  }
});
