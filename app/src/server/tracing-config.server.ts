import { defaultPostHogHost } from "@merit/analytics/server";
import { postHogTraceDestination, type ServerTelemetryConfig } from "@merit/telemetry/server";

export const readTracingConfig = (
  env: Readonly<Record<string, string | undefined>>,
  service: "web" | "worker" = "web",
): ServerTelemetryConfig => {
  const host = env.VITE_POSTHOG_HOST?.trim() || defaultPostHogHost;
  return {
    serviceName:
      service === "worker"
        ? `${env.OTEL_SERVICE_NAME?.trim() || "merit"}-worker`
        : env.OTEL_SERVICE_NAME,
    endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
    headers: env.OTEL_EXPORTER_OTLP_HEADERS,
    traceFilter: env.OTEL_TRACE_FILTER,
    postHog:
      env.MERIT_POSTHOG_TRACING === "1"
        ? postHogTraceDestination(host, env.VITE_POSTHOG_KEY)
        : undefined,
  };
};
