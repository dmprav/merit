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
  const lock = useRef(false);
  const generation = useRef(0);
  const invalidate = useCallback(() => {
    generation.current += 1;
    lock.current = false;
  }, []);
  const run = useCallback(
    async (operation: (active: () => boolean) => Promise<void>) => {
      if (lock.current) {
        return;
      }
      lock.current = true;
      const token = generation.current;

      const active = () => token === generation.current;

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
        lock.current = false;
        setBusy(false);
      }
    },
    [problem, setError],
  );

  return { busy, run, invalidate };
};

const useObserveConversation = (
  client: ConversationClient,
  isOpen: boolean,
  {
    snapshot,
    setSnapshot,
    setAnnouncement,
    announce,
    setHistory,
    setEvidence,
    setError,
    problem,
  }: View,
  { run, invalidate }: ReturnType<typeof useConversationRequest>,
) => {
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const reader = new AbortController();

    setError(null);
    setEvidence(null);
    setHistory(null);
    setSnapshot(null);
    setAnnouncement(null);

    const restore = async () => {
      const entries = await client.list(reader.signal);
      const recent = resumeConversation(entries, Date.now());
      const chat = recent ? await client.open(recent.id, reader.signal) : null;
      if (!reader.signal.aborted) {
        setSnapshot(chat);
      }
    };

    void run(restore);
    return () => {
      invalidate();
      reader.abort();
    };
  }, [
    client,
    isOpen,
    refresh,
    run,
    invalidate,
    setError,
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
          setSnapshot((previous) =>
            previous?.id === next.id && previous.revision <= next.revision ? next : previous,
          );
        }
      })
      .catch((cause) => {
        if (!reader.signal.aborted) {
          problem(cause);
        }
      });
    return () => reader.abort();
  }, [client, isOpen, runningId, problem, refresh, announce, setSnapshot]);

  return () => setRefresh((n) => n + 1);
};

const turnCommands = (
  client: ConversationClient,
  { snapshot, setSnapshot, setHistory, setEvidence, setDraft, announce }: View,
  run: ReturnType<typeof useConversationRequest>["run"],
) => {
  const change = (decision: Decision) =>
    run(async (active) => {
      if (!snapshot) {
        return;
      }
      const next = await client.change(snapshot.id, decision);
      if (active()) {
        setSnapshot(next);
      }
    });

  return {
    change,
    send: (message: string, page?: string) =>
      run(async (active) => {
        if (!message.trim()) {
          return;
        }
        const chat = snapshot ?? (await client.create());
        if (active()) {
          setSnapshot(chat);
        }
        // Closing the panel detaches its reader; the submitted turn still goes to the worker.
        const next = await client.change(chat.id, { action: "start", message, page });
        if (active()) {
          announce(next);
          setSnapshot(next);
          setDraft((current) => (current.trim() === message.trim() ? "" : current));
          setHistory(null);
          setEvidence(null);
        }
      }),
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
    problem,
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
    report: problem,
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
