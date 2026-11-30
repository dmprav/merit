import {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  context,
  propagation,
  trace,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider, type SpanProcessor } from "@opentelemetry/sdk-trace";

import { aiTraceIdGenerator } from "./generation.ts";
import { withSpan } from "./index.ts";
import { FetchOtlpTraceExporter, parseOtlpHeaders, resolveTracesUrl } from "./otlp-exporter.ts";
import { postHogApplicationSpan } from "./posthog-span.ts";
import { describeHttpRoute } from "./route-label.ts";
import {
  createTraceSampler,
  postHogSampler,
  resolveTraceFilter,
  type TraceDestination,
} from "./sampler.ts";

export const postHogTraceDestination = (host: string, token?: string) => {
  const projectToken = token?.trim();
  const origin = host.trim().replace(/\/+$/u, "");
  return projectToken &&
    (origin === "https://eu.i.posthog.com" || origin === "https://us.i.posthog.com")
    ? { host: origin, projectToken }
    : undefined;
};

export type ServerTelemetryConfig = {
  endpoint?: string;
  headers?: string;
  postHog?: ReturnType<typeof postHogTraceDestination>;
  serviceName?: string;
  traceFilter?: string;
};

export type ServerTelemetryHandle = {
  forceFlush: () => Promise<void>;
  shutdown: () => Promise<void>;
};

type ActiveServerTelemetry = ServerTelemetryHandle & {
  configKey: string;
};

// Vite loads the host config and the SSR application through separate module graphs.
const providerKey = Symbol.for("merit.telemetry.provider");
const registry = globalThis as typeof globalThis & { [providerKey]?: ActiveServerTelemetry };

export const shutdownServerTelemetry = async (): Promise<void> => {
  const previous = registry[providerKey];
  if (!previous) {
    return;
  }
  delete registry[providerKey];
  trace.disable();
  context.disable();
  propagation.disable();
  await previous.shutdown();
};

// A failed final batch from an old destination must not reject the request that rotated or disabled it.
const drainOnReconfiguration = () => shutdownServerTelemetry().catch(() => undefined);

const batchProcessor = (
  url: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch | undefined,
  destination?: TraceDestination,
): SpanProcessor => {
  const batch = new BatchSpanProcessor({
    exporter: new FetchOtlpTraceExporter({ url, headers, fetchFn }),
  });
  if (!destination) {
    return batch;
  }
  return {
    onStart: () => {},
    onEnd(span) {
      if (span.spanContext().traceState?.get("merit")?.split("-").includes(destination)) {
        batch.onEnd(destination === "posthog" ? postHogApplicationSpan(span) : span);
      }
    },
    forceFlush: () => batch.forceFlush(),
    shutdown: () => batch.shutdown(),
  };
};

type TelemetryOptions = { spanProcessor?: SpanProcessor; fetchFn?: typeof fetch };

const createSpanProcessors = (
  config: ServerTelemetryConfig,
  tracesUrl: string | null,
  options?: TelemetryOptions,
) => {
  const postHog = config.postHog;
  const processors: SpanProcessor[] = [];
  if (tracesUrl) {
    processors.push(
      options?.spanProcessor ??
        batchProcessor(
          tracesUrl,
          parseOtlpHeaders(config.headers),
          options?.fetchFn,
          postHog ? "collector" : undefined,
        ),
    );
  }
  if (postHog) {
    const headers = { authorization: `Bearer ${postHog.projectToken.trim()}` };
    processors.push(
      batchProcessor(`${postHog.host}/i/v0/ai/otel`, headers, options?.fetchFn, "generation"),
      batchProcessor(`${postHog.host}/i/v1/traces`, headers, options?.fetchFn, "posthog"),
    );
  }
  return processors;
};

export const ensureServerTelemetry = async (
  config: ServerTelemetryConfig,
  options?: TelemetryOptions,
): Promise<ServerTelemetryHandle | null> => {
  const tracesUrl = resolveTracesUrl(config.endpoint);
  const postHog = config.postHog;
  if (!tracesUrl && !postHog) {
    await drainOnReconfiguration();
    return null;
  }
  const serviceName = config.serviceName?.trim() || "merit";
  const filter = resolveTraceFilter(config.traceFilter);
  const configKey = JSON.stringify([
    tracesUrl,
    serviceName,
    filter,
    config.headers,
    postHog?.host,
    postHog?.projectToken,
  ]);
  const activeTelemetry = registry[providerKey];
  if (activeTelemetry?.configKey === configKey && !options?.spanProcessor && !options?.fetchFn) {
    return activeTelemetry;
  }

  // Install the new provider before yielding so concurrent requests share its batch.
  const draining = drainOnReconfiguration();
  const collectorSampler = createTraceSampler(filter);
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      "service.name": serviceName,
      "process.runtime.name": "nodejs",
    }),
    idGenerator: aiTraceIdGenerator,
    sampler: postHog ? postHogSampler(tracesUrl ? collectorSampler : undefined) : collectorSampler,
    spanProcessors: createSpanProcessors(config, tracesUrl, options),
  });

  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);

  const handle = {
    configKey,
    forceFlush: () => provider.forceFlush(),
    shutdown: () => provider.shutdown(),
  };

  registry[providerKey] = handle;
  await draining;
  return handle;
};

export const traceServerRequest = async (
  request: Request,
  config: ServerTelemetryConfig,
  handler: () => Promise<Response>,
): Promise<Response> => {
  const handle = await ensureServerTelemetry(config);
  if (!handle) {
    return handler();
  }

  const url = new URL(request.url);
  const method = [
    "GET",
    "HEAD",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
    "CONNECT",
    "TRACE",
  ].includes(request.method.toUpperCase())
    ? request.method.toUpperCase()
    : "_OTHER";
  const { route, surface } = describeHttpRoute(url.pathname);
  const parentContext = propagation.extract(
    ROOT_CONTEXT,
    Object.fromEntries(request.headers.entries()),
  );

  return context.with(parentContext, () =>
    withSpan(
      `HTTP ${method} ${route}`,
      async (span) => {
        const response = await handler();
        span.setAttribute("http.response.status_code", response.status);
        if (response.status >= 500) {
          span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${response.status}` });
        }
        return response;
      },
      {
        kind: SpanKind.SERVER,
        attributes: {
          "http.request.method": method,
          "http.route": route,
          "url.scheme": url.protocol.replace(":", ""),
          "merit.surface": surface,
        },
      },
    ),
  );
};

export { startGeneration } from "./generation.ts";

/** Only the W3C IDs and flags travel in Temporal payloads; request headers and baggage stay local. */
export const captureTraceparent = (): string | undefined => {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent;
};

export const withActivityTrace = <T>(
  name: string,
  traceparent: string | undefined,
  fn: () => Promise<T>,
) => {
  const parent = traceparent ? propagation.extract(ROOT_CONTEXT, { traceparent }) : ROOT_CONTEXT;
  return context.with(parent, () => withSpan(`activity.${name}`, fn));
};
