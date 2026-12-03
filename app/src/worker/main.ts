import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { reportError } from "@merit/telemetry/errors";
import { ensureServerTelemetry, shutdownServerTelemetry } from "@merit/telemetry/server";
import { ensureSchedule, runWorker, type WorkerLogger } from "@merit/workflows";

import { observeAiGeneration } from "../server/ai-providers/ai-tracing.server.ts";
import { readReconcileIntervalMs } from "../server/background-work-config.server.ts";
import { readTracingConfig } from "../server/tracing-config.server.ts";
import { listenForWorkerReadiness } from "./readiness.ts";
import { createWorkerRuntime } from "./runtime.ts";

const logger: WorkerLogger = {
  info: (message) => console.log(`[worker] ${message}`),
  warn: (message) => console.warn(`[worker] ${message}`),
};

const workerForceMs = 190_000;
const cleanupMs = 5_000;

const listenForStop = (onDeadline: () => void) => {
  let signalDeadline: NodeJS.Timeout | undefined;

  const stop = new AbortController();
  const received = new Set<string>();
  const exitCodes = { SIGINT: 130, SIGTERM: 143 } as const;
  const signalHandlers = (["SIGINT", "SIGTERM"] as const).map((signal) => {
    const onSignal = () => {
      // The same signal again, such as a second Ctrl+C, stops waiting for work in flight.
      if (received.has(signal)) {
        logger.warn("Stopping now.");
        process.exit(exitCodes[signal]);
      }
      // A different signal while stopping, such as the dev runner's SIGTERM after Ctrl+C, adds nothing.
      if (received.size === 0) {
        logger.info("Stopping after work in flight finishes.");
        signalDeadline = setTimeout(onDeadline, workerForceMs + cleanupMs);
        stop.abort();
      }
      received.add(signal);
    };

    process.on(signal, onSignal);
    return { signal, onSignal };
  });
  return {
    signal: stop.signal,
    close() {
      clearTimeout(signalDeadline);
      for (const { signal, onSignal } of signalHandlers) {
        process.off(signal, onSignal);
      }
    },
  };
};

const pollWorker = async (
  runtime: ReturnType<typeof createWorkerRuntime>,
  {
    signal,
    reconcileIntervalMs,
    readinessPort,
  }: {
    signal: AbortSignal;
    reconcileIntervalMs: number;
    readinessPort?: string;
  },
) => {
  // Bound each Schedule request before retrying.
  const scheduleRequestDeadlineMs = 10_000;
  const { config, client, activities, activityQueues, queues } = runtime;
  await runWorker(
    {
      config,
      taskQueue: queues.taskQueue,
      workflows: {
        workflowsPath: fileURLToPath(new URL("./workflows.workflow.ts", import.meta.url)),
      },
      activities,
      activityQueues,
      // Allow the full review activity deadline, then ten seconds for cancellation.
      shutdownGraceTime: "3 minutes",
      shutdownForceTime: workerForceMs,
    },
    {
      logger,
      signal,
      // Idempotent: every worker start leaves exactly one reconciliation Schedule.
      // A server that stops answering fails the attempt after a deadline, so it is retried.
      onConnected: async () => {
        await client.connection.withDeadline(Date.now() + scheduleRequestDeadlineMs, () =>
          ensureSchedule(client, {
            scheduleId: queues.reconcileScheduleId,
            workflowType: "reconcile",
            taskQueue: queues.taskQueue,
            everyMs: reconcileIntervalMs,
            workflowId: queues.reconcileScheduleId,
          }),
        );
        if (readinessPort && !signal.aborted) {
          await listenForWorkerReadiness(Number(readinessPort), signal);
        }
      },
      // After readiness opens, so unreadable saved work cannot keep a polling worker not ready.
      // It is retried without ensuring the Schedule again, and each attempt reads its paused
      // state, so pausing the Schedule for maintenance also stops startup recovery retries.
      afterConnected: async () => {
        await client.connection.withDeadline(Date.now() + scheduleRequestDeadlineMs, async () => {
          const schedule = client.schedule.getHandle(queues.reconcileScheduleId);
          const { state } = await schedule.describe();
          if (!state.paused && !signal.aborted) {
            await schedule.trigger("SKIP");
          }
        });
      },
    },
  );
};

export const startWorker = async (environment: NodeJS.ProcessEnv) => {
  const env = { ...environment };
  // Locally, email links follow the development port when no origin is configured.
  if (env.MERIT_LOCAL_WORKER === "1" && !env.APP_ORIGIN && env.MERIT_DEV_PORT) {
    env.APP_ORIGIN = `http://localhost:${env.MERIT_DEV_PORT}`;
  }

  let exitCode = 0;

  const exitAtDeadline = () => {
    logger.warn("Worker shutdown reached its deadline.");
    process.exit(exitCode);
  };

  const stop = listenForStop(exitAtDeadline);
  let runtime: ReturnType<typeof createWorkerRuntime> | undefined;
  try {
    const tracing = readTracingConfig(env, "worker");
    await ensureServerTelemetry(tracing);
    const reconcileIntervalMs = readReconcileIntervalMs(env);
    // The development and preview commands set MERIT_LOCAL_WORKER; a deployed worker must not.
    runtime = createWorkerRuntime(env, tracing.postHog ? observeAiGeneration : undefined);
    await pollWorker(runtime, {
      signal: stop.signal,
      reconcileIntervalMs,
      readinessPort: env.MERIT_WORKER_READINESS_PORT,
    });
  } catch (error) {
    reportError(error, { surface: "server", operation: "worker.run" });
    exitCode = 1;
  } finally {
    // An abandoned activity can still own a pool checkout. Flush telemetry even if that
    // checkout never returns, and keep both closes inside the container's stop window.
    const cleanupDeadline = setTimeout(exitAtDeadline, cleanupMs);
    await Promise.all([
      runtime?.close().catch((error: unknown) => {
        reportError(error, { surface: "server", operation: "worker.close" });
        exitCode = 1;
      }),
      shutdownServerTelemetry().catch(() => logger.warn("Trace export failed during shutdown.")),
    ]);
    clearTimeout(cleanupDeadline);
    stop.close();
  }
  // The SDK's native runtime keeps the process alive after the worker is done, so end it here.
  process.exit(exitCode);
};

if (import.meta.main) {
  // The web server loads app/.env.local and the root .env.local through Vite; the worker has no
  // Vite, so it reads the same files, with the app file taking precedence.
  for (const file of ["../../.env.local", "../../../.env.local"]) {
    const localEnvironment = fileURLToPath(new URL(file, import.meta.url));
    if (existsSync(localEnvironment)) {
      process.loadEnvFile(localEnvironment);
    }
  }
  await startWorker(process.env);
}
