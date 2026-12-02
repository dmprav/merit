import type { ReadableSpan } from "@opentelemetry/sdk-trace";

const appAttributes = new Set([
  "http.request.method",
  "http.route",
  "http.response.status_code",
  "db.system",
  "db.transaction.access_mode",
  "merit.surface",
  "merit.tool.name",
  "merit.watch.active_at_open",
  "merit.watch.active_at_close",
  "merit.watch.unchanged_polls",
  "merit.review.queue_age_ms",
  "merit.review.admission",
]);

/** General OTLP spans may also have collector-specific diagnostic IDs or custom error names. */
export const postHogApplicationSpan = (span: ReadableSpan): ReadableSpan => ({
  name: span.name,
  kind: span.kind,
  spanContext: () => span.spanContext(),
  parentSpanContext: span.parentSpanContext,
  attributes: Object.fromEntries(
    Object.entries(span.attributes).filter(([key]) => appAttributes.has(key)),
  ),
  status: { code: span.status.code },
  events: [],
  links: [],
  startTime: span.startTime,
  endTime: span.endTime,
  duration: span.duration,
  ended: span.ended,
  resource: span.resource,
  instrumentationScope: span.instrumentationScope,
  droppedAttributesCount: span.droppedAttributesCount,
  droppedEventsCount: span.droppedEventsCount,
  droppedLinksCount: span.droppedLinksCount,
});
