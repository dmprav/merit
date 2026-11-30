# Centralize server tracing and Checkly configuration

Accepted 14 November 2026. Updated for the [Node.js runtime](0003-node-runtime.md) on 18 November 2026.

The [telemetry foundation](../../foundation/telemetry/README.md) correlates HTTP
requests with authentication, MCP tools, capability operations, email delivery,
and PostgreSQL calls. OpenTelemetry batch processors export sampled spans across requests over OTLP/HTTP. The [Checkly checks](../../tooling/checkly/README.md)
exercise the application from outside the server.

The cost is owning the small OTLP HTTP exporter and keeping span attributes strictly sanitized so grant materials, tokens, emails, and raw provider errors never leave the boundary. By default, requests carrying the Checkly marker share a server-controlled sampling budget; [deployment](../guides/deployment.md#configure-tracing-and-synthetic-checks) describes the configuration.

Keep pure business rules and browser UI free of telemetry imports; wrap services at host assembly instead. The worker observes actual calls at the shared provider boundary. An opted-in PostHog project receives one metadata-only GenAI span per attempt and a bounded sample of ordinary work through separate regional ingestion endpoints. Checkly retains a separate admission budget and destination. Temporal carries W3C IDs as optional data through workflow replay. Node activities create the spans.
