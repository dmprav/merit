import { createTraceState, SpanKind, trace, TraceFlags } from "@opentelemetry/api";
import { AlwaysOnSampler, SamplingDecision, type Sampler } from "@opentelemetry/sdk-trace";

export type TraceFilterMode = "checkly" | "all";

export const resolveTraceFilter = (value?: string): TraceFilterMode =>
  value?.trim().toLowerCase() === "all" ? "all" : "checkly";

/** Process-local rolling admission budget, shared by all eligible roots. */
const minuteBudget = () => {
  let admissions: number[] = [];
  return () => {
    const now = performance.now();
    admissions = admissions.filter((started) => now - started < 60_000);
    if (admissions.length >= 10) {
      return false;
    }
    admissions.push(now);
    return true;
  };
};

export const createTraceSampler = (filter: TraceFilterMode): Sampler => {
  if (filter === "all") {
    return new AlwaysOnSampler();
  }

  // Keep a rolling minute of admissions across requests handled by this provider.
  const admit = minuteBudget();
  const sampled = { decision: SamplingDecision.RECORD_AND_SAMPLED };
  const dropped = { decision: SamplingDecision.NOT_RECORD };
  return {
    shouldSample(parentContext) {
      const parent = trace.getSpanContext(parentContext);
      if (!parent) {
        return dropped;
      }
      if (!parent.isRemote) {
        return parent.traceFlags & TraceFlags.SAMPLED ? sampled : dropped;
      }
      if (parent.traceState?.get("checkly") !== "true") {
        return dropped;
      }

      return admit() ? sampled : dropped;
    },
    toString: () => "ChecklyTraceSampler",
  };
};

export type TraceDestination = "collector" | "posthog" | "generation";

/** Route each recording to independent batches. Remote callers cannot select an export destination. */
export const postHogSampler = (collector: Sampler | undefined): Sampler => {
  const admit = minuteBudget();

  const result = (destinations: string, { checkly = false }: { checkly?: boolean } = {}) => ({
    decision: destinations ? SamplingDecision.RECORD_AND_SAMPLED : SamplingDecision.NOT_RECORD,
    traceState: createTraceState(checkly ? "checkly=true" : "").set(
      "merit",
      destinations || "drop",
    ),
  });

  return {
    shouldSample(...args) {
      const [parentContext, , name, kind] = args;
      const parent = trace.getSpanContext(parentContext);
      if (name === "gen_ai.chat") {
        return result("generation");
      }
      if (parent && !parent.isRemote) {
        return parent.traceFlags & TraceFlags.SAMPLED
          ? { decision: SamplingDecision.RECORD_AND_SAMPLED, traceState: parent.traceState }
          : result("");
      }
      const toCollector =
        collector?.shouldSample(...args).decision === SamplingDecision.RECORD_AND_SAMPLED;
      const toPostHog = (kind === SpanKind.SERVER || name.startsWith("activity.")) && admit();
      return result(
        [toCollector && "collector", toPostHog && "posthog"].filter(Boolean).join("-"),
        { checkly: parent?.traceState?.get("checkly") === "true" },
      );
    },
    toString: () => "PostHogRoutingSampler",
  };
};
