import { expect, it, vi } from "vite-plus/test";

import { deferred } from "../tests/deferred";
import type { DraftPersistence, DraftRecovery, DraftWriteResult } from "./persistence";
import { DraftStore } from "./store";

const recovered = (): DraftRecovery<string> => ({
  epoch: "account-session",
  drafts: {},
  tokens: new Map(),
  incompatible: new Set(),
});

const committed = (token = "committed"): DraftWriteResult => ({
  status: "saved",
  tokens: new Map([["record", token]]),
  conflicts: new Set(),
});

const persistence = () => ({
  restore: vi.fn<DraftPersistence<string>["restore"]>().mockResolvedValue(recovered()),
  write: vi.fn<DraftPersistence<string>["write"]>().mockResolvedValue(committed()),
});

it.each(["fields", "epoch"] as const)(
  "recovers a failed %s observer only when the subscription delivers again",
  async (stream) => {
    const latest = { ...recovered(), drafts: { record: "Stored writing" } };
    const storage = {
      ...persistence(),
      readCurrent: stream === "fields" ? vi.fn().mockResolvedValue(latest) : undefined,
    };
    const store = new DraftStore(storage);
    store.start();
    await store.whenIdle();
    store.noteObservationFailure();
    store.update(() => ({ record: "Stored writing" }));
    await store.whenIdle();
    expect(store.getSnapshot().status).toBe("unavailable");

    if (stream === "fields") {
      store.observe(latest);
    } else {
      store.noteScopeEpoch(latest.epoch);
    }
    expect(store.getSnapshot()).toMatchObject({ drafts: latest.drafts, status: "saved" });
  },
);

it("does not carry editing state into a newer draft lifetime after missing its discard", async () => {
  const storage = persistence();
  storage.restore.mockResolvedValue({
    ...recovered(),
    drafts: { record: "Older writing" },
    tokens: new Map([["record", "old:edit"]]),
  });
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();
  store.observe({
    ...recovered(),
    tokens: new Map([["record", "new:close"]]),
    cleanClosures: new Set(["record"]),
  });
  expect(store.getSnapshot().drafts.record).toBeUndefined();
});

it("serializes overlapping edits with the preceding write's token while keeping the newest input", async () => {
  const storage = persistence();
  const writing = deferred<void>();
  const firstCommit = deferred<DraftWriteResult>();
  storage.write.mockImplementationOnce(() => {
    writing.resolve();
    return firstCommit.promise;
  });
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();

  store.update(() => ({ record: "First edit" }));
  await writing.promise;
  store.update(() => ({ record: "Latest edit" }));
  expect(store.getSnapshot()).toMatchObject({
    status: "saving",
    drafts: { record: "Latest edit" },
  });
  expect(storage.write).toHaveBeenCalledTimes(1);

  firstCommit.resolve(committed("first-token"));
  await store.whenIdle();
  expect(storage.write).toHaveBeenLastCalledWith("account-session", [
    { key: "record", value: "Latest edit", token: "first-token" },
  ]);
  expect(store.getSnapshot()).toMatchObject({ status: "saved", drafts: { record: "Latest edit" } });
});

it("warns for writing after a failed restoration but keeps a pristine opening quiet", async () => {
  const storage = persistence();
  storage.restore.mockRejectedValue(new Error("Unavailable"));
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();

  store.update(() => ({ record: "Saved value" }), true);
  await store.whenIdle();
  expect(store.getSnapshot()).toMatchObject({ status: "unavailable", storageUnavailable: false });

  store.update(() => ({ record: "My edit" }));
  await store.whenIdle();
  expect(store.getSnapshot().storageUnavailable).toBe(true);

  store.update(() => ({ record: undefined }));
  await store.whenIdle();
  // Restoring submitted writing after a failed save starts with no local record, like a seed.
  store.update(() => ({ record: "My edit" }));
  await store.whenIdle();
  expect(store.getSnapshot().storageUnavailable).toBe(true);
});

it.each(["local", "peer"] as const)(
  "protects a return to the opening value after a persisted %s edit",
  async (source) => {
    const storage = persistence();
    const store = new DraftStore(storage);
    store.start();
    await store.whenIdle();
    store.update(() => ({ record: "Opening value" }), true);
    expect(store.shouldWarnBeforeUnload()).toBe(false);
    await store.whenIdle();

    if (source === "local") {
      store.update(() => ({ record: "Persisted edit" }));
      await store.whenIdle();
    } else {
      store.observe({ ...recovered(), drafts: { record: "Persisted edit" } });
    }
    storage.write.mockRejectedValueOnce(new Error("Unavailable"));
    store.update(() => ({ record: "Opening value" }));
    expect(store.shouldWarnBeforeUnload()).toBe(true);
    await store.whenIdle();
    expect(store.getSnapshot().storageUnavailable).toBe(true);
    expect(store.shouldWarnBeforeUnload()).toBe(true);

    store.update((current) => current);
    await store.whenIdle();
    expect(store.getSnapshot()).toMatchObject({
      status: "saved",
      drafts: { record: "Opening value" },
    });
    expect(store.shouldWarnBeforeUnload()).toBe(false);
  },
);

it("retains a failed write and retries unchanged input against its original token", async () => {
  const storage = persistence();
  storage.restore.mockResolvedValue({
    ...recovered(),
    drafts: { record: "Original" },
    tokens: new Map([["record", "original-token"]]),
  });
  storage.write.mockRejectedValueOnce(new Error("Unavailable"));
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();
  store.update(() => ({ record: "Keep this writing" }));
  await store.whenIdle();
  expect(store.getSnapshot()).toMatchObject({
    status: "unavailable",
    storageUnavailable: true,
    drafts: { record: "Keep this writing" },
  });

  store.update((current) => current);
  await store.whenIdle();
  expect(storage.write).toHaveBeenLastCalledWith("account-session", [
    { key: "record", value: "Keep this writing", token: "original-token" },
  ]);
  expect(store.getSnapshot()).toMatchObject({ status: "saved", storageUnavailable: false });
});

it("uses the adopted draft as the baseline for the next edit after a failed write", async () => {
  const storage = persistence();
  const latest = { ...recovered(), drafts: { record: "Adopted" } };
  storage.restore
    .mockResolvedValueOnce({ ...latest, drafts: { record: "Original" } })
    .mockResolvedValue(latest);
  storage.write.mockRejectedValueOnce(new Error("Unavailable"));
  const store = new DraftStore({ ...storage, readCurrent: async () => latest });
  store.start();
  await store.whenIdle();
  store.update(() => ({ record: "Abandoned edit" }));
  await store.whenIdle();
  await store.resolveConflict("record", "use_stored");
  expect(store.getSnapshot().drafts.record).toBe("Adopted");

  store.update(() => ({ record: "Next edit" }));
  await store.whenIdle();
  expect(storage.write.mock.lastCall?.[1][0]?.previous).toBe("Adopted");
});

it("protects failed writing while the post-write storage read is pending", async () => {
  const storage = persistence();
  storage.write.mockRejectedValueOnce(new Error("Unavailable"));
  const reading = deferred<void>();
  const refresh = deferred<DraftRecovery<string>>();
  const store = new DraftStore({
    ...storage,
    readCurrent: () => {
      reading.resolve();
      return refresh.promise;
    },
  });
  store.start();
  await store.whenIdle();
  store.update(() => ({ record: "Keep this writing" }));
  await reading.promise;

  expect(store.shouldWarnBeforeUnload()).toBe(true);
  expect(store.getSnapshot().storageUnavailable).toBe(true);
  refresh.resolve(recovered());
  await store.whenIdle();
  expect(store.getSnapshot().drafts.record).toBe("Keep this writing");
  expect(store.shouldWarnBeforeUnload()).toBe(true);
});

it("keeps a newer live observation when the post-write read returns an older draft", async () => {
  const old = { ...recovered(), drafts: { record: "At read start" } };
  const newest = { ...recovered(), drafts: { record: "Peer edit" } };
  const reading = deferred<void>();
  const refresh = deferred<DraftRecovery<string>>();
  const store = new DraftStore({
    ...persistence(),
    readCurrent: () => {
      reading.resolve();
      return refresh.promise;
    },
  });
  store.start();
  await store.whenIdle();
  store.update(() => old.drafts);
  await reading.promise;
  store.observe(newest);
  refresh.resolve(old);
  await store.whenIdle();
  expect(store.getSnapshot().drafts).toEqual(newest.drafts);
});

it("refreshes the peer edit received while a stored draft is being adopted", async () => {
  const first = { ...recovered(), drafts: { record: "Before adoption" } };
  const newest = { ...recovered(), drafts: { record: "Peer edit" } };
  const storage = persistence();
  const resolving = deferred<DraftRecovery<string>>();
  storage.restore.mockResolvedValueOnce(first).mockReturnValueOnce(resolving.promise);
  const store = new DraftStore({ ...storage, readCurrent: async () => newest });
  store.start();
  await store.whenIdle();

  const adoption = store.resolveConflict("record", "use_stored");
  store.observe(newest);
  resolving.resolve(first);
  await adoption;
  expect(store.getSnapshot().drafts).toEqual(newest.drafts);
});

it("does not adopt tokens for unseen content when a failed restoration recovers", async () => {
  const storage = persistence();
  storage.restore.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue({
    ...recovered(),
    drafts: { record: "Unseen writing", other: "Recovered sibling" },
    tokens: new Map([["record", "unseen-token"]]),
  });
  storage.write.mockResolvedValue({
    status: "saved",
    tokens: new Map(),
    conflicts: new Set(["record"]),
  });
  const store = new DraftStore(storage);
  store.start();
  expect(() => store.update(() => ({}))).toThrow("Wait for draft restoration");
  await store.whenIdle();
  expect(store.getSnapshot()).toMatchObject({ status: "unavailable", ready: true });

  store.update(() => ({ record: "My writing" }));
  await store.whenIdle();
  expect(storage.write).toHaveBeenCalledWith("account-session", [
    { key: "record", value: "My writing", token: undefined },
  ]);
  expect(store.getSnapshot()).toMatchObject({
    status: "conflict",
    drafts: { record: "My writing", other: "Recovered sibling" },
  });
});

it("keeps clearing terminal when the initial restoration finishes late", async () => {
  const storage = persistence();
  const reading = deferred<void>();
  const restore = deferred<DraftRecovery<string>>();
  storage.restore.mockImplementation(() => {
    reading.resolve();
    return restore.promise;
  });
  const store = new DraftStore(storage);
  store.start();
  await reading.promise;
  store.invalidate();
  restore.resolve({ ...recovered(), drafts: { record: "Old account writing" } });
  await store.whenIdle();
  store.start();
  store.update(() => ({ record: "Late edit" }));
  expect(store.getSnapshot()).toEqual({
    drafts: {},
    status: "cleared",
    ready: true,
    storageUnavailable: false,
    conflicts: new Set(),
  });
  expect(storage.restore).toHaveBeenCalledTimes(1);
  expect(storage.write).not.toHaveBeenCalled();
});

it("does not write after clearing interrupts a retry of failed restoration", async () => {
  const storage = persistence();
  storage.restore.mockRejectedValueOnce(new Error("Unavailable"));
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();
  const reading = deferred<void>();
  const restore = deferred<DraftRecovery<string>>();
  storage.restore.mockImplementationOnce(() => {
    reading.resolve();
    return restore.promise;
  });
  store.update(() => ({ record: "Unsaved writing" }));
  await reading.promise;
  store.invalidate();
  restore.resolve({ ...recovered(), drafts: { record: "Old writing" } });
  await store.whenIdle();
  expect(storage.write).not.toHaveBeenCalled();
  expect(store.getSnapshot()).toMatchObject({ drafts: {}, status: "cleared" });
});

it.each(["commit", "conflict", "failure"] as const)(
  "ignores a late write %s and cancels queued edits after clearing",
  async (outcome) => {
    const storage = persistence();
    const writing = deferred<void>();
    const write = deferred<DraftWriteResult>();
    storage.write.mockImplementationOnce(() => {
      writing.resolve();
      return write.promise;
    });
    const store = new DraftStore(storage);
    store.start();
    await store.whenIdle();
    store.update(() => ({ record: "First edit" }));
    await writing.promise;
    store.update(() => ({ record: "Queued edit" }));
    store.invalidate();
    const cleared = store.getSnapshot();
    if (outcome === "failure") {
      write.reject(new Error("Unavailable"));
    } else {
      write.resolve(
        outcome === "commit"
          ? committed()
          : {
              status: "saved",
              tokens: new Map(),
              conflicts: new Set(["record"]),
            },
      );
    }
    await store.whenIdle();
    expect(store.getSnapshot()).toBe(cleared);
    expect(storage.write).toHaveBeenCalledTimes(1);
  },
);

it("invalidates the store instead of adopting a new epoch during conflict resolution", async () => {
  const storage = persistence();
  storage.write.mockResolvedValueOnce({
    status: "saved",
    tokens: new Map(),
    conflicts: new Set(["record"]),
  });
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();

  store.update(() => ({ record: "Unsaved edit" }));
  await store.whenIdle();
  expect(store.getSnapshot().conflicts.has("record")).toBe(true);

  storage.restore.mockResolvedValueOnce({
    ...recovered(),
    epoch: "next-account-session",
  });
  await store.resolveConflict("record", "keep");
  await store.whenIdle();

  expect(store.getSnapshot()).toMatchObject({ status: "cleared", drafts: {} });
  expect(storage.write).toHaveBeenCalledTimes(1);
});

it("keeps an incompatible stored draft unavailable when resolving with use_stored", async () => {
  const storage = persistence();
  storage.write.mockResolvedValueOnce({
    status: "saved",
    tokens: new Map(),
    conflicts: new Set(["record"]),
  });
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();

  store.update(() => ({ record: "Local edit" }));
  await store.whenIdle();

  storage.restore.mockResolvedValueOnce({
    ...recovered(),
    incompatible: new Set(["record"]),
  });
  await store.resolveConflict("record", "use_stored");
  await store.whenIdle();

  expect(store.getSnapshot()).toMatchObject({
    status: "unavailable",
    storageUnavailable: true,
    drafts: { record: "Local edit" },
  });
});

it("marks a key unavailable when a live observation reports it incompatible", async () => {
  const storage = persistence();
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();
  store.update(() => ({ record: "Local edit" }));
  await store.whenIdle();

  store.observe({ ...recovered(), incompatible: new Set(["record"]) });

  expect(store.getSnapshot()).toMatchObject({
    status: "unavailable",
    storageUnavailable: true,
    drafts: { record: "Local edit" },
  });
});

it("writes the next edit to an incompatible key after the person discards it", async () => {
  const storage = persistence();
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();
  store.update(() => ({ record: "Local edit" }));
  await store.whenIdle();
  store.observe({ ...recovered(), incompatible: new Set(["record"]) });

  store.update(() => ({ record: undefined }));
  await store.whenIdle();
  store.update(() => ({ record: "Fresh edit" }));
  await store.whenIdle();

  expect(storage.write).toHaveBeenLastCalledWith(
    "account-session",
    expect.arrayContaining([expect.objectContaining({ key: "record", value: "Fresh edit" })]),
  );
});

it("preserves newer local edits entered while loading the stored draft", async () => {
  const storage = persistence();
  storage.write.mockResolvedValueOnce({
    status: "saved",
    tokens: new Map(),
    conflicts: new Set(["record"]),
  });
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();

  store.update(() => ({ record: "Conflicting edit" }));
  await store.whenIdle();

  const restoring = deferred<void>();
  const restore = deferred<DraftRecovery<string>>();
  storage.restore.mockImplementationOnce(() => {
    restoring.resolve();
    return restore.promise;
  });

  void store.resolveConflict("record", "use_stored");
  await restoring.promise;
  store.update(() => ({ record: "Typed during reload" }));

  restore.resolve({
    ...recovered(),
    drafts: { record: "Older stored draft" },
    tokens: new Map([["record", "latest-token"]]),
  });
  await store.whenIdle();

  expect(storage.write).toHaveBeenLastCalledWith("account-session", [
    { key: "record", value: "Typed during reload", token: undefined },
  ]);
  expect(store.getSnapshot()).toMatchObject({
    status: "saved",
    drafts: { record: "Typed during reload" },
  });
});

it("does not cancel a pending resolution for an unchanged conflicted key when editing another key", async () => {
  const storage = persistence();
  storage.write.mockResolvedValueOnce({
    status: "saved",
    tokens: new Map(),
    conflicts: new Set(["first"]),
  });
  storage.write.mockResolvedValueOnce({
    status: "saved",
    tokens: new Map([["second", "second-token"]]),
    conflicts: new Set(),
  });
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();

  store.update(() => ({ first: "Conflicted first" }));
  await store.whenIdle();
  expect(store.getSnapshot().conflicts).toEqual(new Set(["first"]));

  const restoring = deferred<void>();
  const restore = deferred<DraftRecovery<string>>();
  storage.restore.mockImplementationOnce(() => {
    restoring.resolve();
    return restore.promise;
  });

  const resolved = store.resolveConflict("first", "use_stored");
  await restoring.promise;
  store.update((current) => ({ ...current, second: "Unrelated second edit" }));

  restore.resolve({
    ...recovered(),
    drafts: { first: "Stored first" },
    tokens: new Map([["first", "first-token"]]),
  });
  await resolved;
  await store.whenIdle();

  expect(storage.write).toHaveBeenLastCalledWith("account-session", [
    { key: "second", value: "Unrelated second edit", token: undefined },
  ]);
  expect(store.getSnapshot()).toMatchObject({
    status: "saved",
    conflicts: new Set(),
    drafts: { first: "Stored first", second: "Unrelated second edit" },
  });
});

it("keeps an incompatible draft protected when a newer edit supersedes use_stored", async () => {
  const storage = persistence();
  storage.restore.mockResolvedValueOnce({
    ...recovered(),
    incompatible: new Set(["record"]),
  });
  storage.write.mockResolvedValueOnce({
    status: "saved",
    tokens: new Map(),
    conflicts: new Set(["record"]),
  });
  const store = new DraftStore(storage);
  store.start();
  await store.whenIdle();

  store.update(() => ({ record: "Conflicting local edit" }));
  await store.whenIdle();
  expect(store.getSnapshot().conflicts.has("record")).toBe(true);

  const restoring = deferred<void>();
  const restore = deferred<DraftRecovery<string>>();
  storage.restore.mockImplementationOnce(() => {
    restoring.resolve();
    return restore.promise;
  });

  void store.resolveConflict("record", "use_stored");
  await restoring.promise;
  store.update(() => ({ record: "Newer edit during reload" }));

  restore.resolve({
    ...recovered(),
    incompatible: new Set(["record"]),
    tokens: new Map([["record", "stored-token"]]),
  });
  await store.whenIdle();

  expect(storage.write).toHaveBeenLastCalledWith("account-session", []);
  expect(store.getSnapshot()).toMatchObject({
    status: "conflict",
    storageUnavailable: true,
    drafts: { record: "Newer edit during reload" },
  });
});
