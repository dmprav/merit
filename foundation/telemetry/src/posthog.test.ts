import { afterEach, expect, it, vi } from "vite-plus/test";

import { withSpan } from "./index";
import { postHogSampler } from "./sampler";
import {
  captureTraceparent,
  ensureServerTelemetry,
  postHogTraceDestination,
  shutdownServerTelemetry,
  startGeneration,
  traceServerRequest,
  withActivityTrace,
} from "./server";

const eu = "https://eu.i.posthog.com";
const us = "https://us.i.posthog.com";

type WireSpan = {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  links: { traceId: string; spanId: string }[];
};

const capture = () => {
  const batches = new Map<string, WireSpan[]>();

  const fetchFn: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = request.url;
    expect(request.headers.get("authorization")).toBe(
      new URL(url).origin === eu ? "Bearer ph_project" : "collector-token",
    );
    const payload = (await request.json()) as {
      resourceSpans: { scopeSpans: { spans: WireSpan[] }[] }[];
    };
    const spans = payload.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans));
    batches.set(url, [...(batches.get(url) ?? []), ...spans]);
    return new Response(null, { status: 200 });
  };

  return { batches, fetchFn };
};

afterEach(async () => {
  await shutdownServerTelemetry();
  vi.restoreAllMocks();
});

it("accepts only configured regional PostHog ingest origins and project tokens", () => {
  expect(postHogSampler(undefined).toString()).toBe("PostHogRoutingSampler");
  expect(postHogTraceDestination(us + "///", " ph_project ")).toEqual({
    host: us,
    projectToken: "ph_project",
  });
  expect(postHogTraceDestination(eu + ".example.org", "ph_project")).toBeUndefined();
  expect(postHogTraceDestination(eu)).toBeUndefined();
  expect(postHogTraceDestination(eu, " ")).toBeUndefined();
  expect(postHogTraceDestination("https://example.com", "ph_project")).toBeUndefined();
});

it("routes synthetic, ordinary and generation spans independently and carries only W3C IDs to work", async () => {
  const { batches, fetchFn } = capture();
  const config = {
    endpoint: "https://collector.example",
    headers: "Authorization=collector-token",
    postHog: postHogTraceDestination(eu, "ph_project"),
  };
  const handle = await ensureServerTelemetry(config, { fetchFn });
  const requestId = "4bf92f3577b34da6a3ce929d0e0e4736";
  const request = new Request("https://merit.test/app/private-content", {
    method: "PRIVATE-METHOD",
    headers: {
      traceparent: `00-${requestId}-00f067aa0ba902b7-01`,
      tracestate: "checkly=true,vendor=private-content",
    },
  });
  const response = await traceServerRequest(
    request,
    config,
    async () => new Response(captureTraceparent()),
  );
  expect(captureTraceparent()).toBeUndefined();
  const carrier = await response.text();
  expect(carrier).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);
  await withActivityTrace("assistant.advance", carrier, () =>
    withSpan("db.execute", (span) => {
      span.setAttribute("private-content", "private-content");
      span.addEvent("private-content");
      startGeneration("1".repeat(32), new Date()).end();
    }),
  );
  startGeneration("1".repeat(32), new Date()).end();
  startGeneration("2".repeat(32), new Date()).end();
  await handle!.forceFlush();
  expect(batches.get("https://collector.example/v1/traces")?.map((s) => s.name)).toEqual([
    "HTTP _OTHER /app/:workspace",
  ]);
  const ordinary = batches.get(eu + "/i/v1/traces")!;
  expect(ordinary.map((s) => s.name)).toEqual([
    "HTTP _OTHER /app/:workspace",
    "db.execute",
    "activity.assistant.advance",
  ]);
  expect(ordinary.every((span) => span.traceId === requestId)).toBe(true);
  expect(ordinary[2]!.parentSpanId).toBe(ordinary[0]!.spanId);
  const generations = batches.get(eu + "/i/v0/ai/otel")!;
  expect(generations.map((s) => s.name)).toEqual(Array(3).fill("gen_ai.chat"));
  expect(generations[0]!.traceId).toBe(generations[1]!.traceId);
  expect(generations[0]!.spanId).not.toBe(generations[1]!.spanId);
  expect(generations[2]!.traceId).not.toBe(generations[0]!.traceId);
  expect(generations[0]!.links).toMatchObject([
    { traceId: requestId, spanId: ordinary[1]!.spanId },
  ]);
  expect(generations[1]!.links).toEqual([]);
  expect(JSON.stringify([...batches.values()])).not.toContain("private-content");
});

it("caps worker activities and their children while exporting every generation at shutdown", async () => {
  const { batches, fetchFn } = capture();
  const config = { postHog: postHogTraceDestination(eu, "ph_project") };
  await ensureServerTelemetry(config, { fetchFn });
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);

  const work = (traceparent?: string) =>
    withActivityTrace("review.execute", traceparent, () =>
      withSpan("db.execute", () => startGeneration("3".repeat(32), new Date()).end()),
    );

  for (let i = 0; i < 12; i++) {
    await work();
  }
  clock.mockReturnValue(60_100);
  await work("invalid-private-content");
  await shutdownServerTelemetry();
  expect(batches.get(eu + "/i/v0/ai/otel")).toHaveLength(13);
  expect(batches.get(eu + "/i/v1/traces")).toHaveLength(22);
  expect(JSON.stringify([...batches.values()])).not.toContain("private-content");
});

it("handles the next request when a previous project's last batch cannot be delivered", async () => {
  const postHog = postHogTraceDestination(eu, "old-project");
  await ensureServerTelemetry(
    { postHog },
    { fetchFn: async () => new Response(null, { status: 503 }) },
  );
  startGeneration("1".repeat(32), new Date()).end();
  const next = await traceServerRequest(
    new Request("https://merit.test/"),
    {},
    async () => new Response("ok"),
  );
  expect(await next.text()).toBe("ok");
});
