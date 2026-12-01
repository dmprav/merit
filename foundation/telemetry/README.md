# `@merit/telemetry`

Centralized OpenTelemetry tracing helpers and Node.js OTLP/HTTP export for Merit.

## Entrypoints

- `@merit/telemetry` ([`src/index.ts`](src/index.ts)): server-side helpers (`withSpan`, `instrumentService`, `setSpanAttributes`, `recordSafeError`, `currentTraceId`).
- `@merit/telemetry/errors` ([`src/errors.ts`](src/errors.ts)): browser- and server-safe error reporting (`reportError`, `setErrorReporter`) that sends the same allowlisted diagnostic fields to the console or a registered reporter.
- `@merit/telemetry/routes` ([`src/route-label.ts`](src/route-label.ts)) matches known page paths for analytics and traces. HTTP traces also label the workspace APIs, MCP endpoints, and framework server functions.
- `@merit/telemetry/server` ([`src/server.ts`](src/server.ts)): Server HTTP wrapper (`traceServerRequest`, `ensureServerTelemetry`) that extracts incoming W3C `traceparent`/`tracestate` headers, normalizes route labels to low-cardinality templates, applies the [server sampling budget](../../docs/guides/deployment.md#configure-tracing-and-synthetic-checks), and queues sampled spans in a shared OpenTelemetry batch processor. The processor exports across requests on its timer or when a batch fills. Vite dev and preview await `shutdownServerTelemetry()` on graceful shutdown so the collector receives the final batch.

The Temporal worker starts the same provider before polling and drains it after
activities finish. Optional W3C traceparent values connect workflow starts and
wake signals to activities. The worker's provider observer starts a GenAI span
for each call. A stable trace ID groups attempts in a turn or review run across
activities. See [PostHog and Checkly configuration](../../docs/guides/deployment.md#configure-tracing-and-synthetic-checks)
for destinations, privacy and budgets.

## Boundaries and privacy

- Keep `@opentelemetry/*` imports inside `foundation/telemetry`. Architecture lint rejects direct OpenTelemetry imports elsewhere.
- Only host wiring (`app/src`) reads environment variables and passes `ServerTelemetryConfig` into `traceServerRequest`.
- Never record grant content, applicant/reviewer emails, invitation tokens, OAuth tokens, or raw exception messages on spans. Use `recordSafeError` and low-cardinality route patterns (`describeHttpRoute`).

## Verify

```sh
vp run @merit/telemetry#test
```
