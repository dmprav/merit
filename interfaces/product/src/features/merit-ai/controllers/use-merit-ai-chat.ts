import { useCallback, useEffect, useRef, useState } from "react";

import {
  shouldWatchConversation,
  type Conversation,
  type Evidence,
  type Summary,
} from "@merit/assistant/conversation";
import { assistantMessageSchema } from "@merit/assistant/wire";

import { AssistantRequestError, type ConversationClient } from "../contracts";

type Decision = Parameters<ConversationClient["change"]>[1];

const deniesAccess = (cause: AssistantRequestError) =>
  ["not_found", "unavailable_conversation", "access_denied", "signed_out", "forbidden"].includes(
    cause.status,
  );

const latestSnapshot = (previous: Conversation | null, next: Conversation | null) =>
  previous && next && previous.id === next.id && previous.revision > next.revision
    ? previous
    : next;

const useConversationState = () => {
  const [snapshot, setSnapshot] = useState<Conversation | null>(null);
  const [announcement, setAnnouncement] = useState<{ id: string; text: string } | null>(null);
  const announce = useCallback((next: Conversation) => {
    const last = next.messages.at(-1);
    if (next.status === "completed" && last?.role === "assistant") {
      setAnnouncement({ id: `${next.id}-${next.revision}`, text: last.text });
    }
  }, []);
  const updateSnapshot = useCallback((next: Conversation) => {
    setSnapshot((previous) =>
      previous?.id === next.id ? latestSnapshot(previous, next) : previous,
    );
  }, []);
  const [history, setHistory] = useState<Summary[] | null>(null);
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [error, setError] = useState<AssistantRequestError | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // The empty key belongs to a new conversation until its first send creates the chat.
  const draftId = snapshot?.id ?? "";
  const draft = drafts[draftId] ?? "";

  const setDraft = (value: string) => setDrafts((saved) => ({ ...saved, [draftId]: value }));

  const problem = useCallback((cause: unknown) => {
    const failure =
      cause instanceof AssistantRequestError ? cause : new AssistantRequestError("unavailable");
    if (deniesAccess(failure)) {
      setSnapshot(null);
      setHistory(null);
      setEvidence(null);
      setAnnouncement(null);
    }
    setError(failure);
  }, []);

  return {
    snapshot,
    setSnapshot,
    updateSnapshot,
    announcement,
    setAnnouncement,
    announce,
    history,
    setHistory,
    evidence,
    setEvidence,
    error,
    setError,
    problem,
    draft,
    setDraft,
    setDrafts,
  };
};

type View = ReturnType<typeof useConversationState>;

const useConversationRequest = ({ problem, setError }: View) => {
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ kind: "read" | "write"; chatId?: string } | null>(null);
  const cancelRead = useCallback((deniedId?: string) => {
    const read = pending.current;
    if (read?.kind === "read" && (!deniedId || !read.chatId || read.chatId === deniedId)) {
      pending.current = null;
      setBusy(false);
    }
  }, []);
  const report = useCallback(
    (cause: unknown, watchedId?: string) => {
      if (cause instanceof AssistantRequestError && deniesAccess(cause)) {
        cancelRead(cause.status === "signed_out" ? undefined : watchedId);
      }
      problem(cause);
    },
    [cancelRead, problem],
  );
  const run = useCallback(
    async (
      operation: (active: () => boolean) => Promise<void>,
      kind: "read" | "write" = "read",
      chatId?: string,
    ) => {
      if (pending.current && (pending.current.kind === "write" || kind === "read")) {
        return;
      }
      const request = { kind, chatId };
      pending.current = request;

      const active = () => pending.current === request;

      setBusy(true);
      setError(null);
      try {
        await operation(active);
      } catch (cause) {
        if (active()) {
          report(cause);
        }
      }
      if (active()) {
        pending.current = null;
        setBusy(false);
      }
    },
    [report, setError],
  );

  return { busy, run, cancelRead, report };
};

const useObserveConversation = (
  client: ConversationClient,
  isOpen: boolean,
  {
    snapshot,
    setSnapshot,
    updateSnapshot,
    setAnnouncement,
    announce,
    setHistory,
    setEvidence,
  }: View,
  { run, cancelRead, report }: ReturnType<typeof useConversationRequest>,
) => {
  const [refresh, setRefresh] = useState(0);
  const retryId = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const reader = new AbortController();

    const restore = async (active: () => boolean) => {
      const selectedId = retryId.current;
      retryId.current = null;
      setEvidence(null);
      setHistory(null);
      if (!selectedId) {
        setSnapshot(null);
      }
      setAnnouncement(null);
      const id = selectedId ?? (await client.resume(reader.signal));
      const chat = id ? await client.open(id, reader.signal) : null;
      if (active()) {
        setSnapshot((previous) => latestSnapshot(previous, chat));
      }
    };

    void run(restore);
    return () => {
      cancelRead();
      reader.abort();
    };
  }, [
    client,
    isOpen,
    refresh,
    run,
    cancelRead,
    setEvidence,
    setHistory,
    setSnapshot,
    setAnnouncement,
  ]);

  const watchedId = snapshot?.id;
  const watchStatus = snapshot && shouldWatchConversation(snapshot) ? snapshot.status : null;
  useEffect(() => {
    if (!watchedId || !watchStatus || !isOpen) {
      return;
    }
    const reader = new AbortController();
    void client
      .watch(watchedId, reader.signal, (next) => {
        if (!reader.signal.aborted) {
          announce(next);
          updateSnapshot(next);
        }
      })
      .catch((cause) => {
        if (!reader.signal.aborted) {
          report(cause, watchedId);
        }
      });
    return () => reader.abort();
  }, [client, isOpen, watchedId, watchStatus, report, refresh, announce, updateSnapshot]);

  return () => {
    retryId.current = snapshot?.id ?? null;
    setRefresh((n) => n + 1);
  };
};

const turnCommands = (
  client: ConversationClient,
  { snapshot, setSnapshot, updateSnapshot, setHistory, setEvidence, setDrafts, announce }: View,
  run: ReturnType<typeof useConversationRequest>["run"],
) => {
  const change = (decision: Decision) =>
    run(async (active) => {
      if (!snapshot) {
        return;
      }
      const next = await client.change(snapshot.id, decision);
      if (active()) {
        updateSnapshot(next);
      }
    }, "write");

  return {
    change,
    send: (message: string, page?: string, authorize?: () => Promise<boolean>) =>
      run(async (active) => {
        const parsed = assistantMessageSchema.safeParse(message);
        if (!parsed.success || (authorize && !(await authorize()))) {
          return;
        }
        const chat = snapshot ?? (await client.create());
        if (!snapshot && active()) {
          setDrafts(({ "": unsent, ...saved }) =>
            unsent ? { ...saved, [chat.id]: unsent } : saved,
          );
          setSnapshot(chat);
        }
        // Closing the panel detaches its reader; the submitted turn still goes to the worker.
        const next = await client.change(chat.id, { action: "start", message: parsed.data, page });
        if (active()) {
          announce(next);
          updateSnapshot(next);
          setDrafts((saved) => {
            if (saved[chat.id]?.trim() !== parsed.data) {
              return saved;
            }
            const { [chat.id]: _submitted, ...remaining } = saved;
            return remaining;
          });
          setHistory(null);
          setEvidence(null);
        }
      }, "write"),
  };
};

/** Retains the selected chat across navigation while the companion stays open. */
export const useMeritAiChat = (client: ConversationClient, isOpen: boolean) => {
  const view = useConversationState();
  const request = useConversationRequest(view);
  const recover = useObserveConversation(client, isOpen, view, request);
  const {
    snapshot,
    setSnapshot,
    announcement,
    history,
    setHistory,
    evidence,
    setEvidence,
    error,
    setError,
    draft,
    setDraft,
  } = view;
  const { run, busy } = request;

  return {
    snapshot,
    history,
    evidence,
    error,
    busy,
    draft,
    setDraft,
    ...turnCommands(client, view, run),
    announcement,
    recover,
    clearEvidence: () => setEvidence(null),
    closeHistory: () => {
      request.cancelRead();
      setHistory(null);
    },
    fresh: () => {
      setSnapshot(null);
      setEvidence(null);
      setHistory(null);
      setError(null);
    },
    showHistory: () =>
      run(async (active) => {
        const entries = await client.list();
        if (active()) {
          setHistory(entries);
          setEvidence(null);
        }
      }),
    select: (id: string) =>
      run(
        async (active) => {
          const chat = await client.open(id);
          if (active()) {
            setSnapshot((previous) => latestSnapshot(previous, chat));
            setError(null);
            setHistory(null);
            setEvidence(null);
          }
        },
        "read",
        id,
      ),
    cite: (key: string) =>
      run(async (active) => {
        if (!snapshot) {
          return;
        }
        const data = await client.evidence(snapshot.id, key);
        if (active()) {
          setEvidence(data);
        }
      }),
  };
};

export type MeritAiChat = ReturnType<typeof useMeritAiChat>;
