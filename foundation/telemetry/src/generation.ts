import {
  ROOT_CONTEXT,
  SpanKind,
  context,
  createContextKey,
  isSpanContextValid,
  isValidTraceId,
  trace,
} from "@opentelemetry/api";
import { RandomIdGenerator, type IdGenerator } from "@opentelemetry/sdk-trace";

const turnTraceId = createContextKey("merit.ai.turn");
const random = new RandomIdGenerator();
export const aiTraceIdGenerator: IdGenerator = {
  generateTraceId: () => {
    const id = context.active().getValue(turnTraceId);
    return typeof id === "string" && isValidTraceId(id) ? id : random.generateTraceId();
  },
  generateSpanId: () => random.generateSpanId(),
};

/** All attempts in a turn or review run share an AI trace, including after a worker restart. */
export const startGeneration = (traceId: string, startTime: Date) => {
  const activity = trace.getSpanContext(context.active());
  const linked = activity && isSpanContextValid(activity) ? activity : undefined;
  return context.with(ROOT_CONTEXT.setValue(turnTraceId, traceId), () =>
    trace.getTracer("merit").startSpan("gen_ai.chat", {
      kind: SpanKind.CLIENT,
      startTime,
      links: linked ? [{ context: linked }] : [],
      attributes: {
        "gen_ai.operation.name": "chat",
        "merit.app_trace_id": linked?.traceId,
        "merit.app_span_id": linked?.spanId,
      },
    }),
  );
};
