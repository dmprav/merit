import { expect, it, vi } from "vite-plus/test";

import { reconcileAssistantConversations } from "./reconcile-conversations";

it("skips reconciliation when no Assistant model is configured", async () => {
  const needingWork = vi.fn(async () => []);
  const wake = vi.fn(async () => true);

  await expect(
    reconcileAssistantConversations({ configured: false, needingWork, wake }),
  ).resolves.toEqual({ listed: 0, started: 0 });
  expect(needingWork).not.toHaveBeenCalled();
  expect(wake).not.toHaveBeenCalled();
});

const conversation = (sequence: number) => ({
  id: `chat-${String(sequence).padStart(3, "0")}`,
  userId: `member-${sequence}`,
  workspaceSlug: "alder",
  revision: 1,
});

it("pages by conversation ID and counts each successful wake in order", async () => {
  type Scan = Parameters<typeof reconcileAssistantConversations>[0]["needingWork"];

  const needingWork = vi
    .fn<Scan>()
    .mockResolvedValueOnce(Array.from({ length: 100 }, (_, index) => conversation(index + 1)))
    .mockResolvedValueOnce([conversation(101)])
    .mockResolvedValue([]);
  let finishFirstWake!: (started: boolean) => void;
  const wake = vi
    .fn(async () => true)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishFirstWake = resolve;
      }),
    );

  const result = reconcileAssistantConversations({ configured: true, needingWork, wake });
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  expect(needingWork).toHaveBeenCalledExactlyOnceWith(100, "");
  expect(wake).toHaveBeenCalledExactlyOnceWith({
    conversationId: "chat-001",
    userId: "member-1",
    workspaceSlug: "alder",
  });

  finishFirstWake(false);
  await expect(result).resolves.toEqual({ listed: 101, started: 100 });
  expect(needingWork.mock.calls).toEqual([
    [100, ""],
    [100, "chat-100"],
  ]);
  expect(wake).toHaveBeenCalledTimes(101);
  expect(wake).toHaveBeenLastCalledWith({
    conversationId: "chat-101",
    userId: "member-101",
    workspaceSlug: "alder",
  });
});
