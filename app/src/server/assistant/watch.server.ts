import { setTimeout as delay } from "node:timers/promises";

import { shouldWatchConversation } from "@merit/assistant/conversation";
import { assistantStreamEvent, type AssistantStreamEvent } from "@merit/assistant/wire";
import { providerAdmissionLimits } from "@merit/organizations/domain";
import { setSpanAttributes, startSpan } from "@merit/telemetry";

import { assistantJson } from "./http.server";

type Head = { revision: number; status: string; pendingDelivery?: boolean };

type WatchEvent = { name: AssistantStreamEvent; data: unknown };

type WatchPoll<Snapshot> = {
  stop: boolean;
  events: WatchEvent[];
  unchanged?: boolean;
  snapshot?: Snapshot | null;
};

type WatchRead<Snapshot> = {
  open: () => Promise<Snapshot | null>;
  poll: () => Promise<Head | null>;
};

const createWatchObserver = () => {
  let activeWatches = 0;

  /** Record one lifetime, including readers that disconnect while the stream is backpressured. */
  const observe = (signal: AbortSignal) => {
    const span = startSpan("assistant.watch");
    const activeAtOpen = ++activeWatches;
    let unchangedPolls = 0;
    let closed = false;

    const close = () => {
      if (closed) {
        return;
      }
      closed = true;
      signal.removeEventListener("abort", close);
      setSpanAttributes(span, {
        "merit.watch.active_at_open": activeAtOpen,
        "merit.watch.active_at_close": --activeWatches,
        "merit.watch.unchanged_polls": unchangedPolls,
      });
      span.end();
    };

    if (signal.aborted) {
      close();
    } else {
      signal.addEventListener("abort", close, { once: true });
    }
    return { close, unchanged: () => unchangedPolls++ };
  };

  return observe;
};

/** Only reload a full snapshot when its revision changes. */
const pollHead = async <Snapshot extends Head>(
  read: WatchRead<Snapshot>,
  signal: AbortSignal,
  started: number,
  snapshot: Snapshot,
) => {
  await delay(750, undefined, { signal });
  if (Date.now() - started >= providerAdmissionLimits.watchLifetimeMs) {
    return snapshot.status === "running"
      ? assistantStreamEvent.reconnect
      : assistantStreamEvent.paused;
  }
  const head = await read.poll();
  if (!head) {
    return assistantStreamEvent.unavailable;
  }
  return head.revision === snapshot.revision ? ("wait" as const) : ("reload" as const);
};

/** The snapshot event for a revision the stream has not sent yet. */
const published = (snapshot: Head, revision: number) => ({
  revision: snapshot.revision === revision ? revision : snapshot.revision,
  watching: shouldWatchConversation(snapshot),
  events:
    snapshot.revision === revision
      ? []
      : [{ name: assistantStreamEvent.conversation, data: snapshot }],
});

/**
 * The poll after a snapshot has already been sent. `snapshot` is omitted when the current one
 * still applies, so a failed poll does not drop the event the caller already yielded.
 */
const followHead = async <Snapshot extends Head>(
  read: WatchRead<Snapshot>,
  signal: AbortSignal,
  started: number,
  snapshot: Snapshot,
): Promise<WatchPoll<Snapshot>> => {
  const advance = await pollHead(read, signal, started, snapshot);
  if (advance === "wait") {
    return { stop: false, unchanged: true, events: [] };
  }
  if (advance !== "reload") {
    return { stop: true, events: [{ name: advance, data: {} }] };
  }
  const opened = await read.open();
  return opened
    ? { stop: false, events: [], snapshot: opened }
    : {
        stop: true,
        events: [{ name: assistantStreamEvent.unavailable, data: {} }],
        snapshot: opened,
      };
};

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
const watchAssistant = async <Snapshot extends Head>(
  read: WatchRead<Snapshot>,
  requestSignal: AbortSignal,
  observeWatch: ReturnType<typeof createWatchObserver>,
) => {
  const initial = await read.open();
  if (!initial) {
    return assistantJson({ status: "not_found" }, 404);
  }

  const reader = new AbortController();
  const signal = AbortSignal.any([reader.signal, requestSignal]);
  const encoder = new TextEncoder();
  const started = Date.now();
  const watch = observeWatch(signal);

  const event = (name: AssistantStreamEvent, data: unknown) =>
    encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

  const written = function* (events: WatchEvent[]) {
    for (const item of events) {
      yield event(item.name, item.data);
    }
  };

  const changes = async function* () {
    let snapshot: Snapshot | null = initial;
    let revision = -1;
    try {
      while (!signal.aborted && snapshot) {
        const shown = published(snapshot, revision);
        yield* written(shown.events);
        revision = shown.revision;
        if (!shown.watching) {
          return;
        }
        const next: WatchPoll<Snapshot> = await followHead(read, signal, started, snapshot);
        if (next.unchanged) {
          watch.unchanged();
        }
        yield* written(next.events);
        if (next.stop) {
          return;
        }
        if (next.snapshot) {
          snapshot = next.snapshot;
        }
      }
      if (!signal.aborted && !snapshot) {
        yield event(assistantStreamEvent.unavailable, {});
      }
    } catch {
      if (!signal.aborted) {
        yield event(assistantStreamEvent.unavailable, {});
      }
    } finally {
      watch.close();
    }
  };

  return eventStream(changes(), reader);
};

export const createAssistantWatch = () => {
  const observe = createWatchObserver();
  return <Snapshot extends Head>(read: WatchRead<Snapshot>, signal: AbortSignal) =>
    watchAssistant(read, signal, observe);
};
