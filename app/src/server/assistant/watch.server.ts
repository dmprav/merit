import { setTimeout as delay } from "node:timers/promises";

import { providerAdmissionLimits } from "@merit/organizations/provider-admission";

import { assistantJson } from "./http.server";

type Head = { revision: number; status: string };

const eventStream = (events: AsyncGenerator<Uint8Array>, reader: AbortController) =>
  new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await events.next();
        if (next.done) {
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      },
      async cancel() {
        reader.abort();
        await events.return(undefined);
      },
    }),
    {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "private, no-store",
        "X-Accel-Buffering": "no",
      },
    },
  );

/**
 * Observe committed progress. The first event is a full snapshot. Later polls read only the
 * revision and status, and open the snapshot again when the revision changes. Closing this
 * response only detaches its reader.
 */
export const watchAssistant = async <Snapshot extends Head>(
  read: {
    open: () => Promise<Snapshot | null>;
    poll: () => Promise<Head | null>;
  },
  requestSignal: AbortSignal,
) => {
  const initial = await read.open();
  if (!initial) {
    return assistantJson({ status: "not_found" }, 404);
  }

  const reader = new AbortController();
  const signal = AbortSignal.any([reader.signal, requestSignal]);
  const encoder = new TextEncoder();
  const started = Date.now();

  const event = (name: string, data: unknown) =>
    encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

  const changes = async function* () {
    let snapshot: Snapshot | null = initial;
    let revision = -1;
    try {
      while (!signal.aborted && snapshot) {
        if (snapshot.revision !== revision) {
          yield event("conversation", snapshot);
          revision = snapshot.revision;
        }
        if (snapshot.status !== "running") {
          return;
        }
        await delay(750, undefined, { signal });
        if (Date.now() - started >= providerAdmissionLimits.watchLifetimeMs) {
          yield event("reconnect", {});
          return;
        }
        const head = await read.poll();
        if (!head) {
          yield event("unavailable", {});
          return;
        }
        if (head.revision === revision) {
          if (head.status !== "running") {
            return;
          }
          continue;
        }
        snapshot = await read.open();
        if (!snapshot) {
          yield event("unavailable", {});
          return;
        }
      }
      if (!signal.aborted && !snapshot) {
        yield event("unavailable", {});
      }
    } catch {
      if (!signal.aborted) {
        yield event("unavailable", {});
      }
    }
  };

  return eventStream(changes(), reader);
};
