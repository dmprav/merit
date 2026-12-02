import { useCallback, useEffect, useRef, useState } from "react";

import type { Conversation, Evidence, Summary } from "@merit/assistant/conversation";

import { AssistantRequestError, resumeConversation, type ConversationClient } from "../contracts";

type Decision = Parameters<ConversationClient["change"]>[1];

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
      previous?.id === next.id && previous.revision <= next.revision ? next : previous,
    );
  }, []);
  const [history, setHistory] = useState<Summary[] | null>(null);
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [error, setError] = useState<AssistantRequestError | null>(null);
  const [draft, setDraft] = useState("");

  const problem = useCallback((cause: unknown) => {
    const failure =
      cause instanceof AssistantRequestError ? cause : new AssistantRequestError("unavailable");
    if (
      [
        "not_found",
        "unavailable_conversation",
        "access_denied",
        "signed_out",
        "forbidden",
      ].includes(failure.status)
    ) {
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
  };
};

type View = ReturnType<typeof useConversationState>;

const useConversationRequest = ({ problem, setError }: View) => {
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ kind: "read" | "write" } | null>(null);
  const cancelRead = useCallback(() => {
    if (pending.current?.kind === "read") {
      pending.current = null;
      setBusy(false);
    }
  }, []);
  const run = useCallback(
    async (
      operation: (active: () => boolean) => Promise<void>,
      kind: "read" | "write" = "read",
    ) => {
      if (pending.current) {
        return;
      }
      const request = { kind };
      pending.current = request;

      const active = () => pending.current === request;

      setBusy(true);
      setError(null);
      try {
        await operation(active);
      } catch (cause) {
        if (active()) {
          problem(cause);
        }
      }
      if (active()) {
        pending.current = null;
        setBusy(false);
      }
    },
    [problem, setError],
  );

  return { busy, run, cancelRead };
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
    problem,
  }: View,
  { run, cancelRead }: ReturnType<typeof useConversationRequest>,
) => {
  const [refresh, setRefresh] = useState(0);
  const retryId = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const reader = new AbortController();

    const restore = async () => {
      const selectedId = retryId.current;
      retryId.current = null;
      setEvidence(null);
      setHistory(null);
      if (!selectedId) {
        setSnapshot(null);
      }
      setAnnouncement(null);
      const id = selectedId ?? resumeConversation(await client.list(reader.signal), Date.now())?.id;
      const chat = id ? await client.open(id, reader.signal) : null;
      if (!reader.signal.aborted) {
        setSnapshot(chat);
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

  const runningId = snapshot?.status === "running" ? snapshot.id : null;
  useEffect(() => {
    if (!runningId || !isOpen) {
      return;
    }
    const reader = new AbortController();
    void client
      .watch(runningId, reader.signal, (next) => {
        if (!reader.signal.aborted) {
          announce(next);
          updateSnapshot(next);
        }
      })
      .catch((cause) => {
        if (!reader.signal.aborted) {
          problem(cause);
        }
      });
    return () => reader.abort();
  }, [client, isOpen, runningId, problem, refresh, announce, updateSnapshot]);

  return () => {
    retryId.current = snapshot?.id ?? null;
    setRefresh((n) => n + 1);
  };
};

const turnCommands = (
  client: ConversationClient,
  { snapshot, setSnapshot, updateSnapshot, setHistory, setEvidence, setDraft, announce }: View,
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
        if (!message.trim() || (authorize && !(await authorize()))) {
          return;
        }
        const chat = snapshot ?? (await client.create());
        if (!snapshot && active()) {
          setSnapshot(chat);
        }
        // Closing the panel detaches its reader; the submitted turn still goes to the worker.
        const next = await client.change(chat.id, { action: "start", message, page });
        if (active()) {
          announce(next);
          updateSnapshot(next);
          setDraft((current) => (current.trim() === message.trim() ? "" : current));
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
    closeHistory: () => setHistory(null),
    fresh: () => {
      setSnapshot(null);
      setEvidence(null);
      setHistory(null);
      setDraft("");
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
      run(async (active) => {
        const chat = await client.open(id);
        if (active()) {
          setSnapshot(chat);
          setHistory(null);
          setEvidence(null);
          setDraft("");
        }
      }),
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
