import { expect, it, vi } from "vite-plus/test";

import type { Conversation } from "@merit/assistant/conversation";

import { createAssistantOperations } from "./operations.server";

const actor = { userId: "sam" };
const workspace = "alder";
const id = "01h000000000";
const work = { userId: actor.userId, workspaceSlug: workspace, conversationId: id };
const snapshot: Conversation = {
  id,
  status: "running",
  revision: 1,
  messages: [],
  groups: [],
  progress: [],
};
const completed: Conversation = { ...snapshot, status: "completed" };

type Store = Parameters<typeof createAssistantOperations>[0]["store"];

const setup = (configured = true) => {
  const setConsent = vi.fn<Store["setConsent"]>();
  const wake = vi.fn(async () => false);
  const notifyStopped = vi.fn<(id: string) => Promise<void>>(async () => {});
  const stopReviewWork = vi.fn(async () => {});
  const decline = vi.fn(async (): Promise<Conversation | null> => null);
  const open = vi.fn(async () => snapshot);
  const remove = vi.fn(async () => false);
  const operations = createAssistantOperations({
    store: { getConsent: async () => true, setConsent, head: async () => null },
    turns: {
      start: async () => snapshot,
      approve: async () => null,
      retry: async () => null,
      decline,
      stop: async () => null,
      remove,
      open,
    },
    settings: {
      provider: "OpenAI",
      model: "gpt-4.1-mini",
      configured,
      reviewConfigured: true,
    },
    wake,
    notifyStopped,
    stopReviewWork,
  });
  return { operations, setConsent, wake, notifyStopped, stopReviewWork, decline, open, remove };
};

it("notifies affected chats and reviews after consent withdrawal commits", async () => {
  const { operations, setConsent, notifyStopped, stopReviewWork } = setup();
  let commit!: (change: Awaited<ReturnType<Store["setConsent"]>>) => void;
  setConsent.mockReturnValueOnce(
    new Promise((resolve) => {
      commit = resolve;
    }),
  );
  const review = { organizationId: "org", runId: "run" };

  const result = operations.setConsent(actor, workspace, false);
  expect(setConsent).toHaveBeenCalledWith(actor, workspace, false);
  expect(notifyStopped).not.toHaveBeenCalled();
  expect(stopReviewWork).not.toHaveBeenCalled();

  commit({ enabled: false, ending: [id, "another-chat"], endingReviews: [review] });
  await expect(result).resolves.toMatchObject({ status: "saved", settings: { enabled: false } });
  expect(notifyStopped.mock.calls.map(([conversationId]) => conversationId)).toEqual([
    id,
    "another-chat",
  ]);
  expect(stopReviewWork).toHaveBeenCalledExactlyOnceWith(review);
});

it("returns a queued snapshot when waking the workflow fails", async () => {
  const { operations, wake } = setup();

  await expect(
    operations.enqueue(actor, workspace, { action: "start", id, message: "Compare requests" }),
  ).resolves.toEqual({ status: "accepted", snapshot });
  expect(wake).toHaveBeenCalledExactlyOnceWith(work);
});

it("attempts one workflow wake for running work in each watch stream", async () => {
  const { operations, open, wake } = setup();
  open.mockResolvedValueOnce(completed);
  await operations.watchRead(actor, workspace, id).open();
  expect(wake).not.toHaveBeenCalled();

  open.mockResolvedValueOnce({ ...snapshot, status: "idle" });
  const first = operations.watchRead(actor, workspace, id);

  await first.open();
  expect(wake).not.toHaveBeenCalled();
  await first.open();
  await first.open();
  expect(wake).toHaveBeenCalledExactlyOnceWith(work);

  const second = operations.watchRead(actor, workspace, id);
  await second.open();
  expect(wake).toHaveBeenCalledTimes(2);
});

it("does not wake a running conversation when the provider is unconfigured", async () => {
  const { operations, wake } = setup(false);
  await operations.watchRead(actor, workspace, id).open();
  expect(wake).not.toHaveBeenCalled();
});

it("wakes the conversation after a decline leaves work running", async () => {
  const { operations, decline, wake } = setup();
  const command = { action: "decline", id, previewId: "preview" } as const;
  decline
    .mockResolvedValueOnce(completed)
    .mockResolvedValueOnce({ ...snapshot, status: "awaiting_approval" })
    .mockResolvedValueOnce(snapshot);

  await operations.decline(actor, workspace, command);
  expect(wake).not.toHaveBeenCalled();

  await operations.decline(actor, workspace, command);
  expect(wake).not.toHaveBeenCalled();
  await operations.decline(actor, workspace, command);
  expect(wake).toHaveBeenCalledExactlyOnceWith(work);
});

it("does not wake after a decline when the provider is unconfigured", async () => {
  const { operations, decline, wake } = setup(false);
  decline.mockResolvedValueOnce(snapshot);

  await operations.decline(actor, workspace, { action: "decline", id, previewId: "preview" });
  expect(wake).not.toHaveBeenCalled();
});

it("notifies the workflow when a conversation is deleted", async () => {
  const { operations, remove, notifyStopped } = setup();
  remove.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

  await expect(operations.remove(actor, workspace, "missing")).resolves.toBe(false);
  expect(notifyStopped).not.toHaveBeenCalled();
  await expect(operations.remove(actor, workspace, id)).resolves.toBe(true);
  expect(notifyStopped).toHaveBeenCalledExactlyOnceWith(id);
});
